import { expect, test } from 'bun:test';
import { applyHistoryDatePreferences, applySpoilerPreferences } from '../src/library/preferences';
import { withTvFinaleDescriptions } from '../src/format/episodes';

test('history applies the unknown timestamp without replacing supplied or inherited dates', () => {
  const body = {
    movies: [{ ids: { simkl: 1 } }, { ids: { simkl: 2 }, watched_at: '2026-01-02T00:00:00Z' }],
    shows: [{ watched_at: '2026-01-03T00:00:00Z', seasons: [{ number: 1, episodes: [{ number: 2 }] }] }],
  };
  expect(applyHistoryDatePreferences(body, { default_watched_date: { movies: 'unknown', tv: 'ask' } })).toEqual({
    ...body, movies: [{ ...body.movies[0], watched_at: '1970-01-01T00:00:01Z' }, body.movies[1]],
  });
  expect(body.movies[0]).not.toHaveProperty('watched_at');
});

test('history requests the chosen or release date before recording a watch', () => {
  for (const mode of ['ask', 'released']) {
    expect(() => applyHistoryDatePreferences({ movies: [{ ids: { simkl: 1 } }] }, {
      default_watched_date: { movies: mode },
    })).toThrow('watched_at');
  }
  const body = { movies: [{ ids: { simkl: 1 } }] };
  expect(applyHistoryDatePreferences(body, { default_watched_date: { movies: 'now' } })).toEqual(body);
});

test('spoiler preferences redact episode metadata without changing the source', () => {
  const episodes = [{ episode: 1, title: 'Secret', description: 'Reveal', img: 'frame', date: '2026-01-01' }];
  const result = applySpoilerPreferences(episodes, {
    spoilers: { hide_episode_titles: true, hide_episode_images: true, hide_episode_descriptions: true },
  }, true);
  expect(result).toEqual([{ episode: 1, date: '2026-01-01' }]);
  expect(episodes[0].title).toBe('Secret');
});

test('spoiler preferences suppress finale labels for unwatched episodes in structured output', () => {
  const episode = { season: 1, episode: 1, title: 'Secret', finale_type: 3 };
  const safe = applySpoilerPreferences(withTvFinaleDescriptions([episode]), {
    spoilers: { hide_episode_titles: true },
  }, true);
  expect(safe).toEqual([{ season: 1, episode: 1 }]);
  expect(episode).toEqual({ season: 1, episode: 1, title: 'Secret', finale_type: 3 });
});

test('movie statistics retain null counts and absent buckets under spoiler preferences', () => {
  const input = { status: null, users_stats: { completed: null }, ratings: { imdb: { rating: 8 } } };
  expect(applySpoilerPreferences(input, { spoilers: { hide_ratings: true } })).toEqual({
    status: null, users_stats: { completed: null },
  });
  expect(applySpoilerPreferences({ status_additional: null, users_stats: null }, {})).toEqual({
    status_additional: null, users_stats: null,
  });
});

test('registered history and episode tools share cached authenticated preferences', async () => {
  const { registerCapabilities } = await import('../src/register-capabilities');
  const handlers = new Map<string, (args: any) => Promise<any>>();
  const writes: unknown[] = [];
  const account = {
    getSettings: async () => ({
      preferences: { default_watched_date: { movies: 'ask' }, spoilers: { hide_episode_titles: true } },
    }),
    write: async (path: string, options: unknown) => { writes.push([path, options]); return {}; },
  };
  const server = {
    registerTool(name: string, _: unknown, handler: (args: any) => Promise<any>) { handlers.set(name, handler); },
    registerResource() {},
  };
  registerCapabilities(server as any, {
    requestWithMetadata: async () => ({ data: [{ episode: 1, title: 'Spoiler' }], headers: {} }),
  } as any, account as any, () => 'token');

  const episodes = await handlers.get('simkl_get_show_episodes')!({ id: 1 });
  expect(JSON.parse(episodes.content[0].text)).toEqual([{ episode: 1 }]);
  const history = handlers.get('simkl_mark_watched')!;
  const needsDate = await history({ movies: [{ ids: { simkl: 1 } }] });
  expect(needsDate.isError).toBe(true);
  expect(needsDate.content[0].text).toContain('Ask the user');
  expect(writes).toEqual([]);
  const movies = [{ ids: { simkl: 1 }, watched_at: '2026-01-02T00:00:00Z' }];
  expect((await history({ movies })).isError).not.toBe(true);
  expect(writes).toEqual([['/sync/history', expect.objectContaining({ method: 'POST', body: { movies } })]]);
});

