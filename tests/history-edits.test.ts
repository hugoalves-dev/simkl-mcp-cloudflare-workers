import { expect, test } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { LibraryAdapter } from '../src/library/adapter';
import { selectWatchlist } from '../src/library/watchlist';
import { editMemosInput, editWatchDatesInput, registerHistoryEditTools } from '../src/tools/history-edits';

const ids = { simkl: 42 };
const timestamp = '2026-10-15T20:00:00-03:00';
const normalized = '2026-10-15T23:00:00.000Z';
const empty = { shows: [], movies: [], episodes: [] };

test('date batches normalize UTC and accept movie, episode, anime and session edits', () => {
  const episode = { number: 2, watched_at: timestamp };
  const parsed = editWatchDatesInput.parse({
    movies: [{ ids, watched_at: timestamp }, { ids, rewatch_id: 9, added_at: timestamp }],
    shows: [{ ids, episodes: [episode] }],
    anime: [{ ids, rewatch_id: 10, use_tvdb_anime_seasons: true, seasons: [{ number: 1, episodes: [episode] }] }],
  });
  expect(parsed.movies?.[0].watched_at).toBe(normalized);
  expect(parsed.movies?.[1].added_at).toBe(normalized);
  expect(parsed.shows?.[0].episodes?.[0].watched_at).toBe(normalized);
  expect(parsed.anime?.[0].seasons?.[0].episodes[0].watched_at).toBe(normalized);
  for (const value of ['2026-02-30T00:00:00Z', '2026-10-15', 'Unknown', null, '']) {
    expect(editWatchDatesInput.safeParse({ movies: [{ ids, watched_at: value }] }).success).toBe(false);
  }
  expect(editWatchDatesInput.safeParse({ shows: [{ ids, watched_at: timestamp }] }).success).toBe(false);
});

test('unknown dates normalize to the Simkl placeholder for movies, episodes, added_at and rewatch sessions', () => {
  const unknown = '1970-01-01T00:00:01Z';
  const parsed = editWatchDatesInput.parse({
    movies: [{ ids, watched_at: 'unknown', added_at: 'unknown' }, { ids, rewatch_id: 9, watched_at: 'unknown' }],
    shows: [{ ids, rewatch_id: 11, watched_at: 'unknown', seasons: [{ number: 1, episodes: [{ number: 1, watched_at: 'unknown' }] }] }],
    anime: [{ ids, rewatch_id: 10, added_at: 'unknown', episodes: [{ number: 3, watched_at: 'unknown' }] }],
  });
  expect(parsed.movies?.[0]).toEqual({ ids, watched_at: unknown, added_at: unknown });
  expect(parsed.movies?.[1].watched_at).toBe(unknown);
  expect(parsed.shows?.[0].watched_at).toBe(unknown);
  expect(parsed.shows?.[0].seasons?.[0].episodes[0].watched_at).toBe(unknown);
  expect(parsed.anime?.[0].added_at).toBe(unknown);
  expect(parsed.anime?.[0].episodes?.[0].watched_at).toBe(unknown);
  // Simkl collapses any instant on 1970-01-01 or 1970-01-02 UTC into the placeholder.
  for (const value of ['1970-01-01T00:00:01Z', '1970-01-01T01:00:01+01:00', '1970-01-02T23:59:59Z']) {
    expect(editWatchDatesInput.parse({ movies: [{ ids, watched_at: value }] }).movies?.[0].watched_at).toBe(unknown);
  }
  for (const [value, expected] of [['1970-01-03T00:00:00Z', '1970-01-03T00:00:00.000Z'], ['1999-12-31T23:59:59Z', '1999-12-31T23:59:59.000Z']]) {
    expect(editWatchDatesInput.parse({ movies: [{ ids, watched_at: value }] }).movies?.[0].watched_at).toBe(expected);
  }
  expect(editWatchDatesInput.parse({ movies: [{ ids, added_at: 'unknown' }] }).movies?.[0]).not.toHaveProperty('watched_at');
  expect(editWatchDatesInput.safeParse({ shows: [{ ids, watched_at: 'unknown' }] }).success).toBe(false);
});

