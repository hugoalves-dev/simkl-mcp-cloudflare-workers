import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { build } from 'esbuild';
import { APP_VIEWS, appAsset } from '../src/apps/contract';

const bundle = await build({
  entryPoints: ['src/apps/browser/index.ts'],
  bundle: true,
  write: false,
  platform: 'browser',
  target: 'es2022',
  minify: true,
  format: 'iife',
});
const script = bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const css = await Bun.file('src/apps/browser/style.css').text();

for (const view of APP_VIEWS) {
  const library = view === 'library';
  const labels = { discovery: 'Simkl Discovery', library: 'Simkl Library', episodes: 'Simkl Episodes', statistics: 'Simkl Statistics', calendar: 'Simkl Calendar', collections: 'Simkl Collections', rewatches: 'Simkl Rewatches' };
  const title = labels[view];
  const showControls = view === 'discovery' || view === 'library';
  const path = `static${appAsset(view)}`;
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>${css}</style></head>
<body data-view="${view}"><main>
<h1>${title}</h1>
<fieldset id="controls" aria-label="Filters" disabled ${showControls ? '' : 'hidden'}>
${library ? '' : '<label>Browse<select id="mode"><option value="search">Search</option><option value="trending">Trending</option><option value="trending-genre">Trending by genre</option><option value="genre">By genre</option><option value="best">Best rated</option></select></label>'}
<label>Media type<select id="type"><option value="">All media</option><option value="tv">TV</option><option value="movies">Movies</option><option value="anime">Anime</option></select></label>
<label>Title<input id="query" type="search" maxlength="160" ${library ? '' : 'required'}></label>
<label ${library ? '' : 'hidden'}><span id="filter-label">Status</span><select id="filter">
${library ? '<option value="">All statuses</option><option value="watching">Watching</option><option value="plantowatch">Plan to watch</option><option value="completed">Completed</option><option value="hold">On hold</option><option value="dropped">Dropped</option>' : ''}
</select></label>
<button type="button" id="apply">${library ? 'Apply filters' : 'Find titles'}</button>
${library ? '<button type="button" id="refresh">Refresh library</button>' : ''}
</fieldset>
<p id="status" role="status">Connecting to Simkl…</p>
<section id="detail" aria-label="Title details" hidden></section>
<section id="cards" aria-label="Titles"></section>
<button type="button" id="more" hidden>Load more</button>
</main><script>${script}</script></body></html>\n`);
}
