// Background checks. About once a day, open each followed source's pages one
// at a time in an inactive tab, let the content script (linkedin.js) save the
// posts it finds, then close the tab. Only tabs created by this extension are
// closed.
const api = globalThis.browser || globalThis.chrome;

// ---- Timing ----

const PERIODIC = 'linkedin-periodic'; // Alarm: is a check due?
const TIMEOUT = 'linkedin-scan-timeout'; // Alarm: the open page took too long.
// Each profile opens three pages, so check once a day to limit page visits.
const SCAN_INTERVAL_MS = 24 * 60 * 60 * 1000;
// The alarm only compares local times. Firefox drops alarms when it closes, so
// a single daily alarm might never fire in shorter browser sessions.
const DUE_CHECK_MINUTES = 30;
const FIRST_DUE_CHECK_MINUTES = 5;
// A page that shows no recognizable posts in this time is given up.
const TIMEOUT_MINUTES = 0.5;
// Once posts appear, the time allowed for scrolling to load more.
const HOME_SCAN_TIMEOUT_MINUTES = 2;
const SOURCE_SCAN_TIMEOUT_MINUTES = 1;
const HOME_SCREENS = 5;
// Keep profile, group and company checks short: only recent posts are needed.
const SOURCE_SCREENS = 2;
// Longer than any single step of a check, so a slower job was interrupted.
const STALLED_MS = 5 * 60 * 1000;
const PAUSE_BETWEEN_PAGES_MS = 5000;
// In Chrome, hidden check tabs go into a collapsed group with this title.
const CHECK_GROUP_TITLE = 'LinkedIn check';

// ---- The running check ----

// The browser can stop this background page at any time, so the running check
// ("scan job") lives in storage:
//   running   whether a check is in progress
//   queue     the pages still to open
//   pending   the page open now: its tab, name, address and progress, and
//             whether its tab was hidden (Firefox) or grouped (Chrome)
//   checked   pages done so far; failed: those unconfirmed (no recognizable
//             posts in time, or the page could not be opened)
//   activeAt  the last time the check made progress
let starting = false; // startScan() is running.
let finishing = false; // finishPending() is running.

// The lock for the saved lists that several parts of the extension change
// (store-lock.js). An import also writes the time of the last check.
const storeLock = StoreLock.createServer();

async function saveJob(job, extra = {}) {
  await api.storage.local.set({ ...extra, scanJob: { ...job, activeAt: Date.now() } });
}

function isStalled(job) {
  return Math.abs(Date.now() - (job.activeAt || 0)) > STALLED_MS;
}

// The message shown in the extension menu.
async function setStatus(message) {
  await api.storage.local.set({ scanStatus: { message, at: Date.now() } });
}

function errorText(error) {
  return String(error?.message || error);
}

function reportError(error) {
  return setStatus(`Error: ${errorText(error)}`);
}

// ---- Starting a check ----

async function schedulePeriodic() {
  const { autoEnabled = true } = await api.storage.local.get('autoEnabled');
  if (!autoEnabled) {
    await api.alarms.clear(PERIODIC);
    return;
  }
  // Event pages can restart frequently. Keep an existing alarm rather than
  // postponing the next check every time the background page wakes up.
  if (!(await api.alarms.get(PERIODIC))) {
    await api.alarms.create(PERIODIC, { delayInMinutes: FIRST_DUE_CHECK_MINUTES, periodInMinutes: DUE_CHECK_MINUTES });
  }
}

async function scanIfDue() {
  const { autoEnabled = true, people = [], lastScanAt = 0, scanJob } =
    await api.storage.local.get(['autoEnabled', 'people', 'lastScanAt', 'scanJob']);
  if (scanJob?.running) {
    if (isStalled(scanJob)) await startScan();
    return;
  }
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
    const people = state.people || [];
    if (!people.length) {
      await setStatus('Add at least one source to check.');
      return { ok: false, message: 'Add at least one source.' };
    }
    await storeLock.run(() => saveJob({ running: true, queue: pagesToCheck(people), pending: null, checked: 0, failed: 0 }, { lastScanAt: Date.now() }));
    await openNext();
    return { ok: true };
  } finally {
    starting = false;
  }
}

// The pages one check opens, in order. A profile has three (its posts,
// reactions and comments), all checked before the next source; a group or a
// company has one. The home feed comes last, for followed people's interactions.
function pagesToCheck(people) {
  const isProfile = source => SourceUtils.parseSource(source.url)?.kind === 'in';
  const pages = people.flatMap(source => isProfile(source)
    ? SourceUtils.ACTIVITY_TABS.map(tab => ({ name: tab === 'all' ? source.name : `${source.name} (${tab})`, url: source.url, tab }))
    : [{ name: source.name, url: source.url }]);
  if (people.some(isProfile)) pages.push({ name: 'LinkedIn home feed', url: 'https://www.linkedin.com/feed/', kind: 'home' });
  return pages;
}

