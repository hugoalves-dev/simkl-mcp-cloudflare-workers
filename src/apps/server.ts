import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import type { z } from 'zod';
import type { ToolConfig } from '@modelcontextprotocol/ext-apps/server';
import type { McpServer, ToolCallback } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  APP_VIEWS, ARTWORK_ORIGIN, appUri, detailTools, episodeResult, episodeTools,
  genreTools, libraryTool, mediaResult, searchTool, trendingTools, writeResult, writeTools,
  statsResult, calendarResult, listsResult, rewatchesResult, type AppView,
} from './contract';

const discovery = new Set<string>([searchTool, ...Object.values(trendingTools), ...Object.values(genreTools), 'simkl_get_trending_by_genre', 'simkl_get_best_shows', 'simkl_get_best_anime']);
const details = new Set<string>([...Object.values(detailTools), 'simkl_search_by_id']);
const episodes = new Set<string>(Object.values(episodeTools));
const writes = new Set<string>(Object.values(writeTools));
const viewTools: Record<AppView, Set<string>> = {
  discovery: new Set([searchTool, ...Object.values(trendingTools), ...Object.values(genreTools), 'simkl_get_trending_by_genre', 'simkl_get_best_shows', 'simkl_get_best_anime']),
  library: new Set([libraryTool]),
  episodes: new Set([...Object.values(episodeTools), ...Object.values(detailTools), ...Object.values(writeTools), 'simkl_remove_from_history']),
  statistics: new Set(['simkl_my_stats', 'simkl_get_user_stats']),
  calendar: new Set(['simkl_get_airing_anime', 'simkl_get_airing_shows']),
  collections: new Set(['simkl_get_user_custom_lists', 'simkl_get_custom_list', 'simkl_create_custom_list', 'simkl_update_custom_list', 'simkl_delete_custom_list', 'simkl_add_custom_list_items', 'simkl_remove_custom_list_items']),
  rewatches: new Set(['simkl_get_rewatches', 'simkl_start_rewatch', 'simkl_update_rewatch', 'simkl_delete_rewatch']),
};

export function appOutputSchema(name: string) {
  if (episodes.has(name)) return episodeResult;
  if (writes.has(name)) return writeResult;
  if (name === 'simkl_my_stats' || name === 'simkl_get_user_stats') return statsResult;
  if (name === 'simkl_get_airing_anime' || name === 'simkl_get_airing_shows') return calendarResult;
  if (name === 'simkl_get_user_custom_lists' || name === 'simkl_get_custom_list') return listsResult;
  if (name === 'simkl_get_rewatches') return rewatchesResult;
  if (discovery.has(name) || details.has(name) || name === libraryTool) return mediaResult;
  return undefined;
}

type AppInputSchema = z.ZodRawShape | z.ZodObject;
type AppOutputSchema = NonNullable<ReturnType<typeof appOutputSchema>>;

// The SDK requires structuredContent for a declared output schema, including on legacy clients.
// Standard hosts negotiate the UI extension and use the descriptor only when they support it.
export function registerSimklTool(
  server: McpServer,
  name: string,
  config: Omit<ToolConfig, 'inputSchema' | 'outputSchema'> & { inputSchema: AppInputSchema },
  handler: ToolCallback<z.ZodRawShape>,
) {
  const view = APP_VIEWS.find(candidate => viewTools[candidate].has(name));
  const outputSchema = appOutputSchema(name);
  if (!view) return server.registerTool<AppOutputSchema, AppInputSchema>(name, { ...config, outputSchema }, handler);
  return registerAppTool<AppOutputSchema, AppInputSchema>(server, name, {
    ...config, outputSchema, _meta: { ...config._meta, ui: { resourceUri: appUri(view) } },
  }, handler);
}

export function registerSimklApps(server: McpServer, loadApp?: (view: AppView) => Promise<string>) {
  for (const view of APP_VIEWS) {
    const labels: Record<AppView, string> = { discovery: 'Simkl Discovery', library: 'Simkl Library', episodes: 'Simkl Episodes', statistics: 'Simkl Statistics', calendar: 'Simkl Calendar', collections: 'Simkl Collections', rewatches: 'Simkl Rewatches' };
    const name = labels[view];
    const meta = { ui: { csp: { resourceDomains: [ARTWORK_ORIGIN], connectDomains: [] } } };
    registerAppResource(server, name, appUri(view), { _meta: meta }, async uri => {
      if (!loadApp) throw new Error('Simkl App bundle is unavailable');
      return { contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: await loadApp(view), _meta: meta }] };
    });
  }
}
