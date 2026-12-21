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
    const known = new Set(posts.map(p => `${p.authorUrl}\n${p.url}`));
    const added = [];
    const cards = document.querySelectorAll('article, .feed-shared-update-v2, [data-urn*="urn:li:activity"], [data-urn*="urn:li:ugcPost"], [data-id*="urn:li:activity"], [data-test-id="main-feed-activity-card"], main [role="listitem"]');
    const parsedPage = SourceUtils.parseSource(location.href);
    const isSourcePage = parsedPage && (parsedPage.kind === 'groups' ||
      (parsedPage.kind === 'company' && /\/posts(?:\/|$)/i.test(location.pathname)) ||
      (parsedPage.kind === 'in' && /\/recent-activity\//i.test(location.pathname)));
    let activityProfile = isSourcePage ? people.find(p => p.url === parsedPage.url) : null;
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
      const url = postURL(card); if (!url) continue;
      const body = card.querySelector('.feed-shared-update-v2__description, .update-components-text, .feed-shared-text, [class*="update-components-text"], [data-test-id="main-feed-activity-card__commentary"], [data-testid="expandable-text-box"]');
      const text = (body?.innerText || body?.textContent || '').trim().slice(0, 4000);
      if (activityProfile && text) pageReady = true;
      const actor = card.querySelector('.update-components-actor, .feed-shared-actor, [class*="update-components-actor"]');
      const authorLink = (actor || card).querySelector('a[href*="/in/"]');
      const explicitAuthor = authorLink ? people.find(p => p.url === profileURL(authorLink.href)) : null;
      // When no author link is present, identify only the profile activity page,
      // not the author of the underlying post (which may be a repost).
      const source = activityProfile || explicitAuthor;
      if (!source) continue;
      const key = `${source.url}\n${url}`;
      if (known.has(key)) continue;
      identified++;
      if (!text) continue;
      known.add(key);
      added.push({ url, author: source.name, authorUrl: source.url, sourceActivity: Boolean(activityProfile && activityProfile.url !== explicitAuthor?.url), text, capturedAt: new Date().toISOString() });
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
