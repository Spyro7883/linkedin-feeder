// Adds a LinkedIn panel to Feeder's reader page. It shows only the posts this
// extension saved, and never changes Feeder's own data or removes its elements.

// Create an element with its properties (such as className or onclick) and
// children. ariaLabel is set as the aria-label attribute.
function element(tag, properties = {}, children = []) {
  const { ariaLabel, ...rest } = properties;
  const node = Object.assign(document.createElement(tag), rest);
  if (ariaLabel) node.setAttribute('aria-label', ariaLabel);
  node.append(...children);
  return node;
}

// ---- The panel ----

// The LinkedIn button, placed in Feeder's sidebar, with the unread count.
const navCount = element('span', { className: 'sf-count' });
const nav = element('button', { id: 'sf-nav', type: 'button', ariaLabel: 'Open LinkedIn posts' }, [
  element('span', { className: 'sf-nav-name', textContent: 'LinkedIn' }),
  navCount
]);

// The panel itself: the list of posts on the left, the selected post on the right.
const summary = element('small');
const list = element('div', { className: 'sf-list', ariaLabel: 'Post list' });
const detail = element('div', { className: 'sf-detail', ariaLabel: 'Selected post' });
const workspace = element('section', { id: 'sf-workspace', hidden: true, ariaLabel: 'LinkedIn posts' }, [
  element('div', { className: 'sf-column' }, [
    element('div', { className: 'sf-heading' }, [
      element('div', {}, [
        element('strong', { textContent: 'LinkedIn' }),
        summary
      ]),
      element('button', { type: 'button', className: 'sf-close', textContent: 'Close', onclick: closeWorkspace })
    ]),
    list
  ]),
  detail
]);
document.body.append(workspace);

function closeWorkspace() {
  workspace.hidden = true;
  nav.classList.remove('sf-selected');
}

nav.addEventListener('click', () => {
  workspace.hidden = !workspace.hidden;
  nav.classList.toggle('sf-selected', !workspace.hidden);
  if (!workspace.hidden) {
    // Each time the panel opens, it starts again with the newest posts.
    shownCount = PostView.POSTS_PER_PAGE;
    positionWorkspace();
    render();
  }
});

// Choosing anything else in Feeder's sidebar closes the panel.
document.addEventListener('click', event => {
  if (!workspace.hidden && sidebar?.contains(event.target) && !nav.contains(event.target)) closeWorkspace();
}, true);

// ---- Placing the button in Feeder's sidebar ----

let sidebar = null;
let mounting = null;

// Feeder's structure can change. Prefer an actual navigation sidebar, then look
// for a large left column containing a known library label.
function findSidebar() {
  const fits = el => {
    const r = el.getBoundingClientRect();
    return r.left <= 40 && r.width >= 180 && r.width <= 460 && r.height >= Math.min(300, window.innerHeight * 0.5);
  };
  const candidates = [...document.querySelectorAll('aside, nav, [role="navigation"]')].filter(fits);
  if (candidates.length) {
    return candidates.sort((a, b) => b.getBoundingClientRect().height - a.getBoundingClientRect().height)[0];
  }
  for (const el of document.querySelectorAll('span, a, button, div')) {
    if (el.children.length || !/^(?:Tu biblioteca|Your library|Library|Biblioteca)$/i.test((el.textContent || '').trim())) continue;
    let parent = el.parentElement;
    for (let depth = 0; parent && depth < 10; depth++, parent = parent.parentElement) {
      if (fits(parent)) return parent;
    }
  }
  return null;
}

function mountNavigation() {
  const found = findSidebar();
  if (found) {
    sidebar = found;
    if (nav.parentElement !== found) {
      nav.classList.remove('sf-floating');
      found.append(nav);
    }
  } else if (!nav.isConnected) {
    // Without a sidebar, show a floating button instead.
    sidebar = null;
    nav.classList.add('sf-floating');
    document.body.append(nav);
  }
  positionWorkspace();
}

// Open the panel beside the sidebar, or over the whole page if there is none.
function positionWorkspace() {
  const rect = sidebar?.getBoundingClientRect();
  const besideSidebar = rect && rect.left <= 40 && rect.right > 0 && rect.right < window.innerWidth - 250;
  workspace.style.left = `${Math.round(besideSidebar ? rect.right : 0)}px`;
}

// Feeder builds its page gradually: try again until the sidebar is found.
function scheduleMount() {
  if (mounting !== null) return;
  mounting = setTimeout(() => {
    mounting = null;
    if (!nav.isConnected || nav.classList.contains('sf-floating')) mountNavigation();
  }, 300);
}

new MutationObserver(scheduleMount).observe(document.documentElement, { childList: true, subtree: true });
window.addEventListener('resize', positionWorkspace);

// ---- Showing the posts ----

let selectedKey = null;
let renderRevision = 0;
// How many posts the list shows; "Show older posts" adds more.
let shownCount = PostView.POSTS_PER_PAGE;

// Mark every saved copy of a post read or unread.
async function setRead(item, value) {
  const { readKeys = {} } = await chrome.storage.local.get('readKeys');
  const next = { ...readKeys };
  for (const post of item.members) {
    if (value) next[PostView.key(post)] = true;
    else delete next[PostView.key(post)];
  }
  await chrome.storage.local.set({ readKeys: next });
}

function publicationDate(timestamp) {
  if (timestamp === null) return 'Publication date unavailable';
  const format = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return `Approximately ${format.format(new Date(timestamp))}`;
}

