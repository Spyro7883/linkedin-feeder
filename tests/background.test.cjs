const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

// A fake browser. With chrome: true it has tab groups instead of tab hiding,
// like Chrome.
function fixture(people, { chrome = false } = {}) {
  const data = { people };
  const session = {}; // Session storage: emptied when the browser restarts.
  const listeners = {};
  const tabs = new Map();
  const closed = [];
  const shown = [];
  const messages = [];
  const alarms = [];
  const groups = new Map(); // Group ID → its title, color and collapsed state.
  let groupingFails = false;
  let canHide = false;
  let nextId = 1;
  const event = name => ({ addListener: fn => { listeners[name] = fn; } });
  const api = {
    storage: { local: {
      async get(keys) { const result = {}; for (const key of (Array.isArray(keys) ? keys : [keys])) result[key] = data[key]; return result; },
      async set(value) { Object.assign(data, structuredClone(value)); }
    }, session: {
      async get(keys) { const result = {}; for (const key of (Array.isArray(keys) ? keys : [keys])) if (key in session) result[key] = session[key]; return result; },
      async set(value) { Object.assign(session, structuredClone(value)); }
    } },
    alarms: { async clear() {}, async create(name, options) { alarms.push({ name, ...options }); }, async get() { return null; }, onAlarm: event('alarm') },
    tabs: {
      onActivated: event('activated'),
      async create(options) { const tab = { id: nextId++, ...options }; tabs.set(tab.id, tab); return tab; },
      async get(id) { if (!tabs.has(id)) throw Error('missing'); return tabs.get(id); },
      async remove(id) { tabs.delete(id); closed.push(id); },
      async hide(id) { tabs.get(id).hidden = true; return [id]; },
      async show(id) { tabs.get(id).hidden = false; shown.push(id); return [id]; },
      async sendMessage(id, message) { messages.push({ id, ...message }); return { ok: true }; }
    },
    permissions: { async contains() { return canHide; } },
    runtime: { onMessage: event('message'), onInstalled: event('install'), onStartup: event('startup') }
  };
  if (chrome) {
    delete api.tabs.hide;
    delete api.tabs.show;
    api.tabs.group = async ({ tabIds }) => {
      if (groupingFails) throw new Error('Grouping failed');
      const groupId = 100 + groups.size;
      groups.set(groupId, {});
      tabs.get(tabIds).groupId = groupId;
      return groupId;
    };
    api.tabs.ungroup = async tabIds => { tabs.get(tabIds).groupId = -1; };
    api.tabGroups = { async update(groupId, properties) { Object.assign(groups.get(groupId), properties); } };
  }
  const code = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');
  vm.runInNewContext(code, { browser: api, console, Date, setTimeout: fn => setImmediate(fn), SourceUtils: require('../source.js'), StoreLock: require('../store-lock.js') });
  return { data, tabs, closed, shown, messages, alarms, listeners, groups, failGrouping() { groupingFails = true; }, enableHiding() { canHide = true; data.hideCheckTabs = true; },
  // The browser closes and starts again. Tabs keep their IDs here, so a tab
  // from before can stand for another tab that now has the same ID.
  forgetSession() { for (const key of Object.keys(session)) delete session[key]; },
  async send(message, sender = {}) {
    return new Promise(resolve => {
      const asyncResponse = listeners.message(message, sender, resolve);
      if (asyncResponse !== true) resolve();
    });
  }, async complete(id) { await this.send({ type: 'SCAN_SCROLL_COMPLETE' }, { tab: { id } }); await this.flush(); }, async flush() { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); } };
}

test('scans sequentially, closes only inactive tabs, and completes', async () => {
  const f = fixture([{ name: 'A', url: 'https://www.linkedin.com/groups/1/' }, { name: 'B', url: 'https://www.linkedin.com/groups/2/' }]);
  assert.equal((await f.send({ type: 'SCAN_NOW' })).ok, true);
  assert.equal(f.tabs.size, 1);
  assert.equal((await f.send({ type: 'SCAN_NOW' })).ok, false);
  await f.send({ type: 'SCAN_PAGE_READY' }, { tab: { id: 1 } }); await f.flush();
  assert.deepEqual(f.closed, [], 'the source page is scrolled before it closes');
  assert.deepEqual(f.messages, [{ id: 1, type: 'SCAN_SCROLL_START', screens: 2 }]);
  await f.complete(1);
  assert.deepEqual(f.closed, [1]); assert.equal(f.tabs.size, 1);
  f.tabs.get(2).active = true;
  await f.send({ type: 'SCAN_PAGE_READY' }, { tab: { id: 2 } }); await f.flush(); await f.complete(2);
  assert.deepEqual(f.closed, [1]); assert.equal(f.tabs.has(2), true);
  assert.equal(f.data.scanJob.running, false); assert.equal(f.data.scanJob.checked, 2);
});

