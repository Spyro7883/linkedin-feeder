// Periodic, sequential scans. Only tabs created by this extension are closed.
const api = globalThis.browser || globalThis.chrome;
const PERIODIC = 'linkedin-periodic';
const TIMEOUT = 'linkedin-scan-timeout';
// Each profile opens three pages, so check once a day to limit page visits.
const SCAN_INTERVAL_MS = 24 * 60 * 60 * 1000;
// The alarm only compares local times. Firefox drops alarms when it closes, so
// a single daily alarm might never fire in shorter browser sessions.
const DUE_CHECK_MINUTES = 30;
const FIRST_DUE_CHECK_MINUTES = 5;
const TIMEOUT_MINUTES = 0.5;
const HOME_SCAN_TIMEOUT_MINUTES = 2;
const SOURCE_SCAN_TIMEOUT_MINUTES = 1;
const HOME_SCREENS = 5;
// Keep profile, group and company checks short: only recent posts are needed.
const SOURCE_SCREENS = 2;
// Longer than any single step of a check, so a slower job was interrupted.
const STALLED_MS = 5 * 60 * 1000;
const PAUSE_BETWEEN_PAGES_MS = 5000;
let starting = false;

async function saveJob(job, extra = {}) {
  await api.storage.local.set({ ...extra, scanJob: { ...job, activeAt: Date.now() } });
}
function isStalled(job) { return Math.abs(Date.now() - (job.activeAt || 0)) > STALLED_MS; }

