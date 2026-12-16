import { App, applyDocumentTheme, applyHostStyleVariables, type McpUiHostContext } from '@modelcontextprotocol/ext-apps';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  detailTools, episodeResult, episodeTools, genreTools, LIBRARY_PAGE_SIZE, libraryTool, mediaResult,
  SEARCH_PAGE_SIZE, searchTool, trendingTools, writeResult, writeTools, type Episode, type Media, type MediaType,
} from '../contract';

type ToolCall = { name: string; arguments: Record<string, unknown> };
const library = document.body.dataset.view === 'library';
const app = new App({ name: library ? 'Simkl Library' : 'Simkl Discovery', version: '1.0.0' });
const status = document.querySelector<HTMLElement>('#status')!;
const cards = document.querySelector<HTMLElement>('#cards')!;
const detail = document.querySelector<HTMLElement>('#detail')!;
const more = document.querySelector<HTMLButtonElement>('#more')!;
const tools = document.querySelector<HTMLFieldSetElement>('#controls')!;
const mode = document.querySelector<HTMLSelectElement>('#mode');
const type = document.querySelector<HTMLSelectElement>('#type')!;
const query = document.querySelector<HTMLInputElement>('#query')!;
const filter = document.querySelector<HTMLSelectElement>('#filter')!;
const submitted = new Set<string>();
let connected = false;
let busy = false;
let locale: string | undefined;
let timeZone: string | undefined;
let activeCall: ToolCall | undefined;
let next: number | undefined;
let entries: Media[] = [];
let initialArgs: Record<string, unknown> = {};

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label: string, action: () => void) {
  const node = element('button', label);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

function say(message: string) {
  status.textContent = message;
}

function setBusy(value: boolean) {
  busy = value;
  tools.disabled = !connected || busy;
  more.disabled = !connected || busy;
  detail.inert = busy;
  cards.inert = busy;
  document.querySelector('main')?.setAttribute('aria-busy', String(busy));
}

function responseError(result: CallToolResult) {
  const message = result.content.find(part => part.type === 'text');
  return message?.type === 'text' ? message.text.slice(0, 600) : 'Simkl could not complete the request.';
}

async function run(message: string, action: () => Promise<void>) {
  if (!connected || busy) return;
  setBusy(true);
  say(message);
  try {
    await action();
  } catch (error) {
    say(error instanceof ToolError ? error.message : 'The host could not complete this Simkl request.');
  } finally {
    setBusy(false);
  }
}

class ToolError extends Error {}

async function call(request: ToolCall) {
  const result = await app.callServerTool(request);
  if (result.isError) throw new ToolError(responseError(result));
  return result.structuredContent;
}

function updateContext(context: McpUiHostContext) {
  if (context.theme) applyDocumentTheme(context.theme);
  if (context.styles?.variables) applyHostStyleVariables(context.styles.variables);
  if (context.locale) locale = context.locale;
  if (context.timeZone) timeZone = context.timeZone;
}

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone }).format(date);
  } catch {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date);
  }
}

const mediaLabels = { tv: 'TV', movies: 'Movie', anime: 'Anime' };
const statusLabels: Record<string, string> = {
  watching: 'Watching', plantowatch: 'Plan to watch', completed: 'Completed', hold: 'On hold', dropped: 'Dropped',
};

function renderCards() {
  cards.replaceChildren(...entries.map(item => {
    const card = element('article', undefined, 'card');
    const artwork = element('div', undefined, 'artwork');
    if (item.poster) {
      const img = element('img');
      img.alt = '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => img.remove(), { once: true });
      img.src = item.poster;
      artwork.append(img);
    }
    const body = element('div', undefined, 'card-copy');
    const heading = element('h2');
    const open = button(item.title, () => void showDetail(item));
    open.className = 'card-link';
    heading.append(open);
    const facts = [mediaLabels[item.type], item.year, item.status && statusLabels[item.status]];
    if (item.watched !== undefined && item.total !== undefined) facts.push(`${item.watched}/${item.total} episodes`);
    if (item.rating !== undefined) facts.push(`${item.rating}/10`);
    body.append(heading, element('p', facts.filter(Boolean).join(' · ')));
    card.append(artwork, body);
    return card;
  }));
  more.hidden = next === undefined || !activeCall;
  say(entries.length ? `${entries.length} ${entries.length === 1 ? 'title' : 'titles'}` : 'No titles match your filters.');
}

function showResults(raw: unknown, request: ToolCall, append = false) {
  const data = mediaResult.safeParse(raw);
  if (!data.success) throw new ToolError('Simkl returned an unexpected result.');
  const items = append ? [...entries, ...data.data.items] : data.data.items;
  entries = [...new Map(items.map(item => [`${item.type}:${item.id}`, item])).values()];
  next = data.data.next;
  activeCall = request;
  detail.hidden = true;
  renderCards();
}

function load(request: ToolCall, append = false) {
  return run(append ? 'Loading more titles…' : 'Loading titles…', async () => {
    const result = await call(request);
    showResults(result, request, append);
    if (append && more.hidden) requestAnimationFrame(() => cards.querySelector<HTMLButtonElement>('article:last-child button')?.focus());
  });
}

