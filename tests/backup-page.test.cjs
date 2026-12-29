const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const SourceBackup = require('../backup.js');
const StoreLock = require('../store-lock.js');

test('importing a backup in a persistent extension page restores sources', async () => {
  const data = { people: [] };
  const elements = {};
  for (const id of ['#import-status', '#export-status', '#backup-file', '#export']) {
    elements[id] = { textContent: '', value: '', files: [], events: {}, addEventListener(name, fn) { this.events[name] = fn; }, focus() {} };
  }
  const source = { url: 'https://www.linkedin.com/in/example/', name: 'Example' };
  // A file written by older versions of the extension, which saved only sources.
  const text = JSON.stringify({ format: 'linkedin-feeder-sources', version: 1, sources: [source] });
  elements['#backup-file'].files = [{ size: text.length, async text() { return text; } }];
  const context = {
    document: { querySelector: id => elements[id] },
    chrome: { storage: { local: { async get() { return data; }, async set(value) { Object.assign(data, value); } } } },
    SourceBackup, StoreLock, location: { hash: '#import' }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'backup-page.js'), 'utf8'), context);
  await elements['#backup-file'].events.change();
  assert.equal(data.people.length, 1);
  assert.equal(data.people[0].url, source.url);
  assert.match(elements['#import-status'].textContent, /Imported 1 new sources/);
});

test('importing a full backup restores posts and read state together', async () => {
  const data = { people: [], posts: [], readKeys: {} };
  const elements = {};
  for (const id of ['#import-status', '#export-status', '#backup-file', '#export']) {
    elements[id] = { textContent: '', value: '', files: [], events: {}, addEventListener(name, fn) { this.events[name] = fn; }, focus() {} };
  }
  const source = { url: 'https://www.linkedin.com/in/example/', name: 'Example' };
  const post = { author: 'Example', authorUrl: source.url, url: 'https://www.linkedin.com/posts/example/', text: 'Example post' };
  const key = JSON.stringify([post.authorUrl, post.url]);
  const text = JSON.stringify(SourceBackup.create({ people: [source], posts: [post], readKeys: { [key]: true } }));
  elements['#backup-file'].files = [{ size: text.length, async text() { return text; } }];
  const context = { document: { querySelector: id => elements[id] }, chrome: { storage: { local: { async get() { return data; }, async set(value) { Object.assign(data, value); } } } }, SourceBackup, StoreLock, location: { hash: '#import' } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'backup-page.js'), 'utf8'), context);
  await elements['#backup-file'].events.change();
  assert.equal(data.posts[0].text, post.text);
  assert.equal(data.readKeys[key], true);
  assert.match(elements['#import-status'].textContent, /1 posts/);
});

test('downloadJSON saves readable JSON under the given name and releases it later', async () => {
  const link = { clicked: false, click() { this.clicked = true; } };
  const revoked = [];
  const timers = [];
  let blob;
  const context = {
    Blob,
    URL: { createObjectURL(value) { blob = value; return 'blob:test'; }, revokeObjectURL: url => revoked.push(url) },
    document: { createElement: tag => (assert.equal(tag, 'a'), link) },
    setTimeout: fn => timers.push(fn)
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'download-json.js'), 'utf8'), context);
  context.downloadJSON({ a: 1 }, 'example.json');
  assert.equal(link.href, 'blob:test');
  assert.equal(link.download, 'example.json');
  assert.equal(link.clicked, true);
  assert.equal(await blob.text(), '{\n  "a": 1\n}');
  assert.deepEqual(revoked, []);
  timers.forEach(fn => fn());
  assert.deepEqual(revoked, ['blob:test']);
});

test('exporting saves the full backup as one JSON file', async () => {
  const source = { url: 'https://www.linkedin.com/in/example/', name: 'Example' };
  const data = { people: [source], posts: [], readKeys: {} };
  const elements = {};
  for (const id of ['#import-status', '#export-status', '#backup-file', '#export']) {
    elements[id] = { textContent: '', value: '', files: [], events: {}, addEventListener(name, fn) { this.events[name] = fn; }, focus() {} };
  }
  const downloads = [];
  const context = {
    document: { querySelector: id => elements[id] },
    chrome: { storage: { local: { async get() { return data; } } } },
    SourceBackup, StoreLock, location: { hash: '#export' },
    downloadJSON: (content, filename) => downloads.push({ content, filename })
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'backup-page.js'), 'utf8'), context);
  await elements['#export'].events.click();
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].filename, 'linkedin-feeder-backup.json');
  assert.equal(downloads[0].content.format, 'linkedin-feeder-backup');
  assert.equal(downloads[0].content.sources[0].url, source.url);
  assert.match(elements['#export-status'].textContent, /Exported 1 sources and 0 posts/);
});

test('importing and exporting keep the stars', async () => {
  const data = { people: [], posts: [], readKeys: {} };
  const elements = {};
  for (const id of ['#import-status', '#export-status', '#backup-file', '#export']) {
    elements[id] = { textContent: '', value: '', files: [], events: {}, addEventListener(name, fn) { this.events[name] = fn; }, focus() {} };
  }
  const source = { url: 'https://www.linkedin.com/in/example/', name: 'Example' };
  const post = { author: 'Example', authorUrl: source.url, url: 'https://www.linkedin.com/posts/example/', text: 'Example post' };
  const key = JSON.stringify([post.authorUrl, post.url]);
  const text = JSON.stringify(SourceBackup.create({ people: [source], posts: [post], starredKeys: { [key]: true } }));
  elements['#backup-file'].files = [{ size: text.length, async text() { return text; } }];
  const downloads = [];
  const context = { document: { querySelector: id => elements[id] }, chrome: { storage: { local: { async get() { return data; }, async set(value) { Object.assign(data, value); } } } },
    SourceBackup, StoreLock, location: { hash: '#import' }, downloadJSON: (value, name) => downloads.push(value) };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'backup-page.js'), 'utf8'), context);
  await elements['#backup-file'].events.change();
  assert.equal(data.starredKeys[key], true);
  await elements['#export'].events.click();
  assert.equal(downloads[0].starredKeys[key], true);
});
