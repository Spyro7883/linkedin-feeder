const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const Scheduler = require('../scheduler.js');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// A fake browser. With chrome: true it has tab groups instead of tab hiding,
// like Chrome.
//
// Sources are given a schedule, so a check can start at once: without one the
// background spreads the list over a cycle first, which is its own test below.
// The clock is left alone, so a test running outside 08:00-23:00 would never
// check anything; "now" is pushed into the window instead by openWindow().
// Automatic checks are off until the user turns them on, so the fixture turns
// them on: most tests here are about what the schedule does once it is running.
// With auto: false the storage key is left out, as on a new install.
function fixture(people, { chrome = false, scheduler = {}, schedule = true, auto = true } = {}) {
  const data = {
    people: schedule
      ? people.map((source, i) => ({ lastCheckedAt: Date.now() - (people.length - i + 1) * DAY, nextDueAt: 1, ...source }))
      : people,
    scheduler: { nextSessionAt: 0, resumeAt: 0, ...scheduler },
    ...(auto ? { autoEnabled: true } : {})
  };
  const session = {}; // Session storage: emptied when the browser restarts.
  const listeners = {};
  const tabs = new Map();
  const closed = [];
  const shown = [];
  const messages = [];
  const alarms = [];
  const cleared = []; // Names of the alarms cleared, in order.
  const groups = new Map(); // Group ID → its title, color and collapsed state.
  let groupingFails = false;
  let canHide = false;
  let otherLinkedInTabs = [];
  let nextId = 1;
  let created = 0; // Tabs opened in all, including those closed since.
  const event = name => ({ addListener: fn => { listeners[name] = fn; } });
  const api = {
    storage: { local: {
      async get(keys) { const result = {}; for (const key of (Array.isArray(keys) ? keys : [keys])) result[key] = data[key]; return result; },
      async set(value) { Object.assign(data, structuredClone(value)); }
    }, session: {
      async get(keys) { const result = {}; for (const key of (Array.isArray(keys) ? keys : [keys])) if (key in session) result[key] = session[key]; return result; },
      async set(value) { Object.assign(session, structuredClone(value)); }
    } },
    alarms: {
      async clear(name) { cleared.push(name); },
      async create(name, options) { alarms.push({ name, ...options }); },
      async get() { return null; },
      onAlarm: event('alarm')
    },
    tabs: {
      onActivated: event('activated'),
      async create(options) { created++; const tab = { id: nextId++, ...options }; tabs.set(tab.id, tab); return tab; },
      async get(id) { if (!tabs.has(id)) throw Error('missing'); return tabs.get(id); },
      async remove(id) { tabs.delete(id); closed.push(id); },
      async hide(id) { tabs.get(id).hidden = true; return [id]; },
      async show(id) { tabs.get(id).hidden = false; shown.push(id); return [id]; },
      async query() { return otherLinkedInTabs; },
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
  vm.runInNewContext(code, {
    browser: api, console, Date, setTimeout: fn => setImmediate(fn),
    SourceUtils: require('../source.js'), StoreLock: require('../store-lock.js'), Scheduler
  });
  let firedPauses = 0;
  return {
    data, tabs, closed, shown, messages, alarms, cleared, listeners, groups,
    // tabs holds only the tabs open now, as a closed one is removed from it.
    opened() { return created; },
    failGrouping() { groupingFails = true; },
    enableHiding() { canHide = true; data.hideCheckTabs = true; },
    userHasLinkedInOpen(id = 999) { otherLinkedInTabs = [{ id, url: 'https://www.linkedin.com/feed/' }]; },
    // The browser closes and starts again. Tabs keep their IDs here, so a tab
    // from before can stand for another tab that now has the same ID.
    forgetSession() { for (const key of Object.keys(session)) delete session[key]; },
    async send(message, sender = {}) {
      return new Promise(resolve => {
        const asyncResponse = listeners.message(message, sender, resolve);
        if (asyncResponse !== true) resolve();
      });
    },
    // The pause between two pages is an alarm now, so the browser can stop the
    // background page while it runs. Fire the ones created since the last time.
    async runPauses() {
      const pauses = alarms.filter(alarm => alarm.name === 'linkedin-scan-pause').length;
      while (firedPauses < pauses) {
        firedPauses++;
        listeners.alarm({ name: 'linkedin-scan-pause' });
        await this.flush();
      }
    },
    async ready(id) { await this.send({ type: 'SCAN_PAGE_READY' }, { tab: { id } }); await this.flush(); },
    async complete(id) { await this.send({ type: 'SCAN_SCROLL_COMPLETE' }, { tab: { id } }); await this.flush(); await this.runPauses(); },
    async timeout() { this.listeners.alarm({ name: 'linkedin-scan-timeout' }); await this.flush(); await this.runPauses(); },
    async periodic() { this.listeners.alarm({ name: 'linkedin-periodic' }); await this.flush(); },
    async flush() { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); },
    // Open every page of the running session and return the addresses opened.
    async runSession(limit = 20) {
      const opened = [];
      while (this.data.scanJob?.running && opened.length < limit) {
        const tab = [...this.tabs.values()].at(-1);
        if (!tab) break;
        opened.push(tab.url.replace('https://www.linkedin.com', ''));
        await this.ready(tab.id);
        await this.complete(tab.id);
      }
      return opened;
    }
  };
}

const profile = name => ({ name: name.toUpperCase(), url: `https://www.linkedin.com/in/${name}/` });
const group = n => ({ name: `G${n}`, url: `https://www.linkedin.com/groups/${n}/` });

// The daily window is 08:00-23:00 local, so a test run at 02:00 would check
// nothing. Only a test about the window itself cares which hour it is.
const inWindow = Scheduler.inWindow(Date.now());
const windowed = (name, fn) => test(name, { skip: inWindow ? false : 'outside the 08:00-23:00 check window' }, fn);

test('scans sequentially, closes only inactive tabs, and completes', async () => {
  const f = fixture([group(1), group(2)]);
  assert.equal((await f.send({ type: 'SCAN_NOW' })).ok, true);
  assert.equal(f.tabs.size, 1);
  assert.equal((await f.send({ type: 'SCAN_NOW' })).ok, false);
  await f.ready(1);
  assert.deepEqual(f.closed, [], 'the source page is scrolled before it closes');
  assert.equal(f.messages.length, 1);
  assert.equal(f.messages[0].type, 'SCAN_SCROLL_START');
  await f.complete(1);
  assert.deepEqual(f.closed, [1]); assert.equal(f.tabs.size, 1, 'the first tab closed, the second opened');
  f.tabs.get(2).active = true;
  await f.ready(2); await f.complete(2);
  assert.deepEqual(f.closed, [1]); assert.equal(f.tabs.has(2), true);
  assert.equal(f.data.scanJob.running, false); assert.equal(f.data.scanJob.checked, 2);
});

test('timeout closes the extension-created tab and reports failure', async () => {
  const f = fixture([profile('a')]);
  await f.send({ type: 'SCAN_NOW' });
  await f.timeout();
  assert.equal(f.data.scanJob.failed, 1);
  assert.deepEqual(f.closed, [1]);
  for (let i = 0; i < 3; i++) await f.timeout();
  assert.equal(f.data.scanJob.running, false);
  assert.equal(f.data.scanJob.failed, 3, 'a profile is three pages');
});

test('empty list does not open tabs', async () => {
  const f = fixture([]); assert.equal((await f.send({ type: 'SCAN_NOW' })).ok, false); assert.equal(f.tabs.size, 0);
});

test('hides and closes only the temporary checking tab', async () => {
  const f = fixture([group(1)]);
  f.enableHiding();
  await f.send({ type: 'SCAN_NOW' });
  assert.equal(f.tabs.get(1).hidden, true);
  await f.ready(1); await f.complete(1);
  assert.deepEqual(f.closed, [1]);
});

test('keeps a checking tab the user selected earlier, but closes the next one', async () => {
  const f = fixture([profile('a')]);
  await f.send({ type: 'SCAN_NOW' });
  f.listeners.activated({ tabId: 1 }); f.listeners.activated({ tabId: 99 }); await f.flush();
  await f.timeout();
  assert.deepEqual(f.closed, []);
  await f.timeout();
  assert.deepEqual(f.closed, [2]);
});

test('preserves a tab that the user unhid', async () => {
  const f = fixture([group(1)]);
  f.enableHiding();
  await f.send({ type: 'SCAN_NOW' });
  f.tabs.get(1).hidden = false;
  await f.ready(1); await f.complete(1);
  assert.deepEqual(f.closed, []);
  assert.equal(f.data.scanJob.checked, 1);
  assert.equal(f.tabs.has(1), true);
});

test('opens a group directly instead of appending the profile activity path', async () => {
  const f = fixture([group(123)]);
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

test('checks posts, reactions and comments of one person before the next', async () => {
  const f = fixture([profile('a'), profile('b')]);
  await f.send({ type: 'SCAN_NOW' });
  const opened = await f.runSession();
  const pages = name => ['all', 'reactions', 'comments'].map(tab => `/in/${name}/recent-activity/${tab}/`);
  assert.deepEqual(opened, [...pages('a'), ...pages('b')], 'two profiles fill one session; the feed is separate');
  assert.equal(f.data.scanJob.checked, 6); assert.equal(f.data.scanJob.failed, 0);
  assert.ok(f.messages.every(message => message.screens >= 1 && message.screens <= 2), 'one or two screens on a source page');
});

test('in Chrome, collapses the checking tab into a group, then closes it', async () => {
  const f = fixture([group(1)], { chrome: true });
  f.enableHiding();
  await f.send({ type: 'SCAN_NOW' });
  const groupId = f.tabs.get(1).groupId;
  assert.deepEqual(f.groups.get(groupId), { title: 'LinkedIn check', color: 'grey', collapsed: true });
  assert.doesNotMatch(f.data.scanStatus.message, /could not be hidden/);
  await f.ready(1); await f.complete(1);
  assert.deepEqual(f.closed, [1]);
});

test('in Chrome, leaves check tabs ungrouped when hiding is off', async () => {
  const f = fixture([group(1)], { chrome: true });
  await f.send({ type: 'SCAN_NOW' });
  assert.equal(f.groups.size, 0);
  assert.equal(f.tabs.get(1).groupId, undefined);
});

test('in Chrome, a checking tab the user selected stays open, outside the group', async () => {
  const f = fixture([profile('a')], { chrome: true });
  f.enableHiding();
  await f.send({ type: 'SCAN_NOW' });
  f.listeners.activated({ tabId: 1 }); await f.flush();
  await f.timeout();
  assert.deepEqual(f.closed, []);
  assert.equal(f.tabs.get(1).groupId, -1);
});

test('in Chrome, a tab that cannot be grouped is still checked', async () => {
  const f = fixture([group(1)], { chrome: true });
  f.enableHiding();
  f.failGrouping();
  await f.send({ type: 'SCAN_NOW' });
  assert.match(f.data.scanStatus.message, /could not be hidden/);
  await f.ready(1); await f.complete(1);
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
  const f = fixture([group(1), group(2), group(3)]);
  await f.send({ type: 'SCAN_NOW' });
  await f.ready(1); await f.complete(1);
  assert.equal(f.tabs.get(2).url, 'https://www.linkedin.com/groups/2/');
  // The browser closes while the second group is checked, then starts again.
  f.forgetSession();
  f.listeners.startup(); await f.flush();
  // Nothing runs in the first minutes after a restart.
  assert.ok(f.data.scheduler.resumeAt > Date.now() + MINUTE);
  await f.periodic();
  assert.equal(f.tabs.size, 2, 'the restart delay holds the next page back');
  f.data.scheduler.resumeAt = 0;
  await f.periodic();
  assert.equal(f.tabs.get(3)?.url, 'https://www.linkedin.com/groups/3/', 'the next group is checked');
  assert.deepEqual(f.closed, [1], 'the tab from before the restart is left alone');
  await f.ready(3); await f.complete(3);
  assert.equal(f.data.scanJob.running, false);
  assert.equal(f.data.scanJob.checked, 3);
  assert.equal(f.data.scanJob.failed, 1, 'the interrupted page is unconfirmed');
});

test('after a restart, never closes the tab that now has the old check tab\'s ID', async () => {
  const f = fixture([group(1), group(2)], { chrome: true });
  await f.send({ type: 'SCAN_NOW' });
  // Chrome restarts, keeps the check's timeout alarm, and gives the old check
  // tab's ID to one of the user's tabs. The alarm runs before the restart is handled.
  f.forgetSession();
  f.tabs.get(1).url = 'https://example.com/';
  await f.timeout();
  assert.deepEqual(f.closed, []);
  assert.equal(f.tabs.has(1), true);
  f.listeners.startup(); await f.flush();
  assert.deepEqual(f.closed, []);
  f.data.scheduler.resumeAt = 0;
  await f.periodic();
  assert.equal(f.tabs.get(2)?.url, 'https://www.linkedin.com/groups/2/', 'the check goes on');
});

// ---- The schedule ----

test('a list with no schedule is spread over a cycle before anything is checked', async () => {
  const people = Array.from({ length: 6 }, (_, i) => profile(`p${i}`));
  const f = fixture(people, { schedule: false });
  await f.periodic();
  assert.equal(f.tabs.size, 0, 'no page is opened on the run that sets the schedule');
  assert.equal(f.data.people.every(source => source.nextDueAt > 0), true);
  const times = f.data.people.map(source => source.nextDueAt).sort((a, b) => a - b);
  assert.ok(times.filter(time => time <= Date.now()).length <= 1, 'at most one source is due at once');
  // Six profiles over a three-day cycle: the first comes up within half a day,
  // the last near the end of the cycle.
  assert.ok(times[0] <= Date.now() + 12 * HOUR);
  assert.ok(times.at(-1) > Date.now() + 2 * DAY);
  assert.ok(times.at(-1) < Date.now() + Scheduler.CYCLE_MS);
  assert.ok(f.data.scheduler.feedDueAt > Date.now(), 'the feed is scheduled too, not checked now');
});

windowed('a session stops at six pages and the rest stays due', async () => {
  const f = fixture([profile('a'), profile('b'), profile('c')]);
  await f.periodic();
  const opened = await f.runSession();
  assert.equal(opened.length, 6, 'two of the three profiles');
  assert.equal(f.data.scheduler.pagesToday, 6);
  // The two checked are no longer due; the third still is.
  const due = f.data.people.filter(source => (source.nextDueAt || 0) <= Date.now());
  assert.deepEqual(due.map(source => source.name), ['C']);
  assert.ok(f.data.scheduler.nextSessionAt > Date.now() + 2 * HOUR - 1000, 'the next session is hours away');
});

windowed('the day stops at twelve pages, whatever the length of the list', async () => {
  const f = fixture(Array.from({ length: 8 }, (_, i) => profile(`p${i}`)));
  let total = 0;
  for (let session = 0; session < 4; session++) {
    f.data.scheduler.nextSessionAt = 0;
    await f.periodic();
    total += (await f.runSession()).length;
  }
  assert.equal(total, 12, 'four sessions in one day still open only twelve pages');
  assert.equal(f.data.scheduler.pagesToday, 12);
  assert.match(f.data.scanStatus.message, /12\/12 pages today/);
  // A fifth session is refused outright, by alarm or by hand.
  f.data.scheduler.nextSessionAt = 0;
  await f.periodic();
  assert.equal(f.data.scheduler.pagesToday, 12, 'no page past the limit');
  assert.match((await f.send({ type: 'SCAN_NOW' })).message, /daily limit of 12 pages/);
  // The sources left are still due: nothing is lost, it simply waits.
  assert.equal(f.data.people.filter(source => (source.nextDueAt || 0) <= Date.now()).length, 4);
});

windowed('a page is counted even when it shows no posts', async () => {
  const f = fixture([profile('a')]);
  await f.periodic();
  await f.timeout();
  assert.equal(f.data.scheduler.pagesToday, 2, 'the page given up and the next one opened');
  assert.equal(f.data.scanJob.failed, 1);
});

windowed('the home feed runs on its own, not beside the profiles', async () => {
  const f = fixture([profile('a'), profile('b')], { scheduler: { feedDueAt: 1 } });
  await f.periodic();
  const opened = await f.runSession();
  assert.deepEqual(opened, ['/feed/'], 'the feed session holds nothing else');
  assert.equal(f.messages.at(-1).screens >= 2 && f.messages.at(-1).screens <= 3, true, 'two or three screens');
  assert.ok(f.data.scheduler.feedDueAt > Date.now() + 2 * DAY, 'the feed is due again in days');
  assert.ok(f.alarms.some(alarm => alarm.name === 'linkedin-scan-timeout' && alarm.delayInMinutes === 2));
  // The profiles were untouched and are still due.
  assert.equal(f.data.people.every(source => !source.lastCheckedAt || source.lastCheckedAt < Date.now() - DAY), true);
});

windowed('an unfinished profile stays due, so a session lost to a closed browser is not lost', async () => {
  const f = fixture([profile('a')]);
  await f.periodic();
  // Two of the three pages are done; the browser then closes.
  await f.ready(1); await f.complete(1);
  await f.ready(2); await f.complete(2);
  assert.equal(f.data.people[0].lastCheckedAt < Date.now() - DAY, true, 'not marked checked yet');
  assert.equal(f.data.people[0].nextDueAt, 1, 'still due');
  // The last page finishes the profile and moves it on.
  await f.ready(3); await f.complete(3);
  assert.ok(f.data.people[0].lastCheckedAt > Date.now() - 5000);
  assert.ok(f.data.people[0].nextDueAt > Date.now() + 2 * DAY);
});

windowed('pauses between pages with an alarm, so the browser may stop meanwhile', async () => {
  const f = fixture([group(1), group(2)]);
  await f.periodic();
  await f.send({ type: 'SCAN_SCROLL_COMPLETE' }, { tab: { id: 1 } });
  await f.flush();
  assert.equal(f.opened(), 1, 'the next page waits for the pause');
  const pause = f.alarms.filter(alarm => alarm.name === 'linkedin-scan-pause').at(-1);
  assert.ok(pause, 'a pause alarm was set');
  assert.ok(pause.delayInMinutes >= 0.5 && pause.delayInMinutes <= 1.5, '30 to 90 seconds');
  await f.runPauses();
  assert.equal(f.opened(), 2, 'the pause opened the next page');
});

test('nothing is checked outside the daily window', async () => {
  const f = fixture([profile('a')]);
  const realNow = Date.now;
  // Three in the morning, local time.
  const night = new Date(2026, 5, 10, 3, 0).getTime();
  Date.now = () => night;
  try {
    await f.periodic();
    assert.equal(f.tabs.size, 0);
  } finally {
    Date.now = realNow;
  }
});

windowed('a session waits while the user is on LinkedIn', async () => {
  const f = fixture([profile('a')]);
  f.userHasLinkedInOpen();
  await f.periodic();
  assert.equal(f.tabs.size, 0, 'the user\'s own tab holds the check back');
});

windowed('a session waits shortly after the user used LinkedIn', async () => {
  const f = fixture([profile('a')]);
  f.data.lastManualActivity = Date.now() - MINUTE;
  await f.periodic();
  assert.equal(f.tabs.size, 0);
  f.data.lastManualActivity = Date.now() - 30 * MINUTE;
  await f.periodic();
  assert.equal(f.tabs.size, 1, 'half an hour later the check runs');
});

// ---- LinkedIn pushing back ----

windowed('a sign-in page stops every check for three days and drops the queue', async () => {
  const f = fixture([profile('a'), profile('b')]);
  await f.periodic();
  assert.equal(f.tabs.size, 1);
  f.tabs.get(1).url = 'https://www.linkedin.com/checkpoint/challenge/';
  await f.timeout();
  assert.deepEqual(f.closed, [1], 'the extension\'s own tab is closed');
  assert.equal(f.data.scanJob.running, false);
  assert.deepEqual(f.data.scanJob.queue, [], 'the rest of the session is dropped');
  const left = f.data.scheduler.cooldownUntil - Date.now();
  assert.ok(left > 71 * HOUR && left <= 72 * HOUR, 'three days');
  assert.match(f.data.scanStatus.message, /stopped until/);
  // Nothing starts again while the cooldown lasts, by alarm or by hand.
  f.data.scheduler.nextSessionAt = 0;
  await f.periodic();
  assert.equal(f.opened(), 1, 'no new tab');
  const manual = await f.send({ type: 'SCAN_NOW' });
  assert.equal(manual.ok, false);
  assert.match(manual.message, /stopped until/);
  assert.equal(f.opened(), 1);
});

windowed('checks start again once the cooldown has passed', async () => {
  const f = fixture([profile('a')], { scheduler: { cooldownUntil: Date.now() - 1000, cooldownReason: 'tested' } });
  await f.periodic();
  assert.equal(f.tabs.size, 1);
});

// ---- The check the user asks for ----

test('a check asked for by hand is one session, counted against the daily limit', async () => {
  const f = fixture([profile('a'), profile('b'), profile('c')]);
  assert.equal((await f.send({ type: 'SCAN_NOW' })).ok, true);
  const opened = await f.runSession();
  assert.equal(opened.length, 6, 'the button opens a session, not the whole list');
  assert.equal(f.data.scheduler.pagesToday, 6);
});

test('a check asked for by hand is refused once the day is full', async () => {
  const f = fixture([profile('a')], { scheduler: { pagesToday: 12, pagesDayKey: Scheduler.dayKey(Date.now()) } });
  const result = await f.send({ type: 'SCAN_NOW' });
  assert.equal(result.ok, false);
  assert.match(result.message, /daily limit of 12 pages/);
  assert.equal(f.tabs.size, 0);
});

test('a check asked for by hand takes the oldest sources when none is due', async () => {
  const f = fixture([profile('a')], { scheduler: {} });
  f.data.people = [{ ...profile('a'), lastCheckedAt: Date.now() - 2 * DAY, nextDueAt: Date.now() + DAY }];
  assert.equal((await f.send({ type: 'SCAN_NOW' })).ok, true, 'the button still checks the oldest source');
  assert.equal(f.tabs.size, 1);
});

test('a check asked for by hand runs even with a LinkedIn tab open and recent activity', async () => {
  const f = fixture([profile('a'), profile('b')]);
  f.userHasLinkedInOpen();
  f.data.lastManualActivity = Date.now() - MINUTE;
  assert.equal((await f.send({ type: 'SCAN_NOW' })).ok, true, 'a deliberate click is not held back by overlap');
  assert.equal(f.opened(), 1);
});

test('a check asked for by hand never repeats a source checked today', async () => {
  const f = fixture([profile('a')], { scheduler: {} });
  f.data.people = [{ ...profile('a'), lastCheckedAt: Date.now() - HOUR, nextDueAt: 1 }];
  const result = await f.send({ type: 'SCAN_NOW' });
  assert.equal(result.ok, false);
  assert.match(result.message, /within the last day/);
  assert.equal(f.tabs.size, 0);
});

// ---- Automatic checks are off until they are turned on ----

const periodicAlarms = f => f.alarms.filter(alarm => alarm.name === 'linkedin-periodic');

test('a new install schedules nothing: the key is missing, so checks are off', async () => {
  const f = fixture([profile('a')], { auto: false });
  await f.flush();
  assert.deepEqual(periodicAlarms(f), [], 'no periodic alarm is created');
  assert.ok(f.cleared.includes('linkedin-periodic'), 'any alarm left from before is cleared');
  await f.periodic();
  assert.equal(f.opened(), 0, 'not even a fired alarm starts a session');
  assert.equal(f.data.people[0].lastCheckedAt < Date.now() - DAY, true, 'nothing was checked');
});

test('someone who turned checks on keeps them on', async () => {
  const f = fixture([profile('a')]);
  await f.flush();
  assert.equal(periodicAlarms(f).length, 1, 'the periodic alarm is set');
  assert.equal(periodicAlarms(f)[0].periodInMinutes, 30);
  await f.periodic();
  assert.equal(f.opened(), 1, 'a session starts');
});

test('turning automatic checks off clears the alarm; turning them on sets it again', async () => {
  const f = fixture([profile('a')]);
  await f.flush();
  assert.equal((await f.send({ type: 'SET_AUTO', enabled: false })).ok, true);
  assert.equal(f.data.autoEnabled, false);
  assert.ok(f.cleared.includes('linkedin-periodic'));
  await f.periodic();
  assert.equal(f.opened(), 0, 'no session once they are off');
  const before = periodicAlarms(f).length;
  assert.equal((await f.send({ type: 'SET_AUTO', enabled: true })).ok, true);
  assert.equal(f.data.autoEnabled, true);
  assert.equal(periodicAlarms(f).length, before + 1, 'the alarm is set again');
});

test('"Check now" works while automatic checks are off', async () => {
  const f = fixture([profile('a'), profile('b')], { auto: false });
  assert.equal((await f.send({ type: 'SCAN_NOW' })).ok, true);
  const opened = await f.runSession();
  assert.equal(opened.length, 6, 'the same session as any other');
  assert.equal(f.data.scheduler.pagesToday, 6);
  assert.equal(f.data.autoEnabled, undefined, 'the button does not turn automatic checks on');
});

test('"Check now" while off still respects the cooldown and the daily limit', async () => {
  const stopped = fixture([profile('a')], { auto: false, scheduler: { cooldownUntil: Date.now() + HOUR, cooldownReason: 'tested' } });
  assert.equal((await stopped.send({ type: 'SCAN_NOW' })).ok, false);
  assert.equal(stopped.opened(), 0);
  const full = fixture([profile('a')], { auto: false, scheduler: { pagesToday: 12, pagesDayKey: Scheduler.dayKey(Date.now()) } });
  assert.equal((await full.send({ type: 'SCAN_NOW' })).ok, false);
  assert.equal(full.opened(), 0);
});
