import { normalizeSimklId } from '../library/identity';
import type { PaginationInfo } from '../api/client';
import { isRecord } from '../library/types';
import { watchlistActivity, type WatchlistRow } from '../library/watchlist';
import {
  ARTWORK_ORIGIN, MAX_EPISODES, MAX_MEDIA, detailTools, episodeTools, genreTools, searchTool,
  trendingTools, writeTools, type Episode, type Media, type MediaType,
} from './contract';

const listTypes = new Map<string, MediaType>();
for (const type of ['tv', 'movies', 'anime'] as const) {
  for (const names of [trendingTools, genreTools, detailTools]) listTypes.set(names[type], type);
}
listTypes.set('simkl_get_best_shows', 'tv');
listTypes.set('simkl_get_best_anime', 'anime');

const text = (value: unknown, max: number) => typeof value === 'string' && value.trim() ? value.slice(0, max) : undefined;
const integer = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
const count = (value: unknown) => typeof value === 'number' && value >= 0 ? integer(value) : undefined;
const rating = (value: unknown) => typeof value === 'number' && value >= 0 && value <= 10 ? value : undefined;

function posterUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 120 || !/^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/i.test(value)) return undefined;
  return `${ARTWORK_ORIGIN}/posters/${value}_m.webp`;
}

function mediaItem(raw: unknown, fallbackType?: unknown, fallbackId?: unknown): Media[] {
  if (!isRecord(raw)) return [];
  const type = fallbackType === 'all' ? raw.endpoint_type : fallbackType;
  const normalizedType = type === 'movie' ? 'movies' : type;
  if (normalizedType !== 'tv' && normalizedType !== 'movies' && normalizedType !== 'anime') return [];
  const inputId = typeof fallbackId === 'string' && /^\d+$/.test(fallbackId) ? Number(fallbackId) : undefined;
  const id = integer(Number(normalizeSimklId(isRecord(raw.ids) ? raw.ids.simkl_id ?? raw.ids.simkl : undefined))) || integer(inputId);
  const title = text(raw.display_title, 250) ?? text(raw.title, 250);
  if (!id || id < 1 || !title) return [];
  const simkl = isRecord(raw.ratings) && isRecord(raw.ratings.simkl) ? raw.ratings.simkl.rating : undefined;
  return [{
    id, title, type: normalizedType, year: integer(raw.year), poster: posterUrl(raw.poster),
    overview: text(raw.overview, 2000), rating: rating(simkl),
    ...(integer(raw.rank) && integer(raw.rank)! > 0 ? { rank: integer(raw.rank) } : {}),
  }];
}

function episodeItem(raw: unknown): Episode[] {
  if (!isRecord(raw)) return [];
  const number = count(raw.episode);
  if (!number) return [];
  const imdb = isRecord(raw.ratings) && isRecord(raw.ratings.imdb) ? raw.ratings.imdb.rating : undefined;
  const votes = isRecord(raw.ratings) && isRecord(raw.ratings.imdb) ? raw.ratings.imdb.votes : undefined;
  return [{
    season: count(raw.season) ?? (raw.type === 'special' ? 0 : 1), number,
    ...(text(raw.title, 250) ? { title: text(raw.title, 250) } : {}),
    ...(text(raw.description, 1000) ? { description: text(raw.description, 1000) } : {}),
    ...(text(raw.date, 40) ? { date: text(raw.date, 40) } : {}),
    ...(rating(imdb) === undefined ? {} : { rating: rating(imdb) }),
    ...(count(votes) === undefined ? {} : { votes: count(votes) }),
    ...(text(raw.finale_type_description, 80) ? { finale: text(raw.finale_type_description, 80) } : {}),
    ...(typeof raw.watched === 'boolean' ? { watched: raw.watched } : {}),
  }];
}

export function appData(tool: string, value: unknown, args: Record<string, unknown>, pagination?: PaginationInfo | null) {
  if (tool === 'simkl_my_stats' || tool === 'simkl_get_user_stats') return statsData(value);
  if (tool === 'simkl_get_airing_anime' || tool === 'simkl_get_airing_shows') return calendarData(value, tool.endsWith('_anime') ? 'anime' : 'tv', args.date);
  if (tool === 'simkl_get_user_custom_lists' || tool === 'simkl_get_custom_list') return customListsData(value, pagination);
  if (tool === 'simkl_get_rewatches') return rewatchData(value);
  if (tool === 'simkl_get_trending_by_genre') {
    const rows = Array.isArray(value) ? value : [];
    return { kind: 'media' as const, items: rows.slice(0, MAX_MEDIA).flatMap(row => mediaItem(row, args.type)) };
  }
  if (tool === 'simkl_search_by_id') {
    const rows = Array.isArray(value) ? value : [value];
    return { kind: 'media' as const, items: rows.slice(0, 1).flatMap(row => mediaItem(row, args.type)) };
  }
  if (tool === episodeTools.tv || tool === episodeTools.anime) {
    const rows = Array.isArray(value) ? value : [];
    return { kind: 'episodes', items: rows.slice(0, MAX_EPISODES).flatMap(episodeItem), truncated: rows.length > MAX_EPISODES };
  }
  if (Object.values<string>(writeTools).includes(tool)) return writeData(value);
  const type = tool === searchTool ? args.type : listTypes.get(tool);
  if (!type) return undefined;
  const rows = Array.isArray(value) ? value : [value];
  const next = pagination && pagination.page >= 1 && pagination.page < pagination.pageCount
    ? pagination.page + 1 : undefined;
  return { kind: 'media', items: rows.slice(0, MAX_MEDIA).flatMap(row => mediaItem(row, type, args.id)), next };
}

