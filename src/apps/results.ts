import { normalizeSimklId } from '../library/identity';
import type { PaginationInfo } from '../api/client';
import { isRecord } from '../library/types';
import type { WatchlistRow } from '../library/watchlist';
import {
  ARTWORK_ORIGIN, MAX_EPISODES, MAX_MEDIA, detailTools, episodeTools, genreTools, searchTool,
  trendingTools, writeTools, type Episode, type Media, type MediaType,
} from './contract';

const listTypes = new Map<string, MediaType>();
for (const type of ['tv', 'movies', 'anime'] as const) {
  for (const names of [trendingTools, genreTools, detailTools]) listTypes.set(names[type], type);
}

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
  }];
}

function episodeItem(raw: unknown): Episode[] {
  if (!isRecord(raw)) return [];
  const number = count(raw.episode);
  if (!number) return [];
  const imdb = isRecord(raw.ratings) && isRecord(raw.ratings.imdb) ? raw.ratings.imdb.rating : undefined;
  return [{
    season: count(raw.season) ?? (raw.type === 'special' ? 0 : 1), number, title: text(raw.title, 250),
    description: text(raw.description, 1000), date: text(raw.date, 40), rating: rating(imdb),
  }];
}

export function appData(tool: string, value: unknown, args: Record<string, unknown>, pagination?: PaginationInfo | null) {
  if (tool === episodeTools.tv || tool === episodeTools.anime) {
    const rows = Array.isArray(value) ? value : [];
    return { kind: 'episodes', items: rows.slice(0, MAX_EPISODES).flatMap(episodeItem), truncated: rows.length > MAX_EPISODES };
  }
  if (tool === writeTools.add || tool === writeTools.watched || tool === writeTools.rate) return writeData(value);
  const type = tool === searchTool ? args.type : listTypes.get(tool);
  if (!type) return undefined;
  const rows = Array.isArray(value) ? value : [value];
  const next = pagination && pagination.page >= 1 && pagination.page < pagination.pageCount
    ? pagination.page + 1 : undefined;
  return { kind: 'media', items: rows.slice(0, MAX_MEDIA).flatMap(row => mediaItem(row, type, args.id)), next };
}

function writeData(value: unknown) {
  const hasEntries = (record: unknown) => isRecord(record) && Object.values(record).some(
    field => (Array.isArray(field) && field.length > 0) || (typeof field === 'number' && field > 0),
  );
  const rejected = isRecord(value) && hasEntries(value.not_found);
  const applied = isRecord(value) && isRecord(value.added)
    && hasEntries(Object.fromEntries(Object.entries(value.added).filter(([key]) => key !== 'statuses')));
  return { kind: 'write', outcome: rejected ? 'rejected' : applied ? 'applied' : 'unconfirmed' };
}

export function libraryData(rows: WatchlistRow[], next?: number) {
  const items = rows.slice(0, MAX_MEDIA).flatMap(({ item, mediaType }) =>
    mediaItem(item.show ?? item.anime ?? item.movie, mediaType === 'shows' ? 'tv' : mediaType)
      .map(row => ({
        ...row, status: text(item.status, 32), watched: count(item.watched_episodes_count),
        total: count(item.total_episodes_count), rating: rating(item.user_rating),
      })),
  );
  return { kind: 'media', items, next };
}
