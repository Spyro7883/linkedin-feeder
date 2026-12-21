const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

test('diagnostic reports structure without exporting names, profile links, or post text', () => {
  const person = 'https://www.linkedin.com/in/private-person/';
  const body = { contains: () => false };
  const header = {
    tagName: 'SPAN', textContent: 'Private Person likes this', parentElement: null,
    getAttribute: () => null,
    querySelectorAll: selector => selector.includes('/in/') ? [{ href: person }] : []
  };
  const card = {
    tagName: 'DIV', getAttribute: () => 'listitem', parentElement: null,
    querySelectorAll: selector => selector === 'p, span, header, div' ? [header] : [],
    querySelector: selector => selector.includes('expandable-text-box') ? body : null
  };
  header.parentElement = card;
  const document = { querySelectorAll: () => [card] };
  const context = {
    URL,
    SourceUtils: { parseSource: url => ({ url }) },
    Interactions: { detect: () => ({ type: 'reacted' }) }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'diagnostic.js'), 'utf8'), context);
  const result = context.InteractionDiagnostic.inspect(document, [{ url: person }]);
  const exported = JSON.stringify(result);
  assert.equal(result.kind, 'reaction');
  assert.equal(result.ancestors[0].includesFollowedProfile, true);
  assert.equal(exported.includes('Private Person'), false);
  assert.equal(exported.includes('private-person'), false);
  assert.equal(exported.includes('likes this'), false);
});
