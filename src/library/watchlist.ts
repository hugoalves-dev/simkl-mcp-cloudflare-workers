import { z } from 'zod';
import { normalizeSimklId } from './identity';
import { LIBRARY_STATUSES, MEDIA_TYPES, type LibraryItem, type LibraryItems, type MediaType } from './types';
import { simklItemUrl } from '../format/media';

const sortFields = ['last_watched_at', 'added_to_watchlist_at', 'user_rated_at'] as const;
const isoDateTime = z.iso.datetime({ offset: true });
// Simkl's read convention treats pre-2000 watch dates as "Very long time ago".
const firstKnownWatch = Date.parse('2000-01-01T00:00:00Z');
const mediaPath: Record<MediaType, 'tv' | 'movies' | 'anime'> = { shows: 'tv', movies: 'movies', anime: 'anime' };
const DEFAULT_WATCHLIST_LIMIT = 50;

export class LibraryQueryError extends Error {}

type WatchlistSortField = typeof sortFields[number];

function timestamp(value: unknown): number {
  const date = isoDateTime.safeParse(value);
  return date.success ? Date.parse(date.data) : NaN;
}

function watchTime(item: LibraryItem): number {
  const time = timestamp(item.last_watched_at);
  return time >= firstKnownWatch ? time : NaN;
}

function sortTime(item: LibraryItem, field: WatchlistSortField): number {
  return field === 'last_watched_at' ? watchTime(item) : timestamp(item[field]);
}

function lastEpisode(item: LibraryItem): string | null {
  return typeof item.last_watched === 'string' && /^S\d+E\d+$/i.test(item.last_watched) ? item.last_watched : null;
}

export function watchlistActivity(item: LibraryItem, type: MediaType) {
  return {
    last_watched_at: Number.isFinite(watchTime(item)) ? item.last_watched_at as string : null,
    last_watched_at_unknown: timestamp(item.last_watched_at) < firstKnownWatch || undefined,
    added_to_watchlist_at: Number.isFinite(timestamp(item.added_to_watchlist_at)) ? item.added_to_watchlist_at as string : null,
    user_rated_at: Number.isFinite(timestamp(item.user_rated_at)) ? item.user_rated_at as string : null,
    ...(type !== 'movies' ? { last_watched: lastEpisode(item) } : {}),
  };
}

function compareWatchlistIdentity(a: WatchlistRow, b: WatchlistRow): number {
  const typeOrder = MEDIA_TYPES.indexOf(a.mediaType) - MEDIA_TYPES.indexOf(b.mediaType);
  if (typeOrder) return typeOrder;
  const left = normalizeSimklId((a.item.show || a.item.movie || a.item.anime)?.ids?.simkl) ?? '';
  const right = normalizeSimklId((b.item.show || b.item.movie || b.item.anime)?.ids?.simkl) ?? '';
  return left.length - right.length || (left < right ? -1 : Number(left > right));
}

export function formatWatchlistItem(item: LibraryItem, type: MediaType, includeMemo: boolean, dateFormatter?: Intl.DateTimeFormat): string {
  const media = (item.show || item.movie || item.anime || {}) as NonNullable<LibraryItem['show']>;
  const ids = media.ids || {};
  const simklId = ids.simkl;
  if (simklId === undefined || simklId === null) throw new LibraryQueryError('Cached watchlist item is missing its Simkl ID');

  const title = typeof media.title === 'string' && media.title ? media.title : 'unknown';
  const year = typeof media.year === 'number' ? String(media.year) : 'N/A';
  const url = simklItemUrl(mediaPath[type], simklId, typeof ids.slug === 'string' ? ids.slug : undefined);
  if (!url) throw new LibraryQueryError('Cached watchlist item is missing its Simkl ID');
  const watched = item.watched_episodes_count;
  const total = item.total_episodes_count;
  const progress = typeof watched === 'number' && Number.isFinite(watched)
    && typeof total === 'number' && Number.isFinite(total)
    ? `${watched}/${total}`
    : 'unavailable';
  const rating = typeof item.user_rating === 'number' && Number.isFinite(item.user_rating)
    ? `${item.user_rating}/10`
    : 'unrated';
  const next = typeof item.next_to_watch === 'string' && item.next_to_watch
    ? ` | next episode: ${item.next_to_watch}`
    : '';

  const activity = watchlistActivity(item, type);
  const formatDate = (value: string) => dateFormatter?.format(new Date(value)) ?? value;
  const watchedAt = activity.last_watched_at ? ` | last watched: ${formatDate(activity.last_watched_at)}`
    : activity.last_watched_at_unknown ? ' | last watched: Very long time ago' : '';
  const lastWatched = activity.last_watched ? ` | last watched episode: ${activity.last_watched}` : '';
  const addedAt = activity.added_to_watchlist_at ? ` | added to watchlist: ${formatDate(activity.added_to_watchlist_at)}` : '';
  const ratedAt = activity.user_rated_at ? ` | rated at: ${formatDate(activity.user_rated_at)}` : '';
  const memo = includeMemo
    ? item.memo === undefined ? ' | memo: unavailable' : ` | memo: ${JSON.stringify(item.memo)}`
    : '';
  return `${title} (${year}) | status: ${item.status || 'unknown'} | progress: ${progress}${next} | rating: ${rating}${watchedAt}${lastWatched}${addedAt}${ratedAt}${memo} | Simkl: <${url}>`;
}

