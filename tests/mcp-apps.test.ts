import { expect, test } from 'bun:test';
import { EXTENSION_ID, getUiCapability, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { SimklApiError, type SimklClient } from '../src/api/client';
import type { LibraryAdapter } from '../src/library/adapter';
import { APP_VIEWS, appAsset, appUri, episodeResult, libraryTool, mediaResult, searchTool, writeResult, writeTools } from '../src/apps/contract';
import { registerCapabilities } from '../src/register-capabilities';

const sample = { title: '<em>Example show</em>', ids: { simkl: 42 }, year: 2020, poster: '19/19402710cc7c44dab3' };
const settings = { preferences: { spoilers: { hide_episode_titles: true, hide_episode_images: true, hide_episode_descriptions: true, hide_ratings: true } } };

function fixtures(token?: string, watchlistResult?: unknown) {
  const calls: unknown[] = [];
  const library = {
    read: async () => {
      calls.push(['library', token]);
      return {
        shows: [sample, { ...sample, title: 'Second show', ids: { simkl: 43 } }].map(show => ({
          show, status: 'watching', watched_episodes_count: show.ids.simkl === 42 ? 0 : 1, total_episodes_count: 2, next_to_watch: 'S01E02',
          user_rating: 9, memo: { text: 'private memo', is_private: true },
        })),
        movies: [], anime: [],
      };
    },
    getSettings: async (expectedToken: string) => {
      expect(expectedToken).toBe(token);
      return settings;
    },
    refresh: async () => ({ status: 'suppressed', retryAfterSeconds: 30 }),
    write: async (path: string, options: { body?: unknown }) => {
      calls.push([path, options.body, token]);
      if (path === '/sync/add-to-list') {
        if (watchlistResult instanceof Error) throw watchlistResult;
        return watchlistResult ?? { added: options.body, not_found: { shows: [] } };
      }
      if (path === '/sync/history/remove') return { deleted: { episodes: 1 } };
      return { added: { shows: 0 }, not_found: { shows: [{ ids: { simkl: 42 } }] } };
    },
  };
  const client = {
    requestWithMetadata: async (path: string, options: { token?: string; query?: { page?: number } }) => {
      calls.push([path, options.token]);
      if (path === '/tv/episodes/42') {
        return { data: [{ season: 1, episode: 2, title: 'Hidden episode', description: 'Hidden plot', img: 'secret', ratings: { imdb: { rating: 9.5 } } }], headers: {} };
      }
      return {
        data: [{ ...sample, endpoint_type: 'tv', ratings: { simkl: { rating: 9 } } },
          { ...sample, ids: { simkl: 12 }, endpoint_type: 'movies', poster: 'https://other.invalid/tracking' }],
        headers: { rateLimitRemaining: '90' },
        pagination: { page: options.query?.page ?? 1, pageCount: 2, limit: 10, itemCount: 12 },
      };
    },
  };
  return { calls, library: library as unknown as LibraryAdapter, client: client as unknown as SimklClient };
}

async function setup(token?: string, supportsApps = true, watchlistResult?: unknown) {
  const server = new McpServer({ name: 'simkl-fixture', version: '1' });
  const fixturesForAccount = fixtures(token, watchlistResult);
  registerCapabilities(server, fixturesForAccount.client, fixturesForAccount.library, () => token, undefined, undefined,
    view => Bun.file(`static${appAsset(view)}`).text());
  const client = new Client({ name: 'simkl-test-host', version: '1' }, supportsApps ? {
    capabilities: { extensions: { [EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] } } },
  } : undefined);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  return {
    ...fixturesForAccount, client, server,
    call: async (name: string, args: Record<string, unknown>) => await client.callTool({ name, arguments: args }) as CallToolResult,
    close: async () => { await client.close(); await server.close(); },
  };
}

