(function (root) {
  function key(post) { return JSON.stringify([post.authorUrl, post.url]); }
  function latest(posts, people, limit = 50) {
    const active = new Set(people.map(person => person.url));
    return root.PostDate.sorted(posts.filter(post => active.has(post.authorUrl))).slice(0, limit);
  }
  function unread(items, readKeys = {}) {
    return items.reduce((count, item) => count + (readKeys[key(item.post)] ? 0 : 1), 0);
  }
  const utils = { key, latest, unread };
  if (typeof module !== 'undefined' && module.exports) {
    root.PostDate = root.PostDate || require('./post-date.js');
    module.exports = utils;
  }
  root.PostView = utils;
})(globalThis);
