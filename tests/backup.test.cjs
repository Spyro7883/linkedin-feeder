const { test } = require('node:test');
const assert = require('node:assert/strict');
const Backup = require('../backup.js');
const PostView = require('../post-view.js');

const original = [
  { url: 'https://www.linkedin.com/in/example/', name: 'Example' },
  { url: 'https://www.linkedin.com/groups/123/', name: 'Example group' }
];
// A file written by older versions of the extension, which saved only sources.
const versionOneBackup = sources => JSON.stringify({ format: 'linkedin-feeder-sources', version: 1, exportedAt: '2026-12-01T00:00:00.000Z', sources });

test('imports an old backup that holds only sources', () => {
  const parsed = Backup.parse(versionOneBackup(original));
  assert.deepEqual(parsed.sources.map(source => [source.url, source.name]), original.map(source => [source.url, source.name]));
  assert.deepEqual(parsed.posts, []);
  assert.deepEqual(parsed.readKeys, {});
  assert.equal(parsed.lastScanAt, 0);
});
test('merges imported sources without replacing existing entries', () => {
  const merged = Backup.mergeSources([original[0]], [original[0], original[1]]);
  assert.equal(merged.sources.length, 2); assert.equal(merged.added, 1);
  assert.equal(merged.sources[0].name, 'Example');
});
test('rejects invalid URLs, invalid JSON, and unsupported formats', () => {
  assert.throws(() => Backup.parse('{'), { message: 'The backup is not valid JSON.' });
  assert.throws(() => Backup.parse(JSON.stringify({ format: 'other', version: 1, sources: [] })), { message: 'Unsupported backup format.' });
  assert.throws(() => Backup.parse(versionOneBackup([{ url: 'https://evil.example/in/example/' }])), { message: 'The backup contains an unsupported LinkedIn URL.' });
  assert.throws(() => Backup.parse(versionOneBackup([{ url: original[0].url, name: 'n'.repeat(121) }])), { message: 'Invalid source name.' });
});
test('full backup restores posts and read state and accepts old source backups', () => {
  const post = { author: 'Example', authorUrl: original[0].url, url: 'https://www.linkedin.com/posts/example/', text: 'Example text', publishedAtApprox: 1797800000000 };
  const key = JSON.stringify([post.authorUrl, post.url]);
  const snapshot = Backup.create({ people: original, posts: [post], readKeys: { [key]: true } });
  const parsed = Backup.parse(JSON.stringify(snapshot));
  assert.equal(parsed.posts[0].text, post.text);
  assert.equal(parsed.posts[0].publishedAtApprox, post.publishedAtApprox);
  assert.equal(parsed.readKeys[key], true);
  const empty = Backup.merge({}, parsed);
  assert.equal(empty.readKeys[key], true);
  const currentUnread = Backup.merge({ people: original, posts: [post], readKeys: {} }, parsed);
  assert.equal(currentUnread.posts.length, 1);
  assert.equal(currentUnread.readKeys[key], undefined);
  assert.throws(() => Backup.parse(JSON.stringify({ ...snapshot, posts: [{ ...post, url: 'https://other.example/post' }] })));
});

test('skips a damaged stored post without blocking backup or import', () => {
  const good = { author: 'Example', authorUrl: original[0].url, url: 'https://www.linkedin.com/posts/example/', text: 'Example text' };
  const bad = { ...good, url: 'https://www.linkedin.com/company/acme/posts/' };
  const snapshot = Backup.create({ people: original, posts: [bad, good] });
  assert.deepEqual(snapshot.posts.map(post => post.url), [good.url]);
  assert.equal(Backup.merge({ people: original, posts: [bad] }, Backup.parse(JSON.stringify(snapshot))).posts.length, 1);
});

test('restores the latest check time and accepts backups without one', () => {
  const now = Date.now();
  const restore = (current, lastScanAt) => Backup.merge(current, Backup.parse(JSON.stringify({ ...Backup.create({ people: original }), lastScanAt }))).lastScanAt;
  assert.equal(restore({}, now - 1000), now - 1000);
  assert.equal(restore({ lastScanAt: now - 500 }, now - 1000), now - 500);
  assert.equal(restore({}, undefined), 0);
  assert.equal(restore({}, now + 1e9), 0);
});

