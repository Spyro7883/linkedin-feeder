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
  // The sidebar is 300 px wide; the panel fills the rest of a 1280 by 800 window.
  getBoundingClientRect() {
    if (this.id !== 'sf-workspace') return { left: 0, right: 300, width: 300, top: 0, height: 800 };
    const left = parseInt(this.style.left) || 0;
    return { left, right: 1280, width: 1280 - left, top: 0, height: 800 };
  }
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
// holds the colors of Feeder's page where the panel opens; layout, if given,
// returns which of Feeder's elements are at a point; feederVars are the style
// variables of Feeder's theme on the root element.
async function loadPanel(data, { runtime, page = { background: 'rgb(24, 24, 27)', text: 'rgb(228, 228, 231)' }, systemDark = true, layout, feederVars = {} } = {}) {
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
  const documentElement = new Element('html'); Object.assign(documentElement.style, feederVars);
  const document = { body, documentElement, createElement: tag => new Element(tag), createElementNS: (namespace, tag) => new Element(tag), addEventListener(name, fn) { documentListeners[name] = fn; }, querySelectorAll: selector => selector.startsWith('aside') ? [sidebar] : [],
    // The panel covers Feeder's page: both are under any point of the panel.
    // A link in Feeder's list may be the first element there, in its own color.
    elementsFromPoint: (x, y) => [find(body, el => el.id === 'sf-workspace'), ...(feederAt ? feederAt(x, y) : [link, content])].filter(Boolean) };
  const feederAt = layout?.({ content });
  // Timers run only when a test runs them; observers and listeners are kept
  // so that a test can call them.
  const timers = new Map(); let nextTimer = 1;
  const observers = []; const windowListeners = {}; const schemeListeners = [];
  const system = { dark: systemDark };
  const context = { document, chrome, PostDate, PostView, StoreLock, Intl, Date,
    window: { innerWidth: 1280, innerHeight: 800, addEventListener(name, fn) { windowListeners[name] = fn; } },
    getComputedStyle: el => ({ backgroundColor: el.style.backgroundColor || 'rgba(0, 0, 0, 0)', color: el.style.color || 'rgb(0, 0, 0)', getPropertyValue: name => el.style[name] || '' }),
    matchMedia: () => ({ get matches() { return system.dark; }, addEventListener: (name, fn) => schemeListeners.push(fn) }),
    MutationObserver: class { constructor(fn) { observers.push(fn); } observe() {} },
    setTimeout(fn) { const id = nextTimer++; timers.set(id, fn); return id; }, clearTimeout(id) { timers.delete(id); } };
  const runTimers = () => { const due = [...timers.values()]; timers.clear(); for (const fn of due) fn(); };
  const mutate = () => { for (const fn of observers) fn([]); };
  const switchSystem = dark => { system.dark = dark; for (const fn of schemeListeners) fn(); };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'feeder.js'), 'utf8'), context);
  const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };
  await flush();
  const nav = find(sidebar, el => el.id === 'sf-nav'); assert.ok(nav);
  return { body, chrome, flush, nav, sidebar, content, documentListeners, windowListeners, runTimers, mutate, switchSystem };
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
  const readButton = find(body, el => el.className === 'sf-read-button');
  assert.equal(readButton.title, 'Mark unread');
  await readButton.onclick(); await flush();
  assert.equal(find(body, el => el.className === 'sf-count').textContent, '1');
  assert.equal(find(body, el => el.className === 'sf-read-button').title, 'Mark read');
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
  // Only what marking a post read does. (Opening the panel keeps Feeder's
  // colors under their own key, without the lock.)
  events.length = 0;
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

test('opening the panel keeps Feeder\'s colors for the menu, for the current system theme', async () => {
  const opened = async (page, systemDark) => {
    const data = { people: [], posts: [] };
    const { nav, flush } = await loadPanel(data, { page, systemDark });
    nav.listeners.click(); await flush();
    return data;
  };
  const grey = { background: 'rgb(63, 63, 70)', text: 'rgb(228, 228, 231)' };
  const dark = await opened(grey, true);
  assert.deepEqual(dark.feederThemeDark, { page: grey.background, text: grey.text, light: false });
  assert.equal(dark.feederThemeLight, undefined);
  const sand = { background: 'rgb(247, 241, 230)', text: 'rgb(40, 35, 30)' };
  const light = await opened(sand, false);
  assert.deepEqual(light.feederThemeLight, { page: sand.background, text: sand.text, light: true });
  // Without colors from Feeder, nothing is kept.
  const none = await opened({ background: 'rgba(0, 0, 0, 0)' }, true);
  assert.equal(none.feederThemeDark, undefined);
});

