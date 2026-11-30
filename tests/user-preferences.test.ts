import { expect, test } from 'bun:test';
import { applyHistoryDatePreferences, applySpoilerPreferences } from '../src/library/preferences';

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
