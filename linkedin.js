// Inspect only LinkedIn pages opened by the user; make no background requests.
function profileURL(value) {
  try {
    const u = new URL(value, location.href);
    const m = u.pathname.match(/^\/in\/([^/]+)/i);
    return ['www.linkedin.com', 'linkedin.com'].includes(u.hostname) && m
      ? `https://www.linkedin.com/in/${m[1].toLowerCase()}/` : '';
  } catch { return ''; }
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
    const known = new Set(posts.map(p => p.url));
    const added = [];
    const cards = document.querySelectorAll('article, .feed-shared-update-v2, [data-urn*="urn:li:activity"], [data-urn*="urn:li:ugcPost"], [data-id*="urn:li:activity"], [data-test-id="main-feed-activity-card"], main [role="listitem"]');
    const activityProfile = /\/recent-activity\//i.test(location.pathname)
      ? people.find(p => p.url === profileURL(location.href)) : null;
    let identified = 0;
    let pageReady = false;
    for (const card of cards) {
      const url = postURL(card); if (!url) continue;
      const body = card.querySelector('.feed-shared-update-v2__description, .update-components-text, .feed-shared-text, [class*="update-components-text"], [data-test-id="main-feed-activity-card__commentary"], [data-testid="expandable-text-box"]');
      const text = (body?.innerText || body?.textContent || '').trim().slice(0, 4000);
      if (activityProfile && text) pageReady = true;
      if (known.has(url)) continue;
      const actor = card.querySelector('.update-components-actor, .feed-shared-actor, [class*="update-components-actor"]');
      const authorLink = (actor || card).querySelector('a[href*="/in/"]');
      const explicitAuthor = authorLink ? people.find(p => p.url === profileURL(authorLink.href)) : null;
      // When no author link is present, identify only the profile activity page,
      // not the author of the underlying post (which may be a repost).
      const source = explicitAuthor || activityProfile;
      if (!source) continue;
      identified++;
      if (!text) continue;
      known.add(url);
      added.push({ url, author: source.name, authorUrl: source.url, sourceActivity: !explicitAuthor, text, capturedAt: new Date().toISOString() });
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
schedule();
