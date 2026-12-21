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