function selectedCall(): ToolCall {
  const media = type.value as MediaType;
  if (library) return {
    name: libraryTool,
    arguments: {
      ...(type.value ? { type: media === 'tv' ? 'shows' : media } : {}),
      ...(filter.value ? { status: filter.value } : {}),
      ...(query.value.trim() ? { title: query.value.trim() } : {}),
      limit: LIBRARY_PAGE_SIZE,
    },
  };
  if (mode?.value === 'trending') return { name: trendingTools[media], arguments: { interval: filter.value } };
  if (mode?.value === 'genre') return {
    name: genreTools[media],
    arguments: {
      genre: filter.value, type: media === 'movies' ? 'movies' : 'all', year: 'all', sort: 'popular-this-month',
      ...(media !== 'movies' ? { network: 'all' } : {}),
      ...(media !== 'anime' ? { country: 'all' } : {}),
      limit: SEARCH_PAGE_SIZE,
    },
  };
  return {
    name: searchTool,
    arguments: { type: media === 'movies' ? 'movie' : type.value || 'all', q: query.value.trim(), limit: SEARCH_PAGE_SIZE },
  };
}

function addOptions(select: HTMLSelectElement, values: Array<[string, string]>) {
  select.replaceChildren(...values.map(([value, text]) => new Option(text, value)));
}

function updateFilters() {
  if (library) return;
  const browse = mode?.value !== 'search';
  query.required = !browse;
  query.closest('label')!.hidden = browse;
  filter.closest('label')!.hidden = !browse;
  type.options[0]!.hidden = browse;
  if (browse && !type.value) type.value = 'tv';
  if (!browse) return;
  const genres = [
    ['action', 'Action'], ['comedy', 'Comedy'], ['drama', 'Drama'], ['fantasy', 'Fantasy'],
    ['mystery', 'Mystery'], ['romance', 'Romance'], ['sci-fi', 'Science fiction'],
  ] as Array<[string, string]>;
  addOptions(filter, mode?.value === 'trending'
    ? [['daily', 'Today'], ['weekly', 'This week'], ['monthly', 'This month']]
    : genres);
  document.querySelector('#filter-label')!.textContent = mode?.value === 'trending' ? 'Period' : 'Genre';
}

function syncInputs(name?: string) {
  const args = initialArgs;
  if (library) {
    type.value = args.type === 'shows' ? 'tv' : typeof args.type === 'string' ? args.type : '';
    if (typeof args.status === 'string') filter.value = args.status;
    if (typeof args.title === 'string') query.value = args.title;
    return;
  }
  const browseType = (Object.keys(trendingTools) as MediaType[]).find(key => trendingTools[key] === name || genreTools[key] === name);
  mode!.value = browseType ? (trendingTools[browseType] === name ? 'trending' : 'genre') : 'search';
  type.value = browseType ?? (args.type === 'movie' ? 'movies' : typeof args.type === 'string' && args.type !== 'all' ? args.type : '');
  if (typeof args.q === 'string') query.value = args.q;
  updateFilters();
  const choice = args.interval ?? args.genre;
  if (typeof choice === 'string' && choice) {
    if (!Array.from(filter.options).some(option => option.value === choice)) filter.add(new Option(choice, choice));
    filter.value = choice;
  }
}

function showDetail(item: Media) {
  return run('Loading title details…', async () => {
    const data = mediaResult.parse(await call({ name: detailTools[item.type], arguments: { id: String(item.id) } }));
    const info = data.items[0];
    if (!info) throw new ToolError('Simkl could not find this title.');
    renderDetail({ ...item, ...info });
    say('');
  });
}

function renderDetail(item: Media) {
  const title = element('h2', item.title);
  title.tabIndex = -1;
  const actions = element('div', undefined, 'actions');
  const episodes = element('section');
  const key = item.type === 'tv' ? 'shows' : item.type;
  const entry = { ids: { simkl: item.id } };
  if (!library) {
    actions.append(writeButton('Add to plan to watch', {
      name: writeTools.add, arguments: { body: { [key]: [{ ...entry, to: 'plantowatch' }] } },
    }));
  }
  if (item.type === 'movies') {
    actions.append(writeButton('Mark movie watched', { name: writeTools.watched, arguments: { movies: [entry] } }));
  } else {
    const name = episodeTools[item.type];
    actions.append(button('Browse episodes', () => void run('Loading episodes…', async () => {
      const data = episodeResult.parse(await call({ name, arguments: { id: String(item.id) } }));
      renderEpisodes(episodes, key, item.id, data.items, data.truncated);
      say('');
    })));
  }
  const ratingSelect = element('select');
  ratingSelect.setAttribute('aria-label', 'Your rating');
  addOptions(ratingSelect, Array.from({ length: 10 }, (_, index) => [String(index + 1), `${index + 1}/10`]));
  ratingSelect.prepend(new Option('Choose rating', '', true, true));
  const rate = button('Save rating', () => {
    if (!ratingSelect.value) {
      say('Choose a rating from 1 to 10.');
      ratingSelect.focus();
      return;
    }
    void submitWrite({ name: writeTools.rate, arguments: { body: { [key]: [{ ...entry, rating: Number(ratingSelect.value) }] } } });
  });
  actions.append(ratingSelect, rate);
  detail.replaceChildren(
    title, element('p', [mediaLabels[item.type], item.year].filter(Boolean).join(' · ')),
    ...(item.overview ? [element('p', item.overview)] : []), actions, episodes,
  );
  detail.hidden = false;
  requestAnimationFrame(() => title.focus());
}

