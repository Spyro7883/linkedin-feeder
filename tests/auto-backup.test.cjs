const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const backup = require('../backup.js');
const { start } = require('../auto-backup.js');

const tick = () => new Promise(resolve => setTimeout(resolve, 30));
// Monday 28 December 2026, at noon local time.
const MONDAY = new Date(2026, 11, 28, 12);
const daysAfter = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 12);
// With chrome: true, the backup cannot create blob URLs itself, like Chrome's
// service worker: it must use the offscreen document (offscreen.js).
function fixture(people, today = MONDAY, { chrome = false } = {}) {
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
  // The offscreen document runs the real offscreen.js while it is open.
  const offscreen = { log: [], revoked: [], listener: null };
  if (chrome) {
    const code = fs.readFileSync(path.join(__dirname, '..', 'offscreen.js'), 'utf8');
    const pageURL = { createObjectURL: blob => URL.createObjectURL(blob), revokeObjectURL: url => { offscreen.revoked.push(url); URL.revokeObjectURL(url); } };
    api.offscreen = {
      async createDocument(parameters) {
        if (offscreen.listener) throw new Error('Only a single offscreen document may be created.');
        offscreen.log.push(['create', parameters]);
        vm.runInNewContext(code, { chrome: { runtime: { onMessage: { addListener(fn) { offscreen.listener = fn; } } } }, URL: pageURL, Blob });
      },
      async closeDocument() { offscreen.log.push(['close']); offscreen.listener = null; }
    };
    api.runtime = {
      async getContexts() { return offscreen.listener ? [{ contextType: 'OFFSCREEN_DOCUMENT' }] : []; },
      async sendMessage(message) {
        if (!offscreen.listener) throw new Error('Could not establish connection. Receiving end does not exist.');
        let response;
        offscreen.listener(message, {}, value => { response = value; });
        return response;
      }
    };
  }
  start(api, backup, { now: () => clock.today, ...(chrome ? { canCreateBlobURLs: false } : {}) });
  return { data, files, clock, offscreen, alarms, async fire() { await tick(); alarms.delete('linkedin-backup-pending'); alarmListener({ name: 'linkedin-backup-pending' }); await tick(); }, change(people) { data.people = people; storageListener({ people: { newValue: people } }, 'local'); },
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

test('in Chrome, the offscreen document makes the file, then closes', async () => {
  const f = fixture([source('https://www.linkedin.com/in/example/')], MONDAY, { chrome: true });
  await f.fire();
  assert.equal(f.files.length, 1);
  assert.equal(f.files[0].filename, 'linkedin-feeder-backups/automatic-backup-chrome-1-monday.json',
    'Chrome writes its own files, so it cannot replace a Firefox backup of the same day');
  assert.match(f.files[0].url, /^blob:/);
  assert.equal(backup.parse(f.files[0].contents).sources.length, 1);
  assert.match(f.data.autoBackupStatus.message, /saved/i);
  assert.deepEqual(f.offscreen.log[0], ['create', { url: 'offscreen.html', reasons: ['BLOBS'], justification: 'Create the automatic backup file for download.' }]);
  assert.deepEqual(f.offscreen.revoked, [f.files[0].url], 'the file is released once downloaded');
  assert.deepEqual(f.offscreen.log.at(-1), ['close'], 'the document closes when no file is left');
  f.change([source('https://www.linkedin.com/in/example/'), source('https://www.linkedin.com/in/other/')]);
  await f.fire();
  assert.equal(backup.parse(f.files[1].contents).sources.length, 2);
  assert.equal(f.offscreen.log.filter(([action]) => action === 'create').length, 2, 'the next backup opens it again');
});

test('in Chrome, a failed download releases the file and closes the document', async () => {
  const f = fixture([source('https://www.linkedin.com/in/example/')], MONDAY, { chrome: true });
  f.fail();
  await f.fire();
  assert.match(f.data.autoBackupStatus.message, /failed.*disk error/i);
  assert.equal(f.offscreen.revoked.length, 1);
  assert.deepEqual(f.offscreen.log.at(-1), ['close']);
});

test('starring a post starts a backup, which holds the stars', async () => {
  const f = fixture([source('https://www.linkedin.com/in/example/')]); await f.fire();
  const post = { author: 'Example', authorUrl: 'https://www.linkedin.com/in/example/', url: 'https://www.linkedin.com/posts/example/', text: 'Example post' };
  const key = JSON.stringify([post.authorUrl, post.url]);
  f.data.posts = [post];
  f.alarms.clear();
  f.changeState('starredKeys', { [key]: true }); await tick();
  assert.equal(f.alarms.has('linkedin-backup-pending'), true, 'a star alone schedules a backup');
  await f.fire();
  assert.equal(backup.parse(f.files.at(-1).contents).starredKeys[key], true);
});
