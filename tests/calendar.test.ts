import { describe, expect, spyOn, test } from 'bun:test';
import { z } from 'zod';
import { getAiringItems, formatAiringTool, SimklCalendarPayloadError } from '../src/api/airing';
import { SimklClient } from '../src/api/client';
import { registerTools } from '../generated/tools';
import fixture from './fixtures/calendar-v2.json';
import { simklCalendarPath, resolveSimklCalendarDay, simklCalendarPaths } from '../src/api/calendar';

describe('simklCalendarPath', () => {
  test.each([
    ['tv', undefined, 'tv.json'],
    ['anime', 'today', 'anime.json'],
    ['movies', 'tomorrow', 'movie_release.json'],
  ] as const)('maps %s %s to the v2 rolling calendar', (type, date, file) => {
    expect(simklCalendarPath(type, date)).toBe(`https://data.simkl.in/calendar/v2/${file}`);
  });

  test.each([
    ['tv', '22-08-2026', 'tv.json'],
    ['anime', '22-08-2026', 'anime.json'],
    ['movies', '22-08-2026', 'movie_release.json'],
  ] as const)('maps %s %s to a monthly v2 archive', (type, date, file) => {
    expect(simklCalendarPath(type, date)).toBe(`https://data.simkl.in/calendar/v2/2026/8/${file}`);
  });

  test.each(['tv', 'anime'] as const)('maps %s on 15-03-2026 to the March archive', type => {
    expect(simklCalendarPath(type, '15-03-2026'))
      .toBe(`https://data.simkl.in/calendar/v2/2026/3/${type}.json`);
  });

  test('rejects impossible archive dates', () => {
    expect(() => simklCalendarPath('tv', '31-02-2026')).toThrow('Invalid calendar date');
  });
});


const sample = () => structuredClone(fixture);

describe('airing MCP date schema regression', () => {
  test.each(['simkl_get_airing_shows', 'simkl_get_airing_anime'])(
    '%s exposes arbitrary calendar dates as a plain string, not an enum',
    toolName => {
      const registered = new Map<string, any>();
      registerTools({
        registerTool(name: string, config: { inputSchema: unknown }) {
          registered.set(name, config.inputSchema);
        },
      } as any, {} as any, () => undefined);

      const inputSchema = registered.get(toolName);
      expect(inputSchema).toBeDefined();
      for (const date of [undefined, 'today', 'tomorrow', '15-03-2026', '22-08-2022']) {
        expect(inputSchema.safeParse({ date, sort: 'time' }).success).toBe(true);
      }

      expect(inputSchema.safeParse({ date: 'today', timeZone: 'America/Sao_Paulo' }).success).toBe(true);
      const publicSchema = z.toJSONSchema(inputSchema) as { properties?: Record<string, any> };
      expect(publicSchema.properties?.date?.type).toBe('string');
      expect(publicSchema.properties?.date?.enum).toBeUndefined();
      expect(publicSchema.properties?.date?.pattern).toBeUndefined();
      expect(publicSchema.properties?.timeZone?.type).toBe('string');
    },
  );
});

