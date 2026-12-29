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
// Feeder's filters above the list: every post, the unread ones, the starred ones.
const FILTERS = [['all', 'All'], ['unread', 'Unread'], ['starred', 'Starred']];
const tabs = new Map(FILTERS.map(([name, label]) => [name, element('button', {
  type: 'button', className: 'sf-tab', textContent: label, onclick: () => chooseFilter(name)
})]));
const workspace = element('section', { id: 'sf-workspace', hidden: true, ariaLabel: 'LinkedIn posts' }, [
  element('div', { className: 'sf-column' }, [
    element('div', { className: 'sf-heading' }, [
      element('div', {}, [
        element('strong', { textContent: 'LinkedIn' }),
        summary
      ]),
      element('button', { type: 'button', className: 'sf-close', textContent: 'Close', onclick: closeWorkspace })
    ]),
    element('div', { className: 'sf-tabs', ariaLabel: 'Show posts' }, [...tabs.values()]),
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
    // Each time the panel opens, it starts again with all the newest posts.
    filter = 'all';
    readInUnread.clear();
    shownCount = PostView.POSTS_PER_PAGE;
    positionWorkspace();
    matchFeederTheme();
    render();
  }
});

// Feeder has several themes, light and dark (such as Light, Sand, Dark and
// Grey). The panel takes the background and text colors of Feeder's page
// where it opens; feeder.css works out its other colors from them. sf-light
// picks the accent colors that suit a light background. Without colors from
// Feeder, the panel keeps its own, in the theme of the system.
function matchFeederTheme() {
  const colors = feederColors();
  // A background in a color format this does not read is not used either.
  const light = colors ? isLight(colors.background) : null;
  const page = light === null ? null : colors.background;
  // Text as light as the background (or as dark) would not be readable.
  const text = page && isLight(colors.text) !== light ? colors.text : null;
  for (const [name, value] of [['--sf-page', page], ['--sf-text', text]]) {
    if (value) workspace.style.setProperty(name, value);
    else workspace.style.removeProperty(name);
  }
  const accent = feederAccent();
  const onAccent = accent && readableOn(accent);
  for (const [name, value] of [['--sf-tint', accent], ['--sf-on-tint', onAccent]]) {
    if (value) workspace.style.setProperty(name, value);
    else workspace.style.removeProperty(name);
  }
  const systemDark = matchMedia('(prefers-color-scheme: dark)').matches;
  workspace.classList.toggle('sf-light', light ?? !systemDark);
  if (page) keepThemeForMenu(systemDark, { page, text, light, ...(accent && { accent, onAccent }) });
}

// Feeder's accent color, from the style variables of its theme (a class such
// as html-theme-orange on the root element): its tint color, the one its
// theme chooser shows for each theme (purple for Light, orange, navy for
// Sand, red for Holiday, white for Dark and Grey), or else the color of its
// buttons. As rgb(); null without them.
function feederAccent() {
  const style = getComputedStyle(document.documentElement);
  for (const name of ['--tint-color', '--primary-button-background']) {
    const parts = parseColor(style.getPropertyValue(name).trim());
    if (parts && parts.a >= 0.9) return `rgb(${parts.r}, ${parts.g}, ${parts.b})`;
  }
  return null;
}

// White or near-black, whichever stands out more on an rgb() color: dark
// text reads better on orange or white, white on purple or navy.
function readableOn(color) {
  const { r, g, b } = parseColor(color);
  const linear = value => (value /= 255) <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  const luminance = 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  const onWhite = 1.05 / (luminance + 0.05);
  const onDark = (luminance + 0.05) / (linear(26) * 1 + 0.05);
  return onWhite >= onDark ? 'rgb(255, 255, 255)' : 'rgb(26, 26, 26)';
}

// The extension's menu and backup page cannot see Feeder: keep the colors for
// them (theme.js), for the system theme Feeder shows them in. Saved only when
// they change.
let keptTheme = '';
function keepThemeForMenu(systemDark, theme) {
  const key = systemDark ? 'feederThemeDark' : 'feederThemeLight';
  const kept = JSON.stringify([key, theme]);
  if (kept === keptTheme) return;
  keptTheme = kept;
  chrome.storage.local.set({ [key]: theme }).catch(() => { keptTheme = ''; });
}

// Feeder's theme can change while the panel is closed: in Feeder's settings,
// or with the system theme when Feeder follows it. Read its colors again
// after Feeder changes its page, and at once when the page loses the focus,
// as it does when the extension's menu opens.
let themeCheck = null;
function scheduleThemeCheck() {
  clearTimeout(themeCheck);
  themeCheck = setTimeout(() => {
    themeCheck = null;
    matchFeederTheme();
  }, 500);
}

// The background and text colors of Feeder's page where the panel opens,
// whether it is open or not: the background seen at most of nine points
// spread over that area, so that a card or a picture at one of them does not
// decide. Null if none.
function feederColors() {
  const left = panelLeft();
  const width = window.innerWidth - left;
  const seen = new Map();
  for (const across of [0.1, 0.5, 0.9]) {
    for (const down of [0.1, 0.5, 0.9]) {
      const colors = colorsAt(left + width * across, window.innerHeight * down);
      if (!colors) continue;
      const entry = seen.get(colors.background) || { colors, count: 0 };
      entry.count++;
      seen.set(colors.background, entry);
    }
  }
  let most = null;
  for (const entry of seen.values()) if (!most || entry.count > most.count) most = entry;
  return most?.colors ?? null;
}

// The colors of Feeder's page at a point, under the panel if it is open:
// those of the first element with a solid background, from the one there up.
// The text color of that element, not of a link or title in it, which may
// have its own.
function colorsAt(x, y) {
  const under = document.elementsFromPoint(x, y).find(el => !workspace.contains(el));
  for (let el = under; el; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (alphaOf(style.backgroundColor) > 0.9) return { background: style.backgroundColor, text: style.color };
  }
  return null;
}

// The parts of an rgb(), rgba() or #hex color; null for any other format.
function parseColor(color) {
  const hex = /^#([\da-f]{3,8})$/i.exec(color)?.[1];
  if (hex && [3, 4, 6, 8].includes(hex.length)) {
    const full = hex.length <= 4 ? [...hex].map(digit => digit + digit).join('') : hex;
    const [r, g, b, a = 255] = full.match(/../g).map(pair => parseInt(pair, 16));
    return { r, g, b, a: a / 255 };
  }
  const parts = /^rgba?\(/.test(color) ? color.match(/[\d.]+/g).map(Number) : null;
  return parts && parts.length >= 3 ? { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 } : null;
}

function alphaOf(color) {
  // A color in another format, such as oklch(), is taken as solid.
  return parseColor(color)?.a ?? 1;
}

// True or false, or null when the format of the color is unknown.
function isLight(color) {
  const parts = parseColor(color);
  return parts ? 0.2126 * parts.r + 0.7152 * parts.g + 0.0722 * parts.b > 128 : null;
}

// Choosing anything else in Feeder closes the panel: a feed in the sidebar, or
// the settings below it, which are outside the sidebar element.
document.addEventListener('click', event => {
  if (!workspace.hidden && !workspace.contains(event.target) && !nav.contains(event.target)) closeWorkspace();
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
  workspace.style.left = `${panelLeft()}px`;
}

// The panel opens right of Feeder's sidebar, or over the whole page.
function panelLeft() {
  const rect = sidebar?.getBoundingClientRect();
  const besideSidebar = rect && rect.left <= 40 && rect.right > 0 && rect.right < window.innerWidth - 250;
  return Math.round(besideSidebar ? rect.right : 0);
}

// Feeder builds its page gradually: try again until the sidebar is found.
function scheduleMount() {
  if (mounting !== null) return;
  mounting = setTimeout(() => {
    mounting = null;
    if (!nav.isConnected || nav.classList.contains('sf-floating')) mountNavigation();
  }, 300);
}

new MutationObserver(() => {
  scheduleMount();
  scheduleThemeCheck();
}).observe(document.documentElement, { childList: true, subtree: true });
window.addEventListener('resize', positionWorkspace);

// A theme is often a class or style on the root element or the body.
for (const root of [document.documentElement, document.body]) {
  if (root) new MutationObserver(scheduleThemeCheck).observe(root, { attributes: true });
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', scheduleThemeCheck);
window.addEventListener('blur', matchFeederTheme);

// ---- Showing the posts ----

let selectedKey = null;
let renderRevision = 0;
// How many posts the list shows; "Show older posts" adds more.
let shownCount = PostView.POSTS_PER_PAGE;
// The chosen tab: 'all', 'unread' or 'starred'.
let filter = 'all';
// Posts read while the unread list is shown stay in it until another tab is
// chosen, so that they do not vanish when opened.
const readInUnread = new Set();

function chooseFilter(name) {
  filter = name;
  readInUnread.clear();
  shownCount = PostView.POSTS_PER_PAGE;
  list.scrollTop = 0;
  render();
}

// Mark every saved copy of a post read or unread, or starred or not
// (marks: 'readKeys' or 'starredKeys'). A LinkedIn tab may be moving these
// marks to a post's new link now: change them under the lock.
async function setMark(marks, item, value) {
  await StoreLock.run(chrome.runtime, async () => {
    const saved = (await chrome.storage.local.get(marks))[marks] || {};
    const next = { ...saved };
    for (const post of item.members) {
      if (value) next[PostView.key(post)] = true;
      else delete next[PostView.key(post)];
    }
    await chrome.storage.local.set({ [marks]: next });
  });
}

async function setRead(item, value) {
  if (value && filter === 'unread') readInUnread.add(item.id);
  await setMark('readKeys', item, value);
}

// Starred posts are listed under Starred and kept when the list is full.
function setStarred(item, value) {
  return setMark('starredKeys', item, value);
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
  const { posts = [], people = [], readKeys = {}, starredKeys = {} } =
    await chrome.storage.local.get(['posts', 'people', 'readKeys', 'starredKeys']);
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
  renderTabs(count);
  const marks = { readKeys, starredKeys };
  const shown = shownItems(items, marks);
  renderList(shown, names, marks);
  renderPost(items.find(item => item.id === selectedKey), names, marks, shown);
}

// Open a post of the list shown, and mark it read. Opened with the arrows, it
// may be below "Show older posts": the list then shows it too.
async function openPost(item, shown) {
  selectedKey = item.id;
  const index = shown.indexOf(item);
  while (index >= shownCount) shownCount += PostView.POSTS_PER_PAGE;
  await setRead(item, true);
  await render();
  list.querySelector?.('.sf-item-selected')?.scrollIntoView?.({ block: 'nearest' });
}

// The tabs, with the number of unread posts as Feeder shows it.
function renderTabs(unreadCount) {
  tabs.get('unread').textContent = unreadCount ? `Unread (${unreadCount})` : 'Unread';
  for (const [name, tab] of tabs) {
    tab.classList.toggle('sf-tab-active', name === filter);
    tab.setAttribute('aria-pressed', String(name === filter));
  }
}

// The posts of the chosen tab.
function shownItems(items, { readKeys, starredKeys }) {
  if (filter === 'unread') return items.filter(item => !PostView.isRead(item, readKeys) || readInUnread.has(item.id));
  if (filter === 'starred') return items.filter(item => PostView.isStarred(item, starredKeys));
  return items;
}

const EMPTY_LISTS = {
  all: 'No saved posts yet. Add a source in the extension and run a check.',
  unread: 'No unread posts.',
  starred: 'No starred posts. Select the star above a post to keep it here; starred posts are kept when the list is full.'
};

// The newest posts grouped by day, keeping the list's scroll position, and a
// button for older posts when there are more.
function renderList(items, names, marks) {
  const scroll = list.scrollTop;
  list.replaceChildren();
  if (!items.length) {
    list.append(placeholder(EMPTY_LISTS[filter]));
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
    list.append(listRow(item, names, marks, items));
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

// One post in the list, with a star when it is starred. On hover, as in
// Feeder, a star button stars it and the ✓ button marks it read or unread,
// without opening it.
function listRow(item, names, { readKeys, starredKeys }, shown) {
  const isRead = PostView.isRead(item, readKeys);
  const isStarred = PostView.isStarred(item, starredKeys);
  const preview = (item.post.text || '').trim().replace(/\s+/g, ' ').slice(0, 170) || 'LinkedIn post';
  const open = element('button', {
    type: 'button',
    className: 'sf-item',
    onclick: () => openPost(item, shown)
  }, [
    element('span', { className: 'sf-preview', textContent: preview }),
    element('span', { className: 'sf-item-meta' }, [
      element('span', { className: 'sf-star', textContent: '★ ', hidden: !isStarred, ariaLabel: 'Starred' }),
      element('span', { textContent: `${sourceLine(item, names)} · ${publicationDate(item.timestamp)}` })
    ]),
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
  const star = iconButton('sf-row-star', 'star', isStarred, isStarred ? 'Remove star' : 'Star',
    async () => { await setStarred(item, !isStarred); await render(); });
  return element('div', { className: 'sf-row' }, [open, star, toggle]);
}

// The selected post in full, or a hint when none is selected. Above it, as in
// Feeder: arrows to the post above or below it in the list shown, and the
// post's buttons.
function renderPost(item, names, { readKeys, starredKeys }, shown) {
  if (!item) {
    detail.replaceChildren(placeholder('Select a post to read it here.'));
    return;
  }
  const { post, timestamp } = item;
  const isRead = PostView.isRead(item, readKeys);
  const local = PostDate.isLocal(post);
  const link = local
    ? element('span', { textContent: 'Original post link unavailable' })
    : element('a', { href: post.url, target: '_blank', rel: 'noopener noreferrer', textContent: 'Open on LinkedIn' });
  const isStarred = PostView.isStarred(item, starredKeys);
  const index = shown.findIndex(entry => entry.id === item.id);
  const steps = element('div', { className: 'sf-steps' }, [
    stepButton('up', 'Previous post', index > 0 ? shown[index - 1] : null, shown),
    stepButton('down', 'Next post', index >= 0 ? shown[index + 1] : null, shown)
  ]);
  const toolbar = element('div', { className: 'sf-toolbar' }, [
    local ? null : element('a', {
      className: 'sf-open-button', href: post.url, target: '_blank', rel: 'noopener noreferrer', title: 'Open on LinkedIn', ariaLabel: 'Open on LinkedIn'
    }, [icon('open')]),
    iconButton('sf-star-button', 'star', isStarred, isStarred ? 'Remove star' : 'Star',
      async () => { await setStarred(item, !isStarred); await render(); }),
    iconButton('sf-read-button', 'check', isRead, isRead ? 'Mark unread' : 'Mark read',
      async () => { await setRead(item, !isRead); await render(); })
  ].filter(Boolean));
  detail.replaceChildren(element('div', { className: 'sf-topbar' }, [steps, toolbar]), element('article', { className: 'sf-full-post' }, [
    element('h1', { textContent: sourceLine(item, names) }),
    element('p', {
      className: 'sf-full-meta',
      title: timestamp === null
        ? 'The publication date is unavailable.'
        : 'Estimated from LinkedIn information; relative dates and reposts may be imprecise.'
    }, [
      element('span', { className: 'sf-source-badge', textContent: 'in', ariaLabel: 'LinkedIn' }),
      element('span', { textContent: publicationDate(timestamp) })
    ]),
    element('p', { className: 'sf-content', textContent: post.text }),
    element('div', { className: 'sf-actions' }, [link])
  ]));
}

// An arrow to the post above or below in the list; disabled at its ends.
function stepButton(direction, title, target, shown) {
  return element('button', {
    type: 'button', className: `sf-step-${direction}`, title, ariaLabel: title, disabled: !target,
    onclick: () => target && openPost(target, shown)
  }, [icon(direction)]);
}

// A round button with one of Feeder's line icons; on fills the icon, for a
// starred or a read post.
function iconButton(className, iconName, on, title, onclick) {
  const button = element('button', { type: 'button', className, title, ariaLabel: title, onclick }, [icon(iconName)]);
  button.setAttribute('aria-pressed', String(on));
  return button;
}

// Line icons, drawn in the text color, like Feeder's.
const ICONS = {
  star: [['path', { d: 'M12 3.6l2.55 5.17 5.7.83-4.12 4.02.97 5.68L12 16.62l-5.1 2.68.97-5.68L3.75 9.6l5.7-.83z' }]],
  check: [['circle', { cx: '12', cy: '12', r: '8.6' }], ['path', { d: 'M8.4 12.2l2.5 2.5 4.8-5' }]],
  up: [['path', { d: 'M6.5 14.5L12 9l5.5 5.5' }]],
  down: [['path', { d: 'M6.5 9.5L12 15l5.5-5.5' }]],
  // A box with an arrow out of it: open elsewhere.
  open: [['path', { d: 'M14 4.5h5.5V10' }], ['path', { d: 'M19.5 4.5l-8 8' }], ['path', { d: 'M17.5 13.5v5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1h5' }]]
};

function icon(name) {
  const SVG = 'http://www.w3.org/2000/svg';
  const shapes = ICONS[name];
  const svg = document.createElementNS(SVG, 'svg');
  for (const [name, value] of [['class', 'sf-icon'], ['viewBox', '0 0 24 24'], ['aria-hidden', 'true']]) svg.setAttribute(name, value);
  for (const [tag, attributes] of shapes) {
    const shape = document.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attributes)) shape.setAttribute(name, value);
    svg.append(shape);
  }
  return svg;
}

// ---- Start ----

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.posts || changes.people || changes.readKeys || changes.starredKeys)) render();
});
mountNavigation();
render();
scheduleThemeCheck();
