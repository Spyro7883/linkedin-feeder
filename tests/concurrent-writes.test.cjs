const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const SourceUtils = require('../source.js');
const LinkedInPage = require('../linkedin-page.js');
const PostDate = require('../post-date.js');
const Interactions = require('../interactions.js');
const PostView = require('../post-view.js');
const SourceBackup = require('../backup.js');
const StoreLock = require('../store-lock.js');

const group = 'https://www.linkedin.com/groups/123/';
const people = [{ name: 'Example Group', url: group, kind: 'groups', nameIsPlaceholder: false }];
const postURL = n => `https://www.linkedin.com/feed/update/urn:li:activity:${7300000000000000000n + BigInt(n)}/`;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

function card(url, text) {
  const body = { innerText: text };
  return {
    getAttribute: () => null,
    querySelectorAll: selector => selector === 'a[href]' ? [{ href: url }] : [],
    querySelector: selector => selector.includes('expandable-text-box') ? body : null
  };
}

// Extension storage shared by every part of the extension, and the lock the
// background page hands out.
function extension(initial) {
  const data = structuredClone(initial);
  const lock = StoreLock.createServer();
  // Messages other than the lock's, with the posts saved when each was sent.
  const messages = [];
  const runtime = { onMessage: { addListener() {} }, async sendMessage(message) {
    const answer = lock.handle(message);
    if (answer) return answer;
    messages.push({ type: message.type, savedTexts: (data.posts || []).map(post => post.text).sort() });
  } };
  // Storage as one part of the extension sees it. A slow part reads the
  // stored value at once but gets it only later, as a tab that is busy reading
  // the page does; beforeAnswer runs while the answer is held back.
  function storage({ beforeAnswer } = {}) {
    return {
      async get(keys) {
        const result = {};
        for (const key of (Array.isArray(keys) ? keys : [keys])) if (key in data) result[key] = structuredClone(data[key]);
        if (beforeAnswer) await beforeAnswer();
        return result;
      },
      async set(value) { Object.assign(data, structuredClone(value)); }
    };
  }
  return { data, runtime, storage, messages };
}

// A LinkedIn tab showing the group's posts.
function linkedInTab(ext, cards, options) {
  const context = {
    chrome: { storage: { local: ext.storage(options) }, runtime: ext.runtime },
    PostView, PostDate, SourceUtils, LinkedInPage, Interactions, StoreLock, URL, Date,
    location: { href: group, pathname: '/groups/123/' },
    document: { title: 'Example Group | LinkedIn', documentElement: {}, querySelectorAll: () => cards },
    MutationObserver: class { observe() {} }, setTimeout() { return 1; }, clearTimeout() {}
  };
  vm.createContext(context);
  vm.runInContext(read('linkedin.js'), context);
  return { capture: () => vm.runInContext('capture()', context), run: code => vm.runInContext(code, context) };
}

// Import a backup with one post in the extension's import page.
async function importPost(ext, n) {
  const backup = SourceBackup.create({ people, posts: [{ url: postURL(n), author: 'Example Group', authorUrl: group, text: `Imported post number ${n}, long enough` }] });
  const text = JSON.stringify(backup);
  const elements = {};
  for (const id of ['#import-status', '#export-status', '#backup-file', '#export']) {
    elements[id] = { textContent: '', value: '', files: [], events: {}, addEventListener(name, fn) { this.events[name] = fn; }, focus() {} };
  }
  elements['#backup-file'].files = [{ size: text.length, async text() { return text; } }];
  const context = {
    document: { querySelector: id => elements[id] },
    chrome: { storage: { local: ext.storage() }, runtime: ext.runtime },
    SourceBackup, StoreLock, location: { hash: '' }
  };
  vm.createContext(context);
  vm.runInContext(read('backup-page.js'), context);
  await elements['#backup-file'].events.change();
  return elements['#import-status'].textContent;
}