test('memo requests preserve omission and accept explicit privacy and clearing', () => {
  const request = {
    movies: [{ ids, memo: 'Preserve privacy' }],
    shows: [{ ids, memo: { text: 'Private', is_private: true } }],
    anime: [{ ids, memo: '' }, { ids, memo: { text: 'Public', is_private: false } }],
  };
  expect(editMemosInput.parse(request)).toEqual(request);
  for (const memo of [{ text: 'Private', is_private: 'true' }, 'a\nb\nc\nd\ne\nf\ng', 'a\n\n\nb', 'a'.repeat(141)]) {
    expect(editMemosInput.safeParse({ movies: [{ ids, memo }] }).success).toBe(false);
  }
  expect(editMemosInput.safeParse({ movies: [{ ids, rewatch_id: 9, memo: '' }] }).success).toBe(false);
});

test('memo reads distinguish omitted, cleared and private memo fields', () => {
  const movie = { movie: { ids }, status: 'completed' };
  const items = { shows: [], anime: [], movies: [movie, { ...movie, memo: {} }, { ...movie, memo: { text: 'Private', is_private: true } }] };
  expect(selectWatchlist(items, {}).every(line => !line.includes('memo:'))).toBe(true);
  const [unfetched, cleared, privateMemo] = selectWatchlist(items, { memos: 'yes' });
  expect(unfetched).toContain('memo: unavailable');
  expect(cleared).toContain('memo: {}');
  expect(privateMemo).toContain('memo: {"text":"Private","is_private":true}');
});

test('registered tools gate writes by scope and preserve mixed 201 results', async () => {
  const server = new McpServer({ name: 'test', version: '1' });
  const client = new Client({ name: 'test-client', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let scope = 'media:read';
  const refusal = { request: { ids, rewatch_id: 10 }, error: { code: 'too_soon', ref_date: normalized, min_gap_days: 2 } };
  const result = {
    updated: { movies: 1, episodes: 0, statuses: [{ request: { ids, type: 'movie' } }] },
    not_found: { ...empty, movies: [{ ids: { simkl: 7 } }] },
    errors: [refusal],
  };
  const calls: unknown[] = [];
  registerHistoryEditTools(server, {
    getSettings: async () => ({ account: { type: 'vip' } }),
    write: async (...args: unknown[]) => { calls.push(args); return result; },
  } as unknown as LibraryAdapter, () => 'token', () => scope);
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const request = { name: 'simkl_edit_watch_dates', arguments: { movies: [{ ids, rewatch_id: 10, watched_at: timestamp }] } };
    expect((await client.callTool(request)).isError).toBe(true);
    expect(calls).toEqual([]);
    scope = 'media:read media:write';
    expect((await client.callTool(request)).structuredContent).toEqual({ ...result, outcome: 'partial_success' });
    expect(calls).toEqual([['/sync/history/edit-dates', {
      method: 'POST', body: { movies: [{ ids, rewatch_id: 10, watched_at: normalized }] },
    }, 'token']]);
    calls.length = 0;
    const unknownEdit = { name: 'simkl_edit_watch_dates', arguments: { movies: [{ ids, rewatch_id: 10, watched_at: 'unknown' }] } };
    expect((await client.callTool(unknownEdit)).structuredContent).toEqual({ ...result, outcome: 'partial_success' });
    expect(calls).toEqual([['/sync/history/edit-dates', {
      method: 'POST', body: { movies: [{ ids, rewatch_id: 10, watched_at: '1970-01-01T00:00:01Z' }] },
    }, 'token']]);
  } finally {
    await client.close();
    await server.close();
  }
});

test('date edits support external episode IDs and TMDB numbering without requiring a number', () => {
  const parent = { ids: { simkl: 5 }, use_tmdb_seasons: true };
  const watched_at = '2026-01-02T03:04:05.000Z';
  for (const ids of [{ tmdb: 62086 }, { tvdb: '123' }, { anidb: 456 }]) {
    const episode = { ids, watched_at };
    expect(editWatchDatesInput.parse({ shows: [{ ...parent, episodes: [episode] }] }).shows?.[0].episodes).toEqual([episode]);
  }
  expect(editWatchDatesInput.safeParse({ shows: [{ ...parent, episodes: [{ watched_at }] }] }).success).toBe(false);
  expect(editWatchDatesInput.safeParse({ shows: [{ ...parent, episodes: [{ ids: { imdb: 'tt1' }, watched_at }] }] }).success).toBe(false);
  expect(editWatchDatesInput.safeParse({ anime: [{ ...parent, use_tvdb_anime_seasons: true, episodes: [{ number: 1, watched_at }] }] }).success).toBe(false);
});