export function statsData(value: unknown) {
  const metrics: Array<{ label: string; value: string | number | boolean }> = [];
  const walk = (node: unknown, prefix = '', depth = 0) => {
    if (depth > 3 || metrics.length >= 100 || !isRecord(node)) return;
    for (const [key, raw] of Object.entries(node)) {
      if (metrics.length >= 100) break;
      const label = [...prefix.split(' / ').filter(Boolean), key.replace(/[_-]+/g, ' ')].join(' / ').slice(0, 120);
      if (typeof raw === 'number' && Number.isFinite(raw)) metrics.push({ label, value: raw });
      else if (typeof raw === 'boolean') metrics.push({ label, value: raw });
      else if (typeof raw === 'string' && raw.length < 120) metrics.push({ label, value: raw });
      else if (isRecord(raw)) walk(raw, label, depth + 1);
    }
  };
  walk(value);
  return { kind: 'stats' as const, metrics };
}

export function calendarData(value: unknown, type: 'tv' | 'anime', date?: unknown) {
  const rows = Array.isArray(value) ? value : [];
  return { kind: 'calendar' as const, date: text(date, 40), items: rows.slice(0, MAX_MEDIA).flatMap(raw => {
    if (!isRecord(raw) || !isRecord(raw.ids)) return [];
    const id = count(raw.ids.simkl_id ?? raw.ids.simkl);
    const title = text(raw.title, 250);
    const episode = isRecord(raw.episode) ? raw.episode : {};
    if (!id || !title || typeof raw.date !== 'string') return [];
    const year = integer(raw.year), season = count(episode.season), episodeNo = count(episode.episode);
    const episodeTitle = text(episode.title, 250);
    const rank = typeof raw.rank === 'number' && Number.isFinite(raw.rank) ? raw.rank : undefined;
    return [{ id, type, title, date: raw.date.slice(0, 40), ...(year === undefined ? {} : { year }),
      ...(season === undefined ? {} : { season }), ...(episodeNo === undefined ? {} : { episode: episodeNo }),
      ...(episodeTitle ? { episodeTitle } : {}), ...(rank === undefined ? {} : { rank }) }];
  }) };
}

function listMediaType(value: unknown) {
  if (value === 'movie' || value === 'movies') return 'movies';
  if (value === 'show' || value === 'shows' || value === 'tv') return 'tv';
  return value === 'anime' ? 'anime' : undefined;
}

export function customListsData(value: unknown, pagination?: PaginationInfo | null) {
  const detail = isRecord(value) && isRecord(value.list)
    ? { ...value.list, items: Array.isArray(value.items) ? value.items : value.list.items } : undefined;
  const rows = Array.isArray(value) ? value : isRecord(value) && Array.isArray(value.lists) ? value.lists
    : detail ? [detail] : isRecord(value) && (value.id !== undefined || value.list_id !== undefined) ? [value] : [];
  const rawPagination = isRecord(value) && isRecord(value.pagination) ? value.pagination : undefined;
  const page = pagination?.page ?? count(rawPagination?.page);
  const pageCount = pagination?.pageCount ?? count(rawPagination?.total_pages ?? rawPagination?.page_count);
  const items = rows.slice(0, MAX_MEDIA).flatMap(raw => {
    if (!isRecord(raw)) return [];
    const id = count(Number(raw.id ?? raw.list_id)); const name = text(raw.name ?? raw.title, 255);
    if (!id || !name) return [];
    const mediaRows = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.list) ? raw.list : [];
    const mediaType = listMediaType(raw.media_type);
    const mapped = mediaRows.slice(0, MAX_MEDIA).flatMap(entry => {
      if (!isRecord(entry)) return [];
      const nested = ['movie', 'show', 'anime'].find(key => isRecord(entry[key]));
      const title = nested ? entry[nested] : entry;
      if (!isRecord(title)) return [];
      const type = listMediaType(entry.type) ?? listMediaType(title.type) ??
        (nested === 'show' && mediaType === 'anime' ? mediaType : listMediaType(nested)) ?? mediaType;
      const fallback = title.simkl_id ?? entry.simkl_id ?? title.id;
      return mediaItem({ ...title, ids: title.ids ?? entry.ids }, type, String(fallback)).map(item => ({
        ...item, position: count(entry.user_position ?? entry.position),
      }));
    });
    const top = Array.isArray(raw.top_items) ? raw.top_items[0] : undefined;
    return [{ id, name, mediaType, listType: text(raw.type, 32),
      cover: isRecord(top) ? posterUrl(top.poster) : undefined,
      count: isRecord(raw.counts) ? count(raw.counts.items) : count(raw.items_count),
      unmapped: mediaRows.length - mapped.length, privacy: text(raw.privacy, 32),
      pinned: typeof raw.pinned === 'boolean' ? raw.pinned : undefined,
      permission: text(raw.permission ?? raw.effective_permission, 32),
      permissions: Array.isArray(raw.permissions) ? raw.permissions.flatMap(permission => typeof permission === 'string' ? [permission.slice(0, 32)] : []).slice(0, 40) : undefined,
      items: mapped }];
  });
  return { kind: 'lists' as const, items,
    next: page !== undefined && pageCount !== undefined && page >= 1 && page < pageCount ? page + 1 : undefined };
}

