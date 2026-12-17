import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { SimklClient } from './api/client.js';
import { simklTrendingPath } from './api/trending.js';
import { RewatchService } from './api/rewatches.js';
import { registerHistoryEditTools } from './tools/history-edits';
import { registerRewatchTools } from './tools/rewatches.js';
import { CustomListsService } from './api/custom-lists.js';
import { registerCustomListTools } from './tools/custom-lists.js';
import { registerTools } from '../generated/tools.js';
import type { LibraryAdapter } from './library/adapter';
import { toMcpErrorResult } from './api/errors';
import { LibraryQueryError, formatWatchlistItem, watchlistPage, watchlistResourceContents } from './library/watchlist';
import { withRating } from './format/media';
import { applyAnimeTitleLanguage, applySpoilerPreferences, hasStartedWatching, hideAnimeSuggestions, isAnime, userPreferences } from './library/preferences';
import { isRecord, type LibraryItems } from './library/types';
import { prepareHistoryDates } from './library/history-dates';
import { registerSimklApps } from './apps/server';
import { libraryData } from './apps/results';
import type { AppView } from './apps/contract';
import { SimklAuthRequiredError } from './library/errors';
import { registerSimklTool } from './apps/server';
import { statsData } from './apps/results';
import { withTvFinaleDescriptions } from './format/episodes';
import type { RedirectGuard } from './api/id-resolution';

