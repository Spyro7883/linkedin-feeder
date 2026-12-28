const { test } = require('node:test');
const assert = require('node:assert/strict');
const LinkedInPage = require('../linkedin-page.js');
const { findPostId } = require('../post-date.js');

const person = { name: 'Example', url: 'https://www.linkedin.com/in/example/' };

test('a page lists the posts of a group, a company Posts tab or a profile activity', () => {
  const at = href => LinkedInPage.listedSource({ href, pathname: new URL(href).pathname });
  assert.equal(at('https://www.linkedin.com/groups/123/').url, 'https://www.linkedin.com/groups/123/');
  assert.equal(at('https://www.linkedin.com/company/example/posts/').url, 'https://www.linkedin.com/company/example/');
  assert.equal(at('https://www.linkedin.com/in/example/recent-activity/comments/').url, person.url);
  assert.equal(at('https://www.linkedin.com/company/example/'), null);
  assert.equal(at('https://www.linkedin.com/in/example/'), null);
  assert.equal(at('https://www.linkedin.com/feed/'), null);
});

test('a card author is followed only when the profile link matches a source', () => {
  const card = link => ({ querySelector: selector => selector === LinkedInPage.PROFILE_LINK_SELECTOR ? link : null });
  const base = 'https://www.linkedin.com/feed/';
  assert.equal(LinkedInPage.followedAuthor(card({ href: 'https://www.linkedin.com/in/Example/?trk=feed' }), [person], base), person);
  assert.equal(LinkedInPage.followedAuthor(card({ href: 'https://www.linkedin.com/in/someone-else/' }), [person], base), null);
  assert.equal(LinkedInPage.followedAuthor(card(null), [person], base), null);
  assert.equal(LinkedInPage.followedSource('http://[broken', [person], base), null);
});

test('element text is read on one line', () => {
  assert.equal(LinkedInPage.text({ innerText: '  Example\n  reacted   to this ' }), 'Example reacted to this');
  assert.equal(LinkedInPage.text({ textContent: 'Only text content' }), 'Only text content');
  assert.equal(LinkedInPage.text({}), '');
});

test('a post ID is found in a URN or in a /posts/ address', () => {
  assert.deepEqual(findPostId('https://www.linkedin.com/feed/update/urn:li:ugcPost:7258046469734400000/'), { type: 'ugcpost', digits: '7258046469734400000' });
  assert.deepEqual(findPostId('https://www.linkedin.com/posts/example_title-activity-7258046469734400000-abcd'), { type: 'activity', digits: '7258046469734400000' });
  assert.equal(findPostId('https://www.linkedin.com/feed/update/urn:li:share:72580464697344000001/'), null);
  assert.equal(findPostId('https://www.linkedin.com/feed/#local-0123456789abcdef'), null);
  assert.equal(findPostId(undefined), null);
});
