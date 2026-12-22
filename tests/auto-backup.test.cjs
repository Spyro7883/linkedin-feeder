const { test } = require('node:test');
const assert = require('node:assert/strict');
const backup = require('../backup.js');
const { start } = require('../auto-backup.js');

const tick = () => new Promise(resolve => setTimeout(resolve, 30));
function fixture(people) {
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
  start(api, backup);
  return { data, files, async fire() { await tick(); alarms.delete('linkedin-backup-pending'); alarmListener({ name: 'linkedin-backup-pending' }); await tick(); }, change(people) { data.people = people; storageListener({ people: { newValue: people } }, 'local'); },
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
  assert.match(f.files[0].filename, /^linkedin-feeder-backups\/automatic-backup-[0-9TZ-]+\.json$/);
  assert.match(f.files[0].url, /^blob:/);
  assert.equal(backup.parseFull(f.files[0].contents).sources.length, 1);
  assert.match(f.data.autoBackupStatus.message, /saved/i);
  f.change([source('https://www.linkedin.com/in/example/'), source('https://www.linkedin.com/in/other/')]);
  await tick();
  assert.equal(f.files.length, 1, 'changes are grouped until the scheduled backup');
  await f.fire();
  assert.equal(backup.parseFull(f.files[1].contents).sources.length, 2);
  assert.equal(f.files[1].filename, f.files[0].filename, 'one installation updates one file');
  const reinstalled = fixture([source('https://www.linkedin.com/in/example/')]);
  await reinstalled.fire();
  assert.notEqual(reinstalled.files[0].filename, f.files[0].filename, 'a new installation keeps the earlier backup');
  f.change([]);
  await f.fire();
  assert.equal(f.files.length, 2, 'empty list must not remove previous snapshots');
});

test('backs up changes to posts and read state', async () => {
  const f = fixture([source('https://www.linkedin.com/in/example/')]); await f.fire();
  const post = { author: 'Example', authorUrl: 'https://www.linkedin.com/in/example/', url: 'https://www.linkedin.com/posts/example/', text: 'Example post' };
  const key = JSON.stringify([post.authorUrl, post.url]);
  f.changeState('posts', [post]);
  f.changeState('readKeys', { [key]: true });
  await f.fire();
  assert.equal(backup.parseFull(f.files.at(-1).contents).posts[0].text, post.text);
  assert.equal(backup.parseFull(f.files.at(-1).contents).readKeys[key], true);
});

test('reports download errors and interruptions', async () => {
  const f = fixture([]); await tick();
  f.fail(); f.change([source('https://www.linkedin.com/in/example/')]); await f.fire();
  assert.match(f.data.autoBackupStatus.message, /failed.*disk error/i);
  const g = fixture([source('https://www.linkedin.com/in/example/')]); await g.fire();
  g.interrupt(1); await tick();
  assert.match(g.data.autoBackupStatus.message, /failed/i);
});