// Both the deployed agent and build-time MCP discovery use this registration path.
export function registerCapabilities(server: McpServer, client: SimklClient, library: LibraryAdapter, getToken: () => string | undefined, redirectGuard?: RedirectGuard, getScope: () => string | undefined = () => undefined, loadApp?: (view: AppView) => Promise<string>) {
    const rewatchService = new RewatchService(client, getToken, Date.now,
      (path, options) => library.write(path, options, options.token),
      token => library.getSettings(token),
      token => library.invalidateSettings(token),
      () => library.readRewatches());
    registerTools(server, client, getToken, {
      apps: true,
      getWatchlist: async args => {
        const token = getToken();
        if (!token) throw new SimklAuthRequiredError();
        const items = await library.read();
        const settings = await library.getSettings(token);
        const preferences = userPreferences(settings);
        const hideAnime = args.type === undefined && preferences.hide_anime === true;
        const { rows, next } = watchlistPage(hideAnime ? { ...items, anime: [] } : items, args);
        const hideRatings = isRecord(preferences.spoilers) && preferences.spoilers.hide_ratings === true;
        const language = isRecord(settings.account) ? settings.account.anime_title_language : undefined;
        const visible = rows.map(({ item, mediaType }) => ({
          mediaType,
          item: {
            ...item,
            ...(hideRatings && !hasStartedWatching(item) ? { user_rating: undefined } : {}),
            ...(mediaType === 'anime' && item.anime ? {
              anime: applyAnimeTitleLanguage(item.anime, language, true) as typeof item.anime,
            } : {}),
          },
        }));
        const timezone = isRecord(settings.account) ? settings.account.timezone : undefined;
        let dateFormatter: Intl.DateTimeFormat | undefined;
        if (typeof timezone === 'string') {
          try {
            dateFormatter = new Intl.DateTimeFormat('en-GB', {
              timeZone: timezone, year: 'numeric', month: 'short', day: 'numeric',
              hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
            });
          } catch (error) {
            if (!(error instanceof RangeError)) throw error;
          }
        }
        const lines = visible.map(({ item, mediaType }) => formatWatchlistItem(item, mediaType, args.memos === 'yes', dateFormatter));
        return { text: lines.length ? lines.join('\n') : 'no watchlist items matched', structuredContent: libraryData(visible, next) };
      },
      write: async (path, options) => {
        if (path !== '/sync/history') return library.write(path, options);
        const token = getToken();
        const settings = await library.getSettings(token);
        if (options.query?.allow_rewatch === 'yes') {
          const accountType = isRecord(settings.account) ? settings.account.type : undefined;
          if (!['pro', 'vip'].includes(String(accountType).toLowerCase())) {
            throw new LibraryQueryError('Recording rewatches requires a Simkl PRO or VIP account.');
          }
        }
        const preferences = userPreferences(settings);
        return library.write(path, { ...options, body: await prepareHistoryDates(options.body, preferences, client, redirectGuard,
          token ? () => library.readCachedProgress?.(token) ?? Promise.resolve(undefined) : undefined) }, token);
      },
      present: async (path, response, args) => {
        const token = getToken();
        if (!token) return response;
        const settings = await library.getSettings(token);
        const preferences = userPreferences(settings);
        const items = path === '/search/:type' && args.type === 'all' && preferences.hide_anime === true && Array.isArray(response)
          ? response.filter(item => !isAnime(item))
          : response;
        const episodes = path.includes('/episodes/');
        const spoilers = preferences.spoilers;
        const progress = episodes || (isRecord(spoilers) && Object.values(spoilers).some(value => value === true))
          ? await library.readCachedProgress?.(token) : undefined;
        const type = path.startsWith('/anime/') || args.type === 'anime' ? 'anime'
          : path.startsWith('/tv/') || args.type === 'tv' ? 'tv'
          : path.startsWith('/movies/') || args.type === 'movie' || args.type === 'movies' ? 'movies' : undefined;
        const episodeData = episodes && type === 'tv' ? withTvFinaleDescriptions(items) : items;
        const safe = Array.isArray(episodeData) && !episodes
          ? episodeData.map(item => applySpoilerPreferences(item, preferences, false, findProgress(progress, item, type)))
          : applySpoilerPreferences(episodeData, preferences, episodes, findProgress(progress, episodeData, type, args.id));
        const visible = preferences.hide_anime === true && type !== 'anime' ? hideAnimeSuggestions(safe) : safe;
        if (episodes) {
          const parent = findProgress(progress, { ids: { simkl: args.id } }, type);
          if (!parent) return safe;
          const watched = new Set<string>();
          if (parent && Array.isArray(parent.seasons)) for (const season of parent.seasons) {
            if (!isRecord(season) || !Array.isArray(season.episodes)) continue;
            for (const episode of season.episodes) if (isRecord(episode) && episode.watched_at) {
              watched.add(`${String(season.number)}:${String(episode.number)}`);
            }
          }
          return Array.isArray(safe) ? safe.map(item => isRecord(item) ? {
            ...item, watched: watched.has(`${String(item.season)}:${String(item.episode)}`),
          } : item) : safe;
        }
        const language = isRecord(settings.account) ? settings.account.anime_title_language : undefined;
        return applyAnimeTitleLanguage(visible, language, path.startsWith('/anime/') || args.type === 'anime');
      },
      redirectGuard,
    });
    registerRewatchTools(server, rewatchService);
    registerHistoryEditTools(server, library, getToken, getScope);
    // Resolved lazily: discovery registers tools without touching the library.
    registerCustomListTools(server, new CustomListsService(
      (path, options) => library.customListRequest(path, options),
      () => library.accountId(),
    ));
    registerCustomTools(server, library);
    registerResources(server, client, library, getToken);
    registerSimklApps(server, loadApp);
}

function findProgress(items: LibraryItems | undefined, title: unknown, type?: string, fallbackId?: unknown) {
  const entry = isRecord(title) ? title : undefined;
  const ids = entry?.ids;
  const id = (isRecord(ids) ? ids.simkl ?? ids.simkl_id : undefined) ?? fallbackId;
  const media = type ?? entry?.endpoint_type ?? entry?.type;
  if (!items || !id) return undefined;
  const rows = media === 'anime' ? items.anime : media === 'tv' || media === 'show' ? items.shows
    : media === 'movies' || media === 'movie' ? items.movies : [];
  return rows.find(row => String((row.show ?? row.anime ?? row.movie)?.ids.simkl) === String(id));
}

