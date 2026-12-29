const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const PostDate = require('../post-date.js');
const PostView = require('../post-view.js');
const StoreLock = require('../store-lock.js');

class Element {
  constructor(tag) {
    this.tagName = tag; this.children = []; this.parentElement = null;
    this.listeners = {}; this.attrs = {}; this.hidden = false;
    this.style = { setProperty(name, value) { this[name] = value; }, removeProperty(name) { delete this[name]; } };
    this.textContent = ''; this.className = ''; this.scrollTop = 0;
    const classes = new Set();
    this.classList = {
      add: x => classes.add(x), remove: x => classes.delete(x),
      contains: x => classes.has(x), toggle: (x, enabled) => enabled ? classes.add(x) : classes.delete(x)
    };
  }
  append(...nodes) { for (const node of nodes) { if (node.parentElement) node.parentElement.children = node.parentElement.children.filter(x => x !== node); node.parentElement = this; this.children.push(node); } }
  replaceChildren(...nodes) { for (const child of this.children) child.parentElement = null; this.children = []; this.append(...nodes); }
  setAttribute(name, value) { this.attrs[name] = value; }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  contains(node) { return node === this || this.children.some(c => c.contains(node)); }
  get isConnected() { let current = this; while (current.parentElement) current = current.parentElement; return current.tagName === 'body'; }
  getBoundingClientRect() { return { left: 0, right: 300, width: 300, height: 800 }; }
}
function find(node, predicate) {
  if (predicate(node)) return node;
  for (const child of node.children) { const result = find(child, predicate); if (result) return result; }
  return null;
}

function findAll(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node.children) findAll(child, predicate, found);
  return found;
}

// Run feeder.js on a fake Feeder page whose extension storage holds data. page
// holds the colors of Feeder's page where the panel opens.
async function loadPanel(data, { runtime, page = { background: 'rgb(24, 24, 27)', text: 'rgb(228, 228, 231)' }, systemDark = true } = {}) {
  const body = new Element('body'); const sidebar = new Element('aside'); body.append(sidebar);
  const content = new Element('main'); body.append(content);
  Object.assign(content.style, { backgroundColor: page.background, color: page.text });
  const link = new Element('a'); content.append(link); link.style.color = 'rgb(118, 87, 239)';
  const storageListeners = [];
  const chrome = { storage: { local: {
    async get(keys) { const result = {}; for (const key of (Array.isArray(keys) ? keys : [keys])) result[key] = data[key]; return result; },
    async set(value) { Object.assign(data, structuredClone(value)); for (const listener of storageListeners) listener(Object.fromEntries(Object.keys(value).map(k => [k, {}])), 'local'); }
  }, onChanged: { addListener: fn => storageListeners.push(fn) } }, runtime };
  const documentListeners = {};
  const document = { body, documentElement: {}, createElement: tag => new Element(tag), addEventListener(name, fn) { documentListeners[name] = fn; }, querySelectorAll: selector => selector.startsWith('aside') ? [sidebar] : [],
    // The panel covers Feeder's page: both are under any point of the panel.
    // A link in Feeder's list may be the first element there, in its own color.
    elementsFromPoint: () => [find(body, el => el.id === 'sf-workspace'), link, content].filter(Boolean) };
  const context = { document, chrome, PostDate, PostView, StoreLock, Intl, Date, window: { innerWidth: 1280, innerHeight: 800, addEventListener() {} },
    getComputedStyle: el => ({ backgroundColor: el.style.backgroundColor || 'rgba(0, 0, 0, 0)', color: el.style.color || 'rgb(0, 0, 0)' }),
    matchMedia: () => ({ matches: systemDark, addEventListener() {} }), MutationObserver: class { observe() {} }, setTimeout() { return 1; } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'feeder.js'), 'utf8'), context);
  const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };
  await flush();
  const nav = find(sidebar, el => el.id === 'sf-nav'); assert.ok(nav);
  return { body, chrome, flush, nav, sidebar, documentListeners };
}