// ---- One page of the check ----

// Open the next page in an inactive tab, or finish the check.
async function openNext() {
  const { scanJob: job } = await api.storage.local.get('scanJob');
  if (!job?.running || job.pending) return;
  if (!job.queue.length) {
    await api.storage.local.set({ scanJob: { ...job, running: false } });
    await setStatus(`Check complete: ${job.checked} pages, ${job.failed} unconfirmed.`);
    return;
  }
  const page = job.queue[0];
  const rest = job.queue.slice(1);
  // Skip a source that was removed while the check was running.
  const people = (await api.storage.local.get('people')).people || [];
  if (page.kind !== 'home' && !people.some(source => source.url === page.url)) {
    await saveJob({ ...job, queue: rest });
    await openNext();
    return;
  }
  try {
    const url = page.kind === 'home' ? page.url : SourceUtils.scanURL(page.url, page.tab);
    if (!url) throw new Error('Unsupported source URL');
    const tab = await api.tabs.create({ url, active: false });
    await markCheckTab(tab.id);
    const { hidden, grouped, hideFailed } = await hideIfWanted(tab.id);
    const pending = { tabId: tab.id, name: page.name, url, hidden, grouped, kind: page.kind || 'source', startedAt: Date.now() };
    await saveJob({ ...job, queue: rest, pending }, { scanTabSelected: null });
    const note = hideFailed ? ' (tab could not be hidden)' : '';
    await setStatus(`Checking ${page.name} (${job.checked + 1}/${job.checked + job.queue.length})${note}.`);
    await api.alarms.create(TIMEOUT, { delayInMinutes: TIMEOUT_MINUTES });
  } catch (error) {
    await saveJob({ ...job, queue: rest, checked: job.checked + 1, failed: job.failed + 1 });
    await setStatus(`Could not open source: ${errorText(error).slice(0, 120)}`);
    await openNext();
  }
}

// Hide a check tab when the user turned that on. Firefox can hide tabs; Chrome
// cannot, so there the tab goes into a collapsed group instead, which shows
// only its title in the tab bar.
async function hideIfWanted(tabId) {
  const { hideCheckTabs = false } = await api.storage.local.get('hideCheckTabs');
  if (!hideCheckTabs) return { hidden: false, grouped: false, hideFailed: false };
  try {
    if (api.tabs.hide) {
      const hidden = await hideTab(tabId);
      return { hidden, grouped: false, hideFailed: !hidden };
    }
    await collapseInGroup(tabId);
    return { hidden: false, grouped: true, hideFailed: false };
  } catch {
    return { hidden: false, grouped: false, hideFailed: true };
  }
}

async function hideTab(tabId) {
  if (!(await api.permissions.contains({ permissions: ['tabHide'] }))) throw new Error('Tab hiding not allowed');
  return (await api.tabs.hide(tabId)).includes(tabId);
}

async function collapseInGroup(tabId) {
  if (!api.tabs.group || !api.tabGroups) throw new Error('Tab groups unavailable');
  const groupId = await api.tabs.group({ tabIds: tabId });
  await api.tabGroups.update(groupId, { title: CHECK_GROUP_TITLE, color: 'grey', collapsed: true });
}

// The content script saw the first posts on the page in the check tab.
async function pageReady(tabId) {
  const { scanJob: job } = await api.storage.local.get('scanJob');
  if (!job?.running || job.pending?.tabId !== tabId || job.pending.scrollStarted) return;
  const home = job.pending.kind === 'home';
  await saveJob({ ...job, pending: { ...job.pending, scrollStarted: true } });
  // The first posts are visible. Scroll in the background to load more before
  // closing the tab; the home feed needs more screens and time than a source.
  await api.alarms.create(TIMEOUT, { delayInMinutes: home ? HOME_SCAN_TIMEOUT_MINUTES : SOURCE_SCAN_TIMEOUT_MINUTES });
  if (home) await setStatus('Checking the LinkedIn home feed for followed interactions.');
  try {
    await api.tabs.sendMessage(tabId, { type: 'SCAN_SCROLL_START', screens: home ? HOME_SCREENS : SOURCE_SCREENS });
  } catch {
    // A source page has already shown recognizable posts, even if scrolling fails.
    await finishPending(tabId, !home);
  }
}