test('Feeder\'s colors reach the menu when they change, without opening the panel', async () => {
  const data = { people: [], posts: [] };
  const grey = { background: 'rgb(63, 63, 70)', text: 'rgb(228, 228, 231)' };
  const { content, runTimers, mutate, windowListeners, switchSystem, flush } = await loadPanel(data, { page: grey, systemDark: true });
  const showTheme = theme => Object.assign(content.style, { backgroundColor: theme.background, color: theme.text });
  runTimers(); await flush();
  assert.deepEqual(data.feederThemeDark, { page: grey.background, text: grey.text, light: false }, 'read once Feeder has built its page');
  // Another theme chosen in Feeder's settings.
  const dark = { background: 'rgb(24, 24, 27)', text: 'rgb(238, 238, 238)' };
  showTheme(dark); mutate(); runTimers(); await flush();
  assert.deepEqual(data.feederThemeDark, { page: dark.background, text: dark.text, light: false });
  // Opening the extension's menu takes the focus from the page: read at once.
  const sand = { background: 'rgb(247, 241, 230)', text: 'rgb(40, 35, 30)' };
  showTheme(sand); windowListeners.blur(); await flush();
  assert.deepEqual(data.feederThemeDark, { page: sand.background, text: sand.text, light: true });
  // With "Match system", Feeder changes its theme with the system's.
  switchSystem(false); runTimers(); await flush();
  assert.deepEqual(data.feederThemeLight, { page: sand.background, text: sand.text, light: true });
});

test('a card in the middle of Feeder\'s page, such as in its settings, does not set the colors', async () => {
  const page = { background: 'rgb(56, 56, 60)', text: 'rgb(230, 230, 233)' };
  const layout = ({ content }) => {
    const card = new Element('div'); content.append(card);
    Object.assign(card.style, { backgroundColor: 'rgb(78, 78, 84)', color: 'rgb(250, 250, 250)' });
    // The panel opens right of the sidebar (300 px wide), in a window of 1280 by 800.
    return (x, y) => x > 600 && x < 1000 && y > 300 && y < 500 ? [card, content] : [content];
  };
  const { body, nav, flush } = await loadPanel({ people: [], posts: [] }, { page, layout });
  nav.listeners.click(); await flush();
  const workspace = find(body, el => el.id === 'sf-workspace');
  assert.equal(workspace.style['--sf-page'], page.background);
  assert.equal(workspace.style['--sf-text'], page.text);
});

test('the panel takes the accent color of Feeder\'s theme, such as orange, and keeps it for the menu', async () => {
  const open = async (feederVars, page, systemDark) => {
    const data = { people: [], posts: [] };
    const { body, nav, flush } = await loadPanel(data, { feederVars, page, systemDark });
    nav.listeners.click(); await flush();
    const workspace = find(body, el => el.id === 'sf-workspace');
    return { tint: workspace.style['--sf-tint'], onTint: workspace.style['--sf-on-tint'], kept: data[systemDark ? 'feederThemeDark' : 'feederThemeLight'] };
  };
  const white = { background: 'rgb(255, 255, 255)', text: 'rgb(24, 24, 27)' };
  // Feeder's Orange theme: orange, with dark text on it, which reads better than white.
  const orange = await open({ '--tint-color': '#f58601', '--primary-button-background': '#8ad060' }, white, false);
  assert.deepEqual([orange.tint, orange.onTint], ['rgb(245, 134, 1)', 'rgb(26, 26, 26)']);
  assert.deepEqual([orange.kept.accent, orange.kept.onAccent], ['rgb(245, 134, 1)', 'rgb(26, 26, 26)']);
  // Each theme's own color, as Feeder's theme chooser shows it: navy for Sand,
  // with white text on it; white for the dark themes, with dark text.
  const sand = await open({ '--tint-color': '#2b2848', '--primary-button-background': '#5b4ecf' }, { background: 'rgb(247, 241, 230)', text: 'rgb(40, 35, 30)' }, false);
  assert.deepEqual([sand.tint, sand.onTint], ['rgb(43, 40, 72)', 'rgb(255, 255, 255)']);
  const grey = await open({ '--tint-color': '#fff', '--primary-button-background': '#5b4ecf' }, { background: 'rgb(63, 63, 70)', text: 'rgb(228, 228, 231)' }, true);
  assert.deepEqual([grey.tint, grey.onTint], ['rgb(255, 255, 255)', 'rgb(26, 26, 26)']);
  // Without a tint color, the color of Feeder's buttons.
  const buttons = await open({ '--primary-button-background': '#5b4ecf' }, white, false);
  assert.deepEqual([buttons.tint, buttons.onTint], ['rgb(91, 78, 207)', 'rgb(255, 255, 255)']);
  // Without those variables, the panel's own accent.
  const none = await open({}, white, false);
  assert.deepEqual([none.tint, none.onTint, none.kept.accent], [undefined, undefined, undefined]);
});

