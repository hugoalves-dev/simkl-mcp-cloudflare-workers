import { dashboard } from './statistics';
import { App, applyDocumentTheme, applyHostStyleVariables, type McpUiHostContext } from '@modelcontextprotocol/ext-apps';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  bestTools, listsResult, calendarResult, detailTools, episodeResult, episodeTools, genreTools, LIBRARY_PAGE_SIZE, libraryTool, mediaResult,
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

async function run(message: string, action: () => Promise<void>, retry?: () => void) {
  if (!connected || busy) return;
  setBusy(true);
  say(message);
  try {
    await action();
  } catch (error) {
    say(error instanceof ToolError ? error.message : 'The host could not complete this Simkl request.');
    if(retry)status.append(button('Retry',retry));
  } finally {
    setBusy(false);
  }
}

class ToolError extends Error {}

async function callResult(request: ToolCall) {
  const result = await app.callServerTool(request);
  if (result.isError) throw new ToolError(responseError(result));
  return result;
}

async function call(request: ToolCall) {
  return (await callResult(request)).structuredContent;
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

function renderStats(raw: unknown) {
  const { metrics, groups, overview, duration, format } = dashboard(raw, locale);
  const pt = locale?.startsWith('pt');
  const labels: Record<string, string> = pt
    ? {
        watching: 'Assistindo',
        completed: 'Concluídos',
        plantowatch: 'Quero assistir',
        hold: 'Em pausa',
        dropped: 'Abandonados',
      }
    : statusLabels;
  const grid = element('div', undefined, 'tiles kpis');
  for (const [label, value] of overview) {
    const tile = element('article', label, 'metric-card');
    tile.append(element('strong', value));
    grid.append(tile);
  }
  const chart = (heading: string, rows: [string, number | undefined][], time = false) => {
    const box = element('section', undefined, 'metric-card');
    box.append(element('h2', heading));
    const numbers = rows.map(([, n]) => n ?? 0);
    const scale = time ? numbers.reduce((a, b) => a + b, 0) : Math.max(...numbers);
    for (const [label, value] of rows) {
      if (value === undefined) continue;
      const line = element('p', label);
      line.append(element('b', time ? duration(value) : format(value)));
      const bar = element('div', undefined, 'metric-bar');
      const fill = element('span');
      fill.style.width = (scale ? (100 * value) / scale : 0) + '%';
      bar.setAttribute('aria-hidden', 'true');
      bar.append(fill);
      box.append(line, bar);
    }
    return box;
  };
  const names: Record<string, string> = {
    anime: 'Anime',
    tv: pt ? 'Séries' : 'TV shows',
    movies: pt ? 'Filmes' : 'Movies',
  };
  const sections = element('div', undefined, 'tiles');
  for (const g of groups)
    if (g.statuses.some((s) => s.count !== undefined))
      sections.append(
        chart(
          names[g.key],
          g.statuses.map((s) => [labels[s.status], s.count]),
        ),
      );
  const extra = element('details');
  extra.append(element('summary', pt ? 'Todas as estatísticas' : 'All statistics'));
  for (const m of metrics)
    extra.append(element('p', m.label + ' · ' + (typeof m.value === 'number' ? format(m.value) : m.value)));
  cards.replaceChildren(grid);
  if (groups.some((g) => g.minutes !== undefined))
    cards.append(
      chart(
        pt ? 'Tempo por categoria' : 'Watch time by category',
        groups.map((g) => [names[g.key], g.minutes]),
        true,
      ),
    );
  cards.append(sections, extra);
  detail.hidden = true;
  say(
    metrics.length
      ? pt
        ? '— indica dados indisponíveis'
        : '— means unavailable'
      : pt
        ? 'Sem estatísticas.'
        : 'No statistics available.',
  );
}

function renderCalendar(raw: unknown, request: ToolCall) {
  const initial = calendarResult.parse(raw);
  const zone = String(request.arguments.timeZone || timeZone || 'UTC');
  const local = new Intl.DateTimeFormat('sv-SE', { timeZone: zone });
  const clock = new Intl.DateTimeFormat(locale, { timeZone: zone, timeStyle: 'short' });
  const heading = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', dateStyle: 'medium' });
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const day = (s: string) => new Date(s + 'T12:00:00Z');
  const shift = (d: Date, n: number) => new Date(+d + n * 86400000);
  const today = () => local.format(new Date());
  const requested = String(initial.date ?? request.arguments.date ?? 'today');
  const date = element('input');
  date.type = 'date';
  date.setAttribute('aria-label', 'Calendar day');
  date.value = /^\d{2}-\d{2}-\d{4}$/.test(requested)
    ? requested.split('-').reverse().join('-')
    : requested === 'tomorrow'
      ? iso(shift(day(today()), 1))
      : requested;
  if (!date.value) date.value = today();
  const range = element('select');
  range.setAttribute('aria-label', 'Calendar range');
  addOptions(range, [
    ['day', 'Day'],
    ['week', 'Week'],
    ['month', 'Month'],
  ]);
  const source = element('select');
  source.setAttribute('aria-label', 'Media type');
  addOptions(source, [
    ['anime', 'Anime'],
    ['shows', 'TV'],
  ]);
  source.value = request.name.endsWith('_anime') || initial.items[0]?.type === 'anime' ? 'anime' : 'shows';
  const followed = element('input');
  followed.type = 'checkbox';
  const label = element('label', 'On my watchlist (all statuses)', 'toggle');
  label.prepend(followed);
  const title = element('h2');
  const cache = new Map<string, typeof initial.items>();
  const key = (value: string) => source.value + value;
  // An initial tool call without a zone uses UTC on the server.
  if (request.arguments.timeZone || zone === 'UTC') cache.set(key(date.value), initial.items);
  const watchlists = new Map<string, { ids: Set<number>; partial: boolean }>();
  const days = () => {
    const start = day(date.value);
    if (range.value === 'week') start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
    if (range.value === 'month') start.setUTCDate(1);
    const end = new Date(start);
    if (range.value === 'month') end.setUTCMonth(end.getUTCMonth() + 1);
    else end.setUTCDate(start.getUTCDate() + (range.value === 'week' ? 7 : 1));
    return Array.from({ length: (+end - +start) / 86400000 }, (_, i) => iso(shift(start, i)));
  };
  function update() {
    if (!date.value) return;
    void run(
      'Loading calendar…',
      async () => {
        const interval = days();
        const rows = new Map<string, (typeof initial.items)[number]>();
        for (const value of interval) {
          let items = cache.get(key(value));
          if (!items) {
            const result = await call({
              name: 'simkl_get_airing_' + source.value,
              arguments: { ...request.arguments, date: value.split('-').reverse().join('-'), timeZone: zone },
            });
            items = calendarResult.parse(result).items;
            if (cache.size >= 93) cache.delete(cache.keys().next().value!);
            cache.set(key(value), items);
          }
          for (const row of items) rows.set([row.id, row.date, row.season, row.episode].join(':'), row);
        }
        let ids = new Set<number>();
        let partial = false;
        if (followed.checked) {
          const cached = watchlists.get(source.value);
          if (cached) {
            ids = cached.ids;
            partial = cached.partial;
          } else {
            let offset = 0;
            for (let page = 0; page < 10; page++) {
              const result = mediaResult.parse(
                await call({ name: libraryTool, arguments: { type: source.value, limit: 100, offset } }),
              );
              result.items.forEach((item) => ids.add(item.id));
              partial = result.next !== undefined;
              if (result.next === undefined || result.next <= offset) break;
              offset = result.next;
            }
            watchlists.set(source.value, { ids, partial });
          }
        }
        const items = [...rows.values()].filter((item) => !followed.checked || ids.has(item.id));
        items.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
        title.textContent = heading.formatRange(day(interval[0]), day(interval.at(-1)!)) + ' · ' + zone;
        cards.replaceChildren();
        let previous = '';
        for (const item of items) {
          const instant = new Date(item.date);
          const timed = item.date.includes('T') && Number.isFinite(+instant);
          const group = timed ? local.format(instant) : item.date.slice(0, 10);
          if (group !== previous && (interval.length > 1 || group !== interval[0])) {
            cards.append(
              element('h3', Number.isFinite(+day(group)) ? heading.format(day(group)) : 'Date unknown'),
            );
            previous = group;
          }
          const row = element('article', undefined, 'airing');
          const info = element('div');
          const episode = item.episode === undefined ? undefined : 'Episode ' + item.episode;
          const open = button(item.title, () => {
            const controls = [...detail.childNodes];
            void run('Loading title…', async () => {
              const result = mediaResult.parse(
                await call({ name: detailTools[item.type], arguments: { id: String(item.id) } }),
              );
              if (!result.items.length) throw new ToolError('Title unavailable.');
              renderDetail(result.items[0]);
              detail.prepend(
                button('← Calendar', () => {
                  detail.replaceChildren(...controls);
                  activeDetail = undefined;
                  say('');
                  open.focus();
                }),
              );
              say('');
            });
          });
          open.className = 'card-link';
          const description = [
            item.season === 0
              ? 'Special'
              : item.season !== undefined
                ? 'Season ' + item.season
                : !episode
                  ? 'Release'
                  : '',
            episode,
            item.episodeTitle?.trim().toLowerCase() !== episode?.toLowerCase() ? item.episodeTitle : '',
          ]
            .filter(Boolean)
            .join(' · ');
          info.append(open, element('p', description));
          row.append(element('time', timed ? clock.format(instant) : 'Time TBA'), info);
          cards.append(row);
        }
        say(
          (items.length ? items.length + ' airings' : 'No airings for this range.') +
            (partial ? ' · Partial watchlist (up to 1,000 titles)' : ''),
        );
      },
      update,
    );
  }
  function move(n: number) {
    if (!date.value) return;
    const d = day(date.value);
    if (range.value === 'month') d.setUTCMonth(d.getUTCMonth() + n, 1);
    else d.setUTCDate(d.getUTCDate() + n * (range.value === 'week' ? 7 : 1));
    date.value = iso(d);
    update();
  }
  const toolbar = element('div', undefined, 'actions');
  const prev = button('←', () => move(-1)),
    nextDay = button('→', () => move(1));
  prev.setAttribute('aria-label', 'Previous');
  nextDay.setAttribute('aria-label', 'Next');
  toolbar.append(
    prev,
    date,
    nextDay,
    button('Today', () => {
      date.value = today();
      update();
    }),
    range,
    source,
    label,
  );
  for (const input of [range, date, source, followed]) input.onchange = update;
  detail.replaceChildren(title, toolbar);
  detail.hidden = false;
  queueMicrotask(update);
}
type Collection = ReturnType<typeof listsResult.parse>['items'][number];
const overviewTool = 'simkl_get_user_custom_lists';
const listTool = 'simkl_get_custom_list';
let overview: Collection[] = [];
let overviewRequest: ToolCall | undefined;
let overviewNext: number | undefined;
let overviewScroll = 0;
let selected: Collection | undefined;
let dirty = false;

function renderLists(raw: unknown, request: ToolCall, append: boolean) {
  const data = raw === overview ? { items: overview, next: overviewNext } : listsResult.parse(raw);
  const page = Number(request.arguments.page ?? 1);
  next = data.next && data.next > page ? data.next : undefined;
  more.hidden = !next;
  detail.hidden = false;
  detail.replaceChildren();
  cards.replaceChildren();
  const actions = element('div', undefined, 'actions');
  const panel = element('div');
  detail.append(actions, panel);
  function form(label: string, submit: (value: string, type: string) => void, value = '', create = false) {
    const input = element('input');
    input.required = true;
    input.placeholder = label;
    input.value = value;
    input.maxLength = 160;
    input.setAttribute('aria-label', label);
    const kind = element('select');
    kind.setAttribute('aria-label', 'List media type');
    addOptions(kind, [
      ['movies', 'Movies'],
      ['tv', 'TV'],
      ['anime', 'Anime'],
    ]);
    const editor = element('form', undefined, 'actions');
    const save = element('button', label);
    editor.append(
      input,
      ...(create ? [kind] : []),
      save,
      button('Cancel', () => panel.replaceChildren()),
    );
    editor.onsubmit = (e) => {
      e.preventDefault();
      if (input.value.trim()) submit(input.value.trim(), kind.value);
    };
    panel.replaceChildren(editor);
    input.focus();
  }
  function confirmAction(label: string, action: () => void) {
    panel.replaceChildren(
      element('p', label + '? This cannot be undone.'),
      button('Confirm', action),
      button('Cancel', () => panel.replaceChildren()),
    );
    panel.querySelector('button')?.focus();
  }
  const home = { name: overviewTool, arguments: { ...overviewRequest?.arguments, page: 1 } };
  function mutate(name: string, args: Record<string, unknown>, target: ToolCall = request) {
    void run('Saving changes…', async () => {
      await call({ name, arguments: args });
      dirty = true;
      const refresh = { ...target, arguments: { ...target.arguments, page: 1 } };
      try {
        renderLists(await call(refresh), refresh, false);
        say('Changes saved. ' + status.textContent);
      } catch {
        say('Saved. Could not reload the collection.');
        status.append(button('Retry', () => void load(refresh)));
      }
    });
  }
  activeCall = request;
  if (request.name !== listTool) {
    selected = undefined;
    dirty = false;
    overviewRequest = request;
    overviewNext = next;
    overview = [...new Map([...(append ? overview : []), ...data.items].map((list) => [list.id, list])).values()];
    actions.append(
      button('Create custom list', () =>
        form(
          'Create private list',
          (name, media_type) => mutate('simkl_create_custom_list', { name, media_type, privacy: 'private' }, home),
          '',
          true,
        ),
      ),
    );
    for (const list of overview) {
      const row = button('', () => {
        overviewScroll = window.scrollY;
        void load({ name: listTool, arguments: { list_id: list.id, page: 1, limit: 24 } });
      });
      row.className = 'collection';
      const copy = element('span');
      copy.append(
        element('strong', list.name),
        element(
          'small',
          [
            list.mediaType,
            list.count !== undefined && list.count + ' titles',
            list.privacy,
            list.pinned && 'Pinned',
            list.permissions?.join(', ') || list.permission || 'Read only',
          ]
            .filter(Boolean)
            .join(' · '),
        ),
      );
      if (list.cover) row.append(thumbnail(list.cover));
      row.append(copy, element('b', '›'));
      cards.append(row);
    }
    say(overview.length ? overview.length + ' collections' : 'No collections yet.');
    return;
  }
  const current = data.items[0];
  const back = button('← Back to collections', () => {
    if (!overviewRequest || dirty) {
      void load(home);
      return;
    }
    renderLists(overview, overviewRequest, false);
    window.scrollTo(0, overviewScroll);
  });
  actions.append(back);
  if (!current || current.id !== Number(request.arguments.list_id)) {
    say('Could not read this collection.');
    more.hidden = true;
    return;
  }
  const previous = append && selected?.id === current.id ? selected : undefined;
  const meta = overview.find((list) => list.id === current.id);
  const permissions = meta?.permissions ?? current.permissions ?? [meta?.permission ?? current.permission];
  const can = (action: string) => permissions.includes('full') || permissions.includes(action);
  const titles = [
    ...new Map(
      [...(previous?.items ?? []), ...(current.items ?? [])].map((item) => [item.type + ':' + item.id, item]),
    ).values(),
  ];
  const unmapped = (previous?.unmapped ?? 0) + (current.unmapped ?? 0);
  selected = { ...current, items: titles, unmapped };
  const list_id = current.id;
  const kind = current.mediaType ?? meta?.mediaType;
  const manual = (current.listType ?? meta?.listType) === 'regular';
  const key = kind === 'tv' ? 'shows' : kind;
  const add = 'simkl_add_custom_list_items';
  const heading = element('h2', current.name);
  heading.tabIndex = -1;
  detail.prepend(heading);
  if (!append) requestAnimationFrame(() => heading.focus());
  if (can('title') && current.listType !== 'recommendations')
    actions.append(
      button('Rename', () =>
        form('Save name', (name) => mutate('simkl_update_custom_list', { list_id, name }), current.name),
      ),
    );
  if (can('full') && current.listType !== 'recommendations')
    actions.append(
      button('Delete list', () =>
        confirmAction('Delete ' + current.name, () => mutate('simkl_delete_custom_list', { list_id }, home)),
      ),
    );
  if (manual && key && can('add'))
    actions.append(
      button('Add title', () =>
        form(
          'Search',
          (q) =>
            void run('Searching…', async () => {
              const result = mediaResult.parse(
                await call({
                  name: searchTool,
                  arguments: { q, type: kind === 'movies' ? 'movie' : kind, limit: 10 },
                }),
              );
              panel.querySelector('section')?.remove();
              const matches = element('section');
              for (const item of result.items)
                if (item.type === kind && !titles.some((t) => t.id === item.id))
                  matches.append(
                    button('Add ' + item.title + (item.year ? ' (' + item.year + ')' : ''), () =>
                      mutate(add, { list_id, [key]: [{ ids: { simkl: item.id } }] }),
                    ),
                  );
              panel.append(matches);
              say(matches.childElementCount ? 'Choose a title.' : 'No new matches.');
            }),
        ),
      ),
    );
  let dragged: number | undefined;
  function move(id: number, position: number) {
    if (key)
      mutate(add, { list_id, allow_reorder: true, [key]: [{ ids: { simkl: id }, user_position: position }] });
  }
  for (const [i, item] of titles.entries()) {
    const row = element('article', undefined, 'collection');
    if (item.poster) row.append(thumbnail(item.poster));
    const copy = element('div');
    const position = item.position ?? i + 1;
    copy.append(element('strong', position + '. ' + item.title + (item.year ? ' (' + item.year + ')' : '')));
    const controls = element('div', undefined, 'actions');
    if (manual && key && kind === item.type) {
      if (can('rearrange')) {
        row.draggable = true;
        row.ondragstart = (e) => {
          dragged = item.id;
          e.dataTransfer?.setData('text/plain', String(item.id));
        };
        row.ondragend = () => {
          dragged = undefined;
        };
        row.ondragover = (e) => e.preventDefault();
        row.ondrop = (e) => {
          e.preventDefault();
          if (dragged && dragged !== item.id) move(dragged, position);
          dragged = undefined;
        };
        if (i > 0) controls.append(button('Move up', () => move(item.id, position - 1)));
        if (i + 1 < titles.length) controls.append(button('Move down', () => move(item.id, position + 1)));
      }
      if (can('delete'))
        controls.append(
          button('Remove', () =>
            confirmAction('Remove ' + item.title, () =>
              mutate('simkl_remove_custom_list_items', { list_id, [key]: [{ ids: { simkl: item.id } }] }),
            ),
          ),
        );
    }
    copy.append(controls);
    row.append(copy);
    cards.append(row);
  }
  say(
    (titles.length
      ? titles.length + ' titles'
      : unmapped || next || current.count
        ? 'No readable titles on this page.'
        : 'This collection is empty.') + (unmapped ? ' · ' + unmapped + ' titles could not be displayed.' : ''),
  );
}

function thumbnail(url: string) {
  const img = element('img');
  img.src = url;
  img.alt = '';
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';
  img.onerror = () => img.remove();
  return img;
}

const writeMessages = {
  applied: 'Change saved to Simkl.',
  rejected: 'Simkl could not match one or more requested items.',
  unconfirmed: 'Simkl did not confirm the change. Check your library before retrying.',
};

function writeMessage(request: ToolCall, outcome: keyof typeof writeMessages, result?: CallToolResult) {
  if (request.name === writeTools.add) {
    const message = result?.content.find(part => part.type === 'text');
    if (message?.type === 'text') return message.text.slice(0, 600);
  }
  return writeMessages[outcome];
}

function showStructured(raw: unknown, request: ToolCall, append = false, result?: CallToolResult) {
  const data = raw as Record<string, unknown> | undefined;
  if (!data || typeof data !== 'object' || typeof data.kind !== 'string') throw new ToolError('Simkl returned an unexpected result.');
  if (data.kind === 'write') {
    say(writeMessage(request, writeResult.parse(data).outcome, result));
    return;
  }
  activeCall = request;
  entries = [];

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
  cards.classList.toggle('stack', ['stats','calendar','lists'].includes(data.kind));
  if (data.kind === 'stats') return renderStats(data);
  if (data.kind === 'calendar') return renderCalendar(data,request);
  if (data.kind === 'lists') return renderLists(data,request,append);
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
  },()=>void load(request,append));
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
    addOptions(statusSelect, item.type === 'movies'
      ? [['plantowatch','Plan to watch'],['completed','Completed'],['dropped','Dropped']]
      : [['watching','Watching'],['plantowatch','Plan to watch'],['hold','On hold'],['completed','Completed'],['dropped','Dropped']]);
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
    const result = await callResult(request);
    const { outcome } = writeResult.parse(result.structuredContent);
    const message = writeMessage(request, outcome, result);
    say(message);
    // Keep the submission recorded because a rejected batch may still have applied some items.
    if (outcome !== 'applied') return;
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
          say(`${message} Library state refreshed.`);
        } else say(`${message} This title is outside the current library view.`);
      } catch { say(`${message} Refresh the library to see the updated state.`); }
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
  const fallback:Record<string,string>={collections:initialArgs.list_id?listTool:overviewTool,statistics:'simkl_my_stats',calendar:'simkl_get_airing_shows'};
  const name = app.getHostContext()?.toolInfo?.tool.name ?? fallback[document.body.dataset.view??''] ?? (library ? libraryTool : searchTool);
  const request = { name, arguments: initialArgs };
  const showError = (message:string) => {
    say(message);
    if ([overviewTool,listTool,'simkl_my_stats','simkl_get_user_stats','simkl_get_airing_anime','simkl_get_airing_shows'].includes(name))
      status.append(button('Retry',()=>void load(request)));
  };
  if (result.isError) return showError(responseError(result));
  try {
    const output = result.structuredContent;
    if (output && typeof output === 'object' && 'kind' in output && (output as {kind?:unknown}).kind !== 'media') showStructured(output, request, false, result);
    else showResults(output, request);
  }
  catch { showError('Simkl returned an unexpected result.'); }
};
app.ontoolcancelled = () => say('The host cancelled this request.');
app.onteardown = async () => {
  connected = false;
  setBusy(false);
  entries = [];
  overview=[];selected=undefined;overviewRequest=undefined;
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
