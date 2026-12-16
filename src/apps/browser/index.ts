import { App, applyDocumentTheme, applyHostStyleVariables, type McpUiHostContext } from '@modelcontextprotocol/ext-apps';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  bestTools, calendarResult, detailTools, episodeResult, episodeTools, genreTools, LIBRARY_PAGE_SIZE, libraryTool, mediaResult,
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
let activeDetail: Media | undefined;
let next: number | undefined;
let entries: Media[] = [];
let customListEntries: Array<Record<string, unknown>> = [];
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
    const facts = [item.rank !== undefined && `#${item.rank}`, mediaLabels[item.type], item.year, item.status && statusLabels[item.status]];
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
  activeDetail = undefined;
  detail.hidden = true;
  renderCards();
}

function showStructured(raw: unknown, request: ToolCall, append = false) {
  const data = raw as Record<string, unknown> | undefined;
  if (!data || typeof data !== 'object' || typeof data.kind !== 'string') throw new ToolError('Simkl returned an unexpected result.');
  activeCall = request;
  entries = [];
  customListEntries = [];
  activeDetail = undefined;
  more.hidden = true;
  if (data.kind === 'media') return showResults(raw, request);
  if (data.kind === 'episodes') {
    const key = request.name === 'simkl_get_anime_episodes' ? 'anime' : 'shows';
    const rows = episodeResult.parse(data).items;
    detail.replaceChildren(element('h2', 'Episode explorer'));
    renderEpisodes(detail, key, Number(request.arguments.id), rows, data.truncated === true);
    detail.hidden = false; cards.replaceChildren(); say(`${rows.length} episodes`);
    return;
  }
  if (data.kind === 'stats') {
    const metrics = Array.isArray(data.metrics) ? data.metrics as Array<{label:string; value:string|number|boolean}> : [];
    const numeric = metrics.filter(item => typeof item.value === 'number');
    const max = Math.max(1, ...numeric.map(item => item.value as number));
    cards.replaceChildren(...metrics.map(item => {
      const card = element('article', undefined, 'metric-card');
      card.append(element('h2', item.label), element('strong', typeof item.value === 'number' ? new Intl.NumberFormat(locale).format(item.value) : String(item.value)));
      if (typeof item.value === 'number') {
        const bar = element('div', undefined, 'metric-bar');
        bar.setAttribute('role', 'img'); bar.setAttribute('aria-label', `${item.label}: ${item.value}; bar scaled relative to the largest returned metric`);
        const fill = element('span'); fill.style.width = `${Math.max(0, Math.min(100, item.value / max * 100))}%`; bar.append(fill); card.append(bar);
      }
      return card;
    }));
    detail.hidden = true; say(metrics.length ? `${metrics.length} statistics` : 'No statistics available.');
    return;
  }
  if (data.kind === 'calendar') {
    let items = Array.isArray(data.items) ? data.items as Array<Record<string, unknown>> : [];
    const toolbar = element('div', undefined, 'actions');
    const date = element('input'); date.type = 'date'; date.setAttribute('aria-label', 'Calendar day');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
    date.value = today;
    const toToolDate = (iso: string) => { const [year, month, day] = iso.split('-'); return `${day}-${month}-${year}`; };
    const range = element('select'); range.setAttribute('aria-label', 'Calendar range');
    addOptions(range, [['day', 'Day'], ['week', 'Week'], ['month', 'Month']]);
    const followed = element('input'); followed.type = 'checkbox'; followed.setAttribute('aria-label', 'Followed titles only');
    const followedLabel = element('label', 'Followed titles only'); followedLabel.prepend(followed);
    const renderItems = () => cards.replaceChildren(...items.map(item => {
      const row = element('article', undefined, 'card');
      const detailText = [item.date && formatDate(String(item.date)), item.season === 0 ? 'Specials' : item.season !== undefined && `Season ${item.season}`,
        item.episode !== undefined && `Episode ${item.episode}`, item.episodeTitle].filter(Boolean).join(' · ');
      row.append(element('h2', String(item.title ?? 'Unknown title')), element('p', detailText || 'Episode details unavailable'));
      return row;
    }));
    const loadDate = (value: string) => {
      if (!value || busy) return;
      void run('Loading calendar…', async () => {
        const start = new Date(`${value}T12:00:00Z`);
        const countDays = range.value === 'week' ? 7 : range.value === 'month'
          ? new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate() : 1;
        const from = range.value === 'month' ? new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1, 12)) : start;
        const dates = Array.from({ length: countDays }, (_, index) => {
          const day = new Date(from); day.setUTCDate(day.getUTCDate() + index); return day;
        });
        const rows: Array<Record<string, unknown>> = [];
        for (const day of dates) {
          const dayIso = day.toISOString().slice(0, 10);
          const response = await app.callServerTool({ name: request.name, arguments: { ...request.arguments, date: toToolDate(dayIso), ...(timeZone ? { timeZone } : {}) } });
          if (response.isError) throw new ToolError(responseError(response));
          const parsed = calendarResult.parse(response.structuredContent);
          rows.push(...parsed.items);
        }
        const unique = [...new Map(rows.map(row => [`${row.id}:${row.date}:${row.season ?? ''}:${row.episode ?? ''}`, row])).values()];
        if (followed.checked) {
          const type = request.name === 'simkl_get_airing_anime' ? 'anime' : 'shows';
          const response = await app.callServerTool({ name: 'simkl_get_watchlist', arguments: { type, limit: 100 } });
          if (response.isError) throw new ToolError(responseError(response));
          const ids = new Set(mediaResult.parse(response.structuredContent).items.map(row => row.id));
          items = unique.filter(row => ids.has(Number(row.id)));
        } else items = unique;
        renderItems();
        say(items.length ? `${items.length} airings` : 'No airings for this range.');
      });
    };
    const shiftTo = (amount: number) => { const d = new Date(`${today}T12:00:00`); d.setDate(d.getDate() + amount); date.value = d.toISOString().slice(0, 10); loadDate(date.value); };
    const shift = (amount: number) => { const d = new Date(`${date.value}T12:00:00`); d.setDate(d.getDate() + amount); date.value = d.toISOString().slice(0, 10); loadDate(date.value); };
    toolbar.append(range, button('Previous', () => shift(-1)), date, button('Load', () => loadDate(date.value)), button('Next', () => shift(1)),
      button('Today', () => shiftTo(0)), button('Tomorrow', () => shiftTo(1)));
    toolbar.append(followedLabel);
    cards.replaceChildren(...items.map(item => {
      const row = element('article', undefined, 'card');
      const detailText = [item.date && formatDate(String(item.date)), item.season === 0 ? 'Specials' : item.season !== undefined && `Season ${item.season}`,
        item.episode !== undefined && `Episode ${item.episode}`, item.episodeTitle].filter(Boolean).join(' · ');
      row.append(element('h2', String(item.title ?? 'Unknown title')), element('p', detailText || 'Episode details unavailable'));
      return row;
    }));
    detail.replaceChildren(toolbar); detail.hidden = false; say(items.length ? `${items.length} airings` : 'No airings for this day.');
    return;
  }
  if (data.kind === 'lists') {
    const incoming = Array.isArray(data.items) ? data.items as Array<Record<string, unknown>> : [];
    customListEntries = append ? [...customListEntries, ...incoming] : incoming;
    const items = customListEntries;
    next = typeof data.next === 'number' ? data.next : undefined;
    more.hidden = next === undefined;
    const create = element('div', undefined, 'actions');
    create.append(button('Create custom list', () => {
      const name = window.prompt('New custom list name');
      if (!name?.trim()) return;
      const mediaType = window.prompt('List media type: movies, tv, or anime', 'tv');
      if (!mediaType || !['movies', 'tv', 'anime'].includes(mediaType)) return;
      void run('Creating custom list…', async () => { await call({ name: 'simkl_create_custom_list', arguments: { name: name.trim(), media_type: mediaType } }); say('Custom list created. Refresh the list view to see it.'); });
    }));
    cards.replaceChildren(...items.map(item => {
      const row = element('article', undefined, 'card');
      const open = button(String(item.name ?? 'Custom list'), () => void load({ name: 'simkl_get_custom_list', arguments: { list_id: item.id, limit: 24 } }));
      row.append(open, element('p', [item.mediaType, item.privacy, item.pinned && 'Pinned', item.permission].filter(Boolean).join(' · ')));
      if (request.name === 'simkl_get_custom_list') {
        const permissions = Array.isArray(item.permissions) ? item.permissions.map(String) : [];
        const can = (permission: string) => permissions.includes('full') || permissions.includes(permission) || item.permission === 'full' || item.permission === permission;
        const actions = element('div', undefined, 'actions');
        if (can('title')) actions.append(button('Rename', () => {
          const name = window.prompt('Custom list name', String(item.name ?? ''));
          if (name?.trim()) void run('Updating custom list…', async () => { await call({ name: 'simkl_update_custom_list', arguments: { list_id: item.id, name: name.trim() } }); say('Custom list updated.'); });
        }));
        if (can('full')) actions.append(button('Delete list', () => {
          if (window.confirm(`Permanently delete “${String(item.name)}” and its titles? This cannot be undone.`)) {
            void run('Deleting custom list…', async () => { await call({ name: 'simkl_delete_custom_list', arguments: { list_id: item.id } }); say('Custom list deleted.'); cards.replaceChildren(); });
          }
        }));
        if (can('add')) actions.append(button('Add title by Simkl ID', () => {
          const rawId = window.prompt('Simkl title ID'); const simklId = Number(rawId);
          const mediaType = String(item.mediaType ?? 'tv');
          const key = mediaType === 'tv' ? 'shows' : mediaType;
          if (Number.isSafeInteger(simklId) && simklId > 0 && ['shows','movies','anime'].includes(key)) {
            void run('Adding title…', async () => { await call({ name: 'simkl_add_custom_list_items', arguments: { list_id: item.id, [key]: [{ ids: { simkl: simklId } }] } }); say('Title added. Refresh the list to see the change.'); });
          }
        }));
        const titles = Array.isArray(item.items) ? item.items as Array<Record<string, unknown>> : [];
        let draggedTitleId: number | undefined;
        for (const [index, title] of titles.entries()) {
          const titleCard = element('div', undefined, 'list-item');
          titleCard.append(element('span', `${index + 1}. ${String(title.title ?? 'Untitled')}`));
          const titleType = title.type === 'tv' ? 'shows' : title.type === 'movies' ? 'movies' : 'anime';
          const id = Number(title.id);
          if (Number.isSafeInteger(id) && id > 0 && can('delete')) {
            titleCard.append(button('Remove', () => void run('Removing title…', async () => {
              await call({ name: 'simkl_remove_custom_list_items', arguments: { list_id: item.id, [titleType]: [{ ids: { simkl: id } }] } });
              say('Title removed. Refresh the list to see the change.');
            })));
          }
          if (Number.isSafeInteger(id) && id > 0 && can('rearrange')) {
            titleCard.draggable = true;
            titleCard.addEventListener('dragstart', event => {
              draggedTitleId = id;
              event.dataTransfer?.setData('text/plain', String(id));
              if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
            });
            titleCard.addEventListener('dragover', event => event.preventDefault());
            titleCard.addEventListener('drop', event => {
              event.preventDefault();
              const movedId = Number(event.dataTransfer?.getData('text/plain')) || draggedTitleId;
              if (movedId && movedId !== id) void run('Reordering title…', async () => {
                await call({ name: 'simkl_add_custom_list_items', arguments: { list_id: item.id, allow_reorder: true,
                  [titleType]: [{ ids: { simkl: movedId }, user_position: index + 1 }] } });
                say('List order updated. Refresh the list to see the change.');
              });
              draggedTitleId = undefined;
            });
            for (const [label, position] of [['Move up', index], ['Move down', index + 2]] as Array<[string, number]>) {
              if ((label === 'Move up' && index === 0) || (label === 'Move down' && index === titles.length - 1)) continue;
              titleCard.append(button(label, () => void run('Reordering title…', async () => {
                await call({ name: 'simkl_add_custom_list_items', arguments: { list_id: item.id, allow_reorder: true, [titleType]: [{ ids: { simkl: id }, user_position: position }] } });
                say('List order updated. Refresh the list to see the change.');
              })));
            }
          }
          actions.append(titleCard);
        }
        row.append(actions);
      }
      return row;
    }));
    detail.replaceChildren(create); detail.hidden = false;
    detail.hidden = true; say(items.length ? `${items.length} custom lists` : 'No custom lists available.'); return;
  }
  if (data.kind === 'rewatches') {
    const items = Array.isArray(data.items) ? data.items as Array<Record<string, unknown>> : [];
    cards.replaceChildren(...items.map(item => {
      const row = element('article', undefined, 'card');
      row.append(element('h2', String(item.title ?? 'Untitled')), element('p', [item.type, item.status, item.watched !== undefined && item.total !== undefined && `${item.watched}/${item.total} episodes`, item.date].filter(Boolean).join(' · ')));
      const mediaType = item.type === 'tv' ? 'shows' : item.type;
      row.append(button('Resume session', () => void run('Resuming rewatch…', async () => {
        await call({ name: 'simkl_update_rewatch', arguments: { mediaType, ids: { simkl: item.id }, rewatch_id: item.rewatchId, rewatch_status: 'active' } });
        say('Rewatch session resumed.');
      })));
      row.append(button('Mark session completed', () => void run('Updating rewatch…', async () => {
        await call({ name: 'simkl_update_rewatch', arguments: { mediaType, ids: { simkl: item.id }, rewatch_id: item.rewatchId, rewatch_status: 'completed' } });
        say('Rewatch session updated.');
      })));
      row.append(button('Delete this rewatch session', () => {
        if (window.confirm(`Delete the rewatch session for ${String(item.title)}? The original watch history will remain unchanged.`)) {
          void submitWrite({ name: 'simkl_delete_rewatch', arguments: { mediaType: item.type, ids: { simkl: item.id }, rewatch_id: item.rewatchId } });
        }
      }));
      return row;
    }));
    detail.hidden = true; say(items.length ? `${items.length} rewatch sessions` : 'No rewatch sessions.'); return;
  }
  throw new ToolError('Simkl returned an unsupported result.');
}

