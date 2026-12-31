// Inspect only LinkedIn pages opened by the user; make no background requests.
// The reactions and comments lists define the interaction themselves, whatever
// language or markup LinkedIn uses in each card's header.
function pageInteraction() {
  const tab = location.pathname.match(/\/recent-activity\/(reactions|comments)(?:\/|$)/i)?.[1].toLowerCase();
  return tab ? { reactions: 'reacted', comments: 'commented' }[tab] : null;
}
// LinkedIn puts the number of unread notifications before the page title,
// such as "(23) Example Group | LinkedIn". It is not part of the name.
const NOTIFICATION_COUNT = /^\(\d+\+?\)\s*/;
function pageName() {
  const title = document.title.replace(NOTIFICATION_COUNT, '');
  const segments = title.split('|').map(s => s.trim()).filter(Boolean);
  const name = segments.find(s => !/^(?:linkedin|activity|posts|groups|companies|feed)$/i.test(s));
  return name && name.length <= SourceUtils.MAX_NAME_LENGTH ? name : '';
}
// Most cards show no post ID, but LinkedIn's initial page data links each card
// key to one. Read it as text from scripts already in the page; never run it.
const pagePostIds = new Map();
const readScripts = new WeakSet();
function readPagePostIds() {
  for (const script of document.querySelectorAll('script:not([src])')) {
    if (readScripts.has(script)) continue;
    readScripts.add(script);
    const data = script.textContent || '';
    if (!data.includes('feedControlMenu')) continue;
    // Quotes can be escaped. Stop at the next card's menu so IDs cannot mix.
    for (const [, key, urn] of data.matchAll(/feedControlMenu([\w-]{20,80}?)FeedType_(?:(?!feedControlMenu)[^\n]){0,900}?rootUrn\\*":\\*"(urn:li:(?:activity|share|ugcPost):\d{19})(?!\d)/g)) {
      // Two different IDs for one card would be ambiguous: use neither.
      pagePostIds.set(key, pagePostIds.has(key) && pagePostIds.get(key) !== urn ? '' : urn);
    }
  }
}
function cardKeys(card) {
  const keys = new Set();
  for (const element of [card, ...card.querySelectorAll('[componentkey*="update-card-focus"]')]) {
    const match = (element.getAttribute?.('componentkey') || '').match(/update-card-focus([\w-]{20,80}?)FeedType_/);
    if (match) keys.add(match[1]);
  }
  return keys;
}
// Cards loaded by scrolling are not in the initial page data. Firefox lets a
// content script read the card's own component data through wrappedJSObject.
// Other browsers do not, so there these cards stay without an ID. Accept only
// the record that names this card, and treat every value as untrusted.
const COMPONENT_SEARCH_LIMIT = 20000;
function findComponentURN(card, key) {
  try {
    const element = card.wrappedJSObject;
    const name = element && Object.keys(element).find(property => property.startsWith('__reactFiber$'));
    if (!name) return { state: 'unavailable', urn: '' };
    const skipped = new Set(['return', 'alternate', 'stateNode', 'dependencies', '_owner']);
    const queue = [element[name].memoizedProps, element[name].child];
    const seen = new Set();
    for (let i = 0; i < queue.length; i++) {
      const value = queue[i];
      if (!value || typeof value !== 'object' || seen.has(value)) continue;
      if (seen.size >= COMPONENT_SEARCH_LIMIT) return { state: 'search limit reached', urn: '' };
      seen.add(value);
      const { contentReplaceableRef: ref, rootUrn } = value;
      if (typeof ref === 'string' && ref.startsWith(`feedControlMenu${key}FeedType_`) &&
        typeof rootUrn === 'string' && /^urn:li:(?:activity|share|ugcPost):\d{19}$/.test(rootUrn)) return { state: 'has ID', urn: rootUrn };
      for (const property of Object.keys(value)) {
        if (skipped.has(property)) continue;
        const child = value[property];
        if (child && typeof child === 'object') queue.push(child);
      }
    }
    return { state: 'no ID', urn: '' };
  } catch { return { state: 'error', urn: '' }; }
}
// A card can be filled in after it appears, but do not search it forever.
const componentSearches = new Map();
function pagePostURL(card) {
  const keys = cardKeys(card);
  const [key] = keys;
  if (keys.size === 1 && !pagePostIds.has(key) && (componentSearches.get(key) || 0) < 3) {
    componentSearches.set(key, (componentSearches.get(key) || 0) + 1);
    const { urn } = findComponentURN(card, key);
    if (urn) pagePostIds.set(key, urn);
  }
  const urn = keys.size === 1 ? pagePostIds.get(key) : '';
  return urn ? `https://www.linkedin.com/feed/update/${urn}/` : '';
}
// Diagnostic only: report where an ID could be found, never the ID itself.
function pageDataDetails(card) {
  const keys = [...cardKeys(card)];
  const attributes = new Set();
  for (const element of [card, ...card.querySelectorAll('*')]) {
    for (const { name, value } of element.attributes || []) if (/(?<!\d)7\d{18}(?!\d)/.test(value)) attributes.add(name);
  }
  const componentData = keys.length === 1 ? findComponentURN(card, keys[0]).state : 'no card key';
  return {
    cardKeyCount: keys.length,
    knownPostIdentifier: keys.length === 1 && Boolean(pagePostIds.get(keys[0])),
    knownPostCount: pagePostIds.size,
    pageScriptCount: document.querySelectorAll('script:not([src])').length,
    attributesWithPostIdentifier: [...attributes],
    componentData
  };
}
// Prefer page data: a visible link can belong to a quoted post inside the card.
function postURL(card) { return pagePostURL(card) || visiblePostURL(card); }
function visiblePostURL(card) {
  for (const element of [card, ...card.querySelectorAll('[data-urn], [data-id]')]) {
    for (const attr of ['data-urn', 'data-id']) {
      const match = (element.getAttribute(attr) || '').match(/urn:li:(?:activity|share|ugcPost):\d+/);
      if (match) return `https://www.linkedin.com/feed/update/${match[0]}/`;
    }
  }
  for (const link of card.querySelectorAll('a[href]')) {
    try {
      const u = new URL(link.href, location.href);
      if (['www.linkedin.com', 'linkedin.com'].includes(u.hostname) && /^\/(?:feed\/update|posts)\/[^/]/.test(u.pathname)) {
        u.search = ''; u.hash = ''; return u.href;
      }
    } catch {}
  }
  // A standalone detail page itself supplies the post URL.
  if (/^\/feed\/update\/urn:li:(?:activity|share|ugcPost):\d{19}\/?$/i.test(location.pathname)) {
    return `https://www.linkedin.com${location.pathname.replace(/\/?$/, '/')}`;
  }
  // Some newer LinkedIn cards have no post link, but expose a post URN in
  // the commentary component key. Only accept the observed explicit format.
  const commentary = card.querySelector(LinkedInPage.COMMENTARY_SELECTOR);
  const componentKey = commentary?.getAttribute('componentkey') || '';
  const ugc = componentKey.match(/\buserGeneratedContentId=(\d{19})\b/);
  if (ugc) return `https://www.linkedin.com/feed/update/urn:li:ugcPost:${ugc[1]}/`;
  const share = componentKey.match(/\bcontentUrnShareUrn=ContentUrnShareUrn\(shareUrn=ShareUrn\(shareId=(\d{19})\)\)/);
  if (share) return `https://www.linkedin.com/feed/update/urn:li:share:${share[1]}/`;
  return '';
}
function relativePostDate(card, body, now = Date.now()) {
  if (!body) return null;
  // Only short metadata before the post body is eligible, never its contents
  // or comments. Relative LinkedIn dates are inherently approximate.
  for (const header of card.querySelectorAll('p')) {
    if (header.contains(body) || !(header.compareDocumentPosition(body) & 4)) continue;
    const text = (header.innerText || header.textContent || '').replace(/[\u200b-\u200f\u2060\ufeff]/g, '').replace(/\s+/g, ' ').trim();
    const match = text.match(/^(\d{1,3})\s*(min|mo|m|h|d|w|y)(?=\s|[\u2022\u00b7,]|$)/i);
    if (!match) continue;
    const unit = match[2].toLowerCase();
    const minutes = { m: 1, min: 1, h: 60, d: 1440, w: 10080, mo: 43200, y: 525600 }[unit];
    const value = Number(match[1]);
    if (value > 0) return now - value * minutes * 60000;
  }
  return null;
}
// Some feed cards expose no post ID at all. The marker is only a local key,
// not a LinkedIn post URL; use the visible text to identify the saved item.
// Two different 32-bit hashes of the text together give its 16-digit key.
function localPostURL(text) {
  const normalized = text.replace(/\s+/g, ' ').trim();
  let a = 2166136261, b = 2246822519;
  for (let i = 0; i < normalized.length; i++) {
    a = Math.imul(a ^ normalized.charCodeAt(i), 16777619);
    b = Math.imul(b ^ normalized.charCodeAt(i), 3266489917);
  }
  return `https://www.linkedin.com/feed/#local-${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}

// ---- Capturing the posts on this page ----

// Capture runs again whenever LinkedIn changes the page, but never twice at
// once: a change during a run starts one more run after it.
let captureTimer = null;
let currentCapture = null; // The run in progress, if any.
let captureQueued = false;

// Returns once the run in progress, or the one started now, is saved.
function capture() {
  if (currentCapture) { captureQueued = true; return currentCapture; }
  currentCapture = captureCards().catch(saveCaptureError).finally(() => {
    currentCapture = null;
    if (captureQueued) { captureQueued = false; schedule(); }
  });
  return currentCapture;
}

async function saveCaptureError(error) {
  const message = String(error.message || error).slice(0, 200);
  await chrome.storage.local.set({ linkedinDiagnostic: { at: Date.now(), error: message } }).catch(() => {});
}

// Before a check closes this tab: let the run in progress finish, as it may
// have read the page before the last scroll, then read the page once more.
async function captureLast() {
  while (currentCapture) await currentCapture;
  await capture();
}

// Do not reset the timer on every mutation: LinkedIn changes continuously.
function schedule() {
  if (captureTimer !== null) return;
  captureTimer = setTimeout(() => { captureTimer = null; capture(); }, 1200);
}

// A background check waits while the user is on LinkedIn themselves, so note
// when a page was actually looked at. The tabs a check opens are inactive, so
// they are hidden and never counted as the user's own browsing. Writing this
// at most once a minute keeps it off the path of every page change.
const MANUAL_ACTIVITY_SAVE_MS = 60000;
let manualActivitySavedAt = 0;
async function noteManualActivity() {
  const now = Date.now();
  if (document.visibilityState !== 'visible' || now - manualActivitySavedAt < MANUAL_ACTIVITY_SAVE_MS) return;
  manualActivitySavedAt = now;
  try {
    await chrome.storage.local.set({ lastManualActivity: now });
  } catch {
    // Not being able to note it only means a check may start a little sooner.
  }
}

// Save the posts of followed sources from the cards on this page.
async function captureCards() {
  await noteManualActivity();
  const { people = [], posts = [], starredKeys = {} } = await chrome.storage.local.get(['people', 'posts', 'starredKeys']);
  readPagePostIds();
  const cards = document.querySelectorAll(LinkedInPage.CARD_SELECTOR);
  const page = await describePage(people);
  const found = []; // The cards' posts, with the visible link of each card.
  let pageReady = false;
  for (const card of cards) {
    const result = readCard(card, people, page);
    if (!result) continue;
    // Start the background home-feed scan even if the first batch of cards
    // has no usable post IDs. Later cards may contain recognizable posts.
    if (page.isHomeFeed && result.text) pageReady = true;
    if (!result.post) continue;
    if (page.source && result.text) pageReady = true;
    found.push(result);
  }
  let merged = mergeFound(posts, found, starredKeys);
  if (merged.posts || merged.changes.movedKeys.length) {
    // Reading the page took time: another tab or an import may have saved
    // posts since. Merge again with the posts saved now, under the lock.
    await StoreLock.run(chrome.runtime, async () => {
      const now = await chrome.storage.local.get(['posts', 'starredKeys']);
      merged = mergeFound(now.posts || [], found, now.starredKeys || {});
      await saveChanges(merged, cards.length, Boolean(page.source));
    });
  } else {
    await saveChanges(merged, cards.length, Boolean(page.source));
  }
  // Tell a background check that this page has shown its posts.
  if (pageReady) chrome.runtime.sendMessage({ type: 'SCAN_PAGE_READY' }).catch(() => {});
}

// The saved posts with the posts found on this page added or improved. posts
// is null when they are unchanged, including when every post found is too
// old to be kept. Starred posts are kept when the list is full.
function mergeFound(saved, found, starredKeys) {
  const changes = startChanges(saved);
  for (const { post, visibleURL } of found) savePost(changes, post, visibleURL);
  const kept = PostView.keepNewest([...changes.added, ...changes.saved], undefined, starredKeys);
  const changed = kept.length !== saved.length || kept.some((post, index) => post !== saved[index]);
  return { changes, posts: changed ? kept : null };
}

// The followed source whose posts this page lists, if any, and the
// interaction its list shows (a profile's reactions or comments).
async function describePage(people) {
  const listed = LinkedInPage.listedSource(location);
  let source = (listed && people.find(person => person.url === listed.url)) || null;
  if (source && needsPageName(source)) source = await savePageName(source);
  return {
    source,
    interaction: source ? pageInteraction() : null,
    isHomeFeed: /^\/feed\/?$/i.test(location.pathname)
  };
}

// A source added by its URL has a placeholder name until its page is opened.
// Earlier versions also saved names with LinkedIn's notification count.
function needsPageName(source) {
  return source.nameIsPlaceholder || NOTIFICATION_COUNT.test(source.name || '');
}

// Save the name from the page title, unless it was changed meanwhile.
async function savePageName(source) {
  const name = pageName();
  if (!name) return source;
  return StoreLock.run(chrome.runtime, async () => {
    const people = (await chrome.storage.local.get('people')).people || [];
    const current = people.find(person => person.url === source.url);
    if (!current || !needsPageName(current)) return source;
    const renamed = people.map(person => person.url === current.url ? { ...person, name, nameIsPlaceholder: false } : person);
    await chrome.storage.local.set({ people: renamed });
    return { ...source, name, nameIsPlaceholder: false };
  });
}

// What one card shows: null for a card inside another card; otherwise its text
// and, if it belongs to a followed source and can be identified, its post.
function readCard(card, people, page) {
  // A comment or quoted post inside a card is not a post of its own.
  if (!cardKeys(card).size && card.closest?.('[componentkey*="update-card-focus"]')) return null;
  const body = card.querySelector(LinkedInPage.BODY_SELECTOR);
  const text = PostView.cleanText(body?.innerText || body?.textContent).slice(0, PostView.MAX_TEXT_LENGTH);
  const interaction = page.interaction
    ? { type: page.interaction, person: page.source }
    : Interactions.detect(card, people);
  const author = LinkedInPage.followedAuthor(card, people, location.href);
  // When no author link is present, identify only the profile activity page,
  // not the author of the underlying post (which may be a repost).
  const source = interaction?.person || page.source || author;
  if (!source) return { text, post: null };
  // When LinkedIn omits the post ID, capture only a card matched to a
  // followed author, source page, or explicitly recognized interaction.
  const visibleURL = visiblePostURL(card);
  const url = pagePostURL(card) || visibleURL || (text.length >= 20 ? localPostURL(text) : '');
  if (!url) return { text, post: null };
  const post = {
    url,
    author: source.name,
    authorUrl: source.url,
    interaction: interaction?.type || null,
    // Listed on the source's own page without being linked to it as the
    // author, such as a repost.
    sourceActivity: Boolean(page.source && page.source.url !== author?.url),
    text,
    publishedAtApprox: relativePostDate(card, body)
  };
  return { text, post, visibleURL };
}

// The saved posts while one capture runs. They are written once, at the end.
function startChanges(posts) {
  return {
    saved: [...posts], // Saved posts; a better copy can replace one.
    added: [], // Posts found for the first time on this page.
    keys: new Set(posts.map(PostView.key)),
    movedKeys: [], // [old key, new key] for posts that got their real link.
    identified: 0 // Cards of followed sources not yet saved under their key.
  };
}

// Save the post of one card, or improve the copy already saved.
function savePost(changes, post, visibleURL) {
  const key = PostView.key(post);
  if (changes.keys.has(key)) {
    addMissingDate(changes.saved, key, post.publishedAtApprox);
    return;
  }
  changes.identified++;
  if (!post.text) return;
  if (improveSavedCopy(changes, post, key, visibleURL)) return;
  changes.keys.add(key);
  changes.added.push(newRecord(post));
}

// A post saved before its date could be read gets the date now.
function addMissingDate(posts, key, publishedAtApprox) {
  const index = posts.findIndex(post => PostView.key(post) === key);
  if (index >= 0 && !posts[index].publishedAtApprox && publishedAtApprox !== null) {
    posts[index] = { ...posts[index], publishedAtApprox };
  }
}

// The same post may already be saved with shorter text, without an ID, or by
// an earlier version with the visible link. Update that copy and return true;
// return false when there is none.
function improveSavedCopy(changes, post, key, visibleURL) {
  const cardIsLocal = PostDate.isLocal(post);
  const isSameCopy = saved => saved.authorUrl === post.authorUrl &&
    (saved.interaction || null) === post.interaction &&
    (cardIsLocal || PostDate.isLocal(saved) || saved.url === visibleURL) &&
    PostView.sameText(saved.text, post.text);
  const list = [changes.added, changes.saved].find(posts => posts.some(isSameCopy));
  if (!list) return false;
  const index = list.findIndex(isSameCopy);
  const old = list[index];
  const next = { ...old };
  if (post.text.length > PostView.cleanText(old.text).length) next.text = post.text;
  // A date read next to a real post ID is better than one beside a local key.
  if (post.publishedAtApprox !== null && (!cardIsLocal || !old.publishedAtApprox)) {
    next.publishedAtApprox = post.publishedAtApprox;
  }
  // The card has the post's real link: replace the local key or the old link,
  // and keep the read state under the new key.
  if (!cardIsLocal) {
    next.url = post.url;
    changes.movedKeys.push([PostView.key(old), key]);
    changes.keys.add(key);
  }
  if (next.url !== old.url || next.text !== old.text || next.publishedAtApprox !== old.publishedAtApprox) {
    list[index] = next;
  }
  return true;
}

// A new saved post: the card's post and the time it was found.
function newRecord({ publishedAtApprox, ...post }) {
  return {
    ...post,
    capturedAt: new Date().toISOString(),
    ...(publishedAtApprox === null ? {} : { publishedAtApprox })
  };
}

// Write all changes in one storage update, with a summary for the popup.
async function saveChanges({ changes, posts }, cardCount, onActivityPage) {
  const update = {
    linkedinDiagnostic: {
      at: Date.now(), cards: cardCount, identified: changes.identified, added: changes.added.length, onActivityPage
    }
  };
  if (posts) update.posts = posts;
  if (changes.movedKeys.length) Object.assign(update, await moveMarks(changes.movedKeys));
  await chrome.storage.local.set(update);
}

// A post that got its real link stays read, and starred, under its new key.
// Only the lists with a mark to move are returned.
async function moveMarks(moves) {
  const stored = await chrome.storage.local.get(['readKeys', 'starredKeys']);
  const update = {};
  for (const name of ['readKeys', 'starredKeys']) {
    const marks = stored[name] || {};
    if (!moves.some(([oldKey]) => marks[oldKey])) continue;
    const next = { ...marks };
    for (const [oldKey, newKey] of moves) {
      if (next[oldKey]) { next[newKey] = true; delete next[oldKey]; }
    }
    update[name] = next;
  }
  return update;
}

// ---- Background checks and diagnostics ----

new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
let scrollScanRunning = false;
// Between two scrolls. A few seconds let LinkedIn load the next cards, and
// spacing them out keeps one check from asking for everything at once.
const SCROLL_PAUSE_MIN_MS = 3000;
const SCROLL_PAUSE_MAX_MS = 6000;
function scrollPauseMs() {
  return Math.round(SCROLL_PAUSE_MIN_MS + Math.random() * (SCROLL_PAUSE_MAX_MS - SCROLL_PAUSE_MIN_MS));
}
async function scanPage(screens) {
  if (scrollScanRunning || !(/^\/feed\/?$/i.test(location.pathname) || LinkedInPage.listedSource(location))) return;
  scrollScanRunning = true;
  try {
    // Called only for a temporary tab created by this extension. Leave the
    // user's tab alone if they make the temporary tab active.
    // Keep this bounded: LinkedIn's lists are infinite and can change on each
    // visit, but examining more screens avoids requiring manual scrolling.
    for (let i = 0; i < screens; i++) {
      await capture();
      if (document.visibilityState === 'visible') break;
      const main = document.querySelector('main');
      const scrollable = [document.scrollingElement, main, ...document.querySelectorAll('main *')]
        .filter(Boolean).find(el => el.scrollHeight > el.clientHeight + 200 && el.clientHeight > 200);
      if (scrollable && scrollable !== document.scrollingElement) scrollable.scrollBy(0, Math.max(400, scrollable.clientHeight * 0.8));
      else window.scrollBy(0, Math.max(400, window.innerHeight * 0.8));
      await new Promise(resolve => setTimeout(resolve, scrollPauseMs()));
    }
    // The background closes the tab when told: save everything first.
    await captureLast();
    await chrome.runtime.sendMessage({ type: 'SCAN_SCROLL_COMPLETE' });
  } finally { scrollScanRunning = false; }
}
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'SCAN_SCROLL_START') {
    scanPage(message.screens).catch(() => {});
    sendResponse({ ok: true });
    return;
  }
  if (message?.type !== 'INSPECT_INTERACTION' && message?.type !== 'INSPECT_POST') return;
  chrome.storage.local.get(['people', 'posts']).then(({ people = [], posts = [] }) => {
    readPagePostIds();
    sendResponse(message.type === 'INSPECT_POST'
      ? InteractionDiagnostic.inspectPost(document, people, posts, postURL, location, pageDataDetails)
      : InteractionDiagnostic.inspect(document, people, postURL));
  }, error => sendResponse({ error: String(error.message || error) }));
  return true;
});
schedule();