export function rewatchData(value: unknown) {
  const rows = Array.isArray(value) ? value : [];
  const items = rows.slice(0, MAX_MEDIA).flatMap(raw => {
    if (!isRecord(raw)) return [];
    const media = raw.movie ?? raw.show ?? raw.anime;
    if (!isRecord(media) || !isRecord(media.ids)) return [];
    const id = count(media.ids.simkl); const rewatchId = count(raw.rewatch_id); const title = text(media.title, 250);
    const type = raw.movie ? 'movies' : raw.anime ? 'anime' : 'tv';
    if (!id || !rewatchId || !title) return [];
    return [{ id, rewatchId, title, type, status: text(raw.rewatch_status, 32) ?? text(raw.status, 32),
      watched: count(raw.watched_episodes_count), total: count(raw.total_episodes_count), date: text(raw.last_watched_at ?? raw.watched_at, 40) }];
  });
  return { kind: 'rewatches' as const, items };
}

function writeData(value: unknown) {
  const hasEntries = (record: unknown) => isRecord(record) && Object.values(record).some(
    field => (Array.isArray(field) && field.length > 0) || (typeof field === 'number' && field > 0),
  );
  const rejected = isRecord(value) && hasEntries(value.not_found);
  const applied = isRecord(value) && isRecord(value.added)
    && hasEntries(Object.fromEntries(Object.entries(value.added).filter(([key]) => key !== 'statuses')));
  const removed = isRecord(value) && hasEntries(value.deleted);
  return { kind: 'write', outcome: rejected ? 'rejected' : applied || removed ? 'applied' : 'unconfirmed' };
}

export function formatWatchlistWrite(value: unknown, body: unknown) {
  const buckets = ['movies', 'shows', 'anime'];
  const rows = (group: unknown, bucket: string): unknown[] => {
    if (!isRecord(group)) return [];
    const items = group[bucket];
    return Array.isArray(items) ? items : [];
  };
  const requested = buckets.reduce((total, bucket) => total + rows(body, bucket).length, 0);
  const added = isRecord(value) ? value.added : undefined;
  const notFound = isRecord(value) ? value.not_found : undefined;
  const saved = buckets.flatMap(bucket => rows(added, bucket).map(item => {
    if (!isRecord(item)) return undefined;
    // Simkl can echo the movie's requested "watching" even though it stores "completed".
    return bucket === 'movies' && item.to === 'watching' ? 'completed' : text(item.to, 32);
  }));
  const rejected = buckets.reduce((total, bucket) => total + rows(notFound, bucket).length, 0);
  const unconfirmed = Math.max(0, requested - saved.length - rejected);
  const statuses = new Map<string, number>();
  for (const status of saved) {
    if (status) statuses.set(status, (statuses.get(status) ?? 0) + 1);
  }
  const destinations = [...statuses].map(([status, total]) => `${total} ${status}`);
  const messages = [];
  if (saved.length) {
    const changes = saved.length === 1 ? 'change' : 'changes';
    messages.push(`Saved ${saved.length} watchlist ${changes}${destinations.length ? ` (resulting statuses: ${destinations.join(', ')})` : ''}.`);
  }
  if (rejected) messages.push(`Simkl could not match ${rejected} ${rejected === 1 ? 'item' : 'items'}.`);
  if (unconfirmed || !messages.length) messages.push('Simkl did not confirm all requested changes. Check your library before retrying.');
  return messages.join(' ');
}

export function libraryData(rows: WatchlistRow[], next?: number) {
  const items = rows.slice(0, MAX_MEDIA).flatMap(({ item, mediaType }) =>
    mediaItem(item.show ?? item.anime ?? item.movie, mediaType === 'shows' ? 'tv' : mediaType)
      .map(row => ({
        ...row, status: text(item.status, 32), watched: count(item.watched_episodes_count),
        total: count(item.total_episodes_count), rating: rating(item.user_rating),
        ...watchlistActivity(item, mediaType),
      })),
  );
  return { kind: 'media', items, next };
}
