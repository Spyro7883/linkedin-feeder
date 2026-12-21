const toggle = document.createElement('button'); toggle.id = 'sf-toggle'; toggle.textContent = 'LinkedIn';
const panel = document.createElement('section'); panel.id = 'sf-panel'; panel.hidden = true;
const header = document.createElement('header');
const title = document.createElement('strong'); title.textContent = 'LinkedIn · saved posts';
const close = document.createElement('button'); close.textContent = 'Close'; close.onclick = () => { panel.hidden = true; };
header.append(title, close);
const scroll = document.createElement('div'); scroll.className = 'sf-scroll'; panel.append(header, scroll);
document.body.append(toggle, panel);
toggle.onclick = () => { panel.hidden = !panel.hidden; if (!panel.hidden) render(); };
async function render() {
  const { posts = [], people = [] } = await chrome.storage.local.get(['posts', 'people']);
  const active = new Map(people.map(person => [person.url, person.name]));
  scroll.replaceChildren();
  const visible = posts.filter(post => active.has(post.authorUrl));
  if (!visible.length) { const empty = document.createElement('p'); empty.className = 'sf-empty'; empty.textContent = 'Add people in the extension and check their posts. Recognized posts will appear here.'; scroll.append(empty); return; }
  const dateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' });
  const timeFormatter = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
  let lastDay = null;
  for (const { post, timestamp } of PostDate.sorted(visible)) {
    const dateValue = timestamp === null ? null : new Date(timestamp);
    const dayKey = dateValue ? `${dateValue.getFullYear()}-${dateValue.getMonth()}-${dateValue.getDate()}` : 'unknown';
    if (dayKey !== lastDay) {
      const heading = document.createElement('h2');
      heading.className = 'sf-day';
      heading.textContent = dateValue ? dateFormatter.format(dateValue) : 'Date unavailable';
      scroll.append(heading); lastDay = dayKey;
    }
    const card = document.createElement('article');
    const sourceName = active.get(post.authorUrl) || post.author;
    const author = document.createElement('strong'); author.textContent = post.sourceActivity ? `Activity: ${sourceName}` : sourceName;
    const date = document.createElement('small');
    date.textContent = dateValue ? ` · approximately ${timeFormatter.format(dateValue)}` : ' · publication date unavailable';
    if (dateValue) date.title = 'Estimated from the LinkedIn activity ID; reposts may have a different timestamp.';
    const body = document.createElement('p'); body.textContent = post.text;
    const link = document.createElement('a'); link.href = post.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = 'Open on LinkedIn';
    const remove = document.createElement('button'); remove.className = 'sf-remove'; remove.textContent = '  ·  Remove';
    remove.onclick = async () => { const data = await chrome.storage.local.get('posts'); await chrome.storage.local.set({posts: (data.posts || []).filter(p => p.url !== post.url || p.authorUrl !== post.authorUrl)}); };
    card.append(author, date, body, link, remove); scroll.append(card);
  }
}
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && !panel.hidden && (changes.posts || changes.people)) render(); });
