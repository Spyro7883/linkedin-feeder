const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const SourceUtils = require('../source.js');
const LinkedInPage = require('../linkedin-page.js');
const PostDate = require('../post-date.js');
const Interactions = require('../interactions.js');
const PostView = require('../post-view.js');
const StoreLock = require('../store-lock.js');

test('captures a group post even if the same post is saved under a person', async () => {
  const group = 'https://www.linkedin.com/groups/123/';
  const post = 'https://www.linkedin.com/feed/update/urn:li:activity:123/';
  const data = {
    people: [{ name: 'Group 123', url: group, kind: 'groups', nameIsPlaceholder: true }],
    posts: [{ url: post, authorUrl: 'https://www.linkedin.com/in/example/', author: 'Example' }]
  };
  const body = { innerText: 'A sample post' };
  const card = {
    getAttribute: () => null,
    querySelectorAll: selector => selector === 'a[href]' ? [{ href: post }] : [],
    querySelector: selector => selector.includes('expandable-text-box') ? body : null
  };
  let ready = false;
  const chrome = {
    storage: { local: {
      async get(keys) { const result = {}; for (const key of (Array.isArray(keys) ? keys : [keys])) result[key] = data[key]; return result; },
      async set(value) { Object.assign(data, structuredClone(value)); }
    } },
    runtime: { onMessage: { addListener() {} }, async sendMessage(message) { if (message.type === 'SCAN_PAGE_READY') ready = true; } }
  };
  const context = {
    chrome, PostView, PostDate, SourceUtils, LinkedInPage, StoreLock, Interactions, URL, Date,
    location: { href: group, pathname: '/groups/123/' },
    document: { title: 'Example Group | LinkedIn', documentElement: {}, querySelectorAll: () => [card] },
    MutationObserver: class { observe() {} }, setTimeout() { return 1; }, clearTimeout() {}
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'linkedin.js'), 'utf8'), context);
  await vm.runInContext('capture()', context);
  assert.equal(data.people[0].name, 'Example Group');
  assert.equal(data.posts.length, 2);
  assert.equal(data.posts[0].authorUrl, group);
  assert.equal(data.posts[0].sourceActivity, true);
  assert.equal(ready, true);
});

// Open a followed source's page with the given title, and return the source
// as saved afterwards.
async function sourceAfterVisit(source, title) {
  const data = { people: [source], posts: [] };
  const chrome = {
    storage: { local: {
      async get(keys) { const result = {}; for (const key of (Array.isArray(keys) ? keys : [keys])) result[key] = data[key]; return result; },
      async set(value) { Object.assign(data, structuredClone(value)); }
    } },
    runtime: { onMessage: { addListener() {} }, async sendMessage() {} }
  };
  const context = {
    chrome, PostView, PostDate, SourceUtils, LinkedInPage, StoreLock, Interactions, URL, Date,
    location: { href: source.url, pathname: new URL(source.url).pathname },
    document: { title, documentElement: {}, querySelectorAll: () => [] },
    MutationObserver: class { observe() {} }, setTimeout() { return 1; }, clearTimeout() {}
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'linkedin.js'), 'utf8'), context);
  await vm.runInContext('capture()', context);
  return data.people[0];
}

test('the notification count in the page title is not part of a source name', async () => {
  const group = 'https://www.linkedin.com/groups/123/';
  const placeholder = { name: 'Group 123', url: group, kind: 'groups', nameIsPlaceholder: true };
  assert.equal((await sourceAfterVisit(placeholder, '(23) Example Group | LinkedIn')).name, 'Example Group');
  assert.equal((await sourceAfterVisit(placeholder, '(99+) Example Group | LinkedIn')).name, 'Example Group');
  const savedWithCount = { name: '(23) Example Group', url: group, kind: 'groups', nameIsPlaceholder: false };
  const repaired = await sourceAfterVisit(savedWithCount, '(5) Example Group | LinkedIn');
  assert.equal(repaired.name, 'Example Group', 'a name saved with a count is repaired');
  assert.equal(repaired.nameIsPlaceholder, false);
  const named = { name: 'Example Group (Romania)', url: group, kind: 'groups', nameIsPlaceholder: false };
  assert.equal((await sourceAfterVisit(named, '(5) Other Name | LinkedIn')).name, 'Example Group (Romania)', 'other saved names stay');
});

