// Version 1 backups contain sources; version 2 also contains posts and read state.
(function (root) {
  const MAX_SOURCES = 5000;
  function validateSources(input) {
    if (!Array.isArray(input) || input.length > MAX_SOURCES) throw new Error('Invalid source list.');
    const sources = [];
    const seen = new Set();
    for (const entry of input) {
      if (!entry || typeof entry !== 'object' || typeof entry.url !== 'string') throw new Error('Invalid source entry.');
      const source = root.SourceUtils.parseSource(entry.url);
      if (!source) throw new Error('The backup contains an unsupported LinkedIn URL.');
      if (entry.name !== undefined && (typeof entry.name !== 'string' || entry.name.length > 120)) throw new Error('Invalid source name.');
      if (seen.has(source.url)) continue;
      seen.add(source.url);
      sources.push({ ...source, name: entry.name?.trim() || source.name, nameIsPlaceholder: Boolean(entry.nameIsPlaceholder) });
    }
    return sources;
  }
  function create(people) {
    return { format: 'linkedin-feeder-sources', version: 1, exportedAt: new Date().toISOString(), sources: validateSources(people) };
  }
  function parse(text) {
    if (typeof text !== 'string' || text.length > 1048576) throw new Error('Backup is too large or invalid.');
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('The backup is not valid JSON.'); }
    if (!data || data.format !== 'linkedin-feeder-sources' || data.version !== 1) throw new Error('Unsupported backup format.');
    return validateSources(data.sources);
  }
  function merge(existing, incoming) {
    const current = validateSources(existing);
    const additions = validateSources(incoming);
    const seen = new Set(current.map(source => source.url));
    const result = [...current];
    for (const source of additions) if (!seen.has(source.url)) { seen.add(source.url); result.push(source); }
    return { sources: result, added: result.length - current.length };
  }
  const MAX_BACKUP_SIZE = 10 * 1024 * 1024;
  function validatePosts(input) {
    if (!Array.isArray(input) || input.length > root.PostView.MAX_SAVED_POSTS) throw new Error('Invalid post list.');
    return input.map(validatePost);
  }
  // One damaged record in storage must not block every backup and import.
  // Imported files are still validated strictly.
  function usable(input, validate) {
    return (Array.isArray(input) ? input : []).flatMap(entry => { try { return [validate(entry)]; } catch { return []; } });
  }
  function validatePost(post) {
      if (!post || typeof post !== 'object' || Array.isArray(post)) throw new Error('Invalid post.');
      const source = root.SourceUtils.parseSource(post.authorUrl);
      let url;
      try { url = new URL(post.url); } catch { throw new Error('Invalid post URL.'); }
      const localMarker = url.hostname === 'www.linkedin.com' && url.pathname === '/feed/' && !url.search && /^#local-[0-9a-f]{16}$/i.test(url.hash);
      if (!source || url.protocol !== 'https:' || !['linkedin.com', 'www.linkedin.com'].includes(url.hostname) || url.username || url.password || url.port || !(localMarker || /^\/(feed\/update|posts)\//i.test(url.pathname))) throw new Error('Invalid LinkedIn post.');
      if (typeof post.text !== 'string' || post.text.length > 4000 || typeof post.author !== 'string' || post.author.length > 200 || (post.interaction != null && !['commented', 'reacted', 'reposted'].includes(post.interaction)) || (post.capturedAt != null && (typeof post.capturedAt !== 'string' || post.capturedAt.length > 64))) throw new Error('Invalid post contents.');
      if (post.publishedAtApprox != null && (!Number.isSafeInteger(post.publishedAtApprox) || post.publishedAtApprox < 0)) throw new Error('Invalid publication date.');
      return { url: post.url, author: post.author, authorUrl: source.url, interaction: post.interaction || null, sourceActivity: Boolean(post.sourceActivity), text: post.text, ...(post.capturedAt ? { capturedAt: post.capturedAt } : {}), ...(post.publishedAtApprox == null ? {} : { publishedAtApprox: post.publishedAtApprox }) };
  }
  function validateReadKeys(input, posts) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid read state.');
    const result = {};
    for (const post of posts) {
      const key = root.PostView.key(post);
      if (Object.hasOwn(input, key) && input[key] === true) result[key] = true;
    }
    return result;
  }
  // Restoring the last check time avoids an extra check after each reinstall.
  function validScanTime(value) { return Number.isSafeInteger(value) && value > 0 && value <= Date.now() ? value : 0; }
  function createFull({ people = [], posts = [], readKeys = {}, lastScanAt = 0 }) {
    const validPosts = usable(posts, validatePost).slice(0, root.PostView.MAX_SAVED_POSTS);
    return { format: 'linkedin-feeder-backup', version: 2, exportedAt: new Date().toISOString(), sources: validateSources(people), posts: validPosts, readKeys: validateReadKeys(readKeys, validPosts), lastScanAt: validScanTime(lastScanAt) };
  }
  function parseFull(text) {
    if (typeof text !== 'string' || text.length > MAX_BACKUP_SIZE) throw new Error('Backup is too large or invalid.');
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('The backup is not valid JSON.'); }
    if (data?.format === 'linkedin-feeder-sources' && data.version === 1) return { sources: validateSources(data.sources), posts: [], readKeys: {}, lastScanAt: 0 };
    if (data?.format !== 'linkedin-feeder-backup' || data.version !== 2) throw new Error('Unsupported backup format.');
    const posts = validatePosts(data.posts);
    return { sources: validateSources(data.sources), posts, readKeys: validateReadKeys(data.readKeys, posts), lastScanAt: validScanTime(data.lastScanAt) };
  }
  function mergeFull(current, incoming) {
    const sourceResult = merge(current.people || [], incoming.sources);
    const currentPosts = usable(current.posts, validatePost);
    const incomingPosts = validatePosts(incoming.posts);
    const seen = new Set(currentPosts.map(root.PostView.key));
    const addedPosts = [];
    for (const post of incomingPosts) if (!seen.has(root.PostView.key(post))) { seen.add(root.PostView.key(post)); addedPosts.push(post); }
    const posts = root.PostView.keepNewest([...currentPosts, ...addedPosts]);
    // Existing posts retain their current read/unread state, including unread.
    const readKeys = validateReadKeys(current.readKeys || {}, currentPosts);
    Object.assign(readKeys, validateReadKeys(incoming.readKeys, addedPosts));
    return { people: sourceResult.sources, posts, readKeys: validateReadKeys(readKeys, posts), lastScanAt: Math.max(validScanTime(current.lastScanAt), validScanTime(incoming.lastScanAt)), addedSources: sourceResult.added, addedPosts: addedPosts.filter(post => posts.includes(post)).length };
  }
  const utils = { create, parse, merge, createFull, parseFull, mergeFull, MAX_BACKUP_SIZE };
  if (typeof module !== 'undefined' && module.exports) {
    root.SourceUtils = root.SourceUtils || require('./source.js');
    root.PostView = root.PostView || require('./post-view.js');
    module.exports = utils;
  }
  root.SourceBackup = utils;
})(globalThis);