describe('Simkl calendar v2 payload regression', () => {
  test('joins entries with metadata and sorts a monthly archive by rank', async () => {
    const calls: Array<{ path: string; authorization: string }> = [];
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const client = { request: async (path: string, opts: { authorization: string }) => {
        calls.push({ path, authorization: opts.authorization });
        return sample();
      } } as any;
      const result = await getAiringItems(client, 'tv', '22-08-2026', 'rank');
      expect(calls).toEqual([{
        path: 'https://data.simkl.in/calendar/v2/2026/8/tv.json', authorization: 'none',
      }]);
      expect(result.map(item => item.title)).toEqual(['Another Show', 'Over the Atlantic', 'Unknown title']);
      expect(result[0]?.ids?.simkl_id).toBe(42);
      expect(result[1]?.ids).toEqual({ simkl_id: 1157808, slug: 'over-the-atlantic' });
      expect(result[1]?.episode).toEqual({ season: 11, episode: 4, title: 'Episode 4' });
      expect(result[1]?.date).toBe('2026-08-22T20:00:00Z');
      expect(result[2]?.ids?.simkl_id).toBe(999);
      expect(warn.mock.calls).toEqual([[
        'simkl.calendar.validation',
        { code: 'SIMKL_CALENDAR_PARTIAL_DATA', invalidEntries: 0, missingMetadata: 1 },
      ]]);
    } finally {
      warn.mockRestore();
    }
  });

  test('filters the selected day and sorts airings chronologically', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const result = await getAiringItems({ request: async () => sample() } as any, 'anime', '22-08-2026');
      expect(result.map(item => item.date)).toEqual([
        '2026-08-22T08:00:00Z', '2026-08-22T09:00:00Z', '2026-08-22T20:00:00Z',
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  test('today and tomorrow select distinct days of the rolling v2 calendar', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const client = { request: async () => sample() } as any;
      const now = new Date('2026-08-22T12:00:00Z');
      expect(await getAiringItems(client, 'tv', 'today', 'rank', now)).toHaveLength(3);
      expect((await getAiringItems(client, 'tv', 'tomorrow', 'time', now))
        .map(item => item.episode?.episode)).toEqual([5]);
    } finally {
      warn.mockRestore();
    }
  });

  test('formats a correct Simkl URL, title, episode number and date', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const result = await formatAiringTool({ request: async () => sample() } as any, 'tv', {
        date: '22-08-2026', sort: 'rank',
      });
      expect(result.content.length).toBe(3);
      expect(result.content.some(item => item.text.includes(
        '[SIMKL #1157808](https://simkl.com/tv/1157808/over-the-atlantic)',
      ))).toBe(true);
      expect(result.content.some(item => item.text.includes(
        'Over the Atlantic - ep 4 at 2026-08-22T20:00:00Z',
      ))).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  test.each([null, [], {}, { calendar: [] }, { calendar: {}, metadata: {} }, { calendar: [], metadata: [] }])(
    'rejects malformed top-level v2 structure safely: %j', async value => {
      const warn = spyOn(console, 'warn').mockImplementation(() => {});
      try {
        await expect(getAiringItems({ request: async () => value } as any, 'tv', '22-08-2026'))
          .rejects.toBeInstanceOf(SimklCalendarPayloadError);
        expect(warn.mock.calls).toEqual([[
          'simkl.calendar.validation', { code: 'SIMKL_CALENDAR_INVALID_STRUCTURE' },
        ]]);
      } finally {
        warn.mockRestore();
      }
    },
  );

  test('skips malformed calendar entries and logs only safe diagnostic counts', async () => {
    const data = sample() as { calendar: unknown[]; metadata: Record<string, unknown> };
    data.calendar.push({ simkl_id: 'private-malformed-id', date: '2026-08-22T09:00:00Z' });
    data.calendar.push({ simkl_id: 8, date: 'invalid-date' });
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const items = await getAiringItems({ request: async () => data } as any, 'tv', '22-08-2026');
      expect(items).toHaveLength(3);
      expect(warn.mock.calls).toEqual([[
        'simkl.calendar.validation',
        { code: 'SIMKL_CALENDAR_PARTIAL_DATA', invalidEntries: 2, missingMetadata: 1 },
      ]]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('private-malformed-id');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('airing MCP tools + SimklClient + Cache API regression', () => {
  test('today, tomorrow and archives return non-error content; cache uses MISS/STORE/HIT', async () => {
    const originalFetch = globalThis.fetch;
    const originalCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
    const log = spyOn(console, 'info').mockImplementation(() => {});
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    const entries = new Map<string, Response>();
    const requests: Array<{ url: string; authorization: string | null }> = [];
    let stores = 0;

    const today = new Date().toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const rolling = sample();
    rolling.calendar[0]!.date = today + 'T20:00:00Z';
    rolling.calendar[1]!.date = today + 'T08:00:00Z';
    rolling.calendar[2]!.date = tomorrow + 'T06:00:00Z';
    rolling.calendar[3]!.date = today + 'T09:00:00Z';

    try {
      Object.defineProperty(globalThis, 'caches', { configurable: true, value: {
        default: {
          match: async (key: Request) => entries.get(key.url)?.clone(),
          put: async (key: Request, response: Response) => {
            stores++;
            entries.set(key.url, response.clone());
          },
        },
      } });
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const requestUrl = String(input);
        requests.push({ url: requestUrl, authorization: new Headers(init?.headers).get('Authorization') });
        return Response.json(new URL(requestUrl).pathname.includes('/2026/8/') ? sample() : rolling);
      }) as typeof fetch;

      const callbacks = new Map<string, (args: { date?: string; sort?: string }) => Promise<any>>();
      const client = new SimklClient({ baseUrl: 'https://api.simkl.com', clientId: 'client-id' });
      registerTools({
        registerTool(name: string, _: unknown, callback: any) { callbacks.set(name, callback); },
      } as any, client, () => 'private-user-token');

      const shows = callbacks.get('simkl_get_airing_shows')!;
      const anime = callbacks.get('simkl_get_airing_anime')!;
      const results = [
        await shows({ date: 'today', sort: 'time' }),
        await shows({ date: 'tomorrow', sort: 'rank' }),
        await shows({ date: '22-08-2026', sort: 'rank' }),
        await shows({ date: '22-08-2026', sort: 'popularity' }),
        await anime({ date: 'today' }),
      ];
      for (const result of results) {
        expect(result.isError).not.toBe(true);
        expect(result.content.length).toBeGreaterThan(0);
        expect(result.content[0].text).toContain('[SIMKL #');
      }
      expect(results[0].content.some((item: { text: string }) => item.text.includes('Another Show'))).toBe(true);
      expect(results[1].content[0].text).toContain('Over the Atlantic');
      expect(results[2].content.some((item: { text: string }) => item.text.includes('ep 4'))).toBe(true);
      expect(requests).toHaveLength(3); // rolling TV, archived TV, rolling anime
      expect(stores).toBe(3);
      expect(requests.every(req => req.authorization === null)).toBe(true);
      expect([...entries.keys()].every(key => !key.includes('private-user-token'))).toBe(true);
      expect(log.mock.calls.filter(call => call[0] === 'simkl.calendar.cache')
        .map(call => (call[1] as { event: string }).event))
        .toEqual(['MISS', 'STORE', 'HIT', 'MISS', 'STORE', 'HIT', 'MISS', 'STORE']);
    } finally {
      globalThis.fetch = originalFetch;
      if (originalCaches) Object.defineProperty(globalThis, 'caches', originalCaches);
      else delete (globalThis as typeof globalThis & { caches?: CacheStorage }).caches;
      log.mockRestore();
      warn.mockRestore();
    }
  });
});

describe('issue #46: calendar time zones', () => {
  const entry = (id: number, date: string) => ({ simkl_id: id, date, episode: { season: 1, episode: 1 } });
  const payload = (...dates: string[]) => ({
    calendar: dates.map((date, i) => entry(100 + i, date)),
    metadata: Object.fromEntries(dates.map((_, i) => [String(100 + i), { title: `Show ${i}` }])),
  });

  test('today in Sao Paulo evening is still the local date; tomorrow is the next date', async () => {
    const now = new Date('2026-10-21T01:30:00Z'); // Oct 20, 22:30 in Sao Paulo
    const data = payload('2026-10-20T02:59:59Z', '2026-10-20T03:00:00Z',
      '2026-10-21T02:59:59Z', '2026-10-21T03:00:00Z');
    const client = { request: async () => data } as any;
    expect(resolveSimklCalendarDay('today', 'America/Sao_Paulo', now).day).toBe('2026-10-20');
    const today = await getAiringItems(client, 'tv', 'today', 'time', now, 'America/Sao_Paulo');
    expect(today.map(item => item.date)).toEqual(['2026-10-20T03:00:00Z', '2026-10-21T02:59:59Z']);
    const tomorrow = await getAiringItems(client, 'tv', 'tomorrow', 'time', now, 'America/Sao_Paulo');
    expect(tomorrow.map(item => item.date)).toEqual(['2026-10-21T03:00:00Z']);
  });

  test('positive UTC offset uses local today even when UTC still says yesterday', async () => {
    const now = new Date('2026-10-20T16:30:00Z'); // Oct 21, 01:30 in Tokyo
    const range = resolveSimklCalendarDay('today', 'Asia/Tokyo', now);
    expect(range.day).toBe('2026-10-21');
    expect(new Date(range.start).toISOString()).toBe('2026-10-20T15:00:00.000Z');
    expect(new Date(range.end).toISOString()).toBe('2026-10-21T15:00:00.000Z');
    const items = await getAiringItems({ request: async () =>
      payload('2026-10-20T14:59:59Z', '2026-10-20T15:00:00Z',
        '2026-10-21T14:59:59Z', '2026-10-21T15:00:00Z') } as any,
    'anime', 'today', 'time', now, 'Asia/Tokyo');
    expect(items.map(item => item.date)).toEqual(['2026-10-20T15:00:00Z', '2026-10-21T14:59:59Z']);
  });

  test.each([
    ['08-03-2026', '2026-03-08T05:00:00.000Z', '2026-03-09T04:00:00.000Z', 23],
    ['01-11-2026', '2026-11-01T04:00:00.000Z', '2026-11-02T05:00:00.000Z', 25],
  ])('DST transition %s has its true local-day boundaries', (date, start, end, hours) => {
    const interval = resolveSimklCalendarDay(date, 'America/New_York');
    expect(new Date(interval.start).toISOString()).toBe(start);
    expect(new Date(interval.end).toISOString()).toBe(end);
    expect((interval.end - interval.start) / 3_600_000).toBe(hours);
  });

  test('DST fall-back includes both repeated local 01:30 airings', async () => {
    const items = await getAiringItems({ request: async () =>
      payload('2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z') } as any,
    'tv', '01-11-2026', 'time', new Date(), 'America/New_York');
    expect(items).toHaveLength(2);
  });

  test('explicit date fetches both UTC month archives across a local day boundary', async () => {
    const requests: string[] = [];
    const byPath = {
      'https://data.simkl.in/calendar/v2/2026/10/tv.json': payload('2026-10-31T03:00:00Z'),
      'https://data.simkl.in/calendar/v2/2026/11/tv.json': payload('2026-11-01T02:59:59Z', '2026-11-01T03:00:00Z'),
    };
    const client = { request: async (path: string) => {
      requests.push(path);
      return byPath[path as keyof typeof byPath];
    } } as any;
    const interval = resolveSimklCalendarDay('31-10-2026', 'America/Sao_Paulo');
    expect(simklCalendarPaths('tv', '31-10-2026', interval)).toEqual(Object.keys(byPath));
    const items = await getAiringItems(client, 'tv', '31-10-2026', 'time', new Date(), 'America/Sao_Paulo');
    expect(requests).toEqual(Object.keys(byPath));
    expect(items.map(item => item.date)).toEqual(['2026-10-31T03:00:00Z', '2026-11-01T02:59:59Z']);
  });

  test('relative days crossing a UTC month use rolling and both archives, without duplicate sessions', async () => {
    const interval = resolveSimklCalendarDay('today', 'America/Sao_Paulo', new Date('2026-10-31T15:00:00Z'));
    expect(simklCalendarPaths('tv', 'today', interval)).toEqual([
      'https://data.simkl.in/calendar/v2/tv.json',
      'https://data.simkl.in/calendar/v2/2026/10/tv.json',
      'https://data.simkl.in/calendar/v2/2026/11/tv.json',
    ]);
    const items = await getAiringItems({ request: async () =>
      payload('2026-11-01T01:00:00Z') } as any,
    'tv', 'today', 'time', new Date('2026-10-31T15:00:00Z'), 'America/Sao_Paulo');
    expect(items).toHaveLength(1);
  });

  test('default UTC keeps the legacy explicit-date behavior', async () => {
    const items = await getAiringItems({ request: async () =>
      payload('2026-08-22T00:00:00Z', '2026-08-23T00:00:00Z') } as any,
    'anime', '22-08-2026');
    expect(items.map(item => item.date)).toEqual(['2026-08-22T00:00:00Z']);
  });

  test.each([
    ['31-02-2026', 'UTC', 'Invalid calendar date'],
    ['29-02-2026', 'UTC', 'Invalid calendar date'],
    ['2026-10-20', 'UTC', 'Invalid calendar date'],
    ['today', 'Invalid/Somewhere', 'Invalid calendar time zone'],
    ['today', '+03:00', 'Invalid calendar time zone'],
  ])('rejects invalid date or IANA zone before fetching: %s / %s', async (date, timeZone, message) => {
    let calls = 0;
    await expect(getAiringItems({ request: async () => { calls++; return payload(); } } as any,
      'tv', date, 'time', new Date('2026-10-20T12:00:00Z'), timeZone)).rejects.toThrow(message);
    expect(calls).toBe(0);
  });
});

test('calendar keeps logo fragments from the shared metadata and prints a direct link', async () => {
  const logo = '21/211156199585feae79';
  const data = {
    calendar: [
      { simkl_id: 1, date: '2026-08-22T17:00:00Z' },
      { simkl_id: 2, date: '2026-08-22T18:00:00Z' },
      { simkl_id: 3, date: '2026-08-22T19:00:00Z' },
    ],
    metadata: { '1': { title: 'One', logo }, '2': { title: 'Two', logo: null }, '3': { title: 'Three' } },
  };
  const client = { request: async () => data } as any;
  const items = await getAiringItems(client, 'tv', '22-08-2026', 'time', new Date('2026-08-22T10:00:00Z'));
  expect(items[0].logo).toBe(logo);
  expect(items[1].logo).toBeNull();
  expect(items[2]).not.toHaveProperty('logo');
  const result = await formatAiringTool(client, 'tv', { date: '22-08-2026' });
  expect(result.content[0].text).toContain(`https://simkl.in/logos/${logo}_w.avif`);
});