test('finds a post ID in an explicit commentary component when no direct link is present', () => {
  const component = { getAttribute: () => 'translatable-commentary-FeTranslationUrn(userGeneratedContentId=7258046469734400000)' };
  const card = { getAttribute: () => null, querySelectorAll: () => [], querySelector: () => component };
  const context = {
    PostView, PostDate, SourceUtils, LinkedInPage, StoreLock, Interactions, URL, Date, card,
    chrome: { runtime: { onMessage: { addListener() {} } } }, location: { href: 'https://www.linkedin.com/feed/', pathname: '/feed/' },
    document: { documentElement: {} }, MutationObserver: class { observe() {} }, setTimeout() { return 1; }, clearTimeout() {}
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'linkedin.js'), 'utf8'), context);
  assert.equal(vm.runInContext('postURL(card)', context), 'https://www.linkedin.com/feed/update/urn:li:ugcPost:7258046469734400000/');
});

test('finds a share ID and an approximate relative date in metadata', () => {
  const body = {};
  const header = { innerText: '7h · Edited', contains: () => false, compareDocumentPosition: () => 4 };
  const component = { getAttribute: () => 'translatable-commentary-FeTranslationUrn(contentUrnShareUrn=ContentUrnShareUrn(shareUrn=ShareUrn(shareId=7258046469734400000)))' };
  const card = { getAttribute: () => null, querySelectorAll: selector => selector === 'p' ? [header] : [], querySelector: () => component };
  const context = { PostView, PostDate, SourceUtils, LinkedInPage, StoreLock, Interactions, URL, Date, card, body, chrome: { runtime: { onMessage: { addListener() {} } } }, location: { href: 'https://www.linkedin.com/feed/', pathname: '/feed/' }, document: { documentElement: {} }, MutationObserver: class { observe() {} }, setTimeout() { return 1; }, clearTimeout() {} };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'linkedin.js'), 'utf8'), context);
  assert.equal(vm.runInContext('postURL(card)', context), 'https://www.linkedin.com/feed/update/urn:li:share:7258046469734400000/');
  assert.equal(vm.runInContext('relativePostDate(card, body, 100000000)', context), 100000000 - 7 * 60 * 60000);
});

test('starts a background feed scan even if initial cards have no post URL', async () => {
  const messages = [];
  const body = { innerText: 'A visible post' };
  const card = { querySelector: selector => selector.includes('expandable-text-box') ? body : null, getAttribute: () => null, querySelectorAll: () => [] };
  const context = {
    PostView, PostDate, SourceUtils, LinkedInPage, StoreLock, Interactions, URL, Date,
    chrome: { storage: { local: { async get() { return { people: [], posts: [] }; }, async set() {} } }, runtime: { onMessage: { addListener() {} }, async sendMessage(message) { messages.push(message.type); } } },
    location: { href: 'https://www.linkedin.com/feed/', pathname: '/feed/' },
    document: { documentElement: {}, querySelectorAll: () => [card] }, MutationObserver: class { observe() {} }, setTimeout() { return 1; }, clearTimeout() {}
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'linkedin.js'), 'utf8'), context);
  await vm.runInContext('capture()', context);
  assert.deepEqual(messages, ['SCAN_PAGE_READY']);
});

test('saves a recognized reaction without inventing a post link', async () => {
  const person = { name: 'Example', url: 'https://www.linkedin.com/in/example/' };
  const data = { people: [person], posts: [] };
  const body = { innerText: 'A sufficiently long example of a post without an identifier.' };
  const card = { querySelector: selector => selector.includes('expandable-text-box') ? body : null, getAttribute: () => null, querySelectorAll: () => [] };
  const context = {
    PostView, PostDate, SourceUtils, LinkedInPage, StoreLock, Interactions: { detect: () => ({ person, type: 'reacted' }) }, URL, Date,
    chrome: { storage: { local: { async get() { return data; }, async set(value) { Object.assign(data, value); } } }, runtime: { onMessage: { addListener() {} }, async sendMessage() {} } },
    location: { href: 'https://www.linkedin.com/feed/', pathname: '/feed/' },
    document: { documentElement: {}, querySelectorAll: () => [card] }, MutationObserver: class { observe() {} }, setTimeout() { return 1; }, clearTimeout() {}
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'linkedin.js'), 'utf8'), context);
  await vm.runInContext('capture()', context);
  await vm.runInContext('capture()', context);
  assert.equal(data.posts.length, 1);
  assert.equal(data.posts[0].interaction, 'reacted');
  assert.match(data.posts[0].url, /^https:\/\/www\.linkedin\.com\/feed\/#local-[0-9a-f]{16}$/);
  const backup = require('../backup.js');
  assert.equal(backup.parse(JSON.stringify(backup.create(data))).posts.length, 1);
});

