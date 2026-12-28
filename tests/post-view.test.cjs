const { test } = require('node:test');
const assert = require('node:assert/strict');
const { key, latest, isRead, unread, keepNewest, MAX_SAVED_POSTS, POSTS_PER_PAGE } = require('../post-view.js');

const source = 'https://www.linkedin.com/in/example/';
const people = [{ url: source, name: 'Example' }];
function makePost(index, sourceUrl = source) {
  const timestamp = Date.UTC(2025, 0, 1) + index * 60000;
  const id = (BigInt(timestamp) << 22n).toString();
  return { authorUrl: sourceUrl, url: `https://www.linkedin.com/feed/update/urn:li:activity:${id}/`, text: `Post ${index}` };
}

test('shows every saved post of currently followed sources, newest first', () => {
  const posts = Array.from({ length: 55 }, (_, i) => makePost(i));
  posts.push(makePost(100, 'https://www.linkedin.com/in/other/'));
  const items = latest(posts, people);
  assert.equal(items.length, 55);
  assert.equal(items[0].post.text, 'Post 54');
  assert.equal(items[54].post.text, 'Post 0');
});

test('stores up to 2000 posts and shows them 50 at a time', () => {
  assert.equal(MAX_SAVED_POSTS, 2000);
  assert.equal(POSTS_PER_PAGE, 50);
});

test('read state is per source and post, and new items remain unread', () => {
  const first = makePost(1);
  const samePostOtherSource = { ...first, authorUrl: 'https://www.linkedin.com/groups/123/' };
  assert.notEqual(key(first), key(samePostOtherSource));
  assert.notEqual(key(first), key({ ...first, interaction: 'commented' }));
  assert.notEqual(key({ ...first, interaction: 'commented' }), key({ ...first, interaction: 'reacted' }));
  const items = latest([first, makePost(2)], people);
  assert.equal(unread(items), 2);
  assert.equal(unread(items, { [key(first)]: true }), 1);
  assert.equal(unread(items, { [key(first)]: true, [key(makePost(2))]: true }), 0);
});

test('merges the same post and its repost without losing sources or read status', () => {
  const first = makePost(1);
  const repost = { ...first, interaction: 'reposted', text: 'Post 1 with additional content' };
  const secondSource = { ...first, authorUrl: 'https://www.linkedin.com/in/other/', interaction: 'commented' };
  const followed = [...people, { url: secondSource.authorUrl, name: 'Other' }];
  const items = latest([first, repost, secondSource], followed);
  assert.equal(items.length, 1);
  assert.equal(items[0].members.length, 3);
  assert.equal(items[0].post.text, repost.text);
  assert.equal(isRead(items[0]), false);
  assert.equal(isRead(items[0], { [key(first)]: true }), true);
  assert.equal(isRead(items[0], { [key(first)]: true, [key(repost)]: true, [key(secondSource)]: true }), true);
});

test('groups permalink and activity URL variants by LinkedIn ID', () => {
  const first = makePost(1);
  const id = first.url.match(/activity:(\d+)/)[1];
  const variant = { ...first, url: `https://www.linkedin.com/posts/example_activity-${id}-xyz/`, interaction: 'reacted' };
  assert.equal(latest([first, variant], people).length, 1);
});

test('merges linkless copies by text but keeps posts with distinct IDs', () => {
  const text = 'This is the beginning of a long example post that is certainly longer than sixty characters.';
  const real = { ...makePost(1), text };
  const local = { authorUrl: source, url: 'https://www.linkedin.com/feed/#local-0123456789abcdef', text: `${text} The rest.` };
  const labelled = { ...local, url: 'https://www.linkedin.com/feed/#local-0123456789abcdee', text: `${text}… more` };
  for (const posts of [[real, local, labelled], [{ ...local, publishedAtApprox: Date.UTC(2025, 5, 1) }, real, labelled]]) {
    const items = latest(posts, people);
    assert.equal(items.length, 1);
    assert.equal(items[0].members.length, 3);
    assert.equal(items[0].post.url, real.url);
    assert.equal(items[0].post.text, local.text);
  }
  assert.equal(latest([real, { ...makePost(2), text }], people).length, 2);
});

test('uses the saved time when a post has no publication date', () => {
  const local = capturedAt => ({ authorUrl: source, url: 'https://www.linkedin.com/feed/#local-0123456789abcdef', text: 'x', capturedAt });
  const old = local('2024-01-01T00:00:00.000Z'), recent = local('2026-01-01T00:00:00.000Z'), dated = makePost(1);
  assert.deepEqual(keepNewest([old, dated, recent], 2), [dated, recent]);
});