test('anime uses the preferred available display title and preserves the original title fields', async () => {
  const { applyAnimeTitleLanguage } = await import('../src/library/preferences');
  const anime = {
    title: 'Kimetsu no Yaiba', en_title: 'Demon Slayer',
    alt_titles: [{ name: '鬼滅の刃', lang: 25, type: 'original' }],
  };
  expect(applyAnimeTitleLanguage(anime, 'native', true)).toEqual({ ...anime, display_title: '鬼滅の刃' });
  expect(applyAnimeTitleLanguage(anime, 'en', true)).toEqual({ ...anime, display_title: 'Demon Slayer' });
  expect(applyAnimeTitleLanguage(anime, 'en', false)).toEqual(anime);
});

test('released dates use catalog metadata for movies and specified episodes without replacing explicit dates', async () => {
  const { prepareHistoryDates } = await import('../src/library/history-dates');
  const paths: string[] = [];
  const client = { request: async (path: string) => {
    paths.push(path);
    return path === '/movies/4' ? { released: '2026-03-01' } : [
      { season: 2, episode: 3, date: '2026-01-01T21:00:00-05:00' },
    ];
  } };
  const explicit = { ids: { simkl: 1 }, watched_at: '2026-04-01T04:00:00Z' };
  const body = {
    movies: [explicit, { ids: { simkl: 4 } }],
    shows: [{ ids: { simkl: 5 }, seasons: [{ number: 2, episodes: [{ number: 3 }] }] }],
  };
  expect(await prepareHistoryDates(body, { default_watched_date: { movies: 'released', tv: 'released' } }, client as any)).toEqual({
    movies: [explicit, { ids: { simkl: 4 }, watched_at: '2026-03-01T00:00:00.000Z' }],
    shows: [{ ids: { simkl: 5 }, seasons: [{ number: 2, episodes: [{ number: 3, watched_at: '2026-01-02T02:00:00.000Z' }] }] }],
  });
  expect(paths).toEqual(['/movies/4', '/tv/episodes/5']);
});

test('legacy episodes honor explicit anime context and require clarification for conflicting defaults', async () => {
  const { prepareHistoryDates } = await import('../src/library/history-dates');
  const settings = { default_watched_date: { tv: 'ask', anime: 'unknown' } };
  const episode = { type: 'anime', ids: { simkl: 10 } };
  expect(await prepareHistoryDates({ episodes: [episode] }, settings, {} as any)).toEqual({
    episodes: [{ ...episode, watched_at: '1970-01-01T00:00:01Z' }],
  });
  await expect(prepareHistoryDates({ episodes: [{ ids: { simkl: 10 } }] }, settings, {} as any)).rejects.toThrow('TV and anime');
});

test('cached progress reveals watched episodes and ratings without revealing other episodes', () => {
  const watched = { season: 1, episode: 1, title: 'Watched', img: 'one' };
  const unseen = { season: 1, episode: 2, title: 'Unseen', img: 'two' };
  const settings = { spoilers: { hide_episode_titles: true, hide_episode_images: true, hide_ratings: true } };
  const progress = { watched_episodes_count: 1, seasons: [{ number: 1, episodes: [{ number: 1, watched_at: '2026-01-01' }] }] };
  expect(applySpoilerPreferences([watched, unseen], settings, true, progress)).toEqual([
    watched, { season: 1, episode: 2 },
  ]);
  const detail = { ratings: { imdb: { rating: 8 } } };
  expect(applySpoilerPreferences(detail, settings, false, progress)).toEqual(detail);
  expect(applySpoilerPreferences(detail, settings)).toEqual({});
});

test('an unknown watch date still counts as watched, unlike a missing one', () => {
  const settings = { spoilers: { hide_episode_titles: true, hide_ratings: true } };
  const episode = { season: 1, episode: 1, title: 'Pilot' };
  const detail = { ratings: { imdb: { rating: 8 } } };
  const progress = (watched_at?: string) => ({ seasons: [{ number: 1, episodes: [{ number: 1, ...(watched_at ? { watched_at } : {}) }] }] });
  expect(applySpoilerPreferences([episode], settings, true, progress('1970-01-01T00:00:01Z'))).toEqual([episode]);
  expect(applySpoilerPreferences([episode], settings, true, progress())).toEqual([{ season: 1, episode: 1 }]);
  expect(applySpoilerPreferences(detail, settings, false, { status: 'watching', last_watched_at: '1970-01-01T00:00:01Z' })).toEqual(detail);
  expect(applySpoilerPreferences(detail, settings, false, { status: 'watching' })).toEqual({});
});

