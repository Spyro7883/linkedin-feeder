const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const SourceUtils = require('../source.js');

test('captures a group post even if the same post is saved under a person', async () => {
  const group = 'https://www.linkedin.com/groups/123/';
  const post = 'https://www.linkedin.com/feed/update/urn:li:activity:123/';
  const data = {
    people: [{ name: 'Group 123', url: group, kind: 'groups', nameIsPlaceholder: true }],
    posts: [{ url: post, authorUrl: 'https://www.linkedin.com/in/example/', author: 'Example' }]
  };
  const body = { innerText: 'A sample post' };
  const card = {
    getAttribute: () => null,
    querySelectorAll: selector => selector === 'a[href]' ? [{ href: post }] : [],
    querySelector: selector => selector.includes('expandable-text-box') ? body : null
  };
  let ready = false;
  const chrome = {
    storage: { local: {
      async get(keys) { const result = {}; for (const key of (Array.isArray(keys) ? keys : [keys])) result[key] = data[key]; return result; },
      async set(value) { Object.assign(data, structuredClone(value)); }
    } },
    runtime: { async sendMessage(message) { if (message.type === 'SCAN_PAGE_READY') ready = true; } }
  };
  const context = {
    chrome, SourceUtils, URL, Date,
    location: { href: group, pathname: '/groups/123/' },
    document: { title: 'Example Group | LinkedIn', documentElement: {}, querySelectorAll: () => [card] },
    MutationObserver: class { observe() {} }, setTimeout() { return 1; }, clearTimeout() {}
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'linkedin.js'), 'utf8'), context);
  await vm.runInContext('capture()', context);
  assert.equal(data.people[0].name, 'Example Group');
  assert.equal(data.posts.length, 2);
  assert.equal(data.posts[0].authorUrl, group);
  assert.equal(data.posts[0].sourceActivity, true);
  assert.equal(ready, true);
});