function interactionLabel(post, name) {
  if (post.interaction === 'commented') return `${name} commented on a post`;
  if (post.interaction === 'reacted') return `${name} reacted to a post`;
  if (post.interaction === 'reposted') return `${name} reposted a post`;
  return post.sourceActivity ? `Activity: ${name}` : name;
}

// Who shared the post and how, for every saved copy, such as
// "Ana reacted to a post · Activity: Ion".
function sourceLine(item, names) {
  const labels = item.members.map(post => interactionLabel(post, names.get(post.authorUrl) || post.author));
  return [...new Set(labels)].join(' · ');
}

function placeholder(text) {
  return element('p', { className: 'sf-placeholder', textContent: text });
}

// Show the unread count on the button and, when the panel is open, the list
// and the selected post. Called again whenever the saved posts change.
async function render() {
  const revision = ++renderRevision;
  const { posts = [], people = [], readKeys = {} } = await chrome.storage.local.get(['posts', 'people', 'readKeys']);
  // A newer render started while this one was reading: let that one draw.
  if (revision !== renderRevision) return;
  const names = new Map(people.map(person => [person.url, person.name]));
  const items = PostView.latest(posts, people);
  // Every unread post counts, including those below "Show older posts".
  const count = PostView.unread(items, readKeys);
  navCount.textContent = count ? String(count) : '';
  nav.setAttribute('aria-label', `Open LinkedIn posts, ${count} unread`);
  if (workspace.hidden) return;
  summary.textContent = `${items.length} saved ${items.length === 1 ? 'post' : 'posts'}`;
  renderList(items, names, readKeys);
  renderPost(items.find(item => item.id === selectedKey), names, readKeys);
}

// The newest posts grouped by day, keeping the list's scroll position, and a
// button for older posts when there are more.
function renderList(items, names, readKeys) {
  const scroll = list.scrollTop;
  list.replaceChildren();
  if (!items.length) {
    list.append(placeholder('No saved posts yet. Add a source in the extension and run a check.'));
    return;
  }
  const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
  let lastDay = null;
  for (const item of items.slice(0, shownCount)) {
    const date = item.timestamp !== null ? new Date(item.timestamp) : null;
    const day = date ? `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}` : 'unknown';
    if (day !== lastDay) {
      const label = date ? dayFormat.format(date) : 'Publication date unavailable';
      list.append(element('h2', { className: 'sf-day', textContent: label }));
      lastDay = day;
    }
    list.append(listRow(item, names, readKeys));
  }
  if (items.length > shownCount) list.append(olderPostsButton(items.length - shownCount));
  list.scrollTop = scroll;
}

// Below the list: show the next older posts, and how many are left.
function olderPostsButton(remaining) {
  return element('button', {
    type: 'button',
    className: 'sf-more',
    textContent: `Show older posts (${remaining} more)`,
    onclick: () => {
      shownCount += PostView.POSTS_PER_PAGE;
      render();
    }
  });
}

// One post in the list. The ✓ button beside it marks it read or unread
// without opening it.
function listRow(item, names, readKeys) {
  const isRead = PostView.isRead(item, readKeys);
  const preview = (item.post.text || '').trim().replace(/\s+/g, ' ').slice(0, 170) || 'LinkedIn post';
  const open = element('button', {
    type: 'button',
    className: 'sf-item',
    onclick: async () => { selectedKey = item.id; await setRead(item, true); await render(); }
  }, [
    element('span', { className: 'sf-preview', textContent: preview }),
    element('span', { className: 'sf-item-meta', textContent: `${sourceLine(item, names)} · ${publicationDate(item.timestamp)}` }),
    element('span', { className: 'sf-dot', hidden: isRead, ariaLabel: 'Unread' })
  ]);
  open.classList.toggle('sf-item-selected', item.id === selectedKey);
  open.classList.toggle('sf-item-unread', !isRead);
  const title = isRead ? 'Mark unread' : 'Mark read';
  const toggle = element('button', {
    type: 'button',
    className: 'sf-toggle',
    textContent: '✓',
    title,
    ariaLabel: title,
    onclick: async () => { await setRead(item, !isRead); await render(); }
  });
  toggle.classList.toggle('sf-toggle-read', isRead);
  return element('div', { className: 'sf-row' }, [open, toggle]);
}

// The selected post in full, or a hint when none is selected.
function renderPost(item, names, readKeys) {
  if (!item) {
    detail.replaceChildren(placeholder('Select a post to read it here.'));
    return;
  }
  const { post, timestamp } = item;
  const isRead = PostView.isRead(item, readKeys);
  const link = PostDate.isLocal(post)
    ? element('span', { textContent: 'Original post link unavailable' })
    : element('a', { href: post.url, target: '_blank', rel: 'noopener noreferrer', textContent: 'Open on LinkedIn' });
  const mark = element('button', {
    type: 'button',
    textContent: isRead ? 'Mark unread' : 'Mark read',
    onclick: async () => { await setRead(item, !isRead); await render(); }
  });
  detail.replaceChildren(element('article', { className: 'sf-full-post' }, [
    element('h1', { textContent: sourceLine(item, names) }),
    element('p', {
      className: 'sf-full-meta',
      textContent: publicationDate(timestamp),
      title: timestamp === null
        ? 'The publication date is unavailable.'
        : 'Estimated from LinkedIn information; relative dates and reposts may be imprecise.'
    }),
    element('p', { className: 'sf-content', textContent: post.text }),
    element('div', { className: 'sf-actions' }, [link, mark])
  ]));
}

// ---- Start ----

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.posts || changes.people || changes.readKeys)) render();
});
mountNavigation();
render();
