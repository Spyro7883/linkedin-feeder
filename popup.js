// The extension's menu: followed sources, backups, checks and diagnostics.
// The browser's extension API is called browser in Firefox and chrome elsewhere.
const api = globalThis.browser || globalThis.chrome;

const form = document.querySelector('#form');
const list = document.querySelector('#people');
const status = document.querySelector('#status');
const backupStatus = document.querySelector('#backup-status');
const hideStatus = document.querySelector('#hide-status');
const diagnosticStatus = document.querySelector('#diagnostic-status');

// Everything the menu shows. It is shown again whenever one of these changes.
const SHOWN_KEYS = ['people', 'posts', 'linkedinDiagnostic', 'scanStatus', 'autoBackupStatus', 'autoEnabled', 'hideCheckTabs'];

// True while a change of the "Hide check tabs" box is being saved.
let hideTogglePending = false;

// ---- Showing the current state ----

async function render() {
  const {
    people = [], posts = [], linkedinDiagnostic, scanStatus, autoBackupStatus,
    autoEnabled = true, hideCheckTabs = false
  } = await api.storage.local.get(SHOWN_KEYS);
  document.querySelector('#auto-backup-status').textContent = autoBackupStatus
    ? autoBackupStatus.message
    : 'Automatic backup starts when sources are available.';
  document.querySelector('#auto').checked = autoEnabled;
  // Do not undo the box the user has just changed while it is being saved.
  if (!hideTogglePending) document.querySelector('#hide-tabs').checked = hideCheckTabs;
  document.querySelector('#scan-status').textContent = scanStatus
    ? `${scanStatus.message} · ${timeOf(scanStatus.at)}`
    : 'Automatic checks run once a day while the browser and extension are active.';
  document.querySelector('#diagnostic').textContent = diagnosticText(linkedinDiagnostic, posts.length);
  renderSources(people);
}

function timeOf(timestamp) {
  return new Date(timestamp).toLocaleTimeString('en-US');
}

// What the extension last read on a LinkedIn page.
function diagnosticText(diagnostic, savedCount) {
  if (!diagnostic) return 'No LinkedIn page detected yet. Reload the posts page.';
  if (diagnostic.error) return `Read error: ${diagnostic.error}`;
  return `Last check: ${timeOf(diagnostic.at)}. Items detected on page: ${diagnostic.cards}; saved locally: ${savedCount}.`;
}

function renderSources(people) {
  list.replaceChildren(...people.map(person => {
    const name = document.createElement('span');
    name.textContent = person.name;
    const remove = document.createElement('button');
    remove.textContent = 'Remove';
    remove.addEventListener('click', () => removeSource(person.url));
    const item = document.createElement('li');
    item.append(name, remove);
    return item;
  }));
}

// ---- Sources ----

form.addEventListener('submit', async event => {
  event.preventDefault();
  const source = SourceUtils.parseSource(document.querySelector('#url').value.trim());
  if (!source) {
    status.textContent = 'Enter a valid LinkedIn profile, group, or company URL.';
    return;
  }
  // A LinkedIn tab may be saving a source's name now: change the list under the lock.
  const added = await StoreLock.run(api.runtime, async () => {
    const { people = [] } = await api.storage.local.get('people');
    if (people.some(person => person.url === source.url)) return false;
    // The name from the address is a placeholder until the source's page is read.
    await api.storage.local.set({ people: [...people, { ...source, nameIsPlaceholder: true }] });
    return true;
  });
  if (!added) {
    status.textContent = 'This source is already on the list.';
    return;
  }
  form.reset();
  status.textContent = 'Added. The name will update when the page is checked.';
  await render();
});

// Removing a source hides its posts but keeps their saved copies.
async function removeSource(url) {
  await StoreLock.run(api.runtime, async () => {
    const people = (await api.storage.local.get('people')).people || [];
    await api.storage.local.set({ people: people.filter(person => person.url !== url) });
  });
  await render();
}

// ---- Backups ----

// Import and export happen in a separate extension page, backup-page.html.
async function openBackupPage(mode) {
  try {
    await api.tabs.create({ url: `${api.runtime.getURL('backup-page.html')}#${mode}` });
  } catch (error) {
    backupStatus.textContent = error.message || 'Could not open the backup page.';
  }
}
document.querySelector('#export-sources').addEventListener('click', () => openBackupPage('export'));
document.querySelector('#import-sources').addEventListener('click', () => openBackupPage('import'));

// ---- Checks ----

document.querySelector('#scan').addEventListener('click', async () => {
  try {
    const result = await api.runtime.sendMessage({ type: 'SCAN_NOW' });
    status.textContent = result?.ok ? 'Check started.' : (result?.message || 'The check could not start.');
  } catch {
    status.textContent = 'Reload the extension and try again.';
  }
});

document.querySelector('#auto').addEventListener('change', async event => {
  try {
    const result = await api.runtime.sendMessage({ type: 'SET_AUTO', enabled: event.target.checked });
    if (!result?.ok) throw new Error(result?.message);
  } catch {
    status.textContent = 'Could not change the schedule.';
    await render();
  }
});

document.querySelector('#hide-tabs').addEventListener('change', async event => {
  const enabled = event.target.checked;
  hideTogglePending = true;
  try {
    // Firefox hides check tabs; Chrome collapses them into a group.
    const canGroup = Boolean(api.tabs.group && api.tabGroups);
    if (enabled) {
      if (!api.tabs.hide && !canGroup) throw new Error('This browser cannot hide or group tabs.');
      if (api.tabs.hide && !(await api.permissions.contains({ permissions: ['tabHide'] }))) {
        throw new Error('Firefox has not granted tab hiding. Reload the extension and allow the permission.');
      }
    }
    await api.storage.local.set({ hideCheckTabs: enabled });
    hideStatus.textContent = !enabled ? 'Check tabs will be visible.'
      : api.tabs.hide ? 'Check tabs will be hidden when possible.'
      : 'Check tabs will be collapsed into a "LinkedIn check" group.';
  } catch (error) {
    hideStatus.textContent = error.message || 'Could not change tab visibility.';
  } finally {
    hideTogglePending = false;
    await render();
  }
});

// ---- Diagnostics ----

// Ask the LinkedIn page in the current tab for a diagnostic and save it.
async function exportDiagnostic(type, filename) {
  try {
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('Open the LinkedIn feed first.');
    const result = await api.tabs.sendMessage(tab.id, { type });
    if (!result) throw new Error('Reload the LinkedIn page and try again.');
    downloadJSON(result, filename);
    diagnosticStatus.textContent = result.error || 'Diagnostic exported.';
  } catch (error) {
    diagnosticStatus.textContent = error.message || 'Open and reload LinkedIn, then try again.';
  }
}
document.querySelector('#inspect').addEventListener('click', () => exportDiagnostic('INSPECT_INTERACTION', 'linkedin-structure-debug.json'));
document.querySelector('#inspect-post').addEventListener('click', () => exportDiagnostic('INSPECT_POST', 'linkedin-post-debug.json'));

// ---- Start ----

api.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && SHOWN_KEYS.some(key => changes[key])) render();
});
render();
