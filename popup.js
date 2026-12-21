const form = document.querySelector('#form');
const list = document.querySelector('#people');
const status = document.querySelector('#status');
function normalizedProfile(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !['linkedin.com', 'www.linkedin.com'].includes(url.hostname)) return null;
    const match = url.pathname.match(/^\/in\/([^/]+)\/?/i);
    return match ? `https://www.linkedin.com/in/${match[1].toLowerCase()}/` : null;
  } catch { return null; }
}
async function render() {
  const { people = [], linkedinDiagnostic, posts = [], autoEnabled = true, scanStatus } = await chrome.storage.local.get(['people', 'linkedinDiagnostic', 'posts', 'autoEnabled', 'scanStatus']);
  document.querySelector('#auto').checked = autoEnabled;
  document.querySelector('#scan-status').textContent = scanStatus ? `${scanStatus.message} · ${new Date(scanStatus.at).toLocaleTimeString('ro-RO')}` : 'Automat: la fiecare oră, cât timp Firefox și extensia sunt active.';
  const diagnostic = document.querySelector('#diagnostic');
  diagnostic.textContent = !linkedinDiagnostic ? 'Nu am detectat încă o pagină LinkedIn. Reîncarcă pagina de postări.' : linkedinDiagnostic.error
    ? `Eroare la citire: ${linkedinDiagnostic.error}`
    : `Ultima verificare: ${new Date(linkedinDiagnostic.at).toLocaleTimeString('ro-RO')}. Postări detectate pe pagină: ${linkedinDiagnostic.cards}; în lista locală: ${posts.length}.`;
  list.replaceChildren();
  for (const person of people) {
    const li = document.createElement('li');
    const text = document.createElement('span'); text.textContent = person.name;
    const remove = document.createElement('button'); remove.textContent = 'Elimină';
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
  const name = document.querySelector('#name').value.trim();
  const url = normalizedProfile(document.querySelector('#url').value.trim());
  if (!name || !url) { status.textContent = 'Introdu un nume și un link de profil linkedin.com/in/...'; return; }
  const { people = [] } = await chrome.storage.local.get('people');
  if (people.some(p => p.url === url)) { status.textContent = 'Profilul este deja în listă.'; return; }
  await chrome.storage.local.set({ people: [...people, { name, url }] });
  form.reset(); status.textContent = 'Adăugat. Deschide profilul și secțiunea Activitate / Postări.'; await render();
});
render();
document.querySelector('#scan').addEventListener('click', async () => {
  try { const result = await chrome.runtime.sendMessage({ type: 'SCAN_NOW' }); if (!result?.ok) status.textContent = result?.message || 'Verificarea nu a pornit.'; else status.textContent = 'Verificarea a pornit.'; }
  catch { status.textContent = 'Reîncarcă extensia și încearcă din nou.'; }
});
document.querySelector('#auto').addEventListener('change', async event => {
  try { const result = await chrome.runtime.sendMessage({ type: 'SET_AUTO', enabled: event.target.checked }); if (!result?.ok) throw new Error(result?.message); }
  catch { status.textContent = 'Nu am putut modifica programarea.'; await render(); }
});
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && (changes.linkedinDiagnostic || changes.posts || changes.scanStatus || changes.autoEnabled)) render(); });
