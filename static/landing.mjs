const endpoint = document.querySelector('#connection-url');
const copy = document.querySelector('#copy');
const copyStatus = document.querySelector('#copy-status');
const sse = document.querySelector('#sse-url');

endpoint.value = location.origin + '/mcp';
sse.href = location.origin + '/sse';
sse.querySelector('code').textContent = sse.href;
copy.hidden = false;
copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(endpoint.value);
    copyStatus.textContent = 'Endpoint copied.';
  } catch {
    endpoint.focus();
    endpoint.select();
    copyStatus.textContent = 'Automatic copy failed. Copy the selected endpoint manually.';
  }
});

const status = document.querySelector('#catalog-status');
const search = document.querySelector('#search');
const category = document.querySelector('#category');
const retry = document.querySelector('#retry');
const catalog = document.querySelector('#catalog');
const showMore = document.querySelector('#show-more');
const groups = [
  ['tools', 'Tools'],
  ['resources', 'Resources'],
  ['resourceTemplates', 'Resource templates'],
  ['endpoints', 'HTTP endpoints'],
];
const pageSize = 12;
let data;
let limit = pageSize;

function element(tag, value) {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
}

function entry(item) {
  const details = document.createElement('details');
  details.className = 'catalog-entry';
  details.append(element('summary', item.name || item.path));
  for (const value of [item.description || item.purpose, item.uri, item.uriTemplate, item.mimeType, item.authentication]) {
    if (value) details.append(element('p', value));
  }
  if (item.inputSchema) {
    const schema = document.createElement('details');
    schema.className = 'schema';
    schema.append(element('summary', 'Input schema'));
    schema.append(element('pre', JSON.stringify(item.inputSchema, null, 2)));
    details.append(schema);
  }
  return details;
}

function render({ append = false } = {}) {
  if (!append) catalog.replaceChildren();
  for (const option of category.options) {
    if (!option.value) continue;
    const [, title] = groups.find(([key]) => key === option.value);
    option.textContent = `${title} (${data[option.value].length})`;
  }
  const query = search.value.trim().toLowerCase();
  let matches = 0;
  let shown = 0;
  let firstAdded;
  for (const [key, title] of groups) {
    if (category.value && category.value !== key) continue;
    const items = data[key].filter(item => JSON.stringify(item).toLowerCase().includes(query));
    matches += items.length;
    const start = append ? Math.max(0, limit - pageSize - shown) : 0;
    const end = Math.max(0, limit - shown);
    const visible = items.slice(start, end);
    shown += items.length;
    if (!visible.length) continue;
    let section = document.getElementById(`catalog-${key}`);
    if (!section) {
      section = document.createElement('section');
      section.id = `catalog-${key}`;
      section.className = 'catalog-group';
      section.append(element('h3', `${title} (${items.length})`));
      catalog.append(section);
    }
    for (const item of visible) {
      const details = entry(item);
      section.append(details);
      firstAdded ??= details.querySelector('summary');
    }
  }
  status.textContent = matches
    ? `Showing ${Math.min(limit, matches)} of ${matches} capabilities`
    : 'No matching capabilities.';
  showMore.hidden = limit >= matches;
  if (append) firstAdded?.focus();
}

async function load() {
  retry.hidden = true;
  status.textContent = 'Loading capabilities…';
  try {
    const response = await fetch('/capabilities.json', { cache: 'no-cache', credentials: 'omit' });
    if (!response.ok) throw new Error('Catalog unavailable');
    data = await response.json();
    if (!groups.every(([key]) => Array.isArray(data?.[key]) && data[key].every(item => item && typeof item === 'object'))) {
      throw new Error('Invalid catalog');
    }
    render();
    search.disabled = category.disabled = false;
  } catch {
    status.textContent = 'Capabilities could not be loaded. Try again or open the JSON manifest.';
    retry.hidden = false;
  }
}

function filter() {
  limit = pageSize;
  render();
}
search.addEventListener('input', filter);
category.addEventListener('change', filter);
retry.addEventListener('click', load);
showMore.addEventListener('click', () => {
  limit += pageSize;
  render({ append: true });
});
load();
