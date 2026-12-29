const { test } = require('node:test');
const assert = require('node:assert/strict');
const StoreLock = require('../store-lock.js');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('gives the lock to one part of the extension at a time, in the order asked', async () => {
  const lock = StoreLock.createServer();
  const first = await lock.handle({ type: 'STORE_LOCK' });
  let secondGranted = false;
  const second = lock.handle({ type: 'STORE_LOCK' }).then(lease => { secondGranted = true; return lease; });
  await sleep(5);
  assert.equal(secondGranted, false, 'the lock is held until it is returned');
  await lock.handle({ type: 'STORE_UNLOCK', id: first.id });
  const lease = await second;
  assert.notEqual(lease.id, first.id);
  await lock.handle({ type: 'STORE_UNLOCK', id: lease.id });
});

test('takes the lock back from a holder that never returns it', async () => {
  const lock = StoreLock.createServer({ leaseMs: 20 });
  await lock.handle({ type: 'STORE_LOCK' });
  const started = Date.now();
  const lease = await lock.handle({ type: 'STORE_LOCK' });
  assert.ok(lease.id);
  assert.ok(Date.now() - started >= 15);
  await lock.handle({ type: 'STORE_UNLOCK', id: lease.id });
});

test('runs overlapping changes one after the other', async () => {
  const lock = StoreLock.createServer();
  const runtime = { sendMessage: message => lock.handle(message) };
  const order = [];
  const slow = StoreLock.run(runtime, async () => { order.push('first starts'); await sleep(20); order.push('first ends'); });
  const fast = StoreLock.run(runtime, async () => { order.push('second'); return 'result'; });
  const [, result] = await Promise.all([slow, fast]);
  assert.deepEqual(order, ['first starts', 'first ends', 'second']);
  assert.equal(result, 'result');
});

test('a change that fails still returns the lock', async () => {
  const lock = StoreLock.createServer();
  const runtime = { sendMessage: message => lock.handle(message) };
  await assert.rejects(StoreLock.run(runtime, async () => { throw new Error('storage failed'); }), /storage failed/);
  assert.equal(await StoreLock.run(runtime, async () => 'next'), 'next');
});

test('runs a change without the lock when the background cannot answer', async () => {
  const unreachable = { async sendMessage() { throw new Error('Could not establish connection'); } };
  assert.equal(await StoreLock.run(unreachable, async () => 'done'), 'done');
});

test('the background lock runs its own changes in the same order', async () => {
  const lock = StoreLock.createServer();
  const runtime = { sendMessage: message => lock.handle(message) };
  const order = [];
  const outside = StoreLock.run(runtime, async () => { order.push('page starts'); await sleep(20); order.push('page ends'); });
  await sleep(1);
  await lock.run(async () => { order.push('background'); });
  await outside;
  assert.deepEqual(order, ['page starts', 'page ends', 'background']);
});