// Three posts of one source: Post 3 is the newest.
function threePosts() {
  const source = 'https://www.linkedin.com/in/example/';
  const post = i => ({ authorUrl: source, author: 'Example', url: `https://www.linkedin.com/feed/update/urn:li:activity:${BigInt(Date.UTC(2026, 11, 1) + i * 3600000) << 22n}/`, text: `Post ${i}` });
  return { people: [{ url: source, name: 'Example' }], posts: [post(1), post(2), post(3)] };
}

test('tabs show all posts, the unread ones or the starred ones, like Feeder\'s', async () => {
  const data = threePosts();
  data.readKeys = { [PostView.key(data.posts[1])]: true };
  data.starredKeys = { [PostView.key(data.posts[0])]: true };
  const { body, flush, nav } = await loadPanel(data);
  nav.listeners.click(); await flush();
  const tabs = () => findAll(body, el => el.className === 'sf-tab');
  const tab = name => tabs().find(el => el.textContent.startsWith(name));
  const shown = () => findAll(body, el => el.className === 'sf-preview').map(el => el.textContent);
  assert.deepEqual(tabs().map(el => el.textContent), ['All', 'Unread (2)', 'Starred']);
  assert.equal(tab('All').classList.contains('sf-tab-active'), true);
  assert.equal(tab('All').attrs['aria-pressed'], 'true');
  assert.deepEqual(shown(), ['Post 3', 'Post 2', 'Post 1']);
  tab('Unread').onclick(); await flush();
  assert.equal(tab('Unread').classList.contains('sf-tab-active'), true);
  assert.equal(tab('All').classList.contains('sf-tab-active'), false);
  assert.deepEqual(shown(), ['Post 3', 'Post 1']);
  // A post opened from the unread list stays there until another tab is chosen.
  await find(body, el => el.className === 'sf-item').onclick(); await flush();
  assert.deepEqual(shown(), ['Post 3', 'Post 1']);
  assert.equal(tab('Unread').textContent, 'Unread (1)');
  tab('Starred').onclick(); await flush();
  assert.deepEqual(shown(), ['Post 1']);
  tab('Unread').onclick(); await flush();
  assert.deepEqual(shown(), ['Post 1']);
  // The panel opens again on All.
  nav.listeners.click(); nav.listeners.click(); await flush();
  assert.equal(tab('All').classList.contains('sf-tab-active'), true);
});

test('with nothing unread or starred, the tab says so', async () => {
  const data = threePosts();
  data.readKeys = Object.fromEntries(data.posts.map(post => [PostView.key(post), true]));
  const { body, flush, nav } = await loadPanel(data);
  nav.listeners.click(); await flush();
  const tab = name => findAll(body, el => el.className === 'sf-tab').find(el => el.textContent.startsWith(name));
  assert.equal(tab('Unread').textContent, 'Unread');
  tab('Unread').onclick(); await flush();
  assert.equal(find(body, el => el.className === 'sf-placeholder').textContent, 'No unread posts.');
  tab('Starred').onclick(); await flush();
  assert.match(find(body, el => el.className === 'sf-placeholder').textContent, /^No starred posts\./);
});