test('saves a followed author post even when the feed card has no post ID', async () => {
  const person = { name: 'Example', url: 'https://www.linkedin.com/in/example/' };
  const data = { people: [person], posts: [] };
  const body = { innerText: 'A sufficiently long example of an original post.' };
  const actor = { querySelector: () => ({ href: person.url }) };
  const card = {
    querySelector(selector) {
      if (selector.includes('expandable-text-box')) return body;
      if (selector.includes('update-components-actor')) return actor;
      return null;
    },
    getAttribute: () => null,
    querySelectorAll: () => []
  };
  const context = {
    PostView, PostDate, SourceUtils, LinkedInPage, StoreLock, Interactions: { detect: () => null }, URL, Date,
    chrome: { storage: { local: { async get() { return data; }, async set(value) { Object.assign(data, value); } } }, runtime: { onMessage: { addListener() {} }, async sendMessage() {} } },
    location: { href: 'https://www.linkedin.com/feed/', pathname: '/feed/' },
    document: { documentElement: {}, querySelectorAll: () => [card] }, MutationObserver: class { observe() {} }, setTimeout() { return 1; }, clearTimeout() {}
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'linkedin.js'), 'utf8'), context);
  await vm.runInContext('capture()', context);
  assert.equal(data.posts.length, 1);
  assert.equal(data.posts[0].authorUrl, person.url);
  assert.match(data.posts[0].url, /^https:\/\/www\.linkedin\.com\/feed\/#local-[0-9a-f]{16}$/);
});

test('enriches a previously linkless reaction and keeps its read state', async () => {
  const person = { name: 'Example', url: 'https://www.linkedin.com/in/example/' };
  const data = { people: [person], posts: [], readKeys: {} };
  const body = { innerText: 'A sufficiently long example of a post without an identifier.' };
  const header = { innerText: '7h · Edited', contains: () => false, compareDocumentPosition: () => 4 };
  let link = '';
  const card = { querySelector: selector => selector.includes('expandable-text-box') ? body : null, getAttribute: () => null, querySelectorAll: selector => selector === 'p' ? [header] : selector === 'a[href]' && link ? [{ href: link }] : [] };
  const context = { PostView, PostDate, SourceUtils, LinkedInPage, StoreLock, Interactions: { detect: () => ({ person, type: 'reacted' }) }, URL, Date, chrome: { storage: { local: { async get() { return data; }, async set(value) { Object.assign(data, value); } } }, runtime: { onMessage: { addListener() {} }, async sendMessage() {} } }, location: { href: 'https://www.linkedin.com/feed/', pathname: '/feed/' }, document: { documentElement: {}, querySelectorAll: () => [card] }, MutationObserver: class { observe() {} }, setTimeout() { return 1; }, clearTimeout() {} };
  vm.createContext(context); vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'linkedin.js'), 'utf8'), context);
  await vm.runInContext('capture()', context);
  const oldKey = JSON.stringify([person.url, data.posts[0].url, 'reacted']);
  data.readKeys[oldKey] = true;
  link = 'https://www.linkedin.com/feed/update/urn:li:share:7258046469734400000/';
  await vm.runInContext('capture()', context);
  assert.equal(data.posts.length, 1);
  assert.equal(data.posts[0].url, link);
  assert.equal(data.readKeys[JSON.stringify([person.url, link, 'reacted'])], true);
  assert.equal(data.readKeys[oldKey], undefined);
  assert.equal(typeof data.posts[0].publishedAtApprox, 'number');
});

