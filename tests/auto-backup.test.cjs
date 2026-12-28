const { test } = require('node:test');
const assert = require('node:assert/strict');
const backup = require('../backup.js');
const { start } = require('../auto-backup.js');

const tick = () => new Promise(resolve => setTimeout(resolve, 30));
// Monday 28 December 2026, at noon local time.
const MONDAY = new Date(2026, 11, 28, 12);
const daysAfter = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 12);
function fixture(people, today = MONDAY) {
  const clock = { today };
  const data = { people };
  const files = [];
  let storageListener, downloadListener, alarmListener;
  const alarms = new Map();
  let fail = false;
  const api = {
    storage: {
      local: { async get(keys) { return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, data[key]])); }, async set(value) { Object.assign(data, value); } },
      onChanged: { addListener(fn) { storageListener = fn; } }
    },
    alarms: { async get(name) { return alarms.get(name); }, async create(name, options) { alarms.set(name, options); }, onAlarm: { addListener(fn) { alarmListener = fn; } } },
    downloads: {
      async download(options) { if (fail) throw new Error('disk error'); files.push({ ...options, contents: await (await fetch(options.url)).text() }); return files.length; },
      async search() { return [{ state: 'complete' }]; },
      onChanged: { addListener(fn) { downloadListener = fn; } }
    }
  };
  start(api, backup, { now: () => clock.today });
  return { data, files, clock, async fire() { await tick(); alarms.delete('linkedin-backup-pending'); alarmListener({ name: 'linkedin-backup-pending' }); await tick(); }, change(people) { data.people = people; storageListener({ people: { newValue: people } }, 'local'); },
    changeState(key, value) { data[key] = value; storageListener({ [key]: { newValue: value } }, 'local'); },
    fail() { fail = true; }, interrupt(id) { downloadListener({ id, state: { current: 'interrupted' } }); } };
}
const source = url => ({ url, name: 'Example' });

test('backs up existing and changed lists as independently importable files', async () => {
  const f = fixture([source('https://www.linkedin.com/in/example/')]);
  await tick();
  assert.equal(f.files.length, 0);
  await f.fire();
  assert.equal(f.files.length, 1);
  assert.equal(f.files[0].conflictAction, 'overwrite');
  assert.equal(f.files[0].filename, 'linkedin-feeder-backups/automatic-backup-1-monday.json');
  assert.match(f.files[0].url, /^blob:/);
  assert.equal(backup.parse(f.files[0].contents).sources.length, 1);
  assert.match(f.data.autoBackupStatus.message, /saved/i);
  assert.match(f.data.autoBackupStatus.message, /automatic-backup-1-monday\.json/);
  f.change([source('https://www.linkedin.com/in/example/'), source('https://www.linkedin.com/in/other/')]);
  await tick();
  assert.equal(f.files.length, 1, 'changes are grouped until the scheduled backup');
  await f.fire();
  assert.equal(backup.parse(f.files[1].contents).sources.length, 2);
  assert.equal(f.files[1].filename, f.files[0].filename, 'the same day updates the same file');
  f.change([]);
  await f.fire();
  assert.equal(f.files.length, 2, 'empty list must not remove previous snapshots');
});

test('keeps one file for each day of the week', async () => {
  const f = fixture([source('https://www.linkedin.com/in/example/')]);
  const names = [];
  for (let day = 0; day < 8; day++) {
    f.clock.today = daysAfter(MONDAY, day);
    f.changeState('lastScanAt', day + 1);
    await f.fire();
    names.push(f.files.at(-1).filename.replace('linkedin-feeder-backups/', ''));
  }
  assert.deepEqual(names, [
    'automatic-backup-1-monday.json', 'automatic-backup-2-tuesday.json', 'automatic-backup-3-wednesday.json',
    'automatic-backup-4-thursday.json', 'automatic-backup-5-friday.json', 'automatic-backup-6-saturday.json',
    'automatic-backup-7-sunday.json', 'automatic-backup-1-monday.json'
  ]);
  assert.ok(f.files.every(file => file.conflictAction === 'overwrite'), 'a week later, the same day replaces its old file');
});

test('backs up changes to posts and read state', async () => {
  const f = fixture([source('https://www.linkedin.com/in/example/')]); await f.fire();
  const post = { author: 'Example', authorUrl: 'https://www.linkedin.com/in/example/', url: 'https://www.linkedin.com/posts/example/', text: 'Example post' };
  const key = JSON.stringify([post.authorUrl, post.url]);
  f.changeState('posts', [post]);
  f.changeState('readKeys', { [key]: true });
  await f.fire();
  assert.equal(backup.parse(f.files.at(-1).contents).posts[0].text, post.text);
  assert.equal(backup.parse(f.files.at(-1).contents).readKeys[key], true);
});

test('reports download errors and interruptions', async () => {
  const f = fixture([]); await tick();
  f.fail(); f.change([source('https://www.linkedin.com/in/example/')]); await f.fire();
  assert.match(f.data.autoBackupStatus.message, /failed.*disk error/i);
  const g = fixture([source('https://www.linkedin.com/in/example/')]); await g.fire();
  g.interrupt(1); await tick();
  assert.match(g.data.autoBackupStatus.message, /failed/i);
});