test('sidebar opens a reading pane, marks a post read, and retains state when reopened', async () => {
  const data = {
    people: [{ url: 'https://www.linkedin.com/in/example/', name: 'Example' }],
    posts: [
      { authorUrl: 'https://www.linkedin.com/in/example/', author: 'Example', url: 'https://www.linkedin.com/feed/update/urn:li:activity:7258046469734400000/', text: 'Example post body' },
      { authorUrl: 'https://www.linkedin.com/in/example/', author: 'Example', url: 'https://www.linkedin.com/feed/update/urn:li:activity:7258046469734400000/', text: 'Example post body', interaction: 'reposted' }
    ]
  };
  const { body, chrome, flush, nav } = await loadPanel(data);
  nav.listeners.click(); await flush();
  assert.equal(find(body, el => el.className === 'sf-more'), null, 'no button when every post is shown');
  const dot = find(body, el => el.className === 'sf-dot'); assert.equal(dot.hidden, false);
  const toggle = () => find(body, el => el.className === 'sf-toggle');
  assert.equal(toggle().title, 'Mark read');
  await toggle().onclick(); await flush();
  assert.equal(find(body, el => el.className === 'sf-dot').hidden, true);
  assert.equal(find(body, el => el.className === 'sf-content'), null, 'the toggle does not open the post');
  assert.equal(toggle().title, 'Mark unread');
  await toggle().onclick(); await flush();
  assert.equal(find(body, el => el.className === 'sf-dot').hidden, false);
  const item = find(body, el => el.className === 'sf-item'); await item.onclick(); await flush();
  assert.equal(find(body, el => el.className === 'sf-dot').hidden, true);
  assert.equal(find(body, el => el.className === 'sf-content').textContent, 'Example post body');
  assert.equal(data.readKeys[PostView.key(data.posts[0])], true);
  assert.equal(data.readKeys[PostView.key(data.posts[1])], true);
  nav.listeners.click(); nav.listeners.click(); await flush();
  assert.equal(find(body, el => el.className === 'sf-dot').hidden, true);
  assert.equal(find(body, el => el.className === 'sf-count').textContent, '', 'opening the post clears the notification');
  assert.equal(find(body, el => el.textContent === 'Remove'), null);
  data.posts.push({ ...data.posts[0], interaction: 'reacted' });
  await chrome.storage.local.set({ posts: data.posts }); await flush();
  assert.equal(find(body, el => el.className === 'sf-count').textContent, '', 'a later interaction does not notify again');
  await find(body, el => el.textContent === 'Mark unread').onclick(); await flush();
  assert.equal(find(body, el => el.className === 'sf-count').textContent, '1');
});

test('shows 50 posts at a time and counts every unread post', async () => {
  const source = 'https://www.linkedin.com/in/example/';
  const post = i => ({ authorUrl: source, author: 'Example', url: `https://www.linkedin.com/feed/update/urn:li:activity:${BigInt(Date.UTC(2026, 11, 1) + i * 3600000) << 22n}/`, text: `Post ${i}` });
  const data = { people: [{ url: source, name: 'Example' }], posts: Array.from({ length: 120 }, (_, i) => post(i)) };
  const { body, flush, nav } = await loadPanel(data);
  assert.equal(find(body, el => el.className === 'sf-count').textContent, '120', 'unread posts not shown yet are counted');
  nav.listeners.click(); await flush();
  const rows = () => findAll(body, el => el.className === 'sf-item');
  const more = () => find(body, el => el.className === 'sf-more');
  assert.equal(find(body, el => el.tagName === 'small').textContent, '120 saved posts');
  assert.equal(rows().length, 50);
  assert.equal(rows()[0].children[0].textContent, 'Post 119', 'newest first');
  assert.equal(more().textContent, 'Show older posts (70 more)');
  more().onclick(); await flush();
  assert.equal(rows().length, 100);
  assert.equal(rows()[99].children[0].textContent, 'Post 20');
  assert.equal(more().textContent, 'Show older posts (20 more)');
  more().onclick(); await flush();
  assert.equal(rows().length, 120);
  assert.equal(more(), null, 'no button once every post is shown');
  await find(body, el => el.className === 'sf-toggle').onclick(); await flush();
  assert.equal(rows().length, 120, 'older posts stay shown while the panel is open');
  assert.equal(find(body, el => el.className === 'sf-count').textContent, '119');
  nav.listeners.click(); nav.listeners.click(); await flush();
  assert.equal(rows().length, 50, 'reopening the panel starts again with the newest 50');
});