test('fills in the date of an already saved reaction when the same card reappears', async () => {
  const person = { name: 'Example', url: 'https://www.linkedin.com/in/example/' };
  const data = { people: [person], posts: [], readKeys: {} };
  const body = { innerText: 'A sufficiently long example of a post without an identifier.' };
  let showDate = false;
  const header = { innerText: '7h· Edited', contains: () => false, compareDocumentPosition: () => 4 };
  const card = { querySelector: selector => selector.includes('expandable-text-box') ? body : null, getAttribute: () => null, querySelectorAll: selector => selector === 'p' && showDate ? [header] : [] };
  const context = { PostView, PostDate, SourceUtils, LinkedInPage, StoreLock, Interactions: { detect: () => ({ person, type: 'reacted' }) }, URL, Date, chrome: { storage: { local: { async get() { return data; }, async set(value) { Object.assign(data, value); } } }, runtime: { onMessage: { addListener() {} }, async sendMessage() {} } }, location: { href: 'https://www.linkedin.com/feed/', pathname: '/feed/' }, document: { documentElement: {}, querySelectorAll: () => [card] }, MutationObserver: class { observe() {} }, setTimeout() { return 1; }, clearTimeout() {} };
  vm.createContext(context); vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'linkedin.js'), 'utf8'), context);
  await vm.runInContext('capture()', context);
  const key = JSON.stringify([person.url, data.posts[0].url, 'reacted']);
  data.readKeys[key] = true;
  assert.equal(data.posts[0].publishedAtApprox, undefined);
  showDate = true;
  await vm.runInContext('capture()', context);
  assert.equal(data.posts.length, 1);
  assert.ok(Math.abs(data.posts[0].publishedAtApprox - (Date.now() - 7 * 60 * 60000)) < 1000);
  assert.equal(data.readKeys[key], true);
});

test('scans several screens only in a background home-feed tab', async () => {
  let captures = 0;
  let scrolls = 0;
  const messages = [];
  const context = {
    PostView, PostDate, SourceUtils, LinkedInPage, StoreLock, Interactions, URL, Date,
    chrome: { runtime: { onMessage: { addListener() {} }, async sendMessage(message) { messages.push(message.type); } } },
    location: { href: 'https://www.linkedin.com/feed/', pathname: '/feed/' },
    document: { documentElement: {}, visibilityState: 'hidden', scrollingElement: null, querySelector: () => null, querySelectorAll: () => [] },
    window: { innerHeight: 800, scrollBy() { scrolls++; } },
    MutationObserver: class { observe() {} }, setTimeout(fn) { if (fn.name !== '') fn(); return 1; }, clearTimeout() {}
  };
  // Initial schedule is deliberately left pending; scan timers resolve immediately.
  let first = true;
  context.setTimeout = fn => { if (first) first = false; else fn(); return 1; };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'linkedin.js'), 'utf8'), context);
  context.countCapture = () => { captures++; };
  vm.runInContext('capture = async () => countCapture()', context);
  await vm.runInContext('scanPage(20)', context);
  assert.equal(scrolls, 20);
  assert.equal(captures, 21);
  assert.deepEqual(messages, ['SCAN_SCROLL_COMPLETE']);
  context.location = { href: 'https://www.linkedin.com/in/example/recent-activity/all/', pathname: '/in/example/recent-activity/all/' };
  await vm.runInContext('scanPage(5)', context);
  assert.equal(scrolls, 25);
  context.location = { href: 'https://www.linkedin.com/in/example/', pathname: '/in/example/' };
  await vm.runInContext('scanPage(5)', context);
  assert.equal(scrolls, 25, 'other pages are never scrolled');
});

test('does not scroll the checking tab if the user activates it', async () => {
  let scrolls = 0;
  const context = {
    PostView, PostDate, SourceUtils, LinkedInPage, StoreLock, Interactions, URL, Date,
    chrome: { runtime: { onMessage: { addListener() {} }, async sendMessage() {} } },
    location: { href: 'https://www.linkedin.com/feed/', pathname: '/feed/' },
    document: { documentElement: {}, visibilityState: 'visible' },
    window: { scrollBy() { scrolls++; } },
    MutationObserver: class { observe() {} }, setTimeout() { return 1; }, clearTimeout() {}
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'linkedin.js'), 'utf8'), context);
  vm.runInContext('capture = async () => {}', context);
  await vm.runInContext('scanPage(20)', context);
  assert.equal(scrolls, 0);
});