function load(request: ToolCall, append = false) {
  return run(append ? 'Loading more titles…' : 'Loading titles…', async () => {
    const result = await call(request);
    if (result && typeof result === 'object' && 'kind' in result && (result as {kind?:unknown}).kind !== 'media') showStructured(result, request, append);
    else showResults(result, request, append);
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
  if (mode?.value === 'best') return { name: media === 'anime' ? bestTools.anime : bestTools.tv, arguments: { filter: filter.value } };
  if (mode?.value === 'trending-genre') return { name: 'simkl_get_trending_by_genre', arguments: { type: media, genre: filter.value, maxResults: 24 } };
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
  if (mode?.value === 'best' && type.value === 'movies') type.value = 'tv';
  const genres = [
    ['action', 'Action'], ['comedy', 'Comedy'], ['drama', 'Drama'], ['fantasy', 'Fantasy'],
    ['mystery', 'Mystery'], ['romance', 'Romance'], ['sci-fi', 'Science fiction'],
  ] as Array<[string, string]>;
  addOptions(filter, mode?.value === 'trending'
    ? [['daily', 'Today'], ['weekly', 'This week'], ['monthly', 'This month']]
    : mode?.value === 'best' ? [['all','All time'],['month','This month'],['year','This year'],['voted','Most voted'],['watched','Most watched']]
    : genres);
  document.querySelector('#filter-label')!.textContent = mode?.value === 'trending' ? 'Period' : mode?.value === 'best' ? 'Ranking' : 'Genre';
}

function syncInputs(name?: string) {
  const args = initialArgs;
  if (library) {
    type.value = args.type === 'shows' ? 'tv' : typeof args.type === 'string' ? args.type : '';
    if (typeof args.status === 'string') filter.value = args.status;
    if (typeof args.title === 'string') query.value = args.title;
    return;
  }
  const browseType = (Object.keys(trendingTools) as MediaType[]).find(key => trendingTools[key] === name || genreTools[key] === name
    || (key === 'tv' && bestTools.tv === name) || (key === 'anime' && bestTools.anime === name));
  mode!.value = name === 'simkl_get_trending_by_genre' ? 'trending-genre' : browseType
    ? trendingTools[browseType] === name ? 'trending' : genreTools[browseType] === name ? 'genre' : 'best' : 'search';
  type.value = browseType ?? (args.type === 'movie' ? 'movies' : typeof args.type === 'string' && args.type !== 'all' ? args.type : '');
  if (typeof args.q === 'string') query.value = args.q;
  updateFilters();
  const choice = args.interval ?? args.genre ?? args.filter;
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
  activeDetail = item;
  const title = element('h2', item.title);
  title.tabIndex = -1;
  const poster = element('div', undefined, 'detail-poster');
  if (item.poster) { const image = element('img'); image.src = item.poster; image.alt = `${item.title} poster`; image.loading = 'lazy'; image.referrerPolicy = 'no-referrer'; image.addEventListener('error', () => image.remove(), { once: true }); poster.append(image); }
  const simklPath = item.type === 'tv' ? 'tv' : item.type;
  const link = element('a', 'Open on Simkl'); link.href = `https://simkl.com/${simklPath}/${item.id}/`; link.target = '_blank'; link.rel = 'noopener noreferrer';
  const actions = element('div', undefined, 'actions');
  const episodes = element('section');
  const key = item.type === 'tv' ? 'shows' : item.type;
  const entry = { ids: { simkl: item.id } };
  if (!library) {
    const statusSelect = element('select'); statusSelect.setAttribute('aria-label', 'Watchlist status');
    addOptions(statusSelect, [['watching','Watching'],['plantowatch','Plan to watch'],['hold','On hold'],['completed','Completed'],['dropped','Dropped']]);
    actions.append(statusSelect, button('Save watchlist status', () => void submitWrite({
      name: writeTools.add, arguments: { body: { [key]: [{ ...entry, to: statusSelect.value }] } },
    })));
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
  actions.append(button('Remove rating', () => {
    if (window.confirm(`Remove your rating for ${item.title}?`)) {
      void submitPlainAction({ name: 'simkl_remove_rating', arguments: { body: { [key]: [{ ...entry }] } } }, 'Rating removed.');
    }
  }));
  const memo = element('textarea'); memo.maxLength = 1000; memo.setAttribute('aria-label', 'Memo'); memo.placeholder = 'Add a memo';
  actions.append(memo, button('Save memo', () => void submitPlainAction({ name: 'simkl_edit_memos', arguments: { [key]: [{ ...entry, memo: memo.value }] } }, 'Memo saved.')));
  actions.append(button('Add to favorites', () => void submitPlainAction({ name: 'simkl_add_favorites', arguments: { [key]: [{ ...entry }] } }, 'Added to favorites.')));
  actions.append(button('Remove from favorites', () => {
    if (window.confirm(`Remove ${item.title} from favorites?`)) void submitPlainAction({ name: 'simkl_remove_favorites', arguments: { [key]: [{ ...entry }] } }, 'Removed from favorites.');
  }));
  actions.append(button('Start rewatch', () => void submitPlainAction({
    name: 'simkl_start_rewatch', arguments: { mediaType: key, ids: { simkl: item.id } },
  }, 'Rewatch session started.')));
  detail.replaceChildren(
    title, poster, element('p', [mediaLabels[item.type], item.year, item.status && statusLabels[item.status], item.rating !== undefined && `Simkl ${item.rating}/10`,
      item.watched !== undefined && item.total !== undefined && `${item.watched}/${item.total} episodes`].filter(Boolean).join(' · ')), link,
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
  const chart = element('figure', undefined, 'rating-chart');
  chart.setAttribute('aria-label', 'IMDb episode ratings');
  const selected = new Set<string>();
  const selectionKey = (row: Episode) => `${row.season}:${row.number}`;
  const episodeWrite = (tool: string, episodes: Episode[]) => ({
    name: tool,
    arguments: { [key]: [{ ids: { simkl: id }, seasons: [...new Set(episodes.map(row => row.season))].map(season => ({
      number: season, episodes: episodes.filter(row => row.season === season).map(row => ({ number: row.number })),
    }))}] },
  });
  const render = () => {
    const items = rows.filter(row => row.season === Number(season.value));
    list.replaceChildren(...items.map(row => {
      const li = element('li');
      const checkbox = element('input');
      checkbox.type = 'checkbox'; checkbox.checked = selected.has(selectionKey(row));
      checkbox.setAttribute('aria-label', `Select episode ${row.number}${row.title ? `, ${row.title}` : ''}`);
      checkbox.addEventListener('change', () => checkbox.checked ? selected.add(selectionKey(row)) : selected.delete(selectionKey(row)));
      const subtitle = [row.date && formatDate(row.date), row.rating !== undefined && `IMDb ${row.rating}/10`,
        row.votes !== undefined && `${row.votes} votes`, row.finale && row.finale !== 'Not a finale' && row.finale].filter(Boolean).join(' · ');
      li.append(element('strong', `Episode ${row.number}${row.title ? ` · ${row.title}` : ''}`));
      li.prepend(checkbox);
      if (row.watched) li.append(element('span', 'Watched', 'badge'));
      if (subtitle) li.append(element('p', subtitle));
      if (row.description) li.append(element('p', row.description));
      li.append(writeButton(`Mark episode ${row.number} watched`, episodeWrite(writeTools.watched, [row])));
      if (row.watched) li.append(button(`Remove episode ${row.number} from history`, () => {
        if (window.confirm(`Remove episode ${row.number}${row.title ? `, ${row.title}` : ''} from your watch history? This cannot be undone.`)) {
          void submitWrite(episodeWrite(writeTools.removeHistory, [row]));
        }
      }));
      return li;
    }));
    const rated = items.filter(row => row.rating !== undefined);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', `0 0 ${Math.max(240, items.length * 32)} 140`);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', rated.length ? `IMDb ratings for ${rated.length} episodes with a rating; unrated episodes are omitted` : 'No IMDb episode ratings available');
    const baseline = document.createElementNS(svg.namespaceURI, 'line');
    baseline.setAttribute('x1', '24'); baseline.setAttribute('x2', String(Math.max(224, items.length * 32 - 8)));
    baseline.setAttribute('y1', '116'); baseline.setAttribute('y2', '116'); baseline.setAttribute('class', 'chart-axis');
    svg.append(baseline);
    for (const row of rated) {
      const x = 24 + Math.max(0, items.indexOf(row)) * 32;
      const y = 116 - (row.rating! / 10) * 100;
      const point = document.createElementNS(svg.namespaceURI, 'circle');
      point.setAttribute('cx', String(x)); point.setAttribute('cy', String(y)); point.setAttribute('r', '5'); point.setAttribute('class', 'chart-point');
      point.setAttribute('aria-label', `Episode ${row.number}: IMDb ${row.rating} out of 10`);
      point.setAttribute('role', 'button'); point.setAttribute('tabindex', '0');
      point.setAttribute('aria-pressed', String(selected.has(selectionKey(row))));
      const toggle = () => { selected.has(selectionKey(row)) ? selected.delete(selectionKey(row)) : selected.add(selectionKey(row)); render(); };
      point.addEventListener('click', toggle);
      point.addEventListener('keydown', event => { const keyEvent = event as KeyboardEvent; if (keyEvent.key === 'Enter' || keyEvent.key === ' ') { keyEvent.preventDefault(); toggle(); } });
      const title = document.createElementNS(svg.namespaceURI, 'title'); title.textContent = `Episode ${row.number}: ${row.rating}/10`;
      point.append(title); svg.append(point);
    }
    chart.replaceChildren(element('figcaption', rated.length ? 'IMDb episode ratings (unrated episodes are omitted)' : 'No IMDb episode ratings available'), svg);
    const selectedRows = items.filter(row => selected.has(selectionKey(row)));
    const bulk = element('div', undefined, 'actions');
    bulk.append(button(`Mark selected watched (${selectedRows.length})`, () => {
      if (selectedRows.length) void submitWrite(episodeWrite(writeTools.watched, selectedRows));
    }));
    bulk.append(button(`Remove selected from history (${selectedRows.filter(row => row.watched).length})`, () => {
      const watchedRows = selectedRows.filter(row => row.watched);
      if (watchedRows.length && window.confirm(`Remove ${watchedRows.length} selected watched episode(s) from history? This cannot be undone.`)) {
        void submitWrite(episodeWrite(writeTools.removeHistory, watchedRows));
      }
    }));
    container.replaceChildren(element('h3', 'Episodes'), season,
      ...(truncated ? [element('p', 'Showing the first 1,000 episodes.')] : []), chart, bulk, list);
  };
  season.addEventListener('change', render);
  render();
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
      const args = request.arguments;
      const payload = args.body && typeof args.body === 'object' ? args.body as Record<string, unknown> : args;
      const bucket = ['movies', 'shows', 'anime'].find(key => Array.isArray(payload[key]));
      const first = bucket && Array.isArray(payload[bucket]) ? payload[bucket][0] as Record<string, unknown> : undefined;
      const ids = first?.ids as Record<string, unknown> | undefined;
      const id = Number(ids?.simkl);
      if (bucket && Number.isSafeInteger(id) && id > 0) {
        try {
          const refreshed = mediaResult.parse(await call({ name: libraryTool, arguments: { type: bucket, limit: 100 } }));
          const current = refreshed.items.find(item => item.id === id);
          if (current) {
            entries = entries.map(item => item.id === id ? { ...item, ...current } : item);
            if (activeDetail?.id === id) renderDetail({ ...activeDetail, ...current });
            else if (library) renderCards();
            say('Change saved and library state refreshed.');
          } else say('Change saved. This title is no longer in the current library view.');
        } catch { say('Change saved. Refresh the library to confirm the updated state.'); }
      }
    } else {
      say('Simkl did not confirm the change. Check your library before retrying.');
    }
  });
}

async function submitPlainAction(request: ToolCall, success: string) {
  if (busy) return;
  await run('Saving to Simkl…', async () => {
    const result = await app.callServerTool(request);
    if (result.isError) throw new ToolError(responseError(result));
    say(success);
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
type.addEventListener('change', updateFilters);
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
  try {
    const request = { name, arguments: initialArgs };
    const output = result.structuredContent;
    if (output && typeof output === 'object' && 'kind' in output && (output as {kind?:unknown}).kind !== 'media') showStructured(output, request);
    else showResults(output, request);
  }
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
