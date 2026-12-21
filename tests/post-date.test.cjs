const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fromPostURL, sorted } = require('../post-date.js');

const now = Date.UTC(2026, 11, 25);
function idFor(timestamp) { return ((BigInt(timestamp) << 22n) + 99n).toString(); }
function urlFor(timestamp) { return `https://www.linkedin.com/feed/update/urn:li:activity:${idFor(timestamp)}/`; }

test('estimates dates from supported LinkedIn post links without losing precision', () => {
  const date = Date.UTC(2026, 11, 20, 12, 34);
  assert.equal(fromPostURL(urlFor(date), now), date);
  assert.equal(fromPostURL(`https://www.linkedin.com/posts/example_activity-${idFor(date)}-abcd/`, now), date);
});

test('does not use captured time or invent dates for incomplete or implausible IDs', () => {
  assert.equal(fromPostURL('https://www.linkedin.com/feed/update/urn:li:activity:123/', now), null);
  assert.equal(fromPostURL(urlFor(Date.UTC(2035, 0, 1)), now), null);
  assert.equal(fromPostURL('https://www.linkedin.com/posts/something/', now), null);
});

test('sorts old saved records by publication estimate and leaves unknown dates last', () => {
  const earlier = { url: urlFor(Date.UTC(2026, 11, 19)), capturedAt: '2026-12-24T00:00:00Z' };
  const unknown = { url: 'https://www.linkedin.com/posts/example/', capturedAt: '2026-12-25T00:00:00Z' };
  const later = { url: urlFor(Date.UTC(2026, 11, 20)), capturedAt: '2026-12-21T00:00:00Z' };
  assert.deepEqual(sorted([earlier, unknown, later], now).map(x => x.post), [later, earlier, unknown]);
});
test('places linkless posts with unknown publication dates after dated posts', () => {
  const saved = { url: 'https://www.linkedin.com/feed/#local-1234567890abcdef', capturedAt: '2026-12-24T00:00:00Z' };
  const older = { url: urlFor(Date.UTC(2026, 11, 20)) };
  const result = sorted([older, saved], now);
  assert.equal(result[0].post, older);
  assert.equal(result[1].post, saved);
  assert.equal(result[1].timestamp, null);
});
test('uses the captured relative publication date when no post ID is available', () => {
  const saved = { url: 'https://www.linkedin.com/feed/#local-1234567890abcdef', publishedAtApprox: Date.UTC(2026, 11, 20) };
  assert.equal(sorted([saved], now)[0].timestamp, saved.publishedAtApprox);
});