function capturePage(data, cards, scripts = [], tab = 'all') {
  const person = data.people[0];
  const context = {
    PostView, PostDate, SourceUtils, LinkedInPage, StoreLock, Interactions: { detect: () => null }, URL, Date,
    chrome: { storage: { local: { async get() { return structuredClone(data); }, async set(value) { Object.assign(data, structuredClone(value)); } } }, runtime: { onMessage: { addListener() {} }, async sendMessage() {} } },
    location: { href: `${person.url}recent-activity/${tab}/`, pathname: `/in/example/recent-activity/${tab}/` },
    document: { title: '', documentElement: {}, querySelectorAll: query => query.startsWith('script') ? scripts.map(textContent => ({ textContent })) : cards.map(({ text, href, key, component, nested }) => ({
      closest: () => nested ? {} : null,
      wrappedJSObject: component && { __reactFiber$test: component },
      querySelector: selector => selector.includes('expandable-text-box') ? { innerText: text } : null,
      getAttribute: name => name === 'componentkey' && key ? `update-card-focus${key}FeedType_MAIN` : null, querySelectorAll: selector => selector === 'a[href]' && href ? [{ href }] : []
    })) }, MutationObserver: class { observe() {} }, setTimeout() { return 1; }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'linkedin.js'), 'utf8'), context);
  return vm.runInContext('capture()', context);
}
const example = { name: 'Example', url: 'https://www.linkedin.com/in/example/' };
const longText = 'This is the beginning of a long example post that is certainly longer than sixty characters.';
const permalink = 'https://www.linkedin.com/feed/update/urn:li:activity:7258046469734400000/';

test('does not treat a company posts page as a post link', async () => {
  const data = { people: [example], posts: [] };
  const href = 'https://www.linkedin.com/company/acme/posts/';
  await capturePage(data, [{ text: 'The first company post example.', href }, { text: 'The second company post example.', href }]);
  assert.equal(data.posts.length, 2);
  assert.ok(data.posts.every(post => post.url.includes('#local-')));
});

test('saves shortened and expanded copies of a post once and keeps the full text', async () => {
  const data = { people: [example], posts: [] };
  await capturePage(data, [{ text: `${longText}… more` }]);
  assert.equal(data.posts[0].text, longText);
  await capturePage(data, [{ text: longText }, { text: `${longText} And the rest.` }]);
  await capturePage(data, [{ text: `${longText}… more` }]);
  assert.equal(data.posts.length, 1);
  assert.equal(data.posts[0].text, `${longText} And the rest.`);
  await capturePage(data, [{ text: longText, href: permalink }]);
  await capturePage(data, [{ text: longText }]);
  assert.equal(data.posts.length, 1);
  assert.equal(data.posts[0].url, permalink);
});

test('recognizes a post saved by an older version with the expand label', async () => {
  const data = { people: [example], posts: [{ url: 'https://www.linkedin.com/feed/#local-0123456789abcdef', author: 'Example', authorUrl: example.url, text: `${longText}… more` }] };
  await capturePage(data, [{ text: `${longText}… more` }]);
  assert.equal(data.posts.length, 1);
});

test('a full list drops the oldest post by date and ignores older finds', async () => {
  const url = time => `https://www.linkedin.com/feed/update/urn:li:activity:${BigInt(time) << 22n}/`;
  const start = Date.UTC(2025, 0, 1);
  const limit = PostView.MAX_SAVED_POSTS;
  const posts = Array.from({ length: limit }, (_, i) => ({ url: url(start + i * 60000), author: 'Example', authorUrl: example.url, text: `Post ${i}` }));
  const data = { people: [example], posts };
  await capturePage(data, [{ text: 'A very old post found today', href: url(Date.UTC(2020, 0, 1)) }]);
  assert.deepEqual(data.posts, posts);
  await capturePage(data, [{ text: 'A brand new post', href: url(Date.UTC(2025, 6, 1)) }]);
  assert.equal(data.posts.length, limit);
  assert.equal(data.posts[0].text, 'A brand new post');
  assert.equal(data.posts.some(post => post.text === 'Post 0'), false);
  assert.equal(data.posts.some(post => post.text === `Post ${limit - 1}`), true);
});

const cardKey = letter => letter.repeat(43);
const pageData = (key, urn) => `window.data.push('1:{\\"contentReplaceableRef\\":\\"feedControlMenu${key}FeedType_MAIN\\",\\"threadUrn\\":{\\"id\\":{}},\\"rootUrn\\":\\"${urn}\\"}')`;
const rootURN = 'urn:li:ugcPost:7258046469734400000';
const rootURL = `https://www.linkedin.com/feed/update/${rootURN}/`;

