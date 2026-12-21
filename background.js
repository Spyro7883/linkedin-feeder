// Periodic, sequential scans. Only tabs created by this extension are closed.
const api = globalThis.browser || globalThis.chrome;
const PERIODIC = 'linkedin-periodic';
const TIMEOUT = 'linkedin-scan-timeout';
const INTERVAL_MINUTES = 60;
const TIMEOUT_MINUTES = 0.5;
let starting = false;

async function setStatus(message) {
  await api.storage.local.set({ scanStatus: { message, at: Date.now() } });
}
async function schedulePeriodic() {
  const { autoEnabled = true } = await api.storage.local.get('autoEnabled');
  if (!autoEnabled) { await api.alarms.clear(PERIODIC); return; }
  // Event pages can restart frequently. Keep an existing alarm rather than
  // postponing the next check every time the background page wakes up.
  if (!(await api.alarms.get(PERIODIC))) await api.alarms.create(PERIODIC, { periodInMinutes: INTERVAL_MINUTES });
}
async function startScan() {
  if (starting) return { ok: false, message: 'A check is already in progress.' };
  starting = true;
  try {
    const state = await api.storage.local.get(['people', 'scanJob']);
    if (state.scanJob?.running) return { ok: false, message: 'A check is already in progress.' };
    if (!(state.people || []).length) {
      await setStatus('Add at least one source to check.');
      return { ok: false, message: 'Add at least one source.' };
    }
    await api.storage.local.set({ scanJob: { running: true, queue: state.people.map(p => ({ name: p.name, url: p.url })), pending: null, checked: 0, failed: 0 } });
    await openNext();
    return { ok: true };
  } finally { starting = false; }
}
async function openNext() {
  const { scanJob: job } = await api.storage.local.get('scanJob');
  if (!job?.running || job.pending) return;
  if (!job.queue.length) {
    await api.storage.local.set({ scanJob: { ...job, running: false } });
    await setStatus(`Check complete: ${job.checked} sources, ${job.failed} unconfirmed.`);
    return;
  }
  const person = job.queue[0];
  const currentPeople = (await api.storage.local.get('people')).people || [];
  if (!currentPeople.some(p => p.url === person.url)) {
    await api.storage.local.set({ scanJob: { ...job, queue: job.queue.slice(1) } });
    await openNext(); return;
  }
  try {
    const url = SourceUtils.scanURL(person.url);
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
    await api.storage.local.set({ scanJob: { ...job, queue: job.queue.slice(1), pending: { tabId: tab.id, name: person.name, url, hidden, startedAt: Date.now() } } });
    const visibilityNote = hideFailed ? ' (tab could not be hidden)' : '';
    await setStatus(`Checking ${person.name} (${job.checked + 1}/${job.checked + job.queue.length})${visibilityNote}.`);
    await api.alarms.create(TIMEOUT, { delayInMinutes: TIMEOUT_MINUTES });
  } catch (error) {
    await api.storage.local.set({ scanJob: { ...job, queue: job.queue.slice(1), checked: job.checked + 1, failed: job.failed + 1 } });
    await setStatus(`Could not open source: ${String(error.message || error).slice(0, 120)}`);
    await openNext();
  }
}
let finishing = false;
async function finishPending(tabId, success) {
  if (finishing) return;
  finishing = true;
  try {
    const { scanJob: job } = await api.storage.local.get('scanJob');
    if (!job?.running || !job.pending || job.pending.tabId !== tabId) return;
    await api.alarms.clear(TIMEOUT);
    // Do not close a tab if the user selected it or navigated elsewhere.
    try {
      const tab = await api.tabs.get(tabId);
      const current = tab.url || tab.pendingUrl || '';
      const userUnhidTab = job.pending.hidden && tab.hidden === false;
      if (!tab.active && !userUnhidTab && current.startsWith(job.pending.url)) await api.tabs.remove(tabId);
      else if (tab.hidden && api.tabs.show) await api.tabs.show(tabId);
    } catch { /* The tab was already closed. */ }
    await api.storage.local.set({ scanJob: { ...job, pending: null, checked: job.checked + 1, failed: job.failed + (success ? 0 : 1) } });
  } finally { finishing = false; }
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
    finishPending(sender.tab.id, true).catch(error => setStatus(`Error: ${String(error.message || error)}`));
  }
});
api.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === PERIODIC) startScan().catch(error => setStatus(`Error: ${String(error.message || error)}`));
  if (alarm.name === TIMEOUT) api.storage.local.get('scanJob').then(({ scanJob }) => {
    if (scanJob?.pending) return finishPending(scanJob.pending.tabId, false);
  }).catch(error => setStatus(`Error: ${String(error.message || error)}`));
});
api.runtime.onInstalled.addListener(() => {
  // An extension reload may interrupt a pending job. Avoid closing any stale tab.
  api.storage.local.set({ scanJob: { running: false, queue: [], pending: null, checked: 0, failed: 0 } }).then(schedulePeriodic);
});
api.runtime.onStartup.addListener(() => {
  api.storage.local.set({ scanJob: { running: false, queue: [], pending: null, checked: 0, failed: 0 } }).then(schedulePeriodic);
});
schedulePeriodic().catch(error => setStatus(`Scheduling error: ${String(error.message || error)}`));
