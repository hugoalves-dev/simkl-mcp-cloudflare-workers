// bun run build:apps && node tests/apps-browser.mjs
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const host = await build({
  stdin: {
    contents: `
import {AppBridge,PostMessageTransport} from '@modelcontextprotocol/ext-apps/app-bridge';
window.mount=async ({html,initial,name,args,theme,initialResult})=>{
 const frame=document.querySelector('iframe');
 const bridge=new AppBridge(null,{name:'Test host',version:'1.0.0'},{serverTools:{}},{hostContext:{theme,locale:'en-US',timeZone:'America/Sao_Paulo',toolInfo:{id:1,tool:{name,inputSchema:{type:'object'}}}}});
 bridge.oninitialized=async()=>{
 await bridge.sendToolInput({arguments:args});
 await bridge.sendToolResult(initialResult ?? {content:[],structuredContent:initial});
 };
 bridge.oncalltool=window.respond;
 await bridge.connect(new PostMessageTransport(frame.contentWindow,frame.contentWindow));
 frame.srcdoc=html;
}`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
});
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const list = {
  id: 42,
  name: 'Stories from the far side of the Pacific',
  mediaType: 'anime',
  listType: 'regular',
  permissions: ['full'],
  privacy: 'private',
  count: 2,
  pinned: true,
};
const entry = { id: 54, type: 'anime', title: 'A summer under the stars', year: 2024 };
const calendar = {
  kind: 'calendar',
  date: '15-06-2026',
  items: [
    { ...entry, date: '2026-06-15T15:00:00Z', episode: 11, episodeTitle: 'Episode 11' },
    { ...entry, id: 55, title: 'The quiet valley', date: '2026-06-15T23:30:00Z', season: 0, episode: 2 },
  ],
};
const metrics = [];
function flatten(obj, path = []) {
  for (const [k, v] of Object.entries(obj)) {
    const label = [...path, k.replaceAll('_', ' ')];
    if (typeof v === 'object') flatten(v, label);
    else metrics.push({ label: label.join(' / '), value: v });
  }
}
flatten({
  total_mins: 4740,
  watched_last_week: { total_mins: 90 },
  anime: { total_mins: 3000, completed: { count: 10, watched_episodes_count: 120 }, watching: { count: 3 } },
  tv: { total_mins: 1500, completed: { count: 2, watched_episodes_count: 30 }, hold: { count: 0 } },
  movies: { total_mins: 240, completed: { count: 2 }, plantowatch: { count: 5, mins: 720 } },
});
const views = [
  ['statistics', 'simkl_my_stats', { kind: 'stats', metrics }],
  ['calendar', 'simkl_get_airing_anime', calendar],
  [
    'collections',
    'simkl_get_user_custom_lists',
    {
      kind: 'lists',
      items: [list, { id: 43, name: 'Weekend cinema', mediaType: 'movies', privacy: 'public', count: 0 }],
    },
  ],
];
try {
  if (!process.env.BASELINE) {
    const writeName = 'simkl_add_to_watchlist';
    const args = { body: { anime: [{ ids: { simkl: entry.id }, to: 'plantowatch' }] } };
    const html = await readFile('static/mcp-apps/discovery/v1.txt', 'utf8');
    const applied = {
      content: [{ type: 'text', text: 'Saved 1 watchlist change (resulting status: plantowatch).' }],
      structuredContent: { kind: 'write', outcome: 'applied' },
    };
    const calls = [];
    async function mount(options) {
      const page = await browser.newPage({ viewport: { width: 900, height: 640 } });
      await page.setContent(
        '<style>body{margin:0}iframe{width:100%;height:100vh;border:0;display:block}</style><iframe sandbox="allow-scripts allow-forms"></iframe>',
      );
      await page.exposeFunction('respond', (request) => {
        calls.push(request);
        if (request.name === writeName) return applied;
        if (request.name === 'simkl_get_watchlist') {
          return { content: [], structuredContent: { kind: 'media', items: [{ ...entry, status: 'plantowatch' }] } };
        }
        return { content: [], structuredContent: { kind: 'media', items: [entry] } };
      });
      await page.addScriptTag({ content: host.outputFiles[0].text });
      await page.evaluate((opts) => window.mount(opts), { html, theme: 'light', ...options });
      return { page, frame: page.frames()[1] };
    }

    for (const [initialResult, message] of [
      [applied, 'resulting status: plantowatch'],
      [{ content: [], structuredContent: { kind: 'write', outcome: 'rejected' } }, 'could not match'],
      [{ content: [], structuredContent: { kind: 'write', outcome: 'unconfirmed' } }, 'did not confirm'],
      [{ content: [{ type: 'text', text: 'Write failed' }], isError: true }, 'Write failed'],
    ]) {
      const { page, frame } = await mount({ name: writeName, args, initialResult });
      await frame.getByText(new RegExp(message)).waitFor();
      assert.equal(await frame.getByText('Episode explorer').count(), 0);
      assert.equal(await frame.getByText('Retry', { exact: true }).count(), 0);
      assert.deepEqual(calls, []);
      await page.close();
    }

    const { page, frame } = await mount({
      name: 'simkl_search_by_text',
      args: { type: 'anime', q: entry.title },
      initial: { kind: 'media', items: [entry] },
    });
    await frame.getByText(entry.title, { exact: true }).click();
    await frame.getByLabel('Watchlist status').selectOption('plantowatch');
    await frame.getByRole('button', { name: 'Save watchlist status' }).click();
    await frame.getByText(/Library state refreshed/).waitFor();
    assert.deepEqual(calls.filter(call => call.name === writeName).map(call => call.arguments), [args]);
    assert.equal(calls.at(-1).name, 'simkl_get_watchlist');
    assert.equal(await page.locator('iframe').count(), 1);
    if (process.env.WATCHLIST_CAPTURE) {
      await page.screenshot({ path: process.env.WATCHLIST_CAPTURE });
    }
    await page.close();
  }
  for (const width of [360, 320, 400, 640, 960])
    for (const [view, name, initial] of views) {
      const page = await browser.newPage({ viewport: { width, height: 920 } });
      page.setDefaultTimeout(4000);
      page.on('pageerror', console.error);
      page.on('console', (msg) => {
        if (msg.type() === 'error') console.log(msg.text().slice(0, 300));
      });
      await page.setContent(
        '<style>body{margin:0}iframe{width:100%;height:100vh;border:0}</style><iframe sandbox="allow-scripts allow-forms"></iframe>',
      );
      const calls = [];
      let failOnce = true;
      await page.exposeFunction('respond', ({ name, arguments: args }) => {
        calls.push({ name, args });
        if (args.list_id === 43 && failOnce) {
          failOnce = false;
          return { isError: true, content: [{ type: 'text', text: 'Temporary error' }] };
        }
        if (name === 'simkl_get_watchlist')
          return {
            content: [],
            structuredContent: args.offset
              ? { kind: 'media', items: [entry] }
              : { kind: 'media', items: [], next: 100 },
          };
        const second = args.page === 2;
        const structuredContent =
          name === 'simkl_get_custom_list'
            ? {
                kind: 'lists',
                items: [
                  {
                    id: args.list_id,
                    name: list.name,
                    items:
                      args.list_id === 43
                        ? []
                        : second
                          ? [entry, { ...entry, id: 56, title: 'Moonrise' }]
                          : [entry],
                  },
                ],
                next: second || args.list_id === 43 ? undefined : 2,
              }
            : name.includes('airing')
              ? { kind: 'calendar', items: [] }
              : { kind: 'media', items: [entry] };
        return { content: [], structuredContent };
      });
      await page.addScriptTag({ content: host.outputFiles[0].text });
      const html = await readFile((process.env.BASELINE || 'static/mcp-apps') + '/' + view + '/v1.txt', 'utf8');
      await page.evaluate((opts) => window.mount(opts), {
        html,
        initial,
        name,
        args: view === 'calendar' ? { date: calendar.date, timeZone: 'America/Sao_Paulo' } : {},
        theme: width === 640 ? 'dark' : 'light',
      });
      const frame = page.frames()[1];
      await frame.locator('#cards > *').first().waitFor();
      async function check(label) {
        const size = await frame.evaluate(() => ({
          w: document.documentElement.scrollWidth,
          h: document.querySelector('main').offsetHeight,
        }));
        if (!process.env.BASELINE) assert.ok(size.w <= width, view + ' overflow ' + size.w);
        if (process.env.SHOTS && [360, 640].includes(width))
          await page.screenshot({
            path: process.env.SHOTS + '/' + label + '-' + width + '.png',
            clip: { x: 0, y: 0, width, height: Math.min(size.h, 920) },
          });
      }
      await check(view);
      if (!process.env.BASELINE) {
        if (view === 'collections') {
          await frame.getByText('Weekend cinema').click();
          await frame.getByText(/Temporary error/).waitFor();
          await frame.getByText('Retry').click();
          await frame.getByText('This collection is empty.').waitFor();
          assert.equal(await frame.getByText('Rename').count(), 0);
          await frame.getByText('← Back to collections').click();
          calls.length = 0;
          await frame.getByText(list.name).click();
          await frame.getByText(/summer/).waitFor();
          await frame.locator('#more').click();
          await frame.getByText(/Moonrise/).waitFor();
          assert.equal(await frame.getByText(/summer/).count(), 1);
          assert.deepEqual(
            calls.map((c) => c.args.page),
            [1, 2],
          );
          await check('detail');
          await frame.getByText('Move up').click();
          await frame.getByText(/Changes saved/).waitFor();
          assert.equal(calls[2].args.anime[0].user_position, 1);
        } else if (view === 'calendar') {
          assert.equal(await frame.locator('input[type=date]').inputValue(), '2026-06-15');
          assert.equal(await frame.getByText('Episode 11', { exact: true }).count(), 1);
          await frame.getByLabel(/On my watchlist/).check();
          await frame.locator('main[aria-busy=false]').waitFor();
          assert.deepEqual(
            calls.map((c) => c.args.offset),
            [0, 100],
          );
          assert.equal(await frame.locator('.airing').count(), 1);
          await frame.getByText(entry.title).click();
          await frame.getByText('← Calendar').click();
          await frame.getByLabel('Calendar range').selectOption('week');
          await frame.getByLabel('Next', { exact: true }).click();
          await frame.getByText(/No airings/).waitFor();
          assert.equal(calls.at(-1).args.date, '28-06-2026');
          await frame.getByLabel('Calendar range').selectOption('month');
          await frame.locator('main[aria-busy=false]').waitFor();
          assert.equal(calls.filter((c) => c.name.includes('airing')).length, 29);
          await frame.getByLabel('Next', { exact: true }).click();
          await frame.locator('main[aria-busy=false]').waitFor();
          assert.equal(calls.at(-1).args.date, '31-07-2026');
        } else assert.equal(await frame.getByText('150', { exact: true }).count(), 1);
      }
      await page.close();
    }
} finally {
  await browser.close();
}