export interface WatchlistRow { item: LibraryItem; mediaType: MediaType }

export function watchlistPage(items: LibraryItems, args: Record<string, unknown>) {
  const {
    type, status, title, memos, limit = DEFAULT_WATCHLIST_LIMIT, offset = 0,
    sort_by, sort_order = 'desc', watched_since, watched_only,
  } = args;
  if (sort_by !== undefined && !sortFields.includes(sort_by as WatchlistSortField)) throw new LibraryQueryError('Invalid watchlist sort field');
  if (sort_order !== 'asc' && sort_order !== 'desc') throw new LibraryQueryError('Invalid watchlist sort order');
  if (watched_only !== undefined && typeof watched_only !== 'boolean') throw new LibraryQueryError('Invalid watched_only option');
  const cutoff = watched_since === undefined ? undefined : timestamp(watched_since);
  if (cutoff !== undefined && !Number.isFinite(cutoff)) throw new LibraryQueryError('watched_since must be an ISO 8601 date-time with a timezone');
  if (type !== undefined && !MEDIA_TYPES.includes(type as MediaType)) throw new LibraryQueryError('Invalid watchlist type');
  if (status !== undefined && !LIBRARY_STATUSES.some(value => value === status)) throw new LibraryQueryError('Invalid watchlist status');
  if (title !== undefined && typeof title !== 'string') throw new LibraryQueryError('Invalid watchlist title');
  if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 100) throw new LibraryQueryError('Watchlist limit must be an integer from 1 to 100');
  if (!Number.isSafeInteger(offset) || (offset as number) < 0) throw new LibraryQueryError('Watchlist offset must be a non-negative integer');

  if (memos !== undefined && memos !== 'yes') throw new LibraryQueryError('Invalid memos option');
  for (const key of ['date_from', 'extended', 'allow_rewatch', 'next_watch_info', 'episode_watched_at']) {
    if (args[key] !== undefined) throw new LibraryQueryError(`Unsupported cached watchlist option: ${key}`);
  }

  const normalizedTitle = typeof title === 'string' ? title.trim().toLowerCase() : '';
  const selected = (type ? [type as MediaType] : MEDIA_TYPES).flatMap(mediaType =>
    items[mediaType]
      .filter(item => !status || item.status === status)
      .filter(item => {
        if (!normalizedTitle) return true;
        const media = item.show || item.movie || item.anime;
        return typeof media?.title === 'string' && media.title.toLowerCase().includes(normalizedTitle);
      })
      .filter(item => cutoff === undefined || watchTime(item) >= cutoff)
      .filter(item => !watched_only || Number.isFinite(timestamp(item.last_watched_at))
        || item.status === 'completed'
        || (mediaType !== 'movies' && (lastEpisode(item) !== null
          || (typeof item.watched_episodes_count === 'number' && item.watched_episodes_count > 0))))
      .map(item => ({ item, mediaType }))
  );

  const ordered = sort_by === undefined ? selected : selected
    .map(row => {
      const time = sortTime(row.item, sort_by as WatchlistSortField);
      // Infinity puts unknown dates last in either direction.
      return { row, key: Number.isFinite(time) ? time * (sort_order === 'asc' ? 1 : -1) : Infinity };
    })
    .sort((a, b) => a.key - b.key || compareWatchlistIdentity(a.row, b.row))
    .map(({ row }) => row);

  const end = (offset as number) + (limit as number);
  return { rows: ordered.slice(offset as number, end), next: end < ordered.length ? end : undefined };
}

export function selectWatchlist(items: LibraryItems, args: Record<string, unknown>): string[] {
  return watchlistPage(items, args).rows.map(({ item, mediaType }) => formatWatchlistItem(item, mediaType, args.memos === 'yes'));
}

export function watchlistResourceContents(uri: string, type: string, status: string, items: LibraryItems) {
  const lines = selectWatchlist(items, { type, status });
  if (!lines.length) return { contents: [{ uri, mimeType: 'text/plain', text: `no ${type} with status ${status}` }] };
  return { contents: lines.map((text, index) => ({ uri: `${uri}#${index}`, mimeType: 'text/plain', text })) };
}