test('checks every field of an imported post and keeps only the known ones', () => {
  const valid = {
    author: 'Example',
    authorUrl: original[0].url,
    url: 'https://www.linkedin.com/feed/update/urn:li:activity:7258046469734400000/',
    text: 'Example text'
  };
  const importPost = post => Backup.parse(JSON.stringify({ format: 'linkedin-feeder-backup', version: 2, sources: [], posts: [post], readKeys: {} })).posts[0];
  const expected = changes => ({ ...valid, interaction: null, sourceActivity: false, ...changes });

  assert.deepEqual(importPost(valid), expected({}));
  assert.deepEqual(importPost({ ...valid, url: 'https://linkedin.com/posts/example_title-activity-1/' }), expected({ url: 'https://linkedin.com/posts/example_title-activity-1/' }));
  assert.deepEqual(importPost({ ...valid, url: 'https://www.linkedin.com/feed/#local-0123456789ABCDEF' }), expected({ url: 'https://www.linkedin.com/feed/#local-0123456789ABCDEF' }));
  assert.deepEqual(importPost({ ...valid, authorUrl: 'https://www.linkedin.com/in/Example/?trk=1' }), expected({}));
  for (const interaction of ['commented', 'reacted', 'reposted']) assert.deepEqual(importPost({ ...valid, interaction }), expected({ interaction }));
  assert.deepEqual(importPost({ ...valid, interaction: null, capturedAt: null, publishedAtApprox: null }), expected({}));
  assert.deepEqual(importPost({ ...valid, capturedAt: '2026-12-28T10:00:00.000Z', publishedAtApprox: 0, sourceActivity: 1, extra: 'dropped' }),
    expected({ capturedAt: '2026-12-28T10:00:00.000Z', publishedAtApprox: 0, sourceActivity: true }));
  assert.deepEqual(importPost({ ...valid, text: 'x'.repeat(4000), author: 'a'.repeat(200), capturedAt: 'c'.repeat(64) }),
    expected({ text: 'x'.repeat(4000), author: 'a'.repeat(200), capturedAt: 'c'.repeat(64) }));

  const rejected = [
    [null, 'Invalid post.'],
    [[valid], 'Invalid post.'],
    [{ ...valid, url: 'not a url' }, 'Invalid post URL.'],
    [{ ...valid, url: undefined }, 'Invalid post URL.'],
    [{ ...valid, url: 'not a url', authorUrl: 'https://www.linkedin.com/feed/' }, 'Invalid post URL.'],
    [{ ...valid, authorUrl: 'https://www.linkedin.com/feed/' }, 'Invalid LinkedIn post.'],
    [{ ...valid, url: 'http://www.linkedin.com/feed/update/urn:li:activity:7258046469734400000/' }, 'Invalid LinkedIn post.'],
    [{ ...valid, url: 'https://other.example/feed/update/urn:li:activity:7258046469734400000/' }, 'Invalid LinkedIn post.'],
    [{ ...valid, url: 'https://user:secret@www.linkedin.com/feed/update/urn:li:activity:1/' }, 'Invalid LinkedIn post.'],
    [{ ...valid, url: 'https://www.linkedin.com:8443/feed/update/urn:li:activity:1/' }, 'Invalid LinkedIn post.'],
    [{ ...valid, url: 'https://www.linkedin.com/company/acme/posts/' }, 'Invalid LinkedIn post.'],
    [{ ...valid, url: 'https://www.linkedin.com/feed/?a=1#local-0123456789abcdef' }, 'Invalid LinkedIn post.'],
    [{ ...valid, url: 'https://linkedin.com/feed/#local-0123456789abcdef' }, 'Invalid LinkedIn post.'],
    [{ ...valid, url: 'https://www.linkedin.com/feed/#local-0123456789abcde' }, 'Invalid LinkedIn post.'],
    [{ ...valid, text: 42 }, 'Invalid post contents.'],
    [{ ...valid, text: 'x'.repeat(4001) }, 'Invalid post contents.'],
    [{ ...valid, author: undefined }, 'Invalid post contents.'],
    [{ ...valid, author: 'a'.repeat(201) }, 'Invalid post contents.'],
    [{ ...valid, interaction: 'liked' }, 'Invalid post contents.'],
    [{ ...valid, capturedAt: 12 }, 'Invalid post contents.'],
    [{ ...valid, capturedAt: 'c'.repeat(65) }, 'Invalid post contents.'],
    [{ ...valid, publishedAtApprox: -1 }, 'Invalid publication date.'],
    [{ ...valid, publishedAtApprox: 1.5 }, 'Invalid publication date.'],
    [{ ...valid, publishedAtApprox: '123' }, 'Invalid publication date.'],
    [{ ...valid, publishedAtApprox: 2 ** 53 }, 'Invalid publication date.']
  ];
  for (const [post, message] of rejected) {
    assert.throws(() => importPost(post), { message }, JSON.stringify(post)?.slice(0, 120));
  }
});

