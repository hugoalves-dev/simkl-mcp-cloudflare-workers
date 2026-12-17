import { expect, test } from 'bun:test';
import { z } from 'zod';
import { selectWatchlist, watchlistPage, watchlistResourceContents } from '../src/library/watchlist';
import { registerTools } from '../generated/tools';
const items = { shows: [{ status: 'watching', show: { title: 'Title', year: 2020, ids: { simkl: 1 } }, added_to_watchlist_at: '2026-10-01T00:00:00Z' }], movies: [], anime: [] };
test('selects type and status without changing items', () => {
  expect(selectWatchlist(items, { type: 'shows', status: 'watching' })).toEqual([
    'Title (2020) | status: watching | progress: unavailable | rating: unrated | added to watchlist: 2026-10-01T00:00:00Z | Simkl: <https://simkl.com/tv/1>'
  ]);
  expect(selectWatchlist(items, { type: 'shows', status: 'completed' })).toEqual([]);
  expect(selectWatchlist(items, {})).toHaveLength(1);
});
test('filters watchlist by title and paginates after filtering', () => {
  const library = { ...items, shows: [
    { status: 'watching', show: { title: 'Blue Planet', year: 2001, ids: { simkl: 1 } }, watched_episodes_count: 2, total_episodes_count: 8, next_to_watch: 'S01E03', user_rating: 9 },
    { status: 'completed', show: { title: 'Planet Earth', year: 2006, ids: { simkl: 2 } } },
    { status: 'watching', show: { title: 'Planet Ocean', year: 2010, ids: { simkl: 3 } } },
  ] };
  expect(selectWatchlist(library, { title: 'planet', status: 'watching', offset: 1, limit: 1 })).toEqual([
    'Planet Ocean (2010) | status: watching | progress: unavailable | rating: unrated | Simkl: <https://simkl.com/tv/3>'
  ]);
});
test('formats compact item details and handles absent optional fields', () => {
  const library = { shows: [
    { status: 'watching', show: { title: 'Blue Planet', year: 2001, ids: { simkl: 1, slug: 'blue-planet' } }, watched_episodes_count: 2, total_episodes_count: 8, next_to_watch: 'S01E03', user_rating: 9 },
    { show: { ids: { simkl: 2 } } },
  ], movies: [], anime: [] };
  expect(selectWatchlist(library, { type: 'shows' })).toEqual([
    'Blue Planet (2001) | status: watching | progress: 2/8 | next episode: S01E03 | rating: 9/10 | Simkl: <https://simkl.com/tv/1/blue-planet>',
    'unknown (N/A) | status: unknown | progress: unavailable | rating: unrated | Simkl: <https://simkl.com/tv/2>',
  ]);
});
test('builds Simkl links for movies and anime', () => {
  const library = {
    shows: [],
    movies: [{ movie: { title: 'Film', ids: { simkl: 2 } } }],
    anime: [{ anime: { title: 'Series', ids: { simkl: 3 } } }],
  };
  expect(selectWatchlist(library, {})).toEqual([
    'Film (N/A) | status: unknown | progress: unavailable | rating: unrated | Simkl: <https://simkl.com/movies/2>',
    'Series (N/A) | status: unknown | progress: unavailable | rating: unrated | Simkl: <https://simkl.com/anime/3>',
  ]);
});
test('sorts all statuses and media before pagination with stable ties and unknown dates last', () => {
  const tied = '2026-10-05T00:00:00Z';
  const library = {
    shows: [
      { show: { title: 'Later ID', ids: { simkl: '10' } }, status: 'hold', last_watched_at: tied },
      { show: { title: 'Earlier ID', ids: { simkl: 2 } }, status: 'watching', last_watched_at: '2026-10-05T02:00:00+02:00' },
      { show: { title: 'Invalid', ids: { simkl: 20 } }, last_watched_at: '2026-02-30T00:00:00Z' },
    ],
    movies: [
      { movie: { title: 'Newest', ids: { simkl: 7 } }, status: 'dropped', last_watched_at: '2026-10-07T00:00:00Z' },
      { movie: { title: 'Unknown', ids: { simkl: 8 } }, status: 'completed', last_watched_at: '1970-01-01T00:00:01Z' },
    ],
    anime: [
      { anime: { title: 'Oldest', ids: { simkl: 5 } }, status: 'completed', last_watched_at: '2026-10-04T00:00:00Z' },
      { anime: { title: 'Same time', ids: { simkl: 1 } }, status: 'completed', last_watched_at: tied },
    ],
  };
  const ids = ({ rows }: ReturnType<typeof watchlistPage>) =>
    rows.map(({ item }) => (item.show ?? item.movie ?? item.anime)?.ids.simkl);
  const desc = { sort_by: 'last_watched_at' };
  const page = watchlistPage(library, { ...desc, limit: 2 });
  expect(ids(page)).toEqual([7, 2]);
  expect(page.next).toBe(2);
  expect(ids(watchlistPage(library, { ...desc, offset: page.next }))).toEqual(['10', 1, 5, 20, 8]);
  expect(ids(watchlistPage(library, { ...desc, sort_order: 'asc' }))).toEqual([5, 2, '10', 1, 7, 20, 8]);
  expect(ids(watchlistPage(library, { limit: 2, sort_order: 'asc' }))).toEqual(['10', 2]);
  expect(ids(watchlistPage(library, { ...desc, watched_since: tied, watched_only: true }))).toEqual([7, 2, '10', 1]);
  expect(ids(watchlistPage(library, { ...desc, status: 'completed' }))).toEqual([1, 5, 8]);
});

