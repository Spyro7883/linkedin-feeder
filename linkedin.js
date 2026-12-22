// Inspect only LinkedIn pages opened by the user; make no background requests.
function profileURL(value) {
  try { return SourceUtils.parseSource(new URL(value, location.href).href)?.url || ''; }
  catch { return ''; }
}
// The followed source shown by this page, only where its posts are listed.
function pageSource() {
  const page = SourceUtils.parseSource(location.href);
  if (!page) return null;
  const listsPosts = page.kind === 'groups' ||
    (page.kind === 'company' && /\/posts(?:\/|$)/i.test(location.pathname)) ||
    (page.kind === 'in' && /\/recent-activity\//i.test(location.pathname));
  return listsPosts ? page : null;
}
function pageName() {
  const segments = document.title.split('|').map(s => s.trim()).filter(Boolean);
  const name = segments.find(s => !/^(?:linkedin|activity|posts|groups|companies|feed)$/i.test(s));
  return name && name.length <= 120 ? name : '';
}
function postURL(card) {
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
  const commentary = card.querySelector('[componentkey*="translatable-commentary"]');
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
function localPostURL(text) {
  const normalized = text.replace(/\s+/g, ' ').trim();
  let a = 2166136261, b = 2246822519;
  for (let i = 0; i < normalized.length; i++) {
    a = Math.imul(a ^ normalized.charCodeAt(i), 16777619);
    b = Math.imul(b ^ normalized.charCodeAt(i), 3266489917);
  }
  return `https://www.linkedin.com/feed/#local-${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}
let timer = null;
let running = false;
let queued = false;
async function capture() {
  if (running) { queued = true; return; }
  running = true;
  try {
    const { people = [], posts = [] } = await chrome.storage.local.get(['people', 'posts']);
    const itemKey = p => JSON.stringify(p.interaction ? [p.authorUrl, p.url, p.interaction] : [p.authorUrl, p.url]);
    const known = new Set(posts.map(itemKey));
    const added = [];
    const updatedPosts = [...posts];
    const migratedKeys = [];
    const cards = document.querySelectorAll('article, .feed-shared-update-v2, [data-urn*="urn:li:activity"], [data-urn*="urn:li:ugcPost"], [data-id*="urn:li:activity"], [data-test-id="main-feed-activity-card"], main [role="listitem"]');
    const parsedPage = pageSource();
    let activityProfile = parsedPage ? people.find(p => p.url === parsedPage.url) : null;
    const isHomeFeed = /^\/feed\/?$/i.test(location.pathname);
    if (activityProfile?.nameIsPlaceholder) {
      const name = pageName();
      if (name) {
        const fresh = await chrome.storage.local.get('people');
        const current = (fresh.people || []).find(p => p.url === activityProfile.url);
        if (current?.nameIsPlaceholder) {
          const updated = (fresh.people || []).map(p => p.url === current.url ? { ...p, name, nameIsPlaceholder: false } : p);
          await chrome.storage.local.set({ people: updated });
          activityProfile = { ...activityProfile, name, nameIsPlaceholder: false };
        }
      }
    }
    let identified = 0;
    let pageReady = false;
    for (const card of cards) {
      const body = card.querySelector('.feed-shared-update-v2__description, .update-components-text, .feed-shared-text, [class*="update-components-text"], [data-test-id="main-feed-activity-card__commentary"], [data-testid="expandable-text-box"]');
      const text = PostView.cleanText(body?.innerText || body?.textContent).slice(0, 4000);
      // Start the background home-feed scan even if the first batch of cards
      // has no usable post IDs. Later cards may contain recognizable posts.
      if (isHomeFeed && text) pageReady = true;
      const interaction = Interactions.detect(card, people);
      const actor = card.querySelector('.update-components-actor, .feed-shared-actor, [class*="update-components-actor"]');
      const authorLink = (actor || card).querySelector('a[href*="/in/"]');
      const explicitAuthor = authorLink ? people.find(p => p.url === profileURL(authorLink.href)) : null;
      // When no author link is present, identify only the profile activity page,
      // not the author of the underlying post (which may be a repost).
      const source = interaction?.person || activityProfile || explicitAuthor;
      if (!source) continue;
      // When LinkedIn omits the post ID, capture only a card matched to a
      // followed author, source page, or explicitly recognized interaction.
      const url = postURL(card) || (text.length >= 20 ? localPostURL(text) : '');
      if (!url) continue;
      if (activityProfile && text) pageReady = true;
      const key = itemKey({ authorUrl: source.url, url, interaction: interaction?.type });
      const publishedAtApprox = relativePostDate(card, body);
      if (known.has(key)) {
        const index = updatedPosts.findIndex(post => itemKey(post) === key);
        if (index >= 0 && !updatedPosts[index].publishedAtApprox && publishedAtApprox !== null) {
          updatedPosts[index] = { ...updatedPosts[index], publishedAtApprox };
        }
        continue;
      }
      identified++;
      if (!text) continue;
      // The same post may already be saved with shorter text or without an ID.
      const local = url.includes('#local-');
      const isSame = post => post.authorUrl === source.url && (post.interaction || null) === (interaction?.type || null) &&
        (local || post.url.includes('#local-')) && PostView.sameText(post.text, text);
      const saved = [added, updatedPosts].find(posts => posts.some(isSame));
      if (saved) {
        const index = saved.findIndex(isSame);
        const old = saved[index];
        const next = { ...old };
        if (text.length > PostView.cleanText(old.text).length) next.text = text;
        if (publishedAtApprox !== null && (!local || !old.publishedAtApprox)) next.publishedAtApprox = publishedAtApprox;
        if (!local) { next.url = url; migratedKeys.push([itemKey(old), key]); known.add(key); }
        if (next.url !== old.url || next.text !== old.text || next.publishedAtApprox !== old.publishedAtApprox) saved[index] = next;
        continue;
      }
      known.add(key);
      added.push({ url, author: source.name, authorUrl: source.url, interaction: interaction?.type || null, sourceActivity: Boolean(activityProfile && activityProfile.url !== explicitAuthor?.url), text, capturedAt: new Date().toISOString(), ...(publishedAtApprox === null ? {} : { publishedAtApprox }) });
    }
    const update = { linkedinDiagnostic: { at: Date.now(), cards: cards.length, identified, added: added.length, onActivityPage: Boolean(activityProfile) } };
    // Skip unchanged lists, including when a found post is too old to be kept.
    const kept = PostView.keepNewest([...added, ...updatedPosts]);
    if (kept.length !== posts.length || kept.some((post, index) => post !== posts[index])) update.posts = kept;
    if (migratedKeys.length) {
      const { readKeys = {} } = await chrome.storage.local.get('readKeys');
      const next = { ...readKeys };
      for (const [oldKey, newKey] of migratedKeys) if (next[oldKey]) { next[newKey] = true; delete next[oldKey]; }
      update.readKeys = next;
    }
    await chrome.storage.local.set(update);
    if (pageReady) chrome.runtime.sendMessage({ type: 'SCAN_PAGE_READY' }).catch(() => {});
  } catch (error) {
    await chrome.storage.local.set({ linkedinDiagnostic: { at: Date.now(), error: String(error.message || error).slice(0, 200) } }).catch(() => {});
  } finally {
    running = false;
    if (queued) { queued = false; schedule(); }
  }
}
// Do not reset the timer on every mutation: LinkedIn changes continuously.
function schedule() {
  if (timer !== null) return;
  timer = setTimeout(() => { timer = null; capture(); }, 1200);
}
new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
let scrollScanRunning = false;
async function scanPage(screens) {
  if (scrollScanRunning || !(/^\/feed\/?$/i.test(location.pathname) || pageSource())) return;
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
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
    await capture();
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
    sendResponse(message.type === 'INSPECT_POST'
      ? InteractionDiagnostic.inspectPost(document, people, posts, postURL, location)
      : InteractionDiagnostic.inspect(document, people, postURL));
  }, error => sendResponse({ error: String(error.message || error) }));
  return true;
});
schedule();
