import type { SimklClient } from '../api/client';
import { getMediaById } from '../api/id-lookup';
import type { RedirectGuard, SimklDetailType } from '../api/id-resolution';
import { isRecord } from './types';
import { LibraryQueryError } from './watchlist';
import { applyHistoryDatePreferences } from './preferences';

type Media = Record<string, unknown>;
const missingDate = () => new LibraryQueryError('Simkl is set to use release dates. The release or air date could not be verified. Supply watched_at before recording history.');

function timestamp(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d(?:T|$)/.test(value)) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}

function lookupArguments(item: Media): Media {
  return { ...(isRecord(item.ids) ? item.ids : {}), title: item.title, year: item.year };
}

export async function prepareHistoryDates(
  body: unknown, preferences: Media, client: SimklClient, guard?: RedirectGuard,
): Promise<unknown> {
  const defaults = preferences.default_watched_date;
  if (!isRecord(body) || !isRecord(defaults)) return body;

  const lookups = new Map<string, Promise<unknown>>();
  function catalog(path: string): Promise<unknown> {
    const existing = lookups.get(path);
    if (existing) return existing;
    const pending = client.request(path, { method: 'GET', authorization: 'none' });
    lookups.set(path, pending);
    return pending;
  }

  async function titleInfo(item: Media, media: SimklDetailType): Promise<Media> {
    const args = lookupArguments(item);
    const id = args.simkl ?? args.simkl_id;
    const detail = typeof id === 'number' && Number.isSafeInteger(id) && id > 0
      ? await catalog(`/${media}/${id}`)
      : await getMediaById(client, { ...args, type: media === 'movies' ? 'movie' : media }, guard);
    if (!isRecord(detail)) throw missingDate();
    return detail;
  }

  async function episodeCatalog(parent: Media, media: 'tv' | 'anime'): Promise<unknown[]> {
    const args = lookupArguments(parent);
    let id = args.simkl ?? args.simkl_id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) {
      const detail = await titleInfo(parent, media);
      id = isRecord(detail.ids) ? detail.ids.simkl ?? detail.ids.simkl_id : undefined;
    }
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) throw missingDate();
    const data = await catalog(`/${media}/episodes/${id}`);
    if (!Array.isArray(data)) throw missingDate();
    return data;
  }

  function withAirDate(item: unknown, data: unknown[], season: unknown, media: 'tv' | 'anime', parent?: Media): unknown {
    if (!isRecord(item) || typeof item.watched_at === 'string') return item;
    // Catalog episode IDs are Simkl-only. Never substitute a coordinate for an
    // external episode ID (the upstream write may resolve a different episode).
    if (isRecord(item.ids) && ['tmdb', 'tvdb', 'anidb'].some(key => item.ids && isRecord(item.ids) && item.ids[key] !== undefined)) {
      throw missingDate();
    }
    const number = item.number ?? item.episode;
    const wantedSeason = item.season ?? season ?? 1;
    const tmdb = item.use_tmdb_seasons === true || parent?.use_tmdb_seasons === true;
    const tvdb = item.use_tvdb_anime_seasons === true || parent?.use_tvdb_anime_seasons === true;
    if (tmdb && tvdb) throw missingDate();
    const matches = data.filter(row => {
      if (!isRecord(row)) return false;
      if (tmdb || tvdb) {
        const mapping = row[tmdb ? 'tmdb' : 'tvdb'];
        return isRecord(mapping) && mapping.season === wantedSeason && mapping.episode === number;
      }
      return row.episode === number && (row.season ?? (media === 'anime' ? 1 : undefined)) === wantedSeason;
    });
    const episode = matches.length === 1 ? matches[0] : undefined;
    const date = isRecord(episode) ? timestamp(episode.date) : undefined;
    if (!date) throw missingDate();
    return { ...item, watched_at: date };
  }

  const result = { ...body };
  for (const [bucket, media] of [['movies', 'movies'], ['shows', 'tv'], ['anime', 'anime']] as const) {
    const items = result[bucket];
    if (defaults[media] !== 'released' || !Array.isArray(items)) continue;
    result[bucket] = await Promise.all(items.map(async item => {
      if (!isRecord(item) || typeof item.watched_at === 'string' || isHistoryStatusOnly(item)) return item;
      if (media === 'movies') {
        const detail = await titleInfo(item, media);
        const date = timestamp(detail.released);
        if (!date) throw missingDate();
        return { ...item, watched_at: date };
      }
      const seasons = Array.isArray(item.seasons) && item.seasons.length ? item.seasons : undefined;
      if (seasons && seasons.every(season => isRecord(season) && Array.isArray(season.episodes) && season.episodes.length)) {
        if (seasons.every(season => season.episodes.every((episode: unknown) => isRecord(episode) && typeof episode.watched_at === 'string'))) return item;
        const episodes = await episodeCatalog(item, media);
        return { ...item, seasons: seasons.map(season => ({
          ...season, episodes: season.episodes.map((episode: unknown) => withAirDate(episode, episodes, season.number, media, item)),
        })) };
      }
      if (!seasons && Array.isArray(item.episodes) && item.episodes.length) {
        if (item.episodes.every(episode => isRecord(episode) && typeof episode.watched_at === 'string')) return item;
        const episodes = await episodeCatalog(item, media);
        return { ...item, episodes: item.episodes.map(episode => withAirDate(episode, episodes, 1, media, item)) };
      }
      throw new LibraryQueryError('Simkl is set to use release dates. Specify the episodes to record so their individual air dates can be used.');
    }));
  }

  if (Array.isArray(result.episodes)) {
    result.episodes = await Promise.all(result.episodes.map(async episode => {
      if (!isRecord(episode) || typeof episode.watched_at === 'string') return episode;
      const media = episode.type === 'anime' || isRecord(episode.anime) ? 'anime'
        : episode.type === 'tv' || episode.type === 'show' || isRecord(episode.show) ? 'tv' : undefined;
      if (!media && defaults.tv !== defaults.anime) {
        throw new LibraryQueryError('TV and anime use different watch dates. Supply watched_at or use the shows or anime input with its parent title.');
      }
      const mode = defaults[media ?? 'tv'];
      if (mode === 'released') {
        const parent = media === 'anime' ? episode.anime : episode.show;
        if (!media || !isRecord(parent)) throw missingDate();
        return withAirDate(episode, await episodeCatalog(parent, media), 1, media, parent);
      }
      return (applyHistoryDatePreferences({ episodes: [episode] }, { default_watched_date: { tv: mode } }) as { episodes: unknown[] }).episodes[0];
    }));
  }
  // The legacy episode bucket has already applied its own media preference.
  const { episodes, ...titles } = result;
  const datedTitles = applyHistoryDatePreferences(titles, preferences);
  return isRecord(datedTitles) && episodes !== undefined ? { ...datedTitles, episodes } : datedTitles;
}

function isHistoryStatusOnly(item: Media): boolean {
  return ['plantowatch', 'dropped', 'hold', 'notinteresting'].includes(String(item.status));
}
