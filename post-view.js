(function (root) {
  function key(post) { return JSON.stringify(post.interaction ? [post.authorUrl, post.url, post.interaction] : [post.authorUrl, post.url]); }
  function identity(post) {
    const raw = typeof post.url === 'string' ? post.url : '';
    if (root.PostDate.isLocal(post)) return raw;
    const match = raw.match(/(?:urn:li:(activity|share|ugcPost):|[-_/](activity|share|ugcPost)-)(\d{19})(?!\d)/i);
    if (match) return `${(match[1] || match[2]).toLowerCase()}:${match[3]}`;
    try { const url = new URL(raw); url.search = ''; url.hash = ''; return url.href.replace(/\/$/, ''); }
    catch { return raw; }
  }
  function latest(posts, people, limit = 50) {
    const active = new Set(people.map(person => person.url));
    const grouped = new Map();
    for (const item of root.PostDate.sorted(posts.filter(post => active.has(post.authorUrl)))) {
      const id = identity(item.post);
      const existing = grouped.get(id);
      if (!existing) grouped.set(id, { ...item, id, members: [item.post] });
      else {
        existing.members.push(item.post);
        if ((item.post.text || '').length > (existing.post.text || '').length) existing.post = item.post;
        if (existing.timestamp === null && item.timestamp !== null) existing.timestamp = item.timestamp;
      }
    }
    return [...grouped.values()].slice(0, limit);
  }
  function isRead(item, readKeys = {}) { return item.members.every(post => Boolean(readKeys[key(post)])); }
  function unread(items, readKeys = {}) {
    return items.reduce((count, item) => count + (isRead(item, readKeys) ? 0 : 1), 0);
  }
  const utils = { key, identity, latest, isRead, unread };
  if (typeof module !== 'undefined' && module.exports) {
    root.PostDate = root.PostDate || require('./post-date.js');
    module.exports = utils;
  }
  root.PostView = utils;
})(globalThis);
