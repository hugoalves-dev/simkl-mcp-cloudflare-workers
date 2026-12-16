import { dashboard } from '../src/apps/browser/statistics';
import { describe, expect, test } from 'bun:test';
import { appData } from '../src/apps/results';
import { appOutputSchema } from '../src/apps/server';
import { calendarResult, episodeResult, listsResult, mediaResult, rewatchesResult, statsResult } from '../src/apps/contract';

describe('expanded MCP Apps payloads', () => {
  test('episode explorer preserves missing ratings and maps IMDb votes and finale labels', () => {
    const result = appData('simkl_get_show_episodes', [
      { season: 0, episode: 1, type: 'special', ratings: { imdb: { rating: 8.1, votes: 73 } }, finale_type_description: 'Series Finale' },
      { season: 1, episode: 2 },
    ], { id: '91' });
    const parsed = episodeResult.parse(result);
    expect(parsed.items[0]).toMatchObject({ season: 0, number: 1, rating: 8.1, votes: 73, finale: 'Series Finale' });
    expect(parsed.items[1]).toEqual({ season: 1, number: 2 });
  });

  test('statistics include only supplied primitive values and are bounded', () => {
    const result = statsResult.parse(appData('simkl_my_stats', { shows: { completed: 4, watched_minutes: 900 }, episodes: null }, {}));
    expect(result.metrics).toEqual([
      { label: 'shows / completed', value: 4 },
      { label: 'shows / watched minutes', value: 900 },
    ]);
  });

  test('calendar items keep sparse episode and date fields sparse', () => {
    const result = appData('simkl_get_airing_anime', [
      { ids: { simkl_id: 12 }, title: 'Example', date: '2026-06-01T10:00:00Z', episode: {} },
    ], { date: '01-06-2026' });
    expect(calendarResult.parse(result)).toEqual({ kind: 'calendar', date: '01-06-2026', items: [{
      id: 12, type: 'anime', title: 'Example', date: '2026-06-01T10:00:00Z',
    }] });
  });

  test('custom-list and rewatch views preserve permissions and exact session IDs', () => {
    const lists = listsResult.parse(appData('simkl_get_user_custom_lists', { lists: [
      { id: 3, name: 'Favorites', media_type: 'movies', privacy: 'private', pinned: true, permissions: ['full'] },
    ] }, {}));
    expect(lists.items[0]).toMatchObject({ id: 3, name: 'Favorites', mediaType: 'movies', privacy: 'private', pinned: true });
    const rewatches = rewatchesResult.parse(appData('simkl_get_rewatches', [
      { movie: { title: 'Film', ids: { simkl: 22 } }, rewatch_id: 801, rewatch_status: 'active' },
    ], {}));
    expect(rewatches.items[0]).toMatchObject({ id: 22, rewatchId: 801, title: 'Film', type: 'movies', status: 'active' });
  });

  test('every app-backed view tool has a bounded output schema', () => {
    for (const name of ['simkl_get_show_episodes', 'simkl_get_airing_anime', 'simkl_my_stats', 'simkl_get_user_custom_lists', 'simkl_get_rewatches']) {
      expect(appOutputSchema(name)).toBeDefined();
    }
    expect(appOutputSchema('simkl_get_show_episodes')).toBe(episodeResult);
    expect(appOutputSchema('simkl_get_airing_anime')).toBe(calendarResult);
    expect(appOutputSchema('simkl_my_stats')).toBe(statsResult);
    expect(appOutputSchema('simkl_get_user_custom_lists')).toBe(listsResult);
    expect(appOutputSchema('simkl_search_by_text')).toBe(mediaResult);
  });
});

test('collections normalize flat and nested titles, preserve positions and disclose mapping failures', () => {
  const result = listsResult.parse(appData('simkl_get_custom_list', {
    list: { id: '42', name: 'Film club', type: 'regular', media_type: 'movies', counts: { items: 8 }, permissions: ['add'] },
    pagination: { page: 1, total_pages: 2 },
    items: [
      { type: 'movie', title: 'First', year: 2022, ids: { simkl: '12' }, user_position: 1 },
      { movie: { title: 'Second', ids: { simkl_id: 13 } }, position: 2 },
      { show: { title: 'Series', ids: { simkl: 14 } }, type: 'shows' },
      { anime: { title: 'Animation', ids: { simkl: 15 } } },
      { title: 'Fallback', ids: { simkl: 16 } },
      { title: 'Missing ID' },
    ],
  }, {}));
  expect(result.next).toBe(2);
  expect(result.items[0]).toMatchObject({ id: 42, count: 8, permissions: ['add'], unmapped: 1, items: [
    { id: 12, year: 2022, type: 'movies', position: 1 }, { id: 13, type: 'movies', position: 2 },
    { id: 14, type: 'tv' }, { id: 15, type: 'anime' }, { id: 16, type: 'movies' },
  ] });
});

test('dashboard keeps zero distinct from missing and excludes planned time and unwatched episodes', () => {
  const model = dashboard(appData('simkl_my_stats', {
    total_mins: 1500, watched_last_week: { total_mins: 0 },
    movies: { total_mins: 60, plantowatch: { mins: 99999, count: 40 }, completed: { count: 0 } },
    tv: { total_mins: 1440, watching: { watched_episodes_count: 10, total_episodes_count: 20 } },
  }, {}), 'en-US');
  expect(model.overview.map(([, value]) => value)).toEqual(['1 day 1 hr', '0', '10', '0 min']);
  expect(model.groups[0].minutes).toBeUndefined();
  expect(dashboard({ kind: 'stats', metrics: [] }).overview.every(([, value]) => value === '—')).toBe(true);
});