test('standard app descriptors resolve to self-contained, account-independent resources', async () => {
  const host = await setup('fixture-private-token');
  try {
    expect(getUiCapability(host.server.server.getClientCapabilities())?.mimeTypes).toContain(RESOURCE_MIME_TYPE);
    const { tools } = await host.client.listTools();
    const resources = (await host.client.listResources()).resources;
    const toolForView: Record<typeof APP_VIEWS[number], string> = {
      discovery: searchTool, library: libraryTool, episodes: 'simkl_get_show_episodes', statistics: 'simkl_my_stats',
      calendar: 'simkl_get_airing_anime', collections: 'simkl_get_user_custom_lists', rewatches: 'simkl_get_rewatches',
    };
    for (const view of APP_VIEWS) {
      const uri = appUri(view);
      const tool = tools.find(t => t.name === toolForView[view])!;
      expect(tool._meta?.ui).toEqual({ resourceUri: uri });
      expect(tool.outputSchema?.properties?.kind).toBeDefined();
      expect(resources.find(row => row.uri === uri)?.mimeType).toBe(RESOURCE_MIME_TYPE);
      const { contents: [resource] } = await host.client.readResource({ uri });
      expect(resource?.mimeType).toBe(RESOURCE_MIME_TYPE);
      expect(resource?._meta?.ui).toEqual({ csp: { resourceDomains: ['https://simkl.in'], connectDomains: [] } });
      expect(resource?.text).toContain(`data-view="${view}"`);
      expect(resource?.text).toContain('<script>');
      expect(resource?.text).not.toContain('fixture-private-token');
      expect(resource?.text).not.toMatch(/<(script|link)\b[^>]+(?:src|href)=/i);
    }
    expect(host.calls).toEqual([]);
  } finally { await host.close(); }
});

test('legacy clients keep text and app results preserve pagination, spoilers and artwork policy', async () => {
  const host = await setup('legacy-token', false);
  try {
    expect(getUiCapability(host.server.server.getClientCapabilities())).toBeUndefined();
    const search = await host.call(searchTool, { type: 'all', q: 'example', page: 1, limit: 10 });
    expect(search.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('https://simkl.com/tv/42') });
    expect(search._meta?.simklRateLimitRemaining).toBe('90');
    const data = mediaResult.parse(search.structuredContent);
    expect(data.next).toBe(2);
    expect(data.items[0]).toMatchObject({ id: 42, type: 'tv', poster: 'https://simkl.in/posters/19/19402710cc7c44dab3_m.webp' });
    expect(data.items[0]?.rating).toBeUndefined();
    expect(data.items[1]?.poster).toBeUndefined();
    const pageTwo = await host.call(searchTool, { type: 'all', q: 'example', page: 2, limit: 10 });
    expect(mediaResult.parse(pageTwo.structuredContent).next).toBeUndefined();
    const episodes = await host.call('simkl_get_show_episodes', { id: '42' });
    expect(episodeResult.parse(episodes.structuredContent).items).toEqual([{ season: 1, number: 2 }]);
    expect(JSON.stringify(episodes)).not.toMatch(/Hidden episode|Hidden plot|secret|9\.5/);
  } finally { await host.close(); }
});

test('library filters and writes use authenticated services and expose accurate outcomes', async () => {
  const host = await setup('account-a');
  const anonymous = await setup();
  try {
    const page = await host.call(libraryTool, { type: 'shows', status: 'watching', limit: 1 });
    expect(mediaResult.parse(page.structuredContent)).toMatchObject({ kind: 'media', items: [{ id: 42, watched: 0, total: 2 }], next: 1 });
    expect(JSON.stringify(page)).not.toContain('private memo');
    expect(JSON.stringify(page)).not.toContain('9/10');
    const second = await host.call(libraryTool, { limit: 1, offset: 1, title: 'show' });
    expect(mediaResult.parse(second.structuredContent).items[0]).toMatchObject({ id: 43, rating: 9 });

    const add = { body: { shows: [{ ids: { simkl: 42 }, to: 'plantowatch' }] } };
    const accepted = await host.call(writeTools.add, add);
    expect(writeResult.parse(accepted.structuredContent).outcome).toBe('applied');
    const found = await host.call(writeTools.watched, { shows: [{ ids: { simkl: 42 }, seasons: [{ number: 1, episodes: [{ number: 2 }] }] }] });
    expect(writeResult.parse(found.structuredContent).outcome).toBe('rejected');
    const removed = await host.call(writeTools.removeHistory, { episodes: [{ ids: { tvdb: '23' } }] });
    expect(removed.structuredContent).toEqual({ kind: 'write', outcome: 'applied' });
    expect(host.calls).toContainEqual(['/sync/add-to-list', add.body, 'account-a']);
    const refresh = await host.call('simkl_refresh_library', {});
    expect(refresh.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('Retry in 30 seconds') });

    for (const [name, args] of [[libraryTool, {}], [writeTools.add, add]] as const) {
      const result = await anonymous.call(name, args);
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
    }
    expect(anonymous.calls).toEqual([]);
  } finally { await host.close(); await anonymous.close(); }
});

