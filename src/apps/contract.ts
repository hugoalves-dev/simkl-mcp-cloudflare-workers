import { z } from 'zod';

export const APP_VIEWS = ['discovery', 'library'] as const;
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
});

export const mediaResult = z.object({
  kind: z.literal('media'),
  items: z.array(media).max(MAX_MEDIA),
  next: z.number().int().nonnegative().optional(),
});
export const episodeResult = z.object({
  kind: z.literal('episodes'),
  items: z.array(episode).max(MAX_EPISODES),
  truncated: z.boolean(),
});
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
export const searchTool = 'simkl_search_by_text';
export const libraryTool = 'simkl_get_watchlist';
export const writeTools = {
  add: 'simkl_add_to_watchlist', watched: 'simkl_mark_watched', rate: 'simkl_add_rating',
} as const;
