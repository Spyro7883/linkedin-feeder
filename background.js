// Background checks. A session opens a few of the followed sources' pages, one
// at a time in an inactive tab, lets the content script (linkedin.js) save the
// posts it finds, then closes the tab. Only tabs created by this extension are
// closed.
//
// Sessions are deliberately small and far apart: scheduler.js decides which
// sources are due, caps a session at six pages and a day at twelve, and stops
// everything for three days if LinkedIn asks for a sign-in or a security
// check. Checking every source every day is what this replaces.
const api = globalThis.browser || globalThis.chrome;

// ---- Timing ----

const PERIODIC = 'linkedin-periodic'; // Alarm: is a session due?
const TIMEOUT = 'linkedin-scan-timeout'; // Alarm: the open page took too long.
const PAUSE = 'linkedin-scan-pause'; // Alarm: the pause between two pages.
// The alarm only compares local times. Firefox drops alarms when it closes, so
// a single daily alarm might never fire in shorter browser sessions.
const DUE_CHECK_MINUTES = 30;
const FIRST_DUE_CHECK_MINUTES = 5;
// A page that shows no recognizable posts in this time is given up.
const TIMEOUT_MINUTES = 0.5;
// Once posts appear, the time allowed for scrolling to load more.
const HOME_SCAN_TIMEOUT_MINUTES = 2;
const SOURCE_SCAN_TIMEOUT_MINUTES = 1;
// Longer than any single step of a check, so a slower job was interrupted.
// It must outlast the pause between two pages.
const STALLED_MS = 5 * 60 * 1000;
// In Chrome, hidden check tabs go into a collapsed group with this title.
const CHECK_GROUP_TITLE = 'LinkedIn check';

// ---- The running check ----

// The browser can stop this background page at any time, so the running check
// ("scan job") lives in storage:
//   running   whether a check is in progress
//   queue     the pages still to open in this session
//   pending   the page open now: its tab, name, address and progress, and
//             whether its tab was hidden (Firefox) or grouped (Chrome)
//   checked   pages done so far; failed: those unconfirmed (no recognizable
//             posts in time, or the page could not be opened)
//   feed      whether this session is the home feed on its own
//   activeAt  the last time the check made progress
// The schedule itself lives beside it, in "scheduler": the next session, the
// pages counted today, when the feed is next due, and any cooldown.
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

async function getScheduler() {
  return (await api.storage.local.get('scheduler')).scheduler || {};
}

async function saveScheduler(changes) {
  await api.storage.local.set({ scheduler: { ...(await getScheduler()), ...changes } });
}

// ---- Starting a check ----