test('canonical mutations are model-callable without an app resource', async () => {
  const host = await setup('account-a');
  try {
    const tools = (await host.client.listTools()).tools;
    const mutations = tools.filter(tool => !tool.annotations?.readOnlyHint &&
      /^(simkl_(?:start|pause|stop|mark|add|remove|edit|create|update|delete)_)/.test(tool.name));
    expect(mutations.length).toBeGreaterThan(15);
    for (const tool of mutations) expect(tool._meta?.ui).toBeUndefined();
    for (const name of Object.values(writeTools)) {
      expect(tools.find(tool => tool.name === name)?.outputSchema?.properties?.outcome).toBeDefined();
    }
  } finally { await host.close(); }
});

test('a known anime ID needs one watchlist mutation, with no discovery or library read', async () => {
  const host = await setup('account-a');
  try {
    const body = { anime: [{ ids: { simkl: 38243 }, to: 'plantowatch' }] };
    const result = await host.call(writeTools.add, { body });
    expect(result.structuredContent).toEqual({ kind: 'write', outcome: 'applied' });
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('1 plantowatch') });
    expect(host.calls).toEqual([['/sync/add-to-list', body, 'account-a']]);
  } finally { await host.close(); }
});

test('watchlist destinations are advertised and validated on every item', async () => {
  const host = await setup('account-a');
  try {
    const tool = (await host.client.listTools()).tools.find(tool => tool.name === writeTools.add);
    const bodySchema = tool?.inputSchema.properties?.body as {
      properties: Record<string, { items: { required: string[]; properties: { to: { enum: string[] } } } }>;
    };
    expect(bodySchema.properties.to).toBeUndefined();
    for (const bucket of ['movies', 'shows', 'anime']) {
      const schema = bodySchema.properties[bucket]!.items;
      expect(schema.required).toContain('to');
      expect(schema.properties.to.enum).toEqual(['watching', 'plantowatch', 'hold', 'completed', 'dropped']);
    }
    const item = { ids: { simkl: 42 } };
    for (const body of [
      { to: 'plantowatch', anime: [item] },
      { anime: [item] },
      { shows: [{ ...item, to: 'invalid' }] },
      { movies: [{ ...item, to: 'completed' }], anime: [item] },
      { anime: [] },
    ]) {
      expect((await host.call(writeTools.add, { body })).isError).toBe(true);
    }
    expect(host.calls).toEqual([]);
    const body = {
      movies: [{ ids: { imdb: 'tt1375666' }, to: 'completed' }],
      shows: [{ title: 'Example', year: 2020, to: 'hold' }],
      anime: [{ ids: { mal: '38000' }, to: 'plantowatch' }],
    };
    expect((await host.call(writeTools.add, { body })).isError).toBeUndefined();
    expect(host.calls).toEqual([['/sync/add-to-list', body, 'account-a']]);
  } finally { await host.close(); }
});

test('legacy watchlist text reports stored statuses and partial failure', async () => {
  const host = await setup('account-a', false, {
    added: { movies: [{ to: 'watching' }], shows: [{ to: 'watching' }] },
    not_found: { shows: [{ ids: { simkl: 44 } }] },
  });
  try {
    const result = await host.call(writeTools.add, { body: {
      movies: [{ ids: { simkl: 43 }, to: 'watching' }],
      shows: [{ ids: { simkl: 42 }, to: 'completed' }, { ids: { simkl: 44 }, to: 'hold' }],
    } });
    expect(result.structuredContent).toEqual({ kind: 'write', outcome: 'rejected' });
    expect(result.content[0]).toEqual({
      type: 'text',
      text: 'Saved 2 watchlist changes (resulting statuses: 1 completed, 1 watching). Simkl could not match 1 item.',
    });
  } finally { await host.close(); }
});

test('unconfirmed or ambiguous watchlist writes never automatically replay', async () => {
  const body = { anime: [{ ids: { simkl: 38243 }, to: 'plantowatch' }] };
  for (const reply of [{}, new SimklApiError('connection failed', 0, null, {}, true)]) {
    const host = await setup('account-a', true, reply);
    try {
      const result = await host.call(writeTools.add, { body });
      if (reply instanceof Error) {
        expect(result.isError).toBe(true);
        expect(result.content[0]).toMatchObject({ text: expect.stringContaining('Inspect the affected watchlist entries before retrying') });
      } else {
        expect(result.structuredContent).toEqual({ kind: 'write', outcome: 'unconfirmed' });
        expect(result.content[0]).toMatchObject({ text: expect.stringContaining('Simkl did not confirm') });
      }
      expect(host.calls).toEqual([['/sync/add-to-list', body, 'account-a']]);
    } finally { await host.close(); }
  }
});