test('sorts by added and rated timestamps without using them as evidence of watching', () => {
  const older = '2026-10-01T00:00:00Z';
  const newer = '2026-10-02T00:00:00Z';
  const library = {
    shows: [{ show: { ids: { simkl: 1 } }, watched_episodes_count: 1, added_to_watchlist_at: older, user_rated_at: newer }],
    movies: [
      { movie: { ids: { simkl: 2 } }, status: 'plantowatch', last_watched_at: null, added_to_watchlist_at: newer, user_rated_at: older },
      { movie: { ids: { simkl: 3 } }, status: 'dropped', last_watched_at: '1970-01-02T00:00:00Z' },
    ],
    anime: [{ anime: { ids: { simkl: 4 } }, last_watched: 'S01E03' }],
  };
  const types = (args: Record<string, unknown>) => watchlistPage(library, args).rows.map(row => row.mediaType);
  expect(types({ sort_by: 'added_to_watchlist_at', limit: 2 })).toEqual(['movies', 'shows']);
  expect(types({ sort_by: 'user_rated_at', limit: 2 })).toEqual(['shows', 'movies']);
  expect(types({ watched_only: true })).toEqual(['shows', 'movies', 'anime']);
  expect(types({ watched_since: '1969-01-01T00:00:00Z' })).toEqual([]);
});