// The extension's menu, where sources are added.
function menu(ext) {
  const elements = new Map();
  const element = () => ({
    textContent: '', value: '', checked: false, listeners: {},
    addEventListener(name, fn) { this.listeners[name] = fn; }, replaceChildren() {}, append() {}, reset() {}, focus() {}
  });
  const $ = selector => { if (!elements.has(selector)) elements.set(selector, element()); return elements.get(selector); };
  const context = {
    document: { querySelector: $, createElement: element },
    browser: { storage: { local: ext.storage(), onChanged: { addListener() {} } }, runtime: ext.runtime, tabs: {}, permissions: {} },
    SourceUtils, StoreLock, Scheduler: require('../scheduler.js'), Date, downloadJSON() {},
    setTimeout() { return 1; }, clearTimeout() {}
  };
  vm.createContext(context);
  vm.runInContext(read('popup.js'), context);
  return {
    async add(url) {
      $('#url').value = url;
      await $('#form').listeners.submit({ preventDefault() {} });
      return $('#status').textContent;
    }
  };
}

const savedTexts = ext => (ext.data.posts || []).map(post => post.text).sort();

test('two LinkedIn tabs that find posts at the same time both keep them', async () => {
  const ext = extension({ people, posts: [] });
  const slow = { beforeAnswer: () => sleep(5) };
  const checkTab = linkedInTab(ext, [card(postURL(1), 'Post found by the check tab, long enough')], slow);
  const userTab = linkedInTab(ext, [card(postURL(2), 'Post found by the user tab, long enough')], slow);
  await Promise.all([checkTab.capture(), userTab.capture()]);
  assert.deepEqual(savedTexts(ext), ['Post found by the check tab, long enough', 'Post found by the user tab, long enough']);
});

test('an import while a LinkedIn tab saves its posts keeps both', async () => {
  const ext = extension({ people, posts: [], readKeys: {} });
  // Each time the tab waits for storage, a backup is imported meanwhile.
  const imports = [];
  let next = 10;
  const tab = linkedInTab(ext, [card(postURL(1), 'Post found by the check tab, long enough')], {
    beforeAnswer: async () => { imports.push(importPost(ext, next++)); await sleep(10); }
  });
  await tab.capture();
  const statuses = await Promise.all(imports);
  assert.ok(imports.length >= 1);
  for (const status of statuses) assert.match(status, /Imported 0 new sources and 1 posts/);
  const expected = ['Post found by the check tab, long enough', ...imports.map((_, i) => `Imported post number ${10 + i}, long enough`)];
  assert.deepEqual(savedTexts(ext), expected.sort());
});

test('adding sources in the menu while a LinkedIn tab names another source keeps them all', async () => {
  const placeholder = { name: 'Group 123', url: group, kind: 'groups', nameIsPlaceholder: true };
  const ext = extension({ people: [placeholder], posts: [] });
  const popup = menu(ext);
  // Each time the tab waits for storage, another source is added meanwhile.
  const added = [];
  let next = 456;
  const tab = linkedInTab(ext, [], {
    beforeAnswer: async () => { added.push(popup.add(`https://www.linkedin.com/groups/${next++}/`)); await sleep(10); }
  });
  await tab.capture();
  const statuses = await Promise.all(added);
  assert.ok(added.length >= 2);
  for (const status of statuses) assert.equal(status, 'Added. The name will update when the page is checked.');
  const expected = [group, ...added.map((_, i) => `https://www.linkedin.com/groups/${456 + i}/`)];
  assert.deepEqual(ext.data.people.map(source => source.url).sort(), expected.sort());
  assert.equal(ext.data.people.find(source => source.url === group).name, 'Example Group');
});

test('a check tab reports that it is done only after its last posts are saved', async () => {
  const ext = extension({ people, posts: [] });
  const cards = [card(postURL(1), 'Post on the first screen, long enough')];
  // A capture started by a page change has read the cards and is now saving;
  // its storage answer is held back until release().
  let gets = 0;
  let release;
  const tab = linkedInTab(ext, cards, { beforeAnswer: () => (++gets === 2 ? new Promise(resolve => { release = resolve; }) : undefined) });
  const inProgress = tab.capture();
  await sleep(5);
  assert.ok(release, 'the first capture is saving');
  // The last scroll loaded another post, then the check finishes the page.
  cards.push(card(postURL(2), 'Post loaded by the last scroll, long enough'));
  const finished = tab.run('scanPage(0)');
  await sleep(5);
  release();
  await Promise.all([inProgress, finished]);
  const complete = ext.messages.find(message => message.type === 'SCAN_SCROLL_COMPLETE');
  assert.ok(complete);
  assert.deepEqual(complete.savedTexts, ['Post loaded by the last scroll, long enough', 'Post on the first screen, long enough']);
});