test('anime filtering removes identified suggestions without changing the catalog payload', async () => {
  const { hideAnimeSuggestions } = await import('../src/library/preferences');
  const response = { title: 'Film', similar: [{ title: 'Other film' }, { title: 'Anime', anime_type: 'movie' }] };
  expect(hideAnimeSuggestions(response)).toEqual({ title: 'Film', similar: [{ title: 'Other film' }] });
  expect(response.similar).toHaveLength(2);
});

test('episode ratings retain nullable values only when allowed by spoiler settings', () => {
  const watched = { season: 1, episode: 1, ratings: { imdb: { rating: 9.2, votes: 42 } } };
  const unseen = { season: 1, episode: 2, ratings: { imdb: { rating: null, votes: null } } };
  const settings = { spoilers: { hide_ratings: true } };
  const progress = { watched_episodes_count: 1, seasons: [{ number: 1, episodes: [{ number: 1, watched_at: '2026-01-01' }] }] };
  expect(applySpoilerPreferences([watched, unseen], settings, true, progress)).toEqual([watched, { season: 1, episode: 2 }]);
  expect(applySpoilerPreferences([watched, unseen], {}, true, progress)).toEqual([watched, unseen]);
});

test('release date preparation never falls back to native coordinates for external numbering or IDs', async () => {
  const { prepareHistoryDates } = await import('../src/library/history-dates');
  const settings = { default_watched_date: { tv: 'released' } };
  const client = { request: async () => [
    { season: 1, episode: 1, date: '2026-01-01' },
    { season: 2, episode: 3, date: '2026-02-01' },
  ] };
  const parent = { ids: { simkl: 5 }, use_tmdb_seasons: true };
  const body = { shows: [{ ...parent, episodes: [{ number: 1 }] }] };
  const cached = async () => ({ movies: [], anime: [], shows: [{ show: { ids: { simkl: 5 } }, seasons: [{ number: 2, episodes: [{ number: 3, tmdb: { season: 1, episode: 1 } }] }] }] });
  expect(await prepareHistoryDates(body, settings, client as any, undefined, cached)).toEqual({ shows: [{ ...parent, episodes: [{ number: 1, watched_at: '2026-02-01T00:00:00.000Z' }] }] });
  await expect(prepareHistoryDates(body, settings, client as any)).rejects.toThrow('could not be verified');
  await expect(prepareHistoryDates({ shows: [{ ...parent, episodes: [{ number: 2 }] }] }, settings, client as any, undefined, cached)).rejects.toThrow('could not be verified');
  await expect(prepareHistoryDates({ shows: [{ ...parent, episodes: [{ ids: { tmdb: 62086 }, number: 1 }] }] }, settings, client as any)).rejects.toThrow('could not be verified');
  const explicit = { episodes: [{ ids: { tmdb: 62086 }, watched_at: '2026-01-01T00:00:00Z' }] };
  expect(await prepareHistoryDates(explicit, settings, client as any)).toEqual(explicit);
});

test('batched history rewatch opt-in is gated by account plan before writing', async () => {
  const { registerCapabilities } = await import('../src/register-capabilities');
  const handlers = new Map<string, (args: any) => Promise<any>>();
  const writes: unknown[] = [];
  let plan = 'free';
  registerCapabilities({
    registerTool(name: string, _: unknown, handler: (args: any) => Promise<any>) { handlers.set(name, handler); },
    registerResource() {},
  } as any, {} as any, {
    getSettings: async () => ({ account: { type: plan } }),
    write: async (path: string, options: unknown) => { writes.push([path, options]); return {}; },
  } as any, () => 'token');
  const history = handlers.get('simkl_mark_watched')!;
  const args = { allow_rewatch: 'yes', movies: [{ ids: { simkl: 1 } }] };
  expect((await history(args)).isError).toBe(true);
  expect(writes).toEqual([]);
  plan = 'pro';
  expect((await history(args)).isError).not.toBe(true);
  expect(writes).toHaveLength(1);
});