test('rejects invalid pagination values', () => {
  expect(() => selectWatchlist(items, { limit: 0 })).toThrow();
  expect(() => selectWatchlist(items, { offset: -1 })).toThrow();
});
for (const args of [{ extended: 'ids_only' }, { extended: 'full_anime_seasons' }, { date_from: '2020-01-01' }, { memos: 'no' }, { episode_watched_at: 'yes' }, { type: 'bad' }, { status: 'bad' }]) test('rejects unsupported watchlist query '+JSON.stringify(args), () => {
  expect(() => selectWatchlist(items, args)).toThrow();
});
test('resource output uses the same compact item format and empty message', () => {
  const detailed = { shows: [{ status: 'watching', show: { title: 'Title', year: 2020, ids: { simkl: 1 } }, watched_episodes_count: 1, total_episodes_count: 10 }], movies: [], anime: [] };
  expect(watchlistResourceContents('simkl://watchlist/shows/watching', 'shows', 'watching', detailed).contents[0].text).toBe('Title (2020) | status: watching | progress: 1/10 | rating: unrated | Simkl: <https://simkl.com/tv/1>');
  expect(watchlistResourceContents('simkl://watchlist/shows/completed', 'shows', 'completed', items).contents[0].text).toBe('no shows with status completed');
});
function tools(client: any, hooks?: any) {
  const callbacks = new Map<string, (args: any) => Promise<any>>();
  registerTools({ registerTool(name: string, _: unknown, callback: any) { callbacks.set(name, callback); } } as any, client, () => 'token', hooks);
  return callbacks;
}
test('watchlist hook returns compact cached text without raw API call', async () => {
  const callbacks = tools({ request() { throw new Error('raw watchlist called'); } }, { getWatchlist: async (args: any) => selectWatchlist(items, args).join('\n') });
  const result = await callbacks.get('simkl_get_watchlist')!({ type: 'shows', status: 'watching' });
  expect(result.content[0].text).toBe('Title (2020) | status: watching | progress: unavailable | rating: unrated | added to watchlist: 2026-10-01T00:00:00Z | Simkl: <https://simkl.com/tv/1>');
});
for (const name of ['simkl_start_watching', 'simkl_pause_watching', 'simkl_add_to_watchlist', 'simkl_mark_watched', 'simkl_remove_from_history', 'simkl_add_rating', 'simkl_remove_rating']) test(name+' awaits successful invalidation', async () => {
  const order: string[] = []; const callbacks = tools({ async request() { order.push('write'); return {}; } }, { async afterLibraryWrite() { order.push('invalidate'); } });
  const args = name === 'simkl_add_to_watchlist' ? { body: { anime: [{ ids: { simkl: 42 }, to: 'plantowatch' }] } } : {};
  await callbacks.get(name)!(args); expect(order).toEqual(['write', 'invalidate']);
});
test('failed writes do not invalidate', async () => {
  let invalidations = 0; const callbacks = tools({ async request() { throw new Error('upstream failed'); } }, { async afterLibraryWrite() { invalidations++; } });
  expect((await callbacks.get('simkl_add_rating')!({})).isError).toBe(true); expect(invalidations).toBe(0);
});
test('invalidation failure reports possible upstream success', async () => {
  const callbacks = tools({ async request() { return {}; } }, { async afterLibraryWrite() { throw new Error('failed'); } });
  expect((await callbacks.get('simkl_add_rating')!({})).content[0].text).toContain('Upstream write succeeded, but library cache invalidation failed');
});
test('catalog reads never invalidate and callers without hooks are compatible', async () => {
  let invalidations = 0; const client = { async requestWithMetadata() { return { data: { shows: [] }, headers: {} }; } };
  const callbacks = tools(client, { async afterLibraryWrite() { invalidations++; } });
  await callbacks.get('simkl_get_show_by_id')!({ id: '1' }); expect(invalidations).toBe(0);
  const without = tools(client);
  expect((await without.get('simkl_get_watchlist')!({})).isError).toBe(true);
});

test('generated API tools surface the remaining allowance as MCP metadata', async () => {
  const callbacks = tools({
    async requestWithMetadata() { return { data: [], headers: { rateLimitRemaining: '27' } }; },
  });
  const result = await callbacks.get('simkl_get_show_by_id')!({ id: '42' });
  expect(result._meta).toEqual({ simklRateLimitRemaining: '27' });
});

for (const name of ['simkl_mark_watched', 'simkl_remove_from_history']) test(name+' accepts plural history arrays and sends them in one request', async () => {
  let call: any;
  const callbacks = tools({ async request(path: string, options: any) { call = { path, options }; return {}; } });
  const args = {
    movies: [{ ids: { simkl: 1 } }],
    shows: [{ ids: { simkl: 2 }, seasons: [{ number: 1 }] }],
    anime: [{ ids: { mal: 3 } }],
    episodes: [{ ids: { simkl: 4 }, season: 1, number: 2 }],
  };
  const tool = callbacks.get(name)!;
  await tool(args);
  expect(call.path).toBe(name === 'simkl_mark_watched' ? '/sync/history' : '/sync/history/remove');
  expect(call.options.body).toEqual(args);
});