test('starring a post saves it under the lock and marks it in the list', async () => {
  const data = threePosts();
  const events = [];
  const runtime = { async sendMessage(message) { events.push(message.type); return message.type === 'STORE_LOCK' ? { id: 1 } : { ok: true }; } };
  const { body, chrome, flush, nav } = await loadPanel(data, { runtime });
  const set = chrome.storage.local.set;
  chrome.storage.local.set = async value => { events.push(`set ${Object.keys(value).join(',')}`); return set(value); };
  nav.listeners.click(); await flush();
  await find(body, el => el.className === 'sf-item').onclick(); await flush();
  const star = () => find(body, el => el.className === 'sf-star-button');
  // As in Feeder, above the post: the arrows on the left; on the right, the
  // link to LinkedIn, the star and the read state.
  const topbar = find(body, el => el.className === 'sf-topbar');
  assert.equal(find(body, el => el.className === 'sf-detail').children[0], topbar, 'above the post');
  assert.deepEqual(topbar.children.map(el => el.className), ['sf-steps', 'sf-toolbar']);
  const toolbar = find(topbar, el => el.className === 'sf-toolbar');
  assert.deepEqual(toolbar.children.map(el => el.className), ['sf-open-button', 'sf-star-button', 'sf-read-button']);
  assert.equal(find(toolbar, el => el.className === 'sf-open-button').href, data.posts[2].url);
  assert.deepEqual(find(body, el => el.className === 'sf-actions').children.map(el => el.textContent), ['Open on LinkedIn']);
  assert.deepEqual([star().title, star().attrs['aria-pressed']], ['Star', 'false']);
  assert.equal(find(body, el => el.className === 'sf-star').hidden, true);
  events.length = 0;
  await star().onclick(); await flush();
  assert.deepEqual(events, ['STORE_LOCK', 'set starredKeys', 'STORE_UNLOCK']);
  assert.equal(data.starredKeys[PostView.key(data.posts[2])], true);
  assert.deepEqual([star().title, star().attrs['aria-pressed']], ['Remove star', 'true']);
  assert.equal(find(body, el => el.className === 'sf-star').hidden, false, 'the list shows the star');
  await star().onclick(); await flush();
  assert.equal(data.starredKeys[PostView.key(data.posts[2])], undefined);
  assert.deepEqual([star().title, star().attrs['aria-pressed']], ['Star', 'false']);
});

test('a post in the list can be starred from the row, as in Feeder, without opening it', async () => {
  const data = threePosts();
  const { body, flush, nav } = await loadPanel(data);
  nav.listeners.click(); await flush();
  const row = () => find(body, el => el.className === 'sf-row');
  const star = () => find(row(), el => el.className === 'sf-row-star');
  assert.deepEqual(row().children.map(el => el.className), ['sf-item', 'sf-row-star', 'sf-toggle']);
  assert.deepEqual([star().title, star().attrs['aria-pressed']], ['Star', 'false']);
  await star().onclick(); await flush();
  assert.equal(data.starredKeys[PostView.key(data.posts[2])], true);
  assert.equal(find(body, el => el.className === 'sf-content'), null, 'the post is not opened');
  assert.equal(data.readKeys, undefined, 'nor marked read');
  assert.deepEqual([star().title, star().attrs['aria-pressed']], ['Remove star', 'true']);
  assert.equal(find(row(), el => el.className === 'sf-star').hidden, false);
  await star().onclick(); await flush();
  assert.equal(data.starredKeys[PostView.key(data.posts[2])], undefined);
});

test('the arrows above a post open the one above or below it in the list, as in Feeder', async () => {
  const data = threePosts();
  const { body, flush, nav } = await loadPanel(data);
  nav.listeners.click(); await flush();
  const shownPost = () => find(body, el => el.className === 'sf-content').textContent;
  const step = name => find(body, el => el.className === `sf-step-${name}`);
  await find(body, el => el.className === 'sf-item').onclick(); await flush();
  assert.equal(shownPost(), 'Post 3');
  assert.equal(step('up').disabled, true, 'nothing above the newest post');
  await step('down').onclick(); await flush();
  assert.equal(shownPost(), 'Post 2');
  assert.equal(data.readKeys[PostView.key(data.posts[1])], true, 'a post opened with the arrows is read');
  await step('down').onclick(); await flush();
  assert.equal(shownPost(), 'Post 1');
  assert.equal(step('down').disabled, true, 'nothing below the oldest post');
  await step('up').onclick(); await flush();
  assert.equal(shownPost(), 'Post 2');
});

test('under Unread, the arrows go through the unread posts', async () => {
  const data = threePosts();
  data.readKeys = { [PostView.key(data.posts[1])]: true };
  const { body, flush, nav } = await loadPanel(data);
  nav.listeners.click(); await flush();
  findAll(body, el => el.className === 'sf-tab').find(el => el.textContent.startsWith('Unread')).onclick(); await flush();
  await find(body, el => el.className === 'sf-item').onclick(); await flush();
  await find(body, el => el.className === 'sf-step-down').onclick(); await flush();
  assert.equal(find(body, el => el.className === 'sf-content').textContent, 'Post 1', 'Post 2 is read');
});