// The page in the check tab is done, or was given up: close its tab, count it,
// then open the next page after a short pause.
async function finishPending(tabId, success) {
  if (finishing) return;
  finishing = true;
  let more = false;
  try {
    const { scanJob: job } = await api.storage.local.get('scanJob');
    if (!job?.running || !job.pending || job.pending.tabId !== tabId) return;
    await api.alarms.clear(TIMEOUT);
    await closeCheckTab(job.pending);
    await saveJob({ ...job, pending: null, checked: job.checked + 1, failed: job.failed + (success ? 0 : 1) });
    more = job.queue.length > 0;
  } finally {
    finishing = false;
  }
  if (more) await new Promise(resolve => setTimeout(resolve, PAUSE_BETWEEN_PAGES_MS));
  await openNext();
}

// Keep the tab if the user has selected or unhidden it at any time. Without
// that, a changed address is only a LinkedIn redirect, such as a sign-in page.
// A kept tab becomes an ordinary tab again: shown, and out of the group.
async function closeCheckTab({ tabId, hidden: wasHidden, grouped }) {
  if (!(await openedThisSession(tabId))) return;
  const { scanTabSelected } = await api.storage.local.get('scanTabSelected');
  try {
    const tab = await api.tabs.get(tabId);
    const userUnhidTab = wasHidden && tab.hidden === false;
    if (!tab.active && !userUnhidTab && scanTabSelected !== tabId) {
      await api.tabs.remove(tabId);
      return;
    }
    if (tab.hidden && api.tabs.show) await api.tabs.show(tabId);
    if (grouped && api.tabs.ungroup) await api.tabs.ungroup(tabId);
  } catch {
    // The tab was already closed.
  }
}

// ---- Events ----

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // From any part of the extension about to change a saved list. Returning
  // true lets sendResponse answer later, once the lock is free.
  const lockAnswer = storeLock.handle(message);
  if (lockAnswer) {
    lockAnswer.then(sendResponse);
    return true;
  }
  // From the popup.
  if (message?.type === 'SCAN_NOW') {
    startScan().then(sendResponse, error => sendResponse({ ok: false, message: errorText(error) }));
    return true;
  }
  if (message?.type === 'SET_AUTO') {
    api.storage.local.set({ autoEnabled: Boolean(message.enabled) })
      .then(schedulePeriodic)
      .then(() => sendResponse({ ok: true }), error => sendResponse({ ok: false, message: errorText(error) }));
    return true;
  }
  // From the content script in a check tab.
  const tabId = sender?.tab?.id;
  if (tabId == null) return;
  if (message?.type === 'SCAN_PAGE_READY') pageReady(tabId).catch(reportError);
  if (message?.type === 'SCAN_SCROLL_COMPLETE') finishPending(tabId, true).catch(reportError);
});

// The user looked at a check tab: it will be kept open.
api.tabs.onActivated.addListener(({ tabId }) => {
  api.storage.local.get('scanJob').then(({ scanJob }) => {
    if (scanJob?.pending?.tabId === tabId) return api.storage.local.set({ scanTabSelected: tabId });
  }).catch(() => {});
});

api.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === PERIODIC) scanIfDue().catch(reportError);
  if (alarm.name === TIMEOUT) {
    api.storage.local.get('scanJob').then(({ scanJob }) => {
      if (scanJob?.pending) return finishPending(scanJob.pending.tabId, false);
    }).catch(reportError);
  }
});

// Tab IDs are reused after the browser restarts, and Chrome keeps alarms, so
// an alarm of the last session can name a tab that is now the user's. Session
// storage is emptied on a restart or an update: it holds the check tab opened
// in this session. Without session storage, every check tab counts as current.
async function markCheckTab(tabId) {
  if (api.storage.session) await api.storage.session.set({ checkTabId: tabId });
}

async function openedThisSession(tabId) {
  if (!api.storage.session) return true;
  const { checkTabId } = await api.storage.session.get('checkTabId');
  return checkTabId === tabId;
}

// After an update or a browser restart, go on with the pages left at the next
// due check, as after an interruption. The page open before counts as
// unconfirmed; its tab is left alone, as it may now be another tab.
async function resumeAfterRestart() {
  const { scanJob: job } = await api.storage.local.get('scanJob');
  // A check tab opened since, by an alarm handled first, is current.
  if (job?.running && !(job.pending && await openedThisSession(job.pending.tabId))) {
    const dropped = job.pending ? 1 : 0;
    await api.storage.local.set({
      scanJob: { ...job, pending: null, checked: job.checked + dropped, failed: job.failed + dropped, activeAt: 0 }
    });
  }
  await schedulePeriodic();
}
api.runtime.onInstalled.addListener(resumeAfterRestart);
api.runtime.onStartup.addListener(resumeAfterRestart);
schedulePeriodic().catch(error => setStatus(`Scheduling error: ${errorText(error)}`));