test('timeout closes the extension-created tab and reports failure', async () => {
  const f = fixture([{ name: 'A', url: 'https://www.linkedin.com/in/a/' }]);
  await f.send({ type: 'SCAN_NOW' });
  f.listeners.alarm({ name: 'linkedin-scan-timeout' }); await f.flush();
  assert.equal(f.data.scanJob.failed, 1);
  assert.deepEqual(f.closed, [1]);
  for (let i = 0; i < 3; i++) { f.listeners.alarm({ name: 'linkedin-scan-timeout' }); await f.flush(); }
  assert.equal(f.data.scanJob.running, false); assert.equal(f.data.scanJob.failed, 4);
});

test('empty list does not open tabs', async () => {
  const f = fixture([]); assert.equal((await f.send({ type: 'SCAN_NOW' })).ok, false); assert.equal(f.tabs.size, 0);
});

test('hides and closes only the temporary checking tab', async () => {
  const f = fixture([{ name: 'A', url: 'https://www.linkedin.com/in/a/' }]);
  f.enableHiding();
  await f.send({ type: 'SCAN_NOW' });
  assert.equal(f.tabs.get(1).hidden, true);
  await f.send({ type: 'SCAN_PAGE_READY' }, { tab: { id: 1 } }); await f.flush(); await f.complete(1);
  assert.deepEqual(f.closed, [1]);
});

test('closes a checking tab that LinkedIn redirected to sign-in', async () => {
  for (const hidden of [true, false]) {
    const f = fixture([{ name: 'A', url: 'https://www.linkedin.com/in/a/' }]);
    if (hidden) f.enableHiding();
    await f.send({ type: 'SCAN_NOW' });
    f.tabs.get(1).url = 'https://www.linkedin.com/login';
    f.listeners.alarm({ name: 'linkedin-scan-timeout' }); await f.flush();
    assert.deepEqual(f.closed, [1]);
    assert.equal(f.data.scanJob.failed, 1);
  }
});

test('keeps a checking tab the user selected earlier, but closes the next one', async () => {
  const f = fixture([{ name: 'A', url: 'https://www.linkedin.com/in/a/' }]);
  await f.send({ type: 'SCAN_NOW' });
  f.listeners.activated({ tabId: 1 }); f.listeners.activated({ tabId: 99 }); await f.flush();
  f.listeners.alarm({ name: 'linkedin-scan-timeout' }); await f.flush();
  assert.deepEqual(f.closed, []);
  f.listeners.alarm({ name: 'linkedin-scan-timeout' }); await f.flush();
  assert.deepEqual(f.closed, [2]);
});

test('preserves a tab that the user unhid', async () => {
  const f = fixture([{ name: 'A', url: 'https://www.linkedin.com/in/a/' }]);
  f.enableHiding();
  await f.send({ type: 'SCAN_NOW' });
  f.tabs.get(1).hidden = false;
  await f.send({ type: 'SCAN_PAGE_READY' }, { tab: { id: 1 } }); await f.flush(); await f.complete(1);
  assert.deepEqual(f.closed, []);
  assert.equal(f.data.scanJob.checked, 1);
  assert.equal(f.tabs.has(1), true);
});

test('opens a group directly instead of appending the profile activity path', async () => {
  const f = fixture([{ name: 'Group 123', url: 'https://www.linkedin.com/groups/123/' }]);
  await f.send({ type: 'SCAN_NOW' });
  assert.equal(f.tabs.get(1).url, 'https://www.linkedin.com/groups/123/');
});

test('normalizes supported links and rejects external websites', () => {
  const { parseSource, scanURL } = require('../source.js');
  assert.equal(parseSource('https://www.linkedin.com/in/Jane/?x=1').url, 'https://www.linkedin.com/in/jane/');
  assert.equal(parseSource('https://www.linkedin.com/groups/123/?x=1').url, 'https://www.linkedin.com/groups/123/');
  assert.equal(scanURL('https://www.linkedin.com/company/example/'), 'https://www.linkedin.com/company/example/posts/');
  assert.equal(parseSource('https://linkedin.com.attacker.test/in/person/'), null);
  assert.equal(parseSource('https://www.linkedin.com/feed/'), null);
});

