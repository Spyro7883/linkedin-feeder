const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const SourceUtils = require('../source.js');
const PostView = require('../post-view.js');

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
    Interactions: { detect: () => ({ type: 'reacted' }), typeOf: require('../interactions.js').typeOf }
  };
  vm.createContext(context);
  // Load the shared page helpers into the same page first, as the browser does.
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'linkedin-page.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'diagnostic.js'), 'utf8'), context);
  const result = context.InteractionDiagnostic.inspect(document, [{ url: person }]);
  const exported = JSON.stringify(result);
  assert.equal(result.kind, 'reaction');
  assert.equal(result.ancestors[0].includesFollowedProfile, true);
  assert.equal(exported.includes('Private Person'), false);
  assert.equal(exported.includes('private-person'), false);
  assert.equal(exported.includes('likes this'), false);
});

test('visible post diagnostic reports recognition and saved state without content', () => {
  const person = 'https://www.linkedin.com/in/example/';
  const url = 'https://www.linkedin.com/feed/update/urn:li:activity:7258046469734400000/';
  const body = { textContent: 'A private-looking sample post' };
  const profileLink = { href: person };
  const card = {
    getBoundingClientRect: () => ({ top: 0, bottom: 600, left: 0, right: 400 }),
    querySelector(selector) {
      if (selector.includes('expandable-text-box')) return body;
      if (selector.includes('update-components-actor')) return null;
      if (selector.includes('href*="/in/"')) return profileLink;
      if (selector.includes('/feed/update/')) return { href: url };
      return null;
    }
  };
  const doc = { querySelectorAll: () => [card] };
  const context = { URL, innerHeight: 800, innerWidth: 1200, SourceUtils, PostView, PostDate: require('../post-date.js'), Interactions: { detect: () => null } };
  vm.createContext(context);
  // Load the shared page helpers into the same page first, as the browser does.
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'linkedin-page.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'diagnostic.js'), 'utf8'), context);
  const result = context.InteractionDiagnostic.inspectPost(doc, [{ url: person, name: 'Private Person' }], [{ authorUrl: person, url, text: body.textContent }], () => url, { href: 'https://www.linkedin.com/feed/', pathname: '/feed/' });
  assert.equal(result.followedSourceMatched, true);
  assert.equal(result.hasRecognizedPostURL, true);
  assert.equal(result.matchingSavedRecords, 1);
  assert.equal(result.appearsInLatest50, true);
  assert.equal(JSON.stringify(result).includes('Private Person'), false);
  assert.equal(JSON.stringify(result).includes(body.textContent), false);
});
