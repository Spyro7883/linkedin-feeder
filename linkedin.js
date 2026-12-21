// Inspect only LinkedIn pages opened by the user; make no background requests.
function profileURL(value) {
  try { return SourceUtils.parseSource(new URL(value, location.href).href)?.url || ''; }
  catch { return ''; }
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
      if (['www.linkedin.com', 'linkedin.com'].includes(u.hostname) && (/\/feed\/update\//.test(u.pathname) || /\/posts\//.test(u.pathname))) {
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
  return '';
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
    const cards = document.querySelectorAll('article, .feed-shared-update-v2, [data-urn*="urn:li:activity"], [data-urn*="urn:li:ugcPost"], [data-id*="urn:li:activity"], [data-test-id="main-feed-activity-card"], main [role="listitem"]');
    const parsedPage = SourceUtils.parseSource(location.href);
    const isSourcePage = parsedPage && (parsedPage.kind === 'groups' ||
      (parsedPage.kind === 'company' && /\/posts(?:\/|$)/i.test(location.pathname)) ||
      (parsedPage.kind === 'in' && /\/recent-activity\//i.test(location.pathname)));
    let activityProfile = isSourcePage ? people.find(p => p.url === parsedPage.url) : null;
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
      const text = (body?.innerText || body?.textContent || '').trim().slice(0, 4000);
      // Start the background home-feed scan even if the first batch of cards
      // has no usable post IDs. Later cards may contain recognizable posts.
      if (isHomeFeed && text) pageReady = true;
      const url = postURL(card); if (!url) continue;
      if (activityProfile && text) pageReady = true;
      const interaction = Interactions.detect(card, people);
      const actor = card.querySelector('.update-components-actor, .feed-shared-actor, [class*="update-components-actor"]');
      const authorLink = (actor || card).querySelector('a[href*="/in/"]');
      const explicitAuthor = authorLink ? people.find(p => p.url === profileURL(authorLink.href)) : null;
      // When no author link is present, identify only the profile activity page,
      // not the author of the underlying post (which may be a repost).
      const source = interaction?.person || activityProfile || explicitAuthor;
      if (!source) continue;
      const key = itemKey({ authorUrl: source.url, url, interaction: interaction?.type });
      if (known.has(key)) continue;
      identified++;
      if (!text) continue;
      known.add(key);
      added.push({ url, author: source.name, authorUrl: source.url, interaction: interaction?.type || null, sourceActivity: Boolean(activityProfile && activityProfile.url !== explicitAuthor?.url), text, capturedAt: new Date().toISOString() });
    }
    const update = { linkedinDiagnostic: { at: Date.now(), cards: cards.length, identified, added: added.length, onActivityPage: Boolean(activityProfile) } };
    if (added.length) update.posts = [...added, ...posts].slice(0, 500);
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
let homeScanRunning = false;
async function scanHome() {
  if (homeScanRunning || !/^\/feed\/?$/i.test(location.pathname)) return;
  homeScanRunning = true;
  try {
    // Called only for a temporary tab created by this extension. Leave the
    // user's tab alone if they make the temporary tab active.
    for (let i = 0; i < 6; i++) {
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
    await chrome.runtime.sendMessage({ type: 'SCAN_HOME_COMPLETE' });
  } finally { homeScanRunning = false; }
}
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'SCAN_HOME_START') {
    scanHome().catch(() => {});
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