test('saves the read state under the lock that LinkedIn tabs also use', async () => {
  const source = 'https://www.linkedin.com/in/example/';
  const data = {
    people: [{ url: source, name: 'Example' }],
    posts: [{ authorUrl: source, author: 'Example', url: 'https://www.linkedin.com/feed/update/urn:li:activity:7258046469734400000/', text: 'Example post body' }]
  };
  const events = [];
  const runtime = { async sendMessage(message) { events.push(message.type); return message.type === 'STORE_LOCK' ? { id: 1 } : { ok: true }; } };
  const { body, chrome, flush, nav } = await loadPanel(data, { runtime });
  const set = chrome.storage.local.set;
  chrome.storage.local.set = async value => { events.push(`set ${Object.keys(value).join(',')}`); return set(value); };
  nav.listeners.click(); await flush();
  await find(body, el => el.className === 'sf-toggle').onclick(); await flush();
  assert.deepEqual(events, ['STORE_LOCK', 'set readKeys', 'STORE_UNLOCK']);
  assert.equal(data.readKeys[PostView.key(data.posts[0])], true);
});

test('the panel takes the colors of Feeder\'s theme where it opens', async () => {
  const open = async options => {
    const { body, nav, flush } = await loadPanel({ people: [], posts: [] }, options);
    nav.listeners.click(); await flush();
    const workspace = find(body, el => el.id === 'sf-workspace');
    return { light: workspace.classList.contains('sf-light'), page: workspace.style['--sf-page'], text: workspace.style['--sf-text'] };
  };
  const grey = { background: 'rgb(63, 63, 70)', text: 'rgb(228, 228, 231)' };
  assert.deepEqual(await open({ page: grey }), { light: false, page: grey.background, text: grey.text });
  const sand = { background: 'rgb(247, 241, 230)', text: 'rgb(40, 35, 30)' };
  assert.deepEqual(await open({ page: sand }), { light: true, page: sand.background, text: sand.text });
  // Text that does not stand out from the background: the panel's own text color.
  const faint = { background: 'rgb(63, 63, 70)', text: 'rgb(40, 40, 44)' };
  assert.deepEqual(await open({ page: faint }), { light: false, page: faint.background, text: undefined });
  // A color format the panel does not read: its own colors, in the system theme.
  const oklch = { background: 'oklch(0.3 0.01 270)', text: 'oklch(0.9 0 0)' };
  assert.deepEqual(await open({ page: oklch, systemDark: true }), { light: false, page: undefined, text: undefined });
  // Without a color on Feeder's page, the panel's own colors, in the system theme.
  const none = { background: 'rgba(0, 0, 0, 0)' };
  assert.deepEqual(await open({ page: none, systemDark: false }), { light: true, page: undefined, text: undefined });
  assert.deepEqual(await open({ page: none, systemDark: true }), { light: false, page: undefined, text: undefined });
});

test('a click anywhere in Feeder outside the panel closes it, such as on the settings below the sidebar', async () => {
  const { body, nav, flush, sidebar, documentListeners } = await loadPanel({ people: [], posts: [] });
  const workspace = find(body, el => el.id === 'sf-workspace');
  const click = target => documentListeners.click({ target });
  nav.listeners.click(); await flush();
  assert.equal(workspace.hidden, false);
  click(find(workspace, el => el.className === 'sf-list'));
  assert.equal(workspace.hidden, false, 'a click in the panel keeps it open');
  click(nav);
  assert.equal(workspace.hidden, false, 'the LinkedIn button toggles the panel itself');
  // Feeder's settings button sits below the sidebar, outside it.
  const settings = new Element('button'); body.append(settings);
  click(settings);
  assert.equal(workspace.hidden, true);
  assert.equal(nav.classList.contains('sf-selected'), false);
  nav.listeners.click(); await flush();
  const feed = new Element('a'); sidebar.append(feed);
  click(feed);
  assert.equal(workspace.hidden, true, 'a feed in the sidebar closes it too');
});