test('imports backups with more posts than storage keeps, keeping the newest', () => {
  // Versions 0.9.1 to 0.9.4 kept up to 2000 posts; their backups stay importable.
  const post = i => ({ author: 'Example', authorUrl: original[0].url, url: `https://www.linkedin.com/feed/update/urn:li:activity:${BigInt(Date.UTC(2025, 0, 1) + i * 60000) << 22n}/`, text: `Post ${i}` });
  const many = Array.from({ length: Backup.MAX_BACKUP_POSTS }, (_, i) => post(i));
  const text = JSON.stringify({ format: 'linkedin-feeder-backup', version: 2, sources: original, posts: many, readKeys: {} });
  const merged = Backup.merge({ people: original, posts: [] }, Backup.parse(text));
  assert.equal(merged.posts.length, PostView.MAX_SAVED_POSTS);
  assert.equal(merged.posts.some(item => item.text === `Post ${Backup.MAX_BACKUP_POSTS - 1}`), true, 'the newest post is kept');
  assert.equal(merged.posts.some(item => item.text === 'Post 0'), false, 'the oldest is dropped');
  const tooMany = JSON.stringify({ format: 'linkedin-feeder-backup', version: 2, sources: original, posts: [...many, post(-1)], readKeys: {} });
  assert.throws(() => Backup.parse(tooMany), { message: 'Invalid post list.' });
  const stored = Backup.create({ people: original, posts: many.slice(0, 873) });
  assert.equal(stored.posts.length, 873, 'a backup keeps every stored post, even above the storage limit');
});

test('importing into a full list keeps the newest posts', () => {
  const post = i => ({ author: 'Example', authorUrl: original[0].url, url: `https://www.linkedin.com/feed/update/urn:li:activity:${BigInt(Date.UTC(2025, 0, 1) + i * 60000) << 22n}/`, text: `Post ${i}` });
  const limit = PostView.MAX_SAVED_POSTS;
  const current = Array.from({ length: limit }, (_, i) => post(i + 1));
  const incoming = Backup.parse(JSON.stringify(Backup.create({ people: original, posts: [post(0), post(limit + 1)] })));
  const merged = Backup.merge({ people: original, posts: current }, incoming);
  assert.equal(merged.posts.length, limit);
  assert.equal(merged.addedPosts, 1);
  assert.equal(merged.posts.some(item => item.text === `Post ${limit + 1}`), true);
  assert.equal(merged.posts.some(item => ['Post 0', 'Post 1'].includes(item.text)), false);
});

test('stars are backed up and restored, and backups without stars still import', () => {
  const post = { author: 'Example', authorUrl: original[0].url, url: 'https://www.linkedin.com/posts/example/', text: 'Example text' };
  const key = JSON.stringify([post.authorUrl, post.url]);
  const snapshot = Backup.create({ people: original, posts: [post], starredKeys: { [key]: true } });
  const parsed = Backup.parse(JSON.stringify(snapshot));
  assert.equal(parsed.starredKeys[key], true);
  assert.equal(Backup.merge({}, parsed).starredKeys[key], true);
  // Like read state, a post already saved keeps its current star, even none.
  assert.equal(Backup.merge({ people: original, posts: [post], starredKeys: {} }, parsed).starredKeys[key], undefined);
  const { starredKeys, ...older } = snapshot;
  assert.deepEqual(Backup.parse(JSON.stringify(older)).starredKeys, {});
});

test('importing into a full list keeps starred posts, however old', () => {
  const author = original[0].url;
  const urlAt = time => `https://www.linkedin.com/feed/update/urn:li:activity:${BigInt(time) << 22n}/`;
  const old = { author: 'Example', authorUrl: author, url: urlAt(Date.UTC(2024, 0, 1)), text: 'An old starred post' };
  const newer = Array.from({ length: PostView.MAX_SAVED_POSTS }, (_, i) => ({ author: 'Example', authorUrl: author, url: urlAt(Date.UTC(2026, 0, 1) + i * 60000), text: `Post ${i}` }));
  const incoming = Backup.parse(JSON.stringify(Backup.create({ people: original, posts: newer })));
  const merged = Backup.merge({ people: original, posts: [old], starredKeys: { [PostView.key(old)]: true } }, incoming);
  assert.equal(merged.posts.length, PostView.MAX_SAVED_POSTS);
  assert.equal(merged.posts.some(post => PostView.key(post) === PostView.key(old)), true);
  assert.equal(merged.starredKeys[PostView.key(old)], true);
});
