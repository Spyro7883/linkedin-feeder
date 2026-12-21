const toggle = document.createElement('button'); toggle.id = 'sf-toggle'; toggle.textContent = 'LinkedIn';
const panel = document.createElement('section'); panel.id = 'sf-panel'; panel.hidden = true;
const header = document.createElement('header');
const title = document.createElement('strong'); title.textContent = 'LinkedIn · postări salvate';
const close = document.createElement('button'); close.textContent = 'Închide'; close.onclick = () => { panel.hidden = true; };
header.append(title, close);
const scroll = document.createElement('div'); scroll.className = 'sf-scroll'; panel.append(header, scroll);
document.body.append(toggle, panel);
toggle.onclick = () => { panel.hidden = !panel.hidden; if (!panel.hidden) render(); };
async function render() {
  const { posts = [], people = [] } = await chrome.storage.local.get(['posts', 'people']);
  const active = new Set(people.map(person => person.url));
  scroll.replaceChildren();
  const visible = posts.filter(post => active.has(post.authorUrl));
  if (!visible.length) { const empty = document.createElement('p'); empty.className = 'sf-empty'; empty.textContent = 'Adaugă persoane în extensie, apoi deschide LinkedIn și derulează postările lor. Cele recunoscute vor apărea aici.'; scroll.append(empty); return; }
  for (const post of visible) {
    const card = document.createElement('article');
    const author = document.createElement('strong'); author.textContent = post.sourceActivity ? `Activitate: ${post.author}` : post.author;
    const date = document.createElement('small'); date.textContent = ` · salvat ${new Date(post.capturedAt).toLocaleString('ro-RO')}`;
    const body = document.createElement('p'); body.textContent = post.text;
    const link = document.createElement('a'); link.href = post.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = 'Deschide pe LinkedIn';
    const remove = document.createElement('button'); remove.className = 'sf-remove'; remove.textContent = '  ·  Elimină';
    remove.onclick = async () => { const data = await chrome.storage.local.get('posts'); await chrome.storage.local.set({posts: (data.posts || []).filter(p => p.url !== post.url)}); };
    card.append(author, date, body, link, remove); scroll.append(card);
  }
}
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && !panel.hidden && (changes.posts || changes.people)) render(); });