test('checks automatically only when a day has passed', async () => {
  const hour = 60 * 60 * 1000;
  const run = async state => {
    const f = fixture([{ name: 'A', url: 'https://www.linkedin.com/in/a/' }]);
    Object.assign(f.data, state);
    f.listeners.alarm({ name: 'linkedin-periodic' }); await f.flush();
    return f;
  };
  assert.equal((await run({ lastScanAt: Date.now() - 23 * hour })).tabs.size, 0);
  assert.equal((await run({ autoEnabled: false })).tabs.size, 0);
  assert.equal((await run({ people: [] })).tabs.size, 0);
  assert.equal((await run({ lastScanAt: Date.now() + 48 * hour })).tabs.size, 1);
  const due = await run({ lastScanAt: Date.now() - 25 * hour });
  assert.equal(due.tabs.size, 1);
  assert.ok(Date.now() - due.data.lastScanAt < 5000);
  const recent = fixture([{ name: 'A', url: 'https://www.linkedin.com/in/a/' }]);
  recent.data.lastScanAt = Date.now();
  assert.equal((await recent.send({ type: 'SCAN_NOW' })).ok, true, 'a manual check is always allowed');
});

test('resumes a check interrupted between sources or with an open tab', async () => {
  const people = [{ name: 'A', url: 'https://www.linkedin.com/in/a/' }, { name: 'B', url: 'https://www.linkedin.com/in/b/' }];
  // The queue has no tab here, as saved by an earlier version.
  const stalled = { running: true, queue: [people[1]], pending: null, checked: 1, failed: 0, activeAt: Date.now() - 6 * 60000 };
  const triggers = [f => f.send({ type: 'SCAN_NOW' }), f => f.listeners.alarm({ name: 'linkedin-periodic' })];
  for (const trigger of triggers) for (const pending of [null, { tabId: 77, name: 'A', kind: 'source' }]) {
    const f = fixture(people);
    Object.assign(f.data, { lastScanAt: Date.now() - 6 * 60000, scanJob: { ...stalled, pending } });
    await trigger(f); await f.flush();
    assert.equal(f.tabs.size, 1);
    assert.equal([...f.tabs.values()][0].url, 'https://www.linkedin.com/in/b/recent-activity/all/');
    await f.send({ type: 'SCAN_PAGE_READY' }, { tab: { id: 1 } }); await f.flush(); await f.complete(1);
    assert.equal(f.data.scanJob.running, false);
    assert.equal(f.data.scanJob.checked, pending ? 3 : 2);
  }
  const active = fixture(people);
  Object.assign(active.data, { scanJob: { ...stalled, activeAt: Date.now() - 60000 } });
  assert.equal((await active.send({ type: 'SCAN_NOW' })).ok, false);
  active.listeners.alarm({ name: 'linkedin-periodic' }); await active.flush();
  assert.equal(active.tabs.size, 0, 'a check still in progress is left alone');
});

test('checks posts, reactions and comments of one person before the next', async () => {
  const f = fixture([{ name: 'A', url: 'https://www.linkedin.com/in/a/' }, { name: 'B', url: 'https://www.linkedin.com/in/b/' }]);
  const opened = [];
  await f.send({ type: 'SCAN_NOW' });
  while (f.data.scanJob.running && opened.length < 20) {
    assert.equal(f.tabs.size, 1, 'one page at a time');
    const [tab] = f.tabs.values(); opened.push(tab.url.replace('https://www.linkedin.com', ''));
    await f.send({ type: 'SCAN_PAGE_READY' }, { tab: { id: tab.id } }); await f.flush(); await f.complete(tab.id);
  }
  const pages = name => ['all', 'reactions', 'comments'].map(tab => `/in/${name}/recent-activity/${tab}/`);
  assert.deepEqual(opened, [...pages('a'), ...pages('b'), '/feed/']);
  assert.equal(f.data.scanJob.checked, 7); assert.equal(f.data.scanJob.failed, 0);
  assert.equal(f.messages.at(-1).screens, 5);
  assert.ok(f.alarms.some(alarm => alarm.name === 'linkedin-scan-timeout' && alarm.delayInMinutes === 2));
});

test('in Chrome, collapses the checking tab into a group, then closes it', async () => {
  const f = fixture([{ name: 'A', url: 'https://www.linkedin.com/in/a/' }], { chrome: true });
  f.enableHiding();
  await f.send({ type: 'SCAN_NOW' });
  const groupId = f.tabs.get(1).groupId;
  assert.deepEqual(f.groups.get(groupId), { title: 'LinkedIn check', color: 'grey', collapsed: true });
  assert.doesNotMatch(f.data.scanStatus.message, /could not be hidden/);
  await f.send({ type: 'SCAN_PAGE_READY' }, { tab: { id: 1 } }); await f.flush(); await f.complete(1);
  assert.deepEqual(f.closed, [1]);
});

