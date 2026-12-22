// This workspace is local to the extension; it does not modify Feeder's data.
const nav = document.createElement('button');
nav.id = 'sf-nav'; nav.type = 'button'; nav.setAttribute('aria-label', 'Open LinkedIn posts');
const navName = document.createElement('span'); navName.className = 'sf-nav-name'; navName.textContent = 'LinkedIn';
const navCount = document.createElement('span'); navCount.className = 'sf-count';
nav.append(navName, navCount);

const workspace = document.createElement('section');
workspace.id = 'sf-workspace'; workspace.hidden = true;
workspace.setAttribute('aria-label', 'LinkedIn posts');
const column = document.createElement('div'); column.className = 'sf-column';
const heading = document.createElement('div'); heading.className = 'sf-heading';
const headingText = document.createElement('div');
const headingTitle = document.createElement('strong'); headingTitle.textContent = 'LinkedIn';
const headingSub = document.createElement('small'); headingSub.textContent = 'Latest 50 saved posts';
headingText.append(headingTitle, headingSub);
const close = document.createElement('button'); close.type = 'button'; close.className = 'sf-close'; close.textContent = 'Close';
close.onclick = () => { workspace.hidden = true; nav.classList.remove('sf-selected'); };
heading.append(headingText, close);
const list = document.createElement('div'); list.className = 'sf-list'; list.setAttribute('aria-label', 'Post list');
column.append(heading, list);
const detail = document.createElement('div'); detail.className = 'sf-detail'; detail.setAttribute('aria-label', 'Selected post');
workspace.append(column, detail); document.body.append(workspace);

let selectedKey = null;
let sidebar = null;
let renderRevision = 0;
let mounting = null;

// Feeder's structure can change. Prefer an actual navigation sidebar, then look
// for a large left column containing a known library label. Never remove Feeder DOM.
function findSidebar() {
  const fits = el => {
    const r = el.getBoundingClientRect();
    return r.left <= 40 && r.width >= 180 && r.width <= 460 && r.height >= Math.min(300, window.innerHeight * 0.5);
  };
  const candidates = [...document.querySelectorAll('aside, nav, [role="navigation"]')].filter(fits);
  if (candidates.length) return candidates.sort((a, b) => b.getBoundingClientRect().height - a.getBoundingClientRect().height)[0];
  for (const el of document.querySelectorAll('span, a, button, div')) {
    if (el.children.length || !/^(?:Tu biblioteca|Your library|Library|Biblioteca)$/i.test((el.textContent || '').trim())) continue;
    let parent = el.parentElement;
    for (let depth = 0; parent && depth < 10; depth++, parent = parent.parentElement) if (fits(parent)) return parent;
  }
  return null;
}
function mountNavigation() {
  const found = findSidebar();
  if (found && (nav.parentElement !== found)) {
    sidebar = found; nav.classList.remove('sf-floating'); found.append(nav);
  } else if (!found && !nav.isConnected) {
    sidebar = null; nav.classList.add('sf-floating'); document.body.append(nav);
  } else if (found) sidebar = found;
  positionWorkspace();
}
function positionWorkspace() {
  const rect = sidebar?.getBoundingClientRect();
  const left = rect && rect.left <= 40 && rect.right > 0 && rect.right < window.innerWidth - 250 ? rect.right : 0;
  workspace.style.left = `${Math.round(left)}px`;
}
function scheduleMount() {
  if (mounting !== null) return;
  mounting = setTimeout(() => { mounting = null; if (!nav.isConnected || nav.classList.contains('sf-floating')) mountNavigation(); }, 300);
}
new MutationObserver(scheduleMount).observe(document.documentElement, { childList: true, subtree: true });
window.addEventListener('resize', positionWorkspace);
document.addEventListener('click', event => {
  if (!workspace.hidden && sidebar?.contains(event.target) && !nav.contains(event.target)) {
    workspace.hidden = true; nav.classList.remove('sf-selected');
  }
}, true);
nav.addEventListener('click', () => {
  workspace.hidden = !workspace.hidden;
  nav.classList.toggle('sf-selected', !workspace.hidden);
  if (!workspace.hidden) { positionWorkspace(); render(); }
});