function renderEpisodes(container: HTMLElement, key: string, id: number, rows: Episode[], truncated: boolean) {
  if (!rows.length) {
    container.replaceChildren(element('p', 'No episodes available.'));
    return;
  }
  const season = element('select');
  season.setAttribute('aria-label', 'Season');
  const seasons = [...new Set(rows.map(row => row.season))].sort((a, b) => a - b);
  addOptions(season, seasons.map(value => [String(value), value === 0 ? 'Specials' : `Season ${value}`]));
  const list = element('ol', undefined, 'episodes');
  const render = () => {
    const items = rows.filter(row => row.season === Number(season.value));
    list.replaceChildren(...items.map(row => {
      const li = element('li');
      const subtitle = [row.date && formatDate(row.date), row.rating !== undefined && `${row.rating}/10`].filter(Boolean).join(' · ');
      li.append(element('strong', `Episode ${row.number}${row.title ? ` · ${row.title}` : ''}`));
      if (subtitle) li.append(element('p', subtitle));
      if (row.description) li.append(element('p', row.description));
      li.append(writeButton(`Mark episode ${row.number} watched`, {
        name: writeTools.watched,
        arguments: { [key]: [{ ids: { simkl: id }, seasons: [{ number: row.season, episodes: [{ number: row.number }] }] }] },
      }));
      return li;
    }));
  };
  season.addEventListener('change', render);
  render();
  container.replaceChildren(element('h3', 'Episodes'), season,
    ...(truncated ? [element('p', 'Showing the first 1,000 episodes.')] : []), list);
}

function writeButton(label: string, request: ToolCall) {
  return button(label, () => void submitWrite(request));
}

async function submitWrite(request: ToolCall) {
  const key = JSON.stringify(request);
  if (busy) return;
  if (submitted.has(key)) {
    say('This change was already submitted in this view. Check your library before retrying.');
    return;
  }
  await run('Saving to Simkl…', async () => {
    submitted.add(key);
    const { outcome } = writeResult.parse(await call(request));
    if (outcome === 'rejected') {
      submitted.delete(key);
      say('Simkl could not find the selected title or episode.');
    } else if (outcome === 'applied') {
      say('Change saved to Simkl.');
    } else {
      say('Simkl did not confirm the change. Check your library before retrying.');
    }
  });
}

function applyFilters() {
  if (query.reportValidity()) void load(selectedCall());
}

document.querySelector('#apply')?.addEventListener('click', applyFilters);
query.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing) applyFilters();
});
mode?.addEventListener('change', updateFilters);
more.addEventListener('click', () => {
  if (!activeCall || next === undefined) return;
  const key = library ? 'offset' : 'page';
  void load({ ...activeCall, arguments: { ...activeCall.arguments, [key]: next } }, true);
});
document.querySelector('#refresh')?.addEventListener('click', () => {
  void run('Checking your library…', async () => {
    const result = await app.callServerTool({ name: 'simkl_refresh_library', arguments: {} });
    if (result.isError) throw new ToolError(responseError(result));
    const request = selectedCall();
    const data = await call(request);
    showResults(data, request);
    const text = result.content.find(part => part.type === 'text');
    if (text?.type === 'text') say(text.text);
  });
});

app.onhostcontextchanged = updateContext;
app.ontoolinput = ({ arguments: args }) => {
  initialArgs = args ?? {};
  syncInputs(app.getHostContext()?.toolInfo?.tool.name);
};
app.ontoolresult = result => {
  if (busy) return;
  if (result.isError) {
    say(responseError(result));
    return;
  }
  const name = app.getHostContext()?.toolInfo?.tool.name ?? (library ? libraryTool : searchTool);
  try { showResults(result.structuredContent, { name, arguments: initialArgs }); }
  catch { say('Simkl returned an unexpected result.'); }
};
app.ontoolcancelled = () => say('The host cancelled this request.');
app.onteardown = async () => {
  connected = false;
  setBusy(false);
  entries = [];
  submitted.clear();
  cards.replaceChildren();
  detail.replaceChildren();
  return {};
};

void app.connect().then(() => {
  connected = true;
  updateContext(app.getHostContext() ?? {});
  setBusy(false);
  if (status.textContent === 'Connecting to Simkl…') say('Waiting for results…');
}).catch(() => say('This host could not start the Simkl App.'));
