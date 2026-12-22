const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const PostDate = require('../post-date.js');
const PostView = require('../post-view.js');

class Element {
  constructor(tag) {
    this.tagName = tag; this.children = []; this.parentElement = null;
    this.listeners = {}; this.attrs = {}; this.style = {}; this.hidden = false;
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

test('sidebar opens a reading pane, marks a post read, and retains state when reopened', async () => {
  const body = new Element('body'); const sidebar = new Element('aside'); body.append(sidebar);
  const data = {
    people: [{ url: 'https://www.linkedin.com/in/example/', name: 'Example' }],
    posts: [
      { authorUrl: 'https://www.linkedin.com/in/example/', author: 'Example', url: 'https://www.linkedin.com/feed/update/urn:li:activity:7258046469734400000/', text: 'Example post body' },
      { authorUrl: 'https://www.linkedin.com/in/example/', author: 'Example', url: 'https://www.linkedin.com/feed/update/urn:li:activity:7258046469734400000/', text: 'Example post body', interaction: 'reposted' }
    ]
  };
  const storageListeners = [];
  const chrome = { storage: { local: {
    async get(keys) { const result = {}; for (const key of (Array.isArray(keys) ? keys : [keys])) result[key] = data[key]; return result; },
    async set(value) { Object.assign(data, structuredClone(value)); for (const listener of storageListeners) listener(Object.fromEntries(Object.keys(value).map(k => [k, {}])), 'local'); }
  }, onChanged: { addListener: fn => storageListeners.push(fn) } } };
  const document = { body, documentElement: {}, createElement: tag => new Element(tag), addEventListener() {}, querySelectorAll: selector => selector.startsWith('aside') ? [sidebar] : [] };
  const context = { document, chrome, PostDate, PostView, Intl, Date, window: { innerWidth: 1280, innerHeight: 800, addEventListener() {} }, MutationObserver: class { observe() {} }, setTimeout() { return 1; } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'feeder.js'), 'utf8'), context);
  const flush = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };
  await flush();
  const nav = find(sidebar, el => el.id === 'sf-nav'); assert.ok(nav);
  nav.listeners.click(); await flush();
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