async function setRead(item, value) {
  const { readKeys = {} } = await chrome.storage.local.get('readKeys');
  const next = { ...readKeys };
  for (const post of item.members) {
    if (value) next[PostView.key(post)] = true; else delete next[PostView.key(post)];
  }
  await chrome.storage.local.set({ readKeys: next });
}
function readableDate(timestamp) {
  if (timestamp === null) return 'Publication date unavailable';
  return `Approximately ${new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(timestamp))}`;
}
function itemDate(group) {
  if (group.timestamp !== null) return readableDate(group.timestamp);
  return 'Publication date unavailable';
}
function interactionLabel(post, name) {
  if (post.interaction === 'commented') return `${name} commented on a post`;
  if (post.interaction === 'reacted') return `${name} reacted to a post`;
  if (post.interaction === 'reposted') return `${name} reposted a post`;
  return post.sourceActivity ? `Activity: ${name}` : name;
}
function placeholder(text) {
  const p = document.createElement('p'); p.className = 'sf-placeholder'; p.textContent = text; return p;
}
async function render() {
  const revision = ++renderRevision;
  const { posts = [], people = [], readKeys = {} } = await chrome.storage.local.get(['posts', 'people', 'readKeys']);
  if (revision !== renderRevision) return;
  const names = new Map(people.map(person => [person.url, person.name]));
  const items = PostView.latest(posts, people);
  const count = PostView.unread(items, readKeys);
  navCount.textContent = count ? String(count) : '';
  nav.setAttribute('aria-label', `Open LinkedIn posts, ${count} unread`);
  if (workspace.hidden) return;
  const oldScroll = list.scrollTop;
  list.replaceChildren(); detail.replaceChildren();
  if (!items.length) {
    list.append(placeholder('No saved posts yet. Add a source in the extension and run a check.'));
    detail.append(placeholder('Select a post to read it here.')); return;
  }
  const dateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
  let lastDay = null;
  for (const group of items) {
    const { post, timestamp } = group;
    const date = timestamp !== null ? new Date(timestamp) : null;
    const day = date ? `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}` : 'unknown';
    if (day !== lastDay) {
      const dayLabel = document.createElement('h2'); dayLabel.className = 'sf-day';
      dayLabel.textContent = date ? dateFormatter.format(date) : 'Publication date unavailable'; list.append(dayLabel); lastDay = day;
    }
    const key = group.id; const isRead = PostView.isRead(group, readKeys);
    const item = document.createElement('button'); item.type = 'button'; item.className = 'sf-item';
    if (key === selectedKey) item.classList.add('sf-item-selected');
    if (!isRead) item.classList.add('sf-item-unread');
    const preview = document.createElement('span'); preview.className = 'sf-preview';
    preview.textContent = (post.text || '').trim().replace(/\s+/g, ' ').slice(0, 170) || 'LinkedIn post';
    const meta = document.createElement('span'); meta.className = 'sf-item-meta';
    const labels = [...new Set(group.members.map(p => interactionLabel(p, names.get(p.authorUrl) || p.author)))];
    meta.textContent = `${labels.join(' · ')} · ${itemDate(group)}`;
    const dot = document.createElement('span'); dot.className = 'sf-dot'; dot.hidden = isRead;
    dot.setAttribute('aria-label', 'Unread');
    item.append(preview, meta, dot);
    item.onclick = async () => { selectedKey = key; await setRead(group, true); await render(); };
    // A separate button beside the item changes its state without opening it.
    const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'sf-toggle';
    if (isRead) toggle.classList.add('sf-toggle-read');
    toggle.textContent = '✓'; toggle.title = isRead ? 'Mark unread' : 'Mark read';
    toggle.setAttribute('aria-label', toggle.title);
    toggle.onclick = async () => { await setRead(group, !isRead); await render(); };
    const row = document.createElement('div'); row.className = 'sf-row';
    row.append(item, toggle); list.append(row);
  }
  list.scrollTop = oldScroll;
  const selected = items.find(item => item.id === selectedKey);
  if (!selected) { detail.append(placeholder('Select a post to read it here.')); return; }
  const { post, timestamp } = selected;
  const article = document.createElement('article'); article.className = 'sf-full-post';
  const source = document.createElement('h1'); source.textContent = [...new Set(selected.members.map(p => interactionLabel(p, names.get(p.authorUrl) || p.author)))].join(' · ');
  const meta = document.createElement('p'); meta.className = 'sf-full-meta'; meta.textContent = itemDate(selected);
  meta.title = timestamp === null ? 'The publication date is unavailable.' : 'Estimated from LinkedIn information; relative dates and reposts may be imprecise.';
  const content = document.createElement('p'); content.className = 'sf-content'; content.textContent = post.text;
  const actions = document.createElement('div'); actions.className = 'sf-actions';
  const link = document.createElement(PostDate.isLocal(post) ? 'span' : 'a');
  if (PostDate.isLocal(post)) link.textContent = 'Original post link unavailable';
  else { link.href = post.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = 'Open on LinkedIn'; }
  const mark = document.createElement('button'); mark.type = 'button'; mark.textContent = PostView.isRead(selected, readKeys) ? 'Mark unread' : 'Mark read';
  mark.onclick = async () => { await setRead(selected, !PostView.isRead(selected, readKeys)); await render(); };
  actions.append(link, mark); article.append(source, meta, content, actions); detail.append(article);
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.posts || changes.people || changes.readKeys)) render();
});
mountNavigation(); render();