test('legacy episode shorthand maps to episodes and explicit episodes take precedence', async () => {
  const calls: any[] = [];
  const callbacks = tools({ async request(path: string, options: any) { calls.push({ path, options }); return {}; } });
  const tool = callbacks.get('simkl_mark_watched')!;
  await tool({ episode: { ids: { simkl: 9 } } });
  await tool({ episode: { ids: { simkl: 9 } }, episodes: [{ ids: { simkl: 10 } }] });
  expect(calls.map(call => call.options.body)).toEqual([
    { episodes: [{ ids: { simkl: 9 } }] },
    { episodes: [{ ids: { simkl: 10 } }] },
  ]);
});

test('history tool schemas expose all documented arrays and the legacy episode alias', () => {
  const schemas = new Map<string, any>();
  registerTools({ registerTool(name: string, config: any) { if (['simkl_mark_watched', 'simkl_remove_from_history'].includes(name)) schemas.set(name, config.inputSchema); } } as any, {}, () => undefined);
  for (const schema of schemas.values()) {
    for (const key of ['movies', 'shows', 'anime', 'episodes', 'episode']) expect(schema[key]).toBeDefined();
    const input = z.object(schema);
    expect(input.safeParse({ movies: [{ ids: { simkl: 1 } }], episodes: [{ ids: { simkl: 2 } }] }).success).toBe(true);
    expect(input.safeParse({ episode: { ids: { simkl: 2 } } }).success).toBe(true);
  }
});

test('generated mutation prefers the serialized write hook', async () => {
  const calls: string[] = [];
  const callbacks = tools({ async request() { calls.push('direct'); return {}; } }, {
    async write(path: string, options: any) { calls.push(`${path}:${options.method}`); return {}; },
  });
  await callbacks.get('simkl_add_rating')!({ body: { movies: [{ ids: { simkl: 1 }, rating: 8 }] } });
  expect(calls).toEqual(['/sync/ratings:POST']);
});

test('watchlist schema exposes chronological filters, memo opt-in and pagination', () => {
  let schema: any;
  registerTools({ registerTool(name: string, config: any) { if (name === 'simkl_get_watchlist') schema = config.inputSchema; } } as any, {}, () => undefined);
  expect(Object.keys(schema.shape).sort()).toEqual(['limit', 'memos', 'offset', 'sort_by', 'sort_order', 'status', 'title', 'type', 'watched_only', 'watched_since']);
  expect(schema.safeParse({ title: 'planet', limit: 10, offset: 0 }).success).toBe(true);
  expect(schema.safeParse({ sort_by: 'user_rated_at', sort_order: 'asc', watched_only: true, watched_since: '2026-10-01T03:00:00+03:00' }).success).toBe(true);
  for (const input of [
    { date_from: '2020-01-01' }, { watched_since: '2026-10-01' }, { watched_since: '2026-02-30T00:00:00Z' },
    { watched_since: '2026-10-01T00:00:00' }, { watched_only: 'yes' }, { sort_by: 'date_from' }, { sort_order: 'newest' },
  ]) expect(schema.safeParse(input).success).toBe(false);
});

test('simkl_get_user_stats requests only the explicitly identified other user', async () => {
  const requestedPaths: string[] = [];
  const callbacks = tools({
    async requestWithMetadata(path: string) {
      requestedPaths.push(path);
      return { data: { completed: 5 }, headers: {} };
    },
  });
  const result = await callbacks.get('simkl_get_user_stats')!({ user_id: '345' });
  expect(result.isError).not.toBe(true);
  expect(JSON.parse(result.content[0].text)).toEqual({ completed: 5 });
  expect(requestedPaths).toEqual(['/users/345/stats']);
});