function registerCustomTools(server: McpServer, library: LibraryAdapter) {
    server.registerTool('simkl_refresh_library', {
      description: 'Request a manual Simkl library refresh, limited to once every 60 seconds per account. Normal reads use the five-minute interval; post-write checks remain mandatory.',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    }, async () => {
      try {
        const result = await library.refresh();
        if (result.status === 'suppressed') {
          return { content: [{ type: 'text' as const, text: `Manual Simkl library refresh skipped: only one forced refresh is allowed per 60 seconds per account. Retry in ${result.retryAfterSeconds} seconds. Normal cache freshness checks, including post-write checks, still apply.` }] };
        }
        return { content: [{ type: 'text' as const, text: 'Simkl library refreshed' }] };
      } catch (error) { return { ...toMcpErrorResult(error) }; }
    });
    // simkl_my_stats - get stats for current user
    registerSimklTool(
      server,
      'simkl_my_stats',
      {
        description: 'Get cached watching statistics for the current authenticated Simkl account. Use for own-account stats; no user ID or /users/settings request is needed.',
        inputSchema: z.object({}),
      },
      async () => {
        try {
          const stats = await library.getStats();
          return { structuredContent: statsData(stats), content: [{ type: 'text', text: JSON.stringify(stats, null, 2) }] };
        } catch (error) { return { ...toMcpErrorResult(error) }; }
      }
    );
  }

function registerResources(server: McpServer, client: SimklClient, library: LibraryAdapter, getToken: () => string | undefined) {
    const watchlistTemplate = new ResourceTemplate(
      'simkl://watchlist/{type}/{status}',
      {
        list: async () => {
          const types = ['shows', 'movies', 'anime'];
          const statuses = ['watching', 'plantowatch', 'hold', 'completed', 'dropped'];

          return {
            resources: types.flatMap(type =>
              statuses.map(status => ({
                uri: `simkl://watchlist/${type}/${status}`,
                name: `${type} ${status}`,
                description: `${status} ${type}`,
                mimeType: 'text/plain' as const,
              }))
            )
          };
        },
        complete: {
          type: async () => ['shows', 'movies', 'anime'],
          status: async () => ['watching', 'plantowatch', 'hold', 'completed', 'dropped'],
        },
      }
    );

    server.registerResource(
      'watchlist',
      watchlistTemplate,
      {
        mimeType: 'text/plain',
        description: 'user watchlist by type and status',
      },
      async (uri, variables) => {
        const { type, status } = variables;
        return watchlistResourceContents(uri.toString(), type as string, status as string, await library.read());
      }
    );

    const trendingTemplate = new ResourceTemplate(
      'simkl://trending/{type}/{interval}',
      {
        list: async () => {
          const types = ['tv', 'movies', 'anime'];
          const intervals = ['daily', 'weekly', 'monthly'];

          return {
            resources: types.flatMap(type =>
              intervals.map(interval => ({
                uri: `simkl://trending/${type}/${interval}`,
                name: `trending ${type} (${interval})`,
                description: `${interval} trending ${type}`,
                mimeType: 'text/plain' as const,
              }))
            )
          };
        },
        complete: {
          type: async () => ['tv', 'movies', 'anime'],
          interval: async () => ['daily', 'weekly', 'monthly'],
        },
      }
    );

    server.registerResource(
      'trending',
      trendingTemplate,
      {
        mimeType: 'text/plain',
        description: 'trending content by type and interval',
      },
      async (uri, variables) => {
        const { type, interval } = variables;
        const response = await client.request<any[]>(simklTrendingPath(type as 'tv' | 'movies' | 'anime', interval as 'daily' | 'weekly' | 'monthly'), {
          method: 'GET',
          authorization: 'none',
        });

        const token = getToken();
        const preferences = token ? userPreferences(await library.getSettings(token)) : {};
        const progress = token && isRecord(preferences.spoilers) && preferences.spoilers.hide_ratings === true
          ? await library.readCachedProgress?.(token) : undefined;
        const items = response?.map(item => applySpoilerPreferences(item, preferences, false, findProgress(progress, item, String(type))));
        const baseUri = uri.toString();

        // return empty content if no items
        if (!items?.length) {
          return {
            contents: [{
              uri: baseUri,
              mimeType: 'text/plain',
              text: `no trending ${type} for ${interval}`,
            }],
          };
        }

        return {
          contents: items.map((item: any, index: number) => {
            const text = withRating(item as Parameters<typeof withRating>[0], index, type as 'tv' | 'movies' | 'anime');

            return {
              uri: `${baseUri}#${index}`,
              mimeType: 'text/plain',
              text,
            };
          }),
        };
      }
    );
  }
