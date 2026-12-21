const { test } = require('node:test');
const assert = require('node:assert/strict');
const { key, latest, unread } = require('../post-view.js');

const source = 'https://www.linkedin.com/in/example/';
const people = [{ url: source, name: 'Example' }];
function makePost(index, sourceUrl = source) {
  const timestamp = Date.UTC(2025, 0, 1) + index * 60000;
  const id = (BigInt(timestamp) << 22n).toString();
  return { authorUrl: sourceUrl, url: `https://www.linkedin.com/feed/update/urn:li:activity:${id}/`, text: `Post ${index}` };
}

test('shows at most the latest 50 posts for currently followed sources', () => {
  const posts = Array.from({ length: 55 }, (_, i) => makePost(i));
  posts.push(makePost(100, 'https://www.linkedin.com/in/other/'));
  const items = latest(posts, people);
  assert.equal(items.length, 50);
  assert.equal(items[0].post.text, 'Post 54');
  assert.equal(items[49].post.text, 'Post 5');
});

test('read state is per source and post, and new items remain unread', () => {
  const first = makePost(1);
  const samePostOtherSource = { ...first, authorUrl: 'https://www.linkedin.com/groups/123/' };
  assert.notEqual(key(first), key(samePostOtherSource));
  const items = latest([first, makePost(2)], people);
  assert.equal(unread(items), 2);
  assert.equal(unread(items, { [key(first)]: true }), 1);
  assert.equal(unread(items, { [key(first)]: true, [key(makePost(2))]: true }), 0);
});
