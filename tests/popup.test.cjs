const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const SourceUtils = require('../source.js');
const StoreLock = require('../store-lock.js');
const Scheduler = require('../scheduler.js');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

// The extension menu with the given storage, and a stand-in for each element
// it reads or writes. Only what popup.js touches is provided.
function menu(stored = {}) {
  const data = { people: [], posts: [], ...stored };
  const elements = new Map();
  const timers = [];
  const element = () => ({
    textContent: '', value: '', checked: false, disabled: false, listeners: {},
    addEventListener(name, fn) { this.listeners[name] = fn; },
    replaceChildren() {}, append() {}, reset() {}, focus() {}
  });
  const $ = selector => {
    if (!elements.has(selector)) elements.set(selector, element());
    return elements.get(selector);
  };
  const context = {
    document: { querySelector: $, createElement: element },
    browser: {
      storage: {
        local: {
          async get(keys) { const result = {}; for (const key of (Array.isArray(keys) ? keys : [keys])) result[key] = data[key]; return result; },
          async set(value) { Object.assign(data, structuredClone(value)); }
        },
        onChanged: { addListener() {} }
      },
      runtime: { async sendMessage() { return { ok: true }; } },
      tabs: { async create() {}, async query() { return []; }, async sendMessage() { return null; } },
      permissions: { async contains() { return true; } }
    },
    SourceUtils, StoreLock, Scheduler, Date, downloadJSON() {},
    // Record the timers the menu sets, so the cooldown one can be inspected
    // and run without waiting for it.
    setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length; },
    clearTimeout(id) { if (timers[id - 1]) timers[id - 1].cleared = true; }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'popup.js'), 'utf8'), context);
  return {
    data, timers, $,
    async settle() { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); },
    async render() { await vm.runInContext('render()', context); }
  };
}

test('a new install shows automatic checks as off', async () => {
  const m = menu();
  await m.settle();
  assert.equal(m.$('#auto').checked, false, 'the box is clear until the user ticks it');
  assert.match(m.$('#scan-schedule').textContent, /Automatic checks are off/);
  assert.match(m.$('#scan-schedule').textContent, /Pages today: 0\/12/);
  assert.equal(m.$('#scan').disabled, false, '"Check now" still works');
});

test('shows how much of the day is left and when the next session is due', async () => {
  const next = Date.now() + 2 * HOUR;
  const m = menu({ autoEnabled: true, scheduler: { pagesToday: 7, pagesDayKey: Scheduler.dayKey(Date.now()), nextSessionAt: next } });
  await m.settle();
  assert.equal(m.$('#auto').checked, true);
  assert.match(m.$('#scan-schedule').textContent, /Pages today: 7\/12/);
  assert.match(m.$('#scan-schedule').textContent, /Next session: /);
  assert.equal(m.$('#scan').disabled, false);
});

test('a page count from another day is not carried over', async () => {
  const m = menu({ autoEnabled: true, scheduler: { pagesToday: 12, pagesDayKey: '2000-1-1' } });
  await m.settle();
  assert.match(m.$('#scan-schedule').textContent, /Pages today: 0\/12/);
});

test('says the next check is tomorrow once the day is full', async () => {
  const m = menu({ autoEnabled: true, scheduler: { pagesToday: 12, pagesDayKey: Scheduler.dayKey(Date.now()) } });
  await m.settle();
  assert.match(m.$('#scan-schedule').textContent, /Pages today: 12\/12/);
  assert.match(m.$('#scan-schedule').textContent, /next check runs tomorrow/);
  assert.equal(m.$('#scan').disabled, false, 'the button stays pressable; the background refuses it');
});

test('a running check is shown as such', async () => {
  const m = menu({ autoEnabled: true, scanJob: { running: true }, scheduler: { pagesToday: 3, pagesDayKey: Scheduler.dayKey(Date.now()) } });
  await m.settle();
  assert.match(m.$('#scan-schedule').textContent, /A check is running/);
});

// ---- The stop after LinkedIn asks for a check ----

test('"Check now" is turned off while the checks are stopped, and says why', async () => {
  const until = Date.now() + 10 * HOUR;
  const m = menu({ scheduler: { cooldownUntil: until, cooldownReason: 'LinkedIn asked for a sign-in or a security check.' } });
  await m.settle();
  assert.equal(m.$('#scan').disabled, true, 'the button cannot be pressed past the stop');
  const text = m.$('#scan-schedule').textContent;
  assert.match(text, /stopped until/);
  assert.match(text, /sign-in or a security check/, 'the reason is shown');
  assert.match(text, new RegExp(new Date(until).toLocaleString().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'and the time it ends');
  assert.match(text, /Pages today: 0\/12/, 'the page count stays');
});

test('a menu left open becomes usable again when the stop ends', async () => {
  const until = Date.now() + 5 * MINUTE;
  const m = menu({ scheduler: { cooldownUntil: until, cooldownReason: 'tested' } });
  await m.settle();
  assert.equal(m.$('#scan').disabled, true);
  // One timer is waiting, set to just after the stop ends.
  const waiting = m.timers.filter(timer => !timer.cleared);
  assert.equal(waiting.length, 1);
  assert.ok(waiting[0].ms > 5 * MINUTE && waiting[0].ms <= 5 * MINUTE + 2000);
  // The stop ends and the timer runs: the button comes back.
  m.data.scheduler = { cooldownUntil: Date.now() - 1000, cooldownReason: 'tested' };
  waiting[0].fn();
  await m.settle();
  assert.equal(m.$('#scan').disabled, false);
  assert.doesNotMatch(m.$('#scan-schedule').textContent, /stopped until/);
});

test('rendering again replaces the waiting timer instead of adding one', async () => {
  const m = menu({ scheduler: { cooldownUntil: Date.now() + HOUR, cooldownReason: 'tested' } });
  await m.settle();
  for (let i = 0; i < 5; i++) await m.render();
  assert.equal(m.timers.filter(timer => !timer.cleared).length, 1, 'timers do not pile up');
});

test('no timer is left waiting when the checks are not stopped', async () => {
  const m = menu({ autoEnabled: true });
  await m.settle();
  assert.deepEqual(m.timers.filter(timer => !timer.cleared), []);
});