async function setStatus(message) {
  await api.storage.local.set({ scanStatus: { message, at: Date.now() } });
}
async function schedulePeriodic() {
  const { autoEnabled = true } = await api.storage.local.get('autoEnabled');
  if (!autoEnabled) { await api.alarms.clear(PERIODIC); return; }
  // Event pages can restart frequently. Keep an existing alarm rather than
  // postponing the next check every time the background page wakes up.
  if (!(await api.alarms.get(PERIODIC))) await api.alarms.create(PERIODIC, { delayInMinutes: FIRST_DUE_CHECK_MINUTES, periodInMinutes: DUE_CHECK_MINUTES });
}
async function scanIfDue() {
  const { autoEnabled = true, people = [], lastScanAt = 0, scanJob } = await api.storage.local.get(['autoEnabled', 'people', 'lastScanAt', 'scanJob']);
  if (scanJob?.running) { if (isStalled(scanJob)) await startScan(); return; }
  const elapsed = Date.now() - lastScanAt;
  // A time in the future means the clock changed; do not wait for it.
  if (!autoEnabled || !people.length || (elapsed >= 0 && elapsed < SCAN_INTERVAL_MS)) return;
  await startScan();
}
async function startScan() {
  if (starting) return { ok: false, message: 'A check is already in progress.' };
  starting = true;
  try {
    const state = await api.storage.local.get(['people', 'scanJob']);
    if (state.scanJob?.running) {
      if (!isStalled(state.scanJob)) return { ok: false, message: 'A check is already in progress.' };
      // The browser stopped the background page mid-check: continue the queue.
      if (state.scanJob.pending) await finishPending(state.scanJob.pending.tabId, false);
      else await openNext();
      return { ok: true };
    }
    if (!(state.people || []).length) {
      await setStatus('Add at least one source to check.');
      return { ok: false, message: 'Add at least one source.' };
    }
    // Finish one person's posts, reactions and comments before the next person.
    const isProfile = p => SourceUtils.parseSource(p.url)?.kind === 'in';
    const queue = state.people.flatMap(p => isProfile(p)
      ? SourceUtils.ACTIVITY_TABS.map(tab => ({ name: tab === 'all' ? p.name : `${p.name} (${tab})`, url: p.url, tab }))
      : [{ name: p.name, url: p.url }]);
    if (state.people.some(isProfile)) queue.push({ name: 'LinkedIn home feed', url: 'https://www.linkedin.com/feed/', kind: 'home' });
    await saveJob({ running: true, queue, pending: null, checked: 0, failed: 0 }, { lastScanAt: Date.now() });
    await openNext();
    return { ok: true };
  } finally { starting = false; }
}
async function openNext() {
  const { scanJob: job } = await api.storage.local.get('scanJob');
  if (!job?.running || job.pending) return;
  if (!job.queue.length) {
    await api.storage.local.set({ scanJob: { ...job, running: false } });
    await setStatus(`Check complete: ${job.checked} pages, ${job.failed} unconfirmed.`);
    return;
  }
  const person = job.queue[0];
  const currentPeople = (await api.storage.local.get('people')).people || [];
  if (person.kind !== 'home' && !currentPeople.some(p => p.url === person.url)) {
    await saveJob({ ...job, queue: job.queue.slice(1) });
    await openNext(); return;
  }
  try {
    const url = person.kind === 'home' ? person.url : SourceUtils.scanURL(person.url, person.tab);
    if (!url) throw new Error('Unsupported source URL');
    const tab = await api.tabs.create({ url, active: false });
    let hidden = false;
    let hideFailed = false;
    const { hideCheckTabs = false } = await api.storage.local.get('hideCheckTabs');
    if (hideCheckTabs) {
      try {
        if (!api.tabs.hide || !(await api.permissions.contains({ permissions: ['tabHide'] }))) throw new Error('Tab hiding unavailable');
        const hiddenIds = await api.tabs.hide(tab.id);
        hidden = hiddenIds.includes(tab.id);
        hideFailed = !hidden;
      } catch { hideFailed = true; }
    }
    await saveJob({ ...job, queue: job.queue.slice(1), pending: { tabId: tab.id, name: person.name, url, hidden, kind: person.kind || 'source', startedAt: Date.now() } }, { scanTabSelected: null });
    const visibilityNote = hideFailed ? ' (tab could not be hidden)' : '';
    await setStatus(`Checking ${person.name} (${job.checked + 1}/${job.checked + job.queue.length})${visibilityNote}.`);
    await api.alarms.create(TIMEOUT, { delayInMinutes: TIMEOUT_MINUTES });
  } catch (error) {
    await saveJob({ ...job, queue: job.queue.slice(1), checked: job.checked + 1, failed: job.failed + 1 });
    await setStatus(`Could not open source: ${String(error.message || error).slice(0, 120)}`);
    await openNext();
  }
}
let finishing = false;
async function pageReady(tabId) {
  const { scanJob: job } = await api.storage.local.get('scanJob');
  if (!job?.running || job.pending?.tabId !== tabId) return;
  if (job.pending.scrollStarted) return;
  const home = job.pending.kind === 'home';
  await saveJob({ ...job, pending: { ...job.pending, scrollStarted: true } });
  // The first posts are visible. Scroll in the background to load more before
  // closing the tab; the home feed needs more screens and time than a source.
  await api.alarms.create(TIMEOUT, { delayInMinutes: home ? HOME_SCAN_TIMEOUT_MINUTES : SOURCE_SCAN_TIMEOUT_MINUTES });
  if (home) await setStatus('Checking the LinkedIn home feed for followed interactions.');
  try { await api.tabs.sendMessage(tabId, { type: 'SCAN_SCROLL_START', screens: home ? HOME_SCREENS : SOURCE_SCREENS }); }
  // A source page has already shown recognizable posts, even if scrolling fails.
  catch { await finishPending(tabId, !home); }
}
async function finishPending(tabId, success) {
  if (finishing) return;
  finishing = true;
  let more = false;
  try {
    const { scanJob: job } = await api.storage.local.get('scanJob');
    if (!job?.running || !job.pending || job.pending.tabId !== tabId) return;
    await api.alarms.clear(TIMEOUT);
    // Keep the tab if the user has selected or unhidden it at any time. Without
    // that, a changed address is only a LinkedIn redirect, such as a sign-in page.
    const { scanTabSelected } = await api.storage.local.get('scanTabSelected');
    try {
      const tab = await api.tabs.get(tabId);
      const userUnhidTab = job.pending.hidden && tab.hidden === false;
      if (!tab.active && !userUnhidTab && scanTabSelected !== tabId) await api.tabs.remove(tabId);
      else if (tab.hidden && api.tabs.show) await api.tabs.show(tabId);
    } catch { /* The tab was already closed. */ }
    await saveJob({ ...job, pending: null, checked: job.checked + 1, failed: job.failed + (success ? 0 : 1) });
    more = job.queue.length > 0;
  } finally { finishing = false; }
  if (more) await new Promise(resolve => setTimeout(resolve, PAUSE_BETWEEN_PAGES_MS));
  await openNext();
}
api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'SCAN_NOW') {
    startScan().then(sendResponse, error => sendResponse({ ok: false, message: String(error.message || error) }));
    return true;
  }
  if (message?.type === 'SET_AUTO') {
    api.storage.local.set({ autoEnabled: Boolean(message.enabled) }).then(schedulePeriodic).then(() => sendResponse({ ok: true }), error => sendResponse({ ok: false, message: String(error) }));
    return true;
  }
  if (message?.type === 'SCAN_PAGE_READY' && sender.tab?.id != null) {
    pageReady(sender.tab.id).catch(error => setStatus(`Error: ${String(error.message || error)}`));
  }
  if (message?.type === 'SCAN_SCROLL_COMPLETE' && sender.tab?.id != null) {
    finishPending(sender.tab.id, true).catch(error => setStatus(`Error: ${String(error.message || error)}`));
  }
});
api.tabs.onActivated.addListener(({ tabId }) => {
  api.storage.local.get('scanJob').then(({ scanJob }) => {
    if (scanJob?.pending?.tabId === tabId) return api.storage.local.set({ scanTabSelected: tabId });
  }).catch(() => {});
});
api.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === PERIODIC) scanIfDue().catch(error => setStatus(`Error: ${String(error.message || error)}`));
  if (alarm.name === TIMEOUT) api.storage.local.get('scanJob').then(({ scanJob }) => {
    if (scanJob?.pending) return finishPending(scanJob.pending.tabId, false);
  }).catch(error => setStatus(`Error: ${String(error.message || error)}`));
});
// After an update or a browser restart, a check that was running cannot go on.
// Forget it, but leave any tab it opened alone rather than close the wrong tab.
async function resetScanJob() {
  await api.storage.local.set({ scanJob: { running: false, queue: [], pending: null, checked: 0, failed: 0 } });
  await schedulePeriodic();
}
api.runtime.onInstalled.addListener(resetScanJob);
api.runtime.onStartup.addListener(resetScanJob);
schedulePeriodic().catch(error => setStatus(`Scheduling error: ${String(error.message || error)}`));
