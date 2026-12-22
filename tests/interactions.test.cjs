const { test } = require('node:test');
const assert = require('node:assert/strict');
const { detect } = require('../interactions.js');
const people = [{ name: 'Example Person', url: 'https://www.linkedin.com/in/example/' }];
function card(text, href = 'https://www.linkedin.com/in/example/') {
  return { querySelectorAll: () => [{ textContent: text, querySelectorAll: () => href ? [{ href }] : [] }] };
}
test('recognizes comments and reactions by followed profile links', () => {
  assert.equal(detect(card('Example Person commented'), people).type, 'commented');
  assert.equal(detect(card('Example Person likes this'), people).type, 'reacted');
  assert.equal(detect(card('Example Person reposted this'), people).type, 'reposted');
});
test('does not label unrelated people or unlinked mentions as followed activity', () => {
  assert.equal(detect(card('Someone commented', 'https://www.linkedin.com/in/other/'), people), null);
  assert.equal(detect(card('Example Person commented', null), people), null);
  assert.equal(detect(card('Example Person wrote a regular post'), people), null);
});
test('ignores a followed name that appears in the post body or comments', () => {
  const body = { contains: () => true };
  const header = { textContent: 'Example Person commented', querySelectorAll: () => [{ href: people[0].url }], compareDocumentPosition: () => 4 };
  const fakeCard = { querySelector: () => body, querySelectorAll: () => [header] };
  assert.equal(detect(fakeCard, people), null);
});
test('recognizes every reaction type and accented Spanish verbs', () => {
  const expected = {
    reacted: ['loves this', 'celebrates this', 'supports this', 'finds this insightful', 'finds this funny', 'and 3 others like this', 'reaccionó a esto', 'le gusta esto'],
    commented: ['comentó esto', 'ha comentado esto'],
    reposted: ['compartió esto', 'ha compartido esto']
  };
  for (const [type, texts] of Object.entries(expected)) for (const text of texts) assert.equal(detect(card(`Example Person ${text}`), people)?.type, type, text);
  assert.equal(detect(card('Example Person finds this role challenging'), people), null);
});
