const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const SourceBackup = require('../backup.js');

test('importing a backup in a persistent extension page restores sources', async () => {
  const data = { people: [] };
  const elements = {};
  for (const id of ['#import-status', '#export-status', '#backup-file', '#export']) {
    elements[id] = { textContent: '', value: '', files: [], events: {}, addEventListener(name, fn) { this.events[name] = fn; }, focus() {} };
  }
  const source = { url: 'https://www.linkedin.com/in/example/', name: 'Example' };
  const text = JSON.stringify(SourceBackup.create([source]));
  elements['#backup-file'].files = [{ size: text.length, async text() { return text; } }];
  const context = {
    document: { querySelector: id => elements[id] },
    chrome: { storage: { local: { async get() { return data; }, async set(value) { Object.assign(data, value); } } } },
    SourceBackup, location: { hash: '#import' }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'backup-page.js'), 'utf8'), context);
  await elements['#backup-file'].events.change();
  assert.equal(data.people.length, 1);
  assert.equal(data.people[0].url, source.url);
  assert.match(elements['#import-status'].textContent, /Imported 1 new sources/);
});
