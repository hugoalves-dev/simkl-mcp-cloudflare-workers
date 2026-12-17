import { z } from 'zod';

export const APP_VIEWS = ['discovery', 'library', 'episodes', 'statistics', 'calendar', 'collections', 'rewatches'] as const;
export type AppView = typeof APP_VIEWS[number];

export function appUri(view: AppView) {
  return `ui://simkl/${view}/v1.html`;
}

export function appAsset(view: AppView) {
  return `/mcp-apps/${view}/v1.txt`;
}

export const ARTWORK_ORIGIN = 'https://simkl.in';
export const SEARCH_PAGE_SIZE = 10;
export const LIBRARY_PAGE_SIZE = 24;
export const MAX_MEDIA = 100;
export const MAX_EPISODES = 1000;

const rating = z.number().min(0).max(10).optional();
export const mediaType = z.enum(['tv', 'movies', 'anime']);
export type MediaType = z.infer<typeof mediaType>;

const media = z.object({
  id: z.number().int().positive(),
  type: mediaType,
  title: z.string().max(250),
  year: z.number().int().optional(),
  poster: z.url({ protocol: /^https$/, hostname: /^simkl\.in$/ }).optional(),
  overview: z.string().max(2000).optional(),
  status: z.string().max(32).optional(),
  rank: z.number().int().positive().optional(),
  watched: z.number().int().nonnegative().optional(),
  total: z.number().int().nonnegative().optional(),
  rating,
});

const episode = z.object({
  season: z.number().int().nonnegative(),
  number: z.number().int().positive(),
  title: z.string().max(250).optional(),
  description: z.string().max(1000).optional(),
  date: z.string().max(40).optional(),
  rating,
  votes: z.number().int().nonnegative().optional(),
  finale: z.string().max(80).optional(),
  watched: z.boolean().optional(),
});

const airing = z.object({
  id: z.number().int().positive(), type: z.enum(['tv', 'anime']), title: z.string().max(250),
  year: z.number().int().optional(), date: z.string().max(40), season: z.number().int().nonnegative().optional(),
  episode: z.number().int().nonnegative().optional(), episodeTitle: z.string().max(250).optional(), rank: z.number().optional(),
});
const metric = z.object({ label: z.string().max(120), value: z.union([z.string().max(120), z.number(), z.boolean()]) });
const customList = z.object({ id: z.number().int().positive(), name: z.string().max(255), mediaType: z.string().max(32).optional(),
  privacy: z.string().max(32).optional(), pinned: z.boolean().optional(), permission: z.string().max(32).optional(), permissions: z.array(z.string().max(32)).max(40).optional(),
  listType: z.string().max(32).optional(), count: z.number().int().nonnegative().optional(),
  cover: media.shape.poster, unmapped: z.number().int().nonnegative().optional(),
  items: z.array(media.extend({ position: z.number().int().nonnegative().optional() })).max(MAX_MEDIA).optional() });
const rewatch = z.object({ id: z.number().int().positive(), rewatchId: z.number().int().positive(), type: mediaType,
  title: z.string().max(250), status: z.string().max(32).optional(), watched: z.number().int().nonnegative().optional(),
  total: z.number().int().nonnegative().optional(), date: z.string().max(40).optional() });

export const mediaResult = z.object({
  kind: z.literal('media'),
  items: z.array(media).max(MAX_MEDIA),
  next: z.number().int().nonnegative().optional(),
});
const activityDate = z.iso.datetime({ offset: true }).nullable().optional();
const libraryMedia = media.extend({
  last_watched_at: activityDate,
  last_watched_at_unknown: z.literal(true).optional(),
  added_to_watchlist_at: activityDate,
  user_rated_at: activityDate,
  last_watched: z.string().regex(/^S\d+E\d+$/i).nullable().optional(),
});
export const libraryResult = mediaResult.extend({ items: z.array(libraryMedia).max(MAX_MEDIA) });
export const episodeResult = z.object({
  kind: z.literal('episodes'),
  items: z.array(episode).max(MAX_EPISODES),
  truncated: z.boolean(),
});
export const statsResult = z.object({ kind: z.literal('stats'), metrics: z.array(metric).max(100) });
export const calendarResult = z.object({ kind: z.literal('calendar'), items: z.array(airing).max(MAX_MEDIA), date: z.string().max(40).optional() });
export const listsResult = z.object({ kind: z.literal('lists'), items: z.array(customList).max(MAX_MEDIA), next: z.number().int().nonnegative().optional() });
export const rewatchesResult = z.object({ kind: z.literal('rewatches'), items: z.array(rewatch).max(MAX_MEDIA) });
export const writeResult = z.object({
  kind: z.literal('write'),
  outcome: z.enum(['applied', 'rejected', 'unconfirmed']),
});

export type Media = z.infer<typeof media>;
export type Episode = z.infer<typeof episode>;

export const detailTools = {
  tv: 'simkl_get_show_by_id', movies: 'simkl_get_movie_by_id', anime: 'simkl_get_anime_by_id',
} as const;
export const episodeTools = { tv: 'simkl_get_show_episodes', anime: 'simkl_get_anime_episodes' } as const;
export const trendingTools = {
  tv: 'simkl_get_trending_shows', movies: 'simkl_get_trending_movies', anime: 'simkl_get_trending_anime',
} as const;
export const genreTools = {
  tv: 'simkl_get_shows_by_genre', movies: 'simkl_get_movies_by_genre', anime: 'simkl_get_anime_by_genre',
} as const;
export const bestTools = { tv: 'simkl_get_best_shows', anime: 'simkl_get_best_anime' } as const;
export const searchTool = 'simkl_search_by_text';
export const libraryTool = 'simkl_get_watchlist';
export const writeTools = {
  add: 'simkl_add_to_watchlist', watched: 'simkl_mark_watched', rate: 'simkl_add_rating', removeHistory: 'simkl_remove_from_history',
} as const;