// Automatic checks are off until the user turns them on: a missing key means
// off, so a new install and an update both start without a schedule. Someone
// who has turned them on keeps them on, as their key is already true.
async function schedulePeriodic() {
  const { autoEnabled = false } = await api.storage.local.get('autoEnabled');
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

// Why an automatic session cannot start now, or '' when one can. A session the
// user asks for skips most of these: only the cooldown and the daily limit are
// checked, in startScan.
async function sessionBlocked(scheduler, now) {
  if ((scheduler.cooldownUntil || 0) > now) return cooldownMessage(scheduler);
  if ((scheduler.resumeAt || 0) > now) return 'Waiting a few minutes after the browser started.';
  if (!Scheduler.inWindow(now)) return `Checks run between ${Scheduler.WINDOW_START_HOUR}:00 and ${Scheduler.WINDOW_END_HOUR}:00.`;
  if (Scheduler.dailyRemaining(scheduler, now) <= 0) return `The daily limit of ${Scheduler.DAILY_PAGE_LIMIT} pages is reached.`;
  if ((scheduler.nextSessionAt || 0) > now) return 'The next session is not due yet.';
  if (await userOnLinkedIn()) return 'A LinkedIn tab is open, so the check waits.';
  if (await usedLinkedInRecently(now)) return 'LinkedIn was used a moment ago, so the check waits.';
  return '';
}

function cooldownMessage(scheduler) {
  const until = new Date(scheduler.cooldownUntil).toLocaleString();
  return `Checks are stopped until ${until}: ${scheduler.cooldownReason || 'LinkedIn asked the account to be verified.'}`;
}

// A session never runs beside the user's own browsing: it would open tabs
// while they read, and one job at a time is enough.
async function userOnLinkedIn() {
  try {
    const tabs = await api.tabs.query({ url: 'https://www.linkedin.com/*' });
    const { checkTabId } = api.storage.session ? await api.storage.session.get('checkTabId') : {};
    return tabs.some(tab => tab.id !== checkTabId);
  } catch {
    return false; // Without the answer, treat it as no tab rather than never checking.
  }
}

async function usedLinkedInRecently(now) {
  const { lastManualActivity = 0 } = await api.storage.local.get('lastManualActivity');
  return now - lastManualActivity < Scheduler.MANUAL_ACTIVITY_MS;
}

async function scanIfDue() {
  const { autoEnabled = false, people = [], scanJob } =
    await api.storage.local.get(['autoEnabled', 'people', 'scanJob']);
  if (scanJob?.running) {
    // The browser stopped the background page mid-check: carry on.
    if (isStalled(scanJob)) await startScan();
    return;
  }
  if (!autoEnabled || !people.length) return;
  const now = Date.now();
  // A list with no schedule yet is spread over one cycle first, so an update
  // or a restored backup does not check every source at once.
  const spread = Scheduler.spreadSchedule(people, now);
  if (spread) {
    await storeLock.run(() => api.storage.local.set({ people: spread }));
    const { feedDueAt } = await getScheduler();
    if (!feedDueAt) await saveScheduler({ feedDueAt: Scheduler.nextFeedDueAt(now) });
    return;
  }
  const scheduler = await getScheduler();
  const blocked = await sessionBlocked(scheduler, now);
  if (blocked) {
    // The reason is worth showing only while it lasts a while.
    if ((scheduler.cooldownUntil || 0) > now) await setStatus(blocked);
    return;
  }
  await startScan();
}

// Start a session. A manual one, from the menu, is the same size as any other:
// the daily and session limits are what keep the volume down, so one button
// press cannot open the whole list at once.
async function startScan(manual = false) {
  if (starting) return { ok: false, message: 'A check is already in progress.' };
  starting = true;
  try {
    const state = await api.storage.local.get(['people', 'scanJob']);
    if (state.scanJob?.running) {
      if (!isStalled(state.scanJob)) return { ok: false, message: 'A check is already in progress.' };
      if (state.scanJob.pending) await finishPending(state.scanJob.pending.tabId, false);
      else await openNext();
      return { ok: true };
    }
    const people = state.people || [];
    if (!people.length) {
      await setStatus('Add at least one source to check.');
      return { ok: false, message: 'Add at least one source.' };
    }
    const now = Date.now();
    const scheduler = await getScheduler();
    // LinkedIn asking for a check is not something to press past.
    if ((scheduler.cooldownUntil || 0) > now) {
      const message = cooldownMessage(scheduler);
      await setStatus(message);
      return { ok: false, message };
    }
    if (Scheduler.dailyRemaining(scheduler, now) <= 0) {
      const message = `The daily limit of ${Scheduler.DAILY_PAGE_LIMIT} pages is reached. The next check runs tomorrow.`;
      await setStatus(message);
      return { ok: false, message };
    }
    // A manual check on an unscheduled list still spreads it, so pressing the
    // button after an update checks a few sources rather than all of them.
    const scheduled = Scheduler.spreadSchedule(people, now) || people;
    if (scheduled !== people) await storeLock.run(() => api.storage.local.set({ people: scheduled }));
    // A check the user asks for takes the sources waiting longest even when
    // none is strictly due yet; the session and daily limits still apply, so
    // the button cannot open more than any other session.
    const queue = Scheduler.buildSession(scheduled, scheduler, now, { anyDue: manual });
    if (!queue.length) {
      const message = 'Every source was checked within the last day. The next check is already scheduled.';
      if (manual) await setStatus(message);
      return { ok: false, message };
    }
    await storeLock.run(() => saveJob(
      { running: true, queue, pending: null, checked: 0, failed: 0, feed: Boolean(queue[0].feed) },
      { lastScanAt: now }
    ));
    await openNext();
    return { ok: true };
  } finally {
    starting = false;
  }
}

// ---- One page of the check ----

// Open the next page in an inactive tab, or finish the session.
async function openNext() {
  const { scanJob: job } = await api.storage.local.get('scanJob');
  if (!job?.running || job.pending) return;
  if (!job.queue.length) {
    await endSession(job);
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
  // A session that has run into the daily limit stops where it is; what is
  // left stays due and is picked up on another day.
  const scheduler = await getScheduler();
  if (Scheduler.dailyRemaining(scheduler, Date.now()) <= 0) {
    await endSession({ ...job, queue: [] }, `The daily limit of ${Scheduler.DAILY_PAGE_LIMIT} pages is reached.`);
    return;
  }
  try {
    const url = page.kind === 'home' ? page.url : SourceUtils.scanURL(page.url, page.tab);
    if (!url) throw new Error('Unsupported source URL');
    const tab = await api.tabs.create({ url, active: false });
    await markCheckTab(tab.id);
    const { hidden, grouped, hideFailed } = await hideIfWanted(tab.id);
    const pending = {
      tabId: tab.id, name: page.name, url, hidden, grouped,
      kind: page.kind || 'source', checked: page.checked || null, startedAt: Date.now()
    };
    // Count the page as soon as it is opened: it has been asked of LinkedIn
    // whether or not it ends up showing posts.
    await saveJob({ ...job, queue: rest, pending }, { scanTabSelected: null });
    await saveScheduler(Scheduler.countPage(scheduler, Date.now()));
    const note = hideFailed ? ' (tab could not be hidden)' : '';
    await setStatus(`Checking ${page.name} (${job.checked + 1}/${job.checked + job.queue.length})${note}.`);
    await api.alarms.create(TIMEOUT, { delayInMinutes: TIMEOUT_MINUTES });
  } catch (error) {
    await saveJob({ ...job, queue: rest, checked: job.checked + 1, failed: job.failed + 1 });
    await setStatus(`Could not open source: ${errorText(error).slice(0, 120)}`);
    await openNext();
  }
}

// The session is over: say so and set the time of the next one. The home feed
// runs on its own, so it gets its own next time.
async function endSession(job, note = '') {
  await api.storage.local.set({ scanJob: { ...job, running: false, pending: null } });
  const now = Date.now();
  const changes = { nextSessionAt: Scheduler.nextSessionAt(now) };
  if (job.feed) changes.feedDueAt = Scheduler.nextFeedDueAt(now);
  await saveScheduler(changes);
  const scheduler = await getScheduler();
  const used = Scheduler.pagesToday(scheduler, now);
  await setStatus(`${note} Check complete: ${job.checked} pages, ${job.failed} unconfirmed. ${used}/${Scheduler.DAILY_PAGE_LIMIT} pages today.`.trim());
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
    await api.tabs.sendMessage(tabId, { type: 'SCAN_SCROLL_START', screens: Scheduler.screensFor(job.pending.kind) });
  } catch {
    // A source page has already shown recognizable posts, even if scrolling fails.
    await finishPending(tabId, !home);
  }
}

// The page in the check tab is done, or was given up: close its tab, count it,
// then open the next page after a pause.
async function finishPending(tabId, success) {
  if (finishing) return;
  finishing = true;
  let more = false;
  try {
    const { scanJob: job } = await api.storage.local.get('scanJob');
    if (!job?.running || !job.pending || job.pending.tabId !== tabId) return;
    await api.alarms.clear(TIMEOUT);
    // LinkedIn may have answered with a sign-in or verification page instead.
    const reason = await blockedReason(job.pending);
    await closeCheckTab(job.pending);
    if (reason) {
      await stopForCooldown(job, reason);
      return;
    }
    // All of this source's pages are done; it is due again in about three
    // days. A source whose pages were never opened stays due instead, which
    // is what keeps a session lost to a closed browser from being lost.
    if (job.pending.checked) await markSourceChecked(job.pending.checked);
    await saveJob({ ...job, pending: null, checked: job.checked + 1, failed: job.failed + (success ? 0 : 1) });
    more = job.queue.length > 0;
  } finally {
    finishing = false;
  }
  // The pause is an alarm, not a timer: the browser may stop this background
  // page while it runs, and half a minute is long enough for that to happen.
  if (more) await api.alarms.create(PAUSE, { delayInMinutes: Scheduler.pagePauseMs() / 60000 });
  else await openNext();
}

// A source is marked as checked once its pages have been opened, whether or
// not they showed posts: a profile that posts nothing would otherwise be
// retried in every session and use up the day's pages.
async function markSourceChecked(url) {
  await storeLock.run(async () => {
    const people = (await api.storage.local.get('people')).people || [];
    await api.storage.local.set({ people: Scheduler.markChecked(people, url) });
  });
}

// What the open check tab turned out to be, if LinkedIn redirected it.
async function blockedReason(pending) {
  try {
    const tab = await api.tabs.get(pending.tabId);
    return Scheduler.blockedReason(tab.url || pending.url, tab.title || '');
  } catch {
    return ''; // The tab is gone; nothing can be read from it.
  }
}

// LinkedIn asked the account to sign in or be verified. Drop the rest of the
// session and check nothing for three days.
async function stopForCooldown(job, reason) {
  const now = Date.now();
  await api.storage.local.set({ scanJob: { ...job, running: false, queue: [], pending: null, activeAt: now } });
  await saveScheduler({ cooldownUntil: Scheduler.cooldownUntil(now), cooldownReason: reason, nextSessionAt: 0 });
  await api.alarms.clear(PAUSE);
  await api.alarms.clear(TIMEOUT);
  await setStatus(cooldownMessage(await getScheduler()));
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
    startScan(true).then(sendResponse, error => sendResponse({ ok: false, message: errorText(error) }));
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
  if (alarm.name === PAUSE) openNext().catch(reportError);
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
  // Nothing runs in the first minutes after the browser starts; a missed
  // session is not made up for, it simply happens later.
  await saveScheduler({ resumeAt: Date.now() + Scheduler.restartDelayMs() });
  await schedulePeriodic();
}
api.runtime.onInstalled.addListener(resumeAfterRestart);
api.runtime.onStartup.addListener(resumeAfterRestart);
schedulePeriodic().catch(error => setStatus(`Scheduling error: ${errorText(error)}`));
