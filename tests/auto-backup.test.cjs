const { test } = require('node:test');
const assert = require('node:assert/strict');
const backup = require('../backup.js');
const { start } = require('../auto-backup.js');

const tick = () => new Promise(resolve => setTimeout(resolve, 30));
function fixture(people) {
  const data = { people };
  const files = [];
  let storageListener, downloadListener;
  let fail = false;
  const api = {
    storage: {
      local: { async get(key) { return { [key]: data[key] }; }, async set(value) { Object.assign(data, value); } },
      onChanged: { addListener(fn) { storageListener = fn; } }
    },
    downloads: {
      async download(options) { if (fail) throw new Error('disk error'); files.push({ ...options, contents: await (await fetch(options.url)).text() }); return files.length; },
      async search() { return [{ state: 'complete' }]; },
      onChanged: { addListener(fn) { downloadListener = fn; } }
    }
  };
  start(api, backup, { delay: 1 });
  return { data, files, change(people) { data.people = people; storageListener({ people: { newValue: people } }, 'local'); },
    fail() { fail = true; }, interrupt(id) { downloadListener({ id, state: { current: 'interrupted' } }); } };
}
const source = url => ({ url, name: 'Example' });

test('backs up existing and changed lists as independently importable files', async () => {
  const f = fixture([source('https://www.linkedin.com/in/example/')]);
  await tick();
  assert.equal(f.files.length, 1);
  assert.equal(f.files[0].conflictAction, 'uniquify');
  assert.match(f.files[0].filename, /^linkedin-feeder-backups\/sources-.*\.json$/);
  assert.match(f.files[0].url, /^blob:/);
  assert.equal(backup.parse(f.files[0].contents).length, 1);
  assert.match(f.data.autoBackupStatus.message, /saved/i);
  f.change([source('https://www.linkedin.com/in/example/'), source('https://www.linkedin.com/in/other/')]);
  await tick();
  assert.equal(backup.parse(f.files[1].contents).length, 2);
  f.change([]);
  await tick();
  assert.equal(f.files.length, 2, 'empty list must not remove previous snapshots');
});

test('reports download errors and interruptions', async () => {
  const f = fixture([]); await tick();
  f.fail(); f.change([source('https://www.linkedin.com/in/example/')]); await tick();
  assert.match(f.data.autoBackupStatus.message, /failed.*disk error/i);
  const g = fixture([source('https://www.linkedin.com/in/example/')]); await tick();
  g.interrupt(1); await tick();
  assert.match(g.data.autoBackupStatus.message, /failed/i);
});