test('in Chrome, leaves check tabs ungrouped when hiding is off', async () => {
  const f = fixture([{ name: 'A', url: 'https://www.linkedin.com/in/a/' }], { chrome: true });
  await f.send({ type: 'SCAN_NOW' });
  assert.equal(f.groups.size, 0);
  assert.equal(f.tabs.get(1).groupId, undefined);
});

test('in Chrome, a checking tab the user selected stays open, outside the group', async () => {
  const f = fixture([{ name: 'A', url: 'https://www.linkedin.com/in/a/' }], { chrome: true });
  f.enableHiding();
  await f.send({ type: 'SCAN_NOW' });
  f.listeners.activated({ tabId: 1 }); await f.flush();
  f.listeners.alarm({ name: 'linkedin-scan-timeout' }); await f.flush();
  assert.deepEqual(f.closed, []);
  assert.equal(f.tabs.get(1).groupId, -1);
});

test('in Chrome, a tab that cannot be grouped is still checked', async () => {
  const f = fixture([{ name: 'A', url: 'https://www.linkedin.com/in/a/' }], { chrome: true });
  f.enableHiding();
  f.failGrouping();
  await f.send({ type: 'SCAN_NOW' });
  assert.match(f.data.scanStatus.message, /could not be hidden/);
  await f.send({ type: 'SCAN_PAGE_READY' }, { tab: { id: 1 } }); await f.flush(); await f.complete(1);
  assert.deepEqual(f.closed, [1]);
  assert.equal(f.data.scanJob.checked, 1);
});

test('hands out the lock that keeps the saved lists consistent, one holder at a time', async () => {
  const f = fixture([]);
  const first = await f.send({ type: 'STORE_LOCK' });
  assert.ok(first?.id);
  let second = null;
  const waiting = f.send({ type: 'STORE_LOCK' }).then(lease => { second = lease; });
  await f.flush();
  assert.equal(second, null, 'the second holder waits');
  await f.send({ type: 'STORE_UNLOCK', id: first.id });
  await waiting;
  assert.ok(second?.id);
  await f.send({ type: 'STORE_UNLOCK', id: second.id });
});

test('a check interrupted by a browser restart goes on with the pages left', async () => {
  const groups = [1, 2, 3].map(n => ({ name: `G${n}`, url: `https://www.linkedin.com/groups/${n}/` }));
  const f = fixture(groups);
  await f.send({ type: 'SCAN_NOW' });
  await f.send({ type: 'SCAN_PAGE_READY' }, { tab: { id: 1 } }); await f.flush(); await f.complete(1);
  assert.equal(f.tabs.get(2).url, 'https://www.linkedin.com/groups/2/');
  // The browser closes while the second group is checked, then starts again.
  f.forgetSession();
  f.listeners.startup(); await f.flush();
  f.listeners.alarm({ name: 'linkedin-periodic' }); await f.flush();
  assert.equal(f.tabs.get(3)?.url, 'https://www.linkedin.com/groups/3/', 'the next group is checked');
  assert.deepEqual(f.closed, [1], 'the tab from before the restart is left alone');
  await f.send({ type: 'SCAN_PAGE_READY' }, { tab: { id: 3 } }); await f.flush(); await f.complete(3);
  assert.equal(f.data.scanJob.running, false);
  assert.equal(f.data.scanJob.checked, 3);
  assert.equal(f.data.scanJob.failed, 1, 'the interrupted page is unconfirmed');
});

test('after a restart, never closes the tab that now has the old check tab\'s ID', async () => {
  const groups = [1, 2].map(n => ({ name: `G${n}`, url: `https://www.linkedin.com/groups/${n}/` }));
  const f = fixture(groups, { chrome: true });
  await f.send({ type: 'SCAN_NOW' });
  // Chrome restarts, keeps the check's timeout alarm, and gives the old check
  // tab's ID to one of the user's tabs. The alarm runs before the restart is handled.
  f.forgetSession();
  f.tabs.get(1).url = 'https://example.com/';
  f.listeners.alarm({ name: 'linkedin-scan-timeout' }); await f.flush();
  assert.deepEqual(f.closed, []);
  assert.equal(f.tabs.has(1), true);
  f.listeners.startup(); await f.flush();
  assert.deepEqual(f.closed, []);
  assert.equal(f.tabs.get(2)?.url, 'https://www.linkedin.com/groups/2/', 'the check goes on');
});
