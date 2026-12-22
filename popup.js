const form = document.querySelector('#form');
const list = document.querySelector('#people');
const status = document.querySelector('#status');
let hideTogglePending = false;
async function render() {
  const { people = [], linkedinDiagnostic, posts = [], autoEnabled = true, hideCheckTabs = false, scanStatus, autoBackupStatus } = await chrome.storage.local.get(['people', 'linkedinDiagnostic', 'posts', 'autoEnabled', 'hideCheckTabs', 'scanStatus', 'autoBackupStatus']);
  document.querySelector('#auto-backup-status').textContent = autoBackupStatus ? autoBackupStatus.message : 'Automatic backup starts when sources are available.';
  document.querySelector('#auto').checked = autoEnabled;
  if (!hideTogglePending) document.querySelector('#hide-tabs').checked = hideCheckTabs;
  document.querySelector('#scan-status').textContent = scanStatus ? `${scanStatus.message} · ${new Date(scanStatus.at).toLocaleTimeString('en-US')}` : 'Automatic checks run every 12 hours while the browser and extension are active.';
  const diagnostic = document.querySelector('#diagnostic');
  diagnostic.textContent = !linkedinDiagnostic ? 'No LinkedIn page detected yet. Reload the posts page.' : linkedinDiagnostic.error
    ? `Read error: ${linkedinDiagnostic.error}`
    : `Last check: ${new Date(linkedinDiagnostic.at).toLocaleTimeString('en-US')}. Items detected on page: ${linkedinDiagnostic.cards}; saved locally: ${posts.length}.`;
  list.replaceChildren();
  for (const person of people) {
    const li = document.createElement('li');
    const text = document.createElement('span'); text.textContent = person.name;
    const remove = document.createElement('button'); remove.textContent = 'Remove';
    remove.addEventListener('click', async () => {
      const state = await chrome.storage.local.get('people');
      await chrome.storage.local.set({ people: (state.people || []).filter(p => p.url !== person.url) });
      await render();
    });
    li.append(text, remove); list.append(li);
  }
}
form.addEventListener('submit', async event => {
  event.preventDefault();
  const source = SourceUtils.parseSource(document.querySelector('#url').value.trim());
  if (!source) { status.textContent = 'Enter a valid LinkedIn profile, group, or company URL.'; return; }
  const { people = [] } = await chrome.storage.local.get('people');
  if (people.some(p => p.url === source.url)) { status.textContent = 'This source is already on the list.'; return; }
  await chrome.storage.local.set({ people: [...people, { ...source, nameIsPlaceholder: true }] });
  form.reset(); status.textContent = 'Added. The name will update when the page is checked.'; await render();
});
render();
const backupStatus = document.querySelector('#backup-status');
async function openBackupPage(mode) {
  try {
    const api = globalThis.browser || globalThis.chrome;
    await api.tabs.create({ url: `${api.runtime.getURL('backup-page.html')}#${mode}` });
  } catch (error) { backupStatus.textContent = error.message || 'Could not open the backup page.'; }
}
document.querySelector('#export-sources').addEventListener('click', () => openBackupPage('export'));
document.querySelector('#import-sources').addEventListener('click', () => openBackupPage('import'));
document.querySelector('#scan').addEventListener('click', async () => {
  try { const result = await chrome.runtime.sendMessage({ type: 'SCAN_NOW' }); if (!result?.ok) status.textContent = result?.message || 'The check could not start.'; else status.textContent = 'Check started.'; }
  catch { status.textContent = 'Reload the extension and try again.'; }
});
async function exportDiagnostic(type, filename) {
  try {
    const api = globalThis.browser || globalThis.chrome;
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('Open the LinkedIn feed first.');
    const result = await api.tabs.sendMessage(tab.id, { type });
    if (!result) throw new Error('Reload the LinkedIn page and try again.');
    const url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = filename;
    link.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    status.textContent = result.error || 'Diagnostic exported.';
  } catch (error) { status.textContent = error.message || 'Open and reload LinkedIn, then try again.'; }
}
document.querySelector('#inspect').addEventListener('click', () => exportDiagnostic('INSPECT_INTERACTION', 'linkedin-structure-debug.json'));
document.querySelector('#inspect-post').addEventListener('click', () => exportDiagnostic('INSPECT_POST', 'linkedin-post-debug.json'));
document.querySelector('#auto').addEventListener('change', async event => {
  try { const result = await chrome.runtime.sendMessage({ type: 'SET_AUTO', enabled: event.target.checked }); if (!result?.ok) throw new Error(result?.message); }
  catch { status.textContent = 'Could not change the schedule.'; await render(); }
});
document.querySelector('#hide-tabs').addEventListener('change', async event => {
  const enabled = event.target.checked;
  const hideStatus = document.querySelector('#hide-status');
  hideTogglePending = true;
  try {
    if (enabled) {
      const api = globalThis.browser || globalThis.chrome;
      if (!api.tabs.hide) throw new Error('Tab hiding is available in Firefox only.');
      const granted = await api.permissions.contains({ permissions: ['tabHide'] });
      if (!granted) throw new Error('Firefox has not granted tab hiding. Reload the extension and allow the permission.');
    }
    await chrome.storage.local.set({ hideCheckTabs: enabled });
    hideStatus.textContent = enabled ? 'Check tabs will be hidden when possible.' : 'Check tabs will be visible.';
  } catch (error) {
    hideStatus.textContent = error.message || 'Could not change tab visibility.';
  } finally {
    hideTogglePending = false;
    await render();
  }
});
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && (changes.linkedinDiagnostic || changes.posts || changes.scanStatus || changes.autoEnabled || changes.hideCheckTabs || changes.autoBackupStatus || changes.people)) render(); });