test('links a saved post without an ID using page data and keeps its read state', async () => {
  const data = { people: [example], posts: [] };
  await capturePage(data, [{ text: longText, key: cardKey('a') }]);
  assert.match(data.posts[0].url, /#local-/);
  data.readKeys = { [PostView.key(data.posts[0])]: true };
  await capturePage(data, [{ text: longText, key: cardKey('a') }], [pageData(cardKey('a'), rootURN)]);
  assert.equal(data.posts.length, 1);
  assert.equal(data.posts[0].url, rootURL);
  assert.deepEqual(data.readKeys, { [PostView.key(data.posts[0])]: true });
});

test('never takes a post ID from another card or an ambiguous match', async () => {
  const other = 'urn:li:share:7258046469734400001';
  const missing = `feedControlMenu${cardKey('a')}FeedType_MAIN no root here; ${pageData(cardKey('b'), rootURN)}`;
  for (const scripts of [[missing], [pageData(cardKey('a'), rootURN), pageData(cardKey('a'), other)]]) {
    const data = { people: [example], posts: [] };
    await capturePage(data, [{ text: longText, key: cardKey('a') }], scripts);
    assert.match(data.posts[0].url, /#local-/);
  }
});

test('corrects a link that belonged to a quoted post', async () => {
  const data = { people: [example], posts: [] };
  await capturePage(data, [{ text: longText, href: permalink, key: cardKey('a') }]);
  assert.equal(data.posts[0].url, permalink);
  await capturePage(data, [{ text: longText, href: permalink, key: cardKey('a') }], [pageData(cardKey('a'), rootURN)]);
  assert.equal(data.posts.length, 1);
  assert.equal(data.posts[0].url, rootURL);
});

test('page data diagnostic reports where an ID is without exporting it', () => {
  const component = { memoizedProps: { children: [{ props: { payload: { contentReplaceableRef: `feedControlMenu${cardKey('a')}FeedType_MAIN`, rootUrn: rootURN } } }] }, child: null };
  component.memoizedProps.self = component;
  const card = {
    attributes: [{ name: 'data-example', value: rootURN }], getAttribute: name => name === 'componentkey' ? `update-card-focus${cardKey('a')}FeedType_MAIN` : null,
    querySelectorAll: () => [], wrappedJSObject: { __reactFiber$test: component }
  };
  const context = { PostView, PostDate, SourceUtils, LinkedInPage, StoreLock, Interactions, URL, Date, card, location: { href: 'https://www.linkedin.com/feed/', pathname: '/feed/' }, chrome: { runtime: { onMessage: { addListener() {} } } }, document: { documentElement: {}, querySelectorAll: () => [] }, MutationObserver: class { observe() {} }, setTimeout() { return 1; } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'linkedin.js'), 'utf8'), context);
  const exported = vm.runInContext('JSON.stringify(pageDataDetails(card))', context);
  assert.deepEqual(JSON.parse(exported), { cardKeyCount: 1, knownPostIdentifier: false, knownPostCount: 0, pageScriptCount: 0, attributesWithPostIdentifier: ['data-example'], componentData: 'has ID' });
  assert.equal(/\d{19}/.test(exported), false);
});

