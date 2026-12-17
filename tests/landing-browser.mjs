// bun run dev --port 3000 --local-upstream localhost
// CHROMIUM=/path/to/chromium node tests/landing-browser.mjs
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const base = process.env.LANDING_URL ?? 'http://localhost:3000';
const origin = new URL(base).origin;
const canonical = 'https://mcp-simkl.hugojava.dev/';
const capture = process.env.LANDING_CAPTURES;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const images = [
  'trending-anime.webp',
  'trending-anime-960.webp',
  'personalized-recommendations.webp',
  'watchlist-tracking-demo.webp',
  'viewing-statistics.webp',
];

try {
  const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  const http = context.request;
  const home = await http.get(base);
  assert.equal(home.status(), 200);
  assert.equal(home.headers()['x-robots-tag'], origin === new URL(canonical).origin ? undefined : 'noindex');
  const html = await home.text();
  assert.ok(html.includes(`rel="canonical" href="${canonical}"`));
  assert.ok(html.includes('Discover anime, movies and TV shows'));
  assert.ok(html.includes('Authorize Simkl'));
  assert.match(html, /<title>Simkl MCP Server/);
  assert.equal(JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]+?)<\/script>/)[1])['@graph'].length, 2);
  const robots = await http.get(origin + '/robots.txt');
  const sitemap = await http.get(origin + '/sitemap.xml');
  for (const response of [robots, sitemap]) assert.equal(response.status(), 200);
  assert.match(robots.headers()['content-type'], /^text\/plain/);
  assert.match(sitemap.headers()['content-type'], /^(application|text)\/xml/);
  assert.ok((await robots.text()).includes(`Sitemap: ${canonical}sitemap.xml`));
  assert.deepEqual((await sitemap.text()).match(/<loc>.*?<\/loc>/g), [`<loc>${canonical}</loc>`]);

  for (const image of images) {
    const response = await http.get(origin + '/screenshots/' + image);
    assert.equal(response.status(), 200);
    assert.match(response.headers()['content-type'], /^image\/webp/);
  }
  for (const path of ['/missing-route', '/screenshots/missing.webp']) {
    assert.equal((await http.get(origin + path)).status(), 404);
  }
  for (const path of ['/health', '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource']) {
    const response = await http.get(origin + path);
    assert.equal(response.status(), 200);
    assert.match(response.headers()['content-type'], /^application\/json/);
  }
  for (const path of ['/mcp', '/sse']) {
    const response = await http.get(origin + path, { headers: { Accept: 'text/event-stream' } });
    assert.equal(response.status(), 401);
    assert.ok(response.headers()['www-authenticate']);
  }
  const callback = await http.get(origin + '/oauth/callback');
  assert.equal(callback.status(), 400);
  const unexpectedRequests = [];
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('request', request => {
    const url = new URL(request.url());
    const pageAsset = ['/', '/landing.css', '/landing.mjs', '/capabilities.json', '/favicon.ico', '/simkl-mcp-logo.webp'].includes(url.pathname);
    if (url.origin !== origin || (!pageAsset && !url.pathname.startsWith('/screenshots/'))) {
      unexpectedRequests.push(request.url());
    }
  });
  await page.route('**/capabilities.json', route => route.fulfill({ status: 503, body: 'Unavailable' }), { times: 1 });
  await page.goto(base);
  const logo = page.getByRole('img', { name: 'Simkl MCP by hugoalves-dev' });
  await logo.waitFor({ state: 'visible' });
  assert.ok(await logo.evaluate(img => img.complete && img.naturalWidth === 192));
  const logoResponse = await http.get(origin + '/simkl-mcp-logo.webp');
  assert.equal(logoResponse.status(), 200);
  assert.match(logoResponse.headers()['content-type'], /^image\/webp/);
  assert.equal((await http.get(origin + '/favicon.ico?v=2')).status(), 200);
  await page.getByRole('status').filter({ hasText: 'Capabilities could not be loaded' }).waitFor();
  await page.getByRole('button', { name: 'Retry loading' }).click();
  const status = page.locator('#catalog-status');
  await status.filter({ hasText: /^Showing 12 of / }).waitFor();
  await page.getByRole('button', { name: 'Show more' }).click();
  await status.filter({ hasText: /^Showing 24 of / }).waitFor();
  await page.getByLabel('Category').selectOption('tools');
  const search = page.getByRole('searchbox');
  await search.fill('simkl_my_stats');
  const stats = page.getByText('simkl_my_stats', { exact: true });
  await stats.click();
  await page.locator('.catalog-entry[open]').getByText('Input schema', { exact: true }).click();
  await page.locator('details[open] details[open] pre').first().waitFor();
  await search.fill('this capability does not exist');
  await status.filter({ hasText: 'No matching capabilities' }).waitFor();

  const endpoint = page.getByLabel('Copy the Streamable HTTP endpoint');
  assert.equal(await endpoint.inputValue(), origin + '/mcp');
  await page.getByRole('button', { name: 'Copy URL' }).click();
  await page.getByText('Endpoint copied.').waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), origin + '/mcp');
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new Error('Clipboard permission denied'); };
  });
  await page.getByRole('button', { name: 'Copy URL' }).click();
  await page.getByText('Automatic copy failed.', { exact: false }).waitFor();
  assert.ok(await endpoint.evaluate(input => input.selectionEnd - input.selectionStart === input.value.length));

  if (capture) await mkdir(capture, { recursive: true });
  for (const [name, width, height, colorScheme] of [
    ['desktop-dark', 1440, 1000, 'dark'],
    ['tablet-dark', 768, 1024, 'dark'],
    ['mobile-dark', 320, 900, 'dark'],
    ['mobile-light', 390, 900, 'light'],
  ]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.goto(base);
    await status.filter({ hasText: /^Showing / }).waitFor();
    await page.locator('img').evaluateAll(async imgs => {
      await Promise.all(imgs.map(async image => {
        image.loading = 'eager';
        await image.decode();
      }));
    });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
    if (capture && name !== 'tablet-dark') {
      await page.screenshot({ path: join(capture, name + '.png'), fullPage: true });
    }
  }
  const markup = '<img src="/unexpected" onerror="alert(1)">';
  await page.route('**/capabilities.json', route => route.fulfill({
    json: { tools: [{ name: markup }], resources: [], resourceTemplates: [], endpoints: [] },
  }), { times: 1 });
  await page.goto(base);
  await page.getByText(markup, { exact: true }).waitFor();
  assert.equal(await page.locator('#catalog img').count(), 0);
  assert.deepEqual(unexpectedRequests, []);
  console.log('Landing smoke passed: routing, SEO, assets, catalog, clipboard and responsive layouts');
} finally {
  await browser.close();
}
