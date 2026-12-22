const { test } = require('node:test');
const assert = require('node:assert/strict');
const Backup = require('../backup.js');

const original = [
  { url: 'https://www.linkedin.com/in/example/', name: 'Example' },
  { url: 'https://www.linkedin.com/groups/123/', name: 'Example group' }
];
test('exports and restores sources without posts or read history', () => {
  const data = Backup.create(original);
  assert.equal(data.sources.length, 2);
  assert.equal('posts' in data, false);
  assert.equal('readKeys' in data, false);
  assert.deepEqual(Backup.parse(JSON.stringify(data)), data.sources);
});
test('merges imported sources without replacing existing entries', () => {
  const merged = Backup.merge([original[0]], [original[0], original[1]]);
  assert.equal(merged.sources.length, 2); assert.equal(merged.added, 1);
  assert.equal(merged.sources[0].name, 'Example');
});
test('rejects invalid URLs, invalid JSON, and unsupported formats', () => {
  assert.throws(() => Backup.parse('{'));
  assert.throws(() => Backup.parse(JSON.stringify({ format: 'other', version: 1, sources: [] })));
  assert.throws(() => Backup.parse(JSON.stringify({ format: 'linkedin-feeder-sources', version: 1, sources: [{ url: 'https://evil.example/in/example/' }] })));
});
test('full backup restores posts and read state and accepts old source backups', () => {
  const post = { author: 'Example', authorUrl: original[0].url, url: 'https://www.linkedin.com/posts/example/', text: 'Example text', publishedAtApprox: 1797800000000 };
  const key = JSON.stringify([post.authorUrl, post.url]);
  const snapshot = Backup.createFull({ people: original, posts: [post], readKeys: { [key]: true } });
  const parsed = Backup.parseFull(JSON.stringify(snapshot));
  assert.equal(parsed.posts[0].text, post.text);
  assert.equal(parsed.posts[0].publishedAtApprox, post.publishedAtApprox);
  assert.equal(parsed.readKeys[key], true);
  assert.equal(Backup.parseFull(JSON.stringify(Backup.create(original))).sources.length, 2);
  const empty = Backup.mergeFull({}, parsed);
  assert.equal(empty.readKeys[key], true);
  const currentUnread = Backup.mergeFull({ people: original, posts: [post], readKeys: {} }, parsed);
  assert.equal(currentUnread.posts.length, 1);
  assert.equal(currentUnread.readKeys[key], undefined);
  assert.throws(() => Backup.parseFull(JSON.stringify({ ...snapshot, posts: [{ ...post, url: 'https://other.example/post' }] })));
});

test('skips a damaged stored post without blocking backup or import', () => {
  const good = { author: 'Example', authorUrl: original[0].url, url: 'https://www.linkedin.com/posts/example/', text: 'Example text' };
  const bad = { ...good, url: 'https://www.linkedin.com/company/acme/posts/' };
  const snapshot = Backup.createFull({ people: original, posts: [bad, good] });
  assert.deepEqual(snapshot.posts.map(post => post.url), [good.url]);
  assert.equal(Backup.mergeFull({ people: original, posts: [bad] }, Backup.parseFull(JSON.stringify(snapshot))).posts.length, 1);
});

test('restores the latest check time and accepts backups without one', () => {
  const now = Date.now();
  const restore = (current, lastScanAt) => Backup.mergeFull(current, Backup.parseFull(JSON.stringify({ ...Backup.createFull({ people: original }), lastScanAt }))).lastScanAt;
  assert.equal(restore({}, now - 1000), now - 1000);
  assert.equal(restore({ lastScanAt: now - 500 }, now - 1000), now - 500);
  assert.equal(restore({}, undefined), 0);
  assert.equal(restore({}, now + 1e9), 0);
});

test('importing into a full list keeps the newest posts', () => {
  const post = i => ({ author: 'Example', authorUrl: original[0].url, url: `https://www.linkedin.com/feed/update/urn:li:activity:${BigInt(Date.UTC(2025, 0, 1) + i * 60000) << 22n}/`, text: `Post ${i}` });
  const current = Array.from({ length: 500 }, (_, i) => post(i + 1));
  const incoming = Backup.parseFull(JSON.stringify(Backup.createFull({ people: original, posts: [post(0), post(501)] })));
  const merged = Backup.mergeFull({ people: original, posts: current }, incoming);
  assert.equal(merged.posts.length, 500);
  assert.equal(merged.addedPosts, 1);
  assert.equal(merged.posts.some(item => item.text === 'Post 501'), true);
  assert.equal(merged.posts.some(item => ['Post 0', 'Post 1'].includes(item.text)), false);
});