test('links a card loaded by scrolling from its own component data only', async () => {
  const component = (key, urn) => ({ memoizedProps: {}, child: { memoizedProps: { payload: { contentReplaceableRef: `feedControlMenu${key}FeedType_MAIN`, rootUrn: urn } } } });
  const data = { people: [example], posts: [] };
  await capturePage(data, [{ text: longText, key: cardKey('a') }]);
  for (const wrong of [component(cardKey('b'), rootURN), component(cardKey('a'), 'javascript:alert(1)'), component(cardKey('a'), { toString: () => rootURN })]) {
    await capturePage(data, [{ text: longText, key: cardKey('a'), component: wrong }]);
    assert.match(data.posts[0].url, /#local-/);
  }
  await capturePage(data, [{ text: longText, key: cardKey('a'), component: component(cardKey('a'), rootURN) }]);
  assert.equal(data.posts.length, 1);
  assert.equal(data.posts[0].url, rootURL);
});

test('labels posts from the reactions and comments lists and skips nested comments', async () => {
  for (const [tab, interaction] of [['reactions', 'reacted'], ['comments', 'commented'], ['all', null]]) {
    const data = { people: [example], posts: [] };
    await capturePage(data, [{ text: longText, key: cardKey('a') }, { text: 'I would like to apply, is it still open?', nested: true }], [], tab);
    assert.deepEqual(data.posts.map(post => [post.text, post.interaction]), [[longText, interaction]]);
  }
});

test('a full list keeps a starred post, however old', async () => {
  const url = time => `https://www.linkedin.com/feed/update/urn:li:activity:${BigInt(time) << 22n}/`;
  const start = Date.UTC(2025, 0, 1);
  const limit = PostView.MAX_SAVED_POSTS;
  const posts = Array.from({ length: limit }, (_, i) => ({ url: url(start + i * 60000), author: 'Example', authorUrl: example.url, text: `Post ${i}` }));
  const data = { people: [example], posts, starredKeys: { [PostView.key(posts[0])]: true } };
  await capturePage(data, [{ text: 'A brand new post', href: url(Date.UTC(2025, 6, 1)) }]);
  assert.equal(data.posts.length, limit);
  assert.equal(data.posts.some(post => post.text === 'Post 0'), true, 'the oldest post is starred');
  assert.equal(data.posts.some(post => post.text === 'Post 1'), false, 'the oldest unstarred post makes room');
});

test('a starred post without an ID keeps its star when it gets its LinkedIn link', async () => {
  const data = { people: [example], posts: [] };
  await capturePage(data, [{ text: longText, key: cardKey('a') }]);
  data.starredKeys = { [PostView.key(data.posts[0])]: true };
  await capturePage(data, [{ text: longText, key: cardKey('a') }], [pageData(cardKey('a'), rootURN)]);
  assert.equal(data.posts[0].url, rootURL);
  assert.deepEqual(data.starredKeys, { [PostView.key(data.posts[0])]: true });
});

// ---- Pacing a background check ----

test('waits three to six seconds between scrolls', async () => {
  const delays = [];
  const context = {
    PostView, PostDate, SourceUtils, LinkedInPage, StoreLock, Interactions, URL, Date,
    chrome: { runtime: { onMessage: { addListener() {} }, async sendMessage() {} } },
    location: { href: 'https://www.linkedin.com/feed/', pathname: '/feed/' },
    document: { documentElement: {}, visibilityState: 'hidden', scrollingElement: null, querySelector: () => null, querySelectorAll: () => [] },
    window: { innerHeight: 800, scrollBy() {} },
    MutationObserver: class { observe() {} }, clearTimeout() {}
  };
  // The first timer is the capture schedule, which is left pending; the rest
  // are the pauses between scrolls.
  let first = true;
  context.setTimeout = (fn, ms) => {
    if (first) { first = false; return 1; }
    delays.push(ms);
    fn();
    return 1;
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'linkedin.js'), 'utf8'), context);
  vm.runInContext('capture = async () => {}', context);
  await vm.runInContext('scanPage(3)', context);
  assert.equal(delays.length, 3);
  for (const ms of delays) assert.ok(ms >= 3000 && ms <= 6000, `pause of ${ms} ms`);
  assert.ok(new Set(delays).size > 1 || delays.length === 1, 'the pauses are not all identical');
});

// A page read with the given visibility, returning what was saved.
async function captureWithVisibility(visibilityState) {
  const data = { people: [], posts: [] };
  const context = {
    PostView, PostDate, SourceUtils, LinkedInPage, StoreLock, Interactions, URL, Date,
    chrome: {
      storage: { local: {
        async get(keys) { const result = {}; for (const key of (Array.isArray(keys) ? keys : [keys])) result[key] = data[key]; return result; },
        async set(value) { Object.assign(data, structuredClone(value)); }
      } },
      runtime: { onMessage: { addListener() {} }, async sendMessage() {} }
    },
    location: { href: 'https://www.linkedin.com/feed/', pathname: '/feed/' },
    document: { documentElement: {}, visibilityState, querySelectorAll: () => [] },
    MutationObserver: class { observe() {} }, setTimeout() { return 1; }, clearTimeout() {}
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'linkedin.js'), 'utf8'), context);
  await vm.runInContext('capture()', context);
  return data;
}

test('notes when the user looked at LinkedIn, so a check can wait for them', async () => {
  const seen = await captureWithVisibility('visible');
  assert.ok(seen.lastManualActivity > Date.now() - 5000, 'a page the user is looking at is noted');
  // The tabs a check opens are inactive, so they must not count as the user's
  // own browsing: a check would then never find a moment to run.
  const hidden = await captureWithVisibility('hidden');
  assert.equal(hidden.lastManualActivity, undefined);
});
