(function (root) {
  // Storage keeps at most this many posts, the newest by publication date.
  const MAX_SAVED_POSTS = 500;
  // The Feeder panel shows this many posts at first, then this many more each
  // time "Show older posts" is selected.
  const POSTS_PER_PAGE = 50;
  // The longest post text that is saved.
  const MAX_TEXT_LENGTH = 4000;
  // One saved record: the same post can be saved once per followed source and
  // interaction. Read state is stored under this key, so its format must stay.
  function key(post) {
    return JSON.stringify(post.interaction ? [post.authorUrl, post.url, post.interaction] : [post.authorUrl, post.url]);
  }
  // The post itself, whoever it was saved for.
  function identity(post) {
    const raw = typeof post.url === 'string' ? post.url : '';
    if (root.PostDate.isLocal(post)) return raw;
    const id = root.PostDate.findPostId(raw);
    if (id) return `${id.type}:${id.digits}`;
    try { const url = new URL(raw); url.search = ''; url.hash = ''; return url.href.replace(/\/$/, ''); }
    catch { return raw; }
  }
  // LinkedIn's expand button is part of the text box, so its label can end up
  // in the captured text. Remove it to keep one version of each post.
  function cleanText(text) {
    return (text || '').trim().replace(/\s*(?:…|\.\.\.)\s*(?:(?:see )?more|(?:vezi )?mai mult(?:e)?|(?:ver )?más)$/i, '').trim();
  }
  // Comparing texts normalizes the same saved posts again and again. The cache
  // holds every saved post and the posts found on a page; when it is smaller
  // than the saved list, it is emptied constantly and grouping is slow.
  const normalizedCache = new Map();
  const MAX_CACHED_TEXTS = 2 * MAX_SAVED_POSTS;
  function normalized(text) {
    let value = normalizedCache.get(text);
    if (value === undefined) {
      value = cleanText(text).replace(/\s+/g, ' ');
      if (normalizedCache.size > MAX_CACHED_TEXTS) normalizedCache.clear();
      normalizedCache.set(text, value);
    }
    return value;
  }
  // Used only when at least one copy has no LinkedIn ID. A shortened copy must
  // be long enough for its beginning to identify the post.
  function sameText(first, second) {
    const a = normalized(first), b = normalized(second);
    const [short, long] = a.length <= b.length ? [a, b] : [b, a];
    return short.length >= 20 && (short === long || (short.length >= 60 && long.startsWith(short)));
  }
  // Drop the oldest posts when storage is full, whatever order they were found
  // in. Without a publication date, use the time the post was saved. A
  // reaction or comment is as recent as the later of the post and the time it
  // was found: a followed person can react today to a post from last year.
  // Starred posts (starredKeys) are kept first, however old.
  function keepNewest(posts, limit = MAX_SAVED_POSTS, starredKeys = {}) {
    if (posts.length <= limit) return posts;
    const age = post => {
      const found = Date.parse(post.capturedAt) || 0;
      const published = root.PostDate.estimate(post);
      return post.interaction ? Math.max(published ?? 0, found) : published ?? found;
    };
    const starred = post => Boolean(starredKeys[key(post)]);
    const kept = new Set(posts.map((post, index) => ({ index, time: age(post), starred: starred(post) }))
      .sort((a, b) => b.starred - a.starred || b.time - a.time || a.index - b.index)
      .slice(0, limit).map(item => item.index));
    return posts.filter((_, index) => kept.has(index));
  }
  // The posts of the followed sources, newest first. The copies of one post,
  // saved for several sources or interactions, are grouped together.
  function latest(posts, people) {
    const active = new Set(people.map(person => person.url));
    const grouped = new Map(); // By post identity; a group can have two.
    const groups = [];
    // Groups that started without a LinkedIn ID. A group never gets back a
    // local link once it has a real one, so only these can match a post with
    // an ID by text. Searching every group instead is slow with many posts.
    const localGroups = [];
    for (const item of root.PostDate.sorted(posts.filter(post => active.has(post.authorUrl)))) {
      const id = identity(item.post);
      const local = root.PostDate.isLocal(item.post);
      // Distinct LinkedIn IDs are never merged by text: they may be reposts.
      const existing = grouped.get(id) || (local ? groups : localGroups).find(group =>
        (local || root.PostDate.isLocal(group.post)) && sameText(group.post.text, item.post.text));
      if (!existing) {
        const group = { ...item, id, members: [item.post] };
        grouped.set(id, group);
        groups.push(group);
        if (local) localGroups.push(group);
      } else {
        existing.members.push(item.post);
        const url = root.PostDate.isLocal(existing.post) ? item.post.url : existing.post.url;
        if (root.PostDate.isLocal(existing.post) && !local) { existing.id = id; grouped.set(id, existing); }
        const longer = (item.post.text || '').length > (existing.post.text || '').length ? item.post : existing.post;
        existing.post = longer.url === url ? longer : { ...longer, url };
        if (existing.timestamp === null && item.timestamp !== null) existing.timestamp = item.timestamp;
      }
    }
    return groups;
  }
  // Opening a post once is enough. Another copy or interaction found later must
  // not turn it into a new notification.
  function isRead(item, readKeys = {}) { return item.members.some(post => Boolean(readKeys[key(post)])); }
  // Starring any copy of a post stars the post.
  function isStarred(item, starredKeys = {}) { return item.members.some(post => Boolean(starredKeys[key(post)])); }
  function unread(items, readKeys = {}) {
    return items.reduce((count, item) => count + (isRead(item, readKeys) ? 0 : 1), 0);
  }
  const utils = { MAX_SAVED_POSTS, POSTS_PER_PAGE, MAX_TEXT_LENGTH, key, identity, latest, isRead, isStarred, unread, cleanText, sameText, keepNewest };
  if (typeof module !== 'undefined' && module.exports) {
    root.PostDate = root.PostDate || require('./post-date.js');
    module.exports = utils;
  }
  root.PostView = utils;
})(globalThis);
