// Backups are JSON files. Version 2 holds the sources, the saved posts, their
// read state and the time of the last check; version 1, written by older
// versions of the extension, holds only the sources. Both can be imported;
// only version 2 is written.
(function (root) {
  const MAX_SOURCES = 5000;
  // Versions 0.9.1 to 0.9.4 kept up to 2000 posts, so a backup may hold more
  // posts than storage keeps now. Importing one keeps only the newest.
  const MAX_BACKUP_POSTS = 2000;
  // Enough for the fullest possible backup: 2000 posts of 4000 characters,
  // each character up to 3 bytes in the file.
  const MAX_BACKUP_SIZE = 25 * 1024 * 1024;
  const MAX_AUTHOR_LENGTH = 200;
  const MAX_DATE_TEXT_LENGTH = 64;
  const INTERACTIONS = ['commented', 'reacted', 'reposted'];

  // ---- Sources ----

  // Check a list of sources and return clean copies, without duplicates.
  function validateSources(input) {
    if (!Array.isArray(input) || input.length > MAX_SOURCES) throw new Error('Invalid source list.');
    const sources = [];
    const seen = new Set();
    for (const entry of input) {
      if (!entry || typeof entry !== 'object' || typeof entry.url !== 'string') throw new Error('Invalid source entry.');
      const source = root.SourceUtils.parseSource(entry.url);
      if (!source) throw new Error('The backup contains an unsupported LinkedIn URL.');
      if (entry.name !== undefined && !isShortText(entry.name, root.SourceUtils.MAX_NAME_LENGTH)) {
        throw new Error('Invalid source name.');
      }
      if (seen.has(source.url)) continue;
      seen.add(source.url);
      sources.push({ ...source, name: entry.name?.trim() || source.name, nameIsPlaceholder: Boolean(entry.nameIsPlaceholder) });
    }
    return sources;
  }

  // Add the imported sources that are not on the list yet.
  function mergeSources(existing, incoming) {
    const current = validateSources(existing);
    const result = [...current];
    const seen = new Set(current.map(source => source.url));
    for (const source of validateSources(incoming)) {
      if (seen.has(source.url)) continue;
      seen.add(source.url);
      result.push(source);
    }
    return { sources: result, added: result.length - current.length };
  }

  // ---- Posts ----

  // An imported list must be valid as a whole.
  function validatePosts(input) {
    if (!Array.isArray(input) || input.length > MAX_BACKUP_POSTS) throw new Error('Invalid post list.');
    return input.map(validatePost);
  }

  // One damaged record in storage must not block every backup and import:
  // skip it. Imported files are still validated strictly.
  function usablePosts(input) {
    const entries = Array.isArray(input) ? input : [];
    return entries.flatMap(entry => {
      try { return [validatePost(entry)]; } catch { return []; }
    });
  }

  // Check one post and return a clean copy with only the known fields.
  function validatePost(post) {
    if (!post || typeof post !== 'object' || Array.isArray(post)) throw new Error('Invalid post.');
    const source = root.SourceUtils.parseSource(post.authorUrl);
    const url = parsePostURL(post.url);
    if (!source || !isPostAddress(url)) throw new Error('Invalid LinkedIn post.');
    if (!hasValidContents(post)) throw new Error('Invalid post contents.');
    if (!isValidDate(post.publishedAtApprox)) throw new Error('Invalid publication date.');
    return {
      url: post.url,
      author: post.author,
      authorUrl: source.url,
      interaction: post.interaction || null,
      sourceActivity: Boolean(post.sourceActivity),
      text: post.text,
      ...(post.capturedAt ? { capturedAt: post.capturedAt } : {}),
      ...(post.publishedAtApprox == null ? {} : { publishedAtApprox: post.publishedAtApprox })
    };
  }

  function parsePostURL(value) {
    try { return new URL(value); } catch { throw new Error('Invalid post URL.'); }
  }

  // A link to a LinkedIn post, or the local key of a post saved without one:
  // https://www.linkedin.com/feed/#local-<16 hexadecimal digits>.
  function isPostAddress(url) {
    const onLinkedIn = url.protocol === 'https:' && ['linkedin.com', 'www.linkedin.com'].includes(url.hostname) &&
      !url.username && !url.password && !url.port;
    const isPostLink = /^\/(feed\/update|posts)\//i.test(url.pathname);
    const isLocalKey = url.hostname === 'www.linkedin.com' && url.pathname === '/feed/' && !url.search &&
      /^#local-[0-9a-f]{16}$/i.test(url.hash);
    return onLinkedIn && (isPostLink || isLocalKey);
  }

  function isShortText(value, maxLength) {
    return typeof value === 'string' && value.length <= maxLength;
  }

  function hasValidContents(post) {
    return isShortText(post.text, root.PostView.MAX_TEXT_LENGTH) &&
      isShortText(post.author, MAX_AUTHOR_LENGTH) &&
      (post.interaction == null || INTERACTIONS.includes(post.interaction)) &&
      (post.capturedAt == null || isShortText(post.capturedAt, MAX_DATE_TEXT_LENGTH));
  }

  // The estimated publication time, in milliseconds since 1970, is optional.
  function isValidDate(value) {
    return value == null || (Number.isSafeInteger(value) && value >= 0);
  }

  // ---- Read state and last check ----

  // The read state (or the stars) of the given posts only.
  function validateReadKeys(input, posts, what = 'read state') {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error(`Invalid ${what}.`);
    const result = {};
    for (const post of posts) {
      const key = root.PostView.key(post);
      if (Object.hasOwn(input, key) && input[key] === true) result[key] = true;
    }
    return result;
  }

  // Restoring the last check time avoids an extra check after each reinstall.
  function validScanTime(value) {
    return Number.isSafeInteger(value) && value > 0 && value <= Date.now() ? value : 0;
  }

  // ---- Backup files ----

  // A backup of the extension's current storage.
  function create({ people = [], posts = [], readKeys = {}, starredKeys = {}, lastScanAt = 0 }) {
    const validPosts = usablePosts(posts).slice(0, MAX_BACKUP_POSTS);
    return {
      format: 'linkedin-feeder-backup',
      version: 2,
      exportedAt: new Date().toISOString(),
      sources: validateSources(people),
      posts: validPosts,
      readKeys: validateReadKeys(readKeys, validPosts),
      starredKeys: validateReadKeys(starredKeys, validPosts, 'stars'),
      lastScanAt: validScanTime(lastScanAt)
    };
  }

  // Read a backup file of either version. Throws if anything in it is invalid.
  function parse(text) {
    if (typeof text !== 'string' || text.length > MAX_BACKUP_SIZE) throw new Error('Backup is too large or invalid.');
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('The backup is not valid JSON.'); }
    if (data?.format === 'linkedin-feeder-sources' && data.version === 1) {
      return { sources: validateSources(data.sources), posts: [], readKeys: {}, starredKeys: {}, lastScanAt: 0 };
    }
    if (data?.format !== 'linkedin-feeder-backup' || data.version !== 2) throw new Error('Unsupported backup format.');
    const posts = validatePosts(data.posts);
    return {
      sources: validateSources(data.sources),
      posts,
      readKeys: validateReadKeys(data.readKeys, posts),
      // Backups made before posts could be starred have none.
      starredKeys: data.starredKeys === undefined ? {} : validateReadKeys(data.starredKeys, posts, 'stars'),
      lastScanAt: validScanTime(data.lastScanAt)
    };
  }

  // Add an imported backup to the current storage. Nothing already saved is
  // replaced: existing sources and posts keep their names, text, read state
  // and stars.
  function merge(current, incoming) {
    const sources = mergeSources(current.people || [], incoming.sources);
    const currentPosts = usablePosts(current.posts);
    const seen = new Set(currentPosts.map(root.PostView.key));
    const addedPosts = [];
    for (const post of validatePosts(incoming.posts)) {
      const key = root.PostView.key(post);
      if (seen.has(key)) continue;
      seen.add(key);
      addedPosts.push(post);
    }
    // Existing posts keep their current read state and star, even none;
    // imported posts take those saved in the backup.
    const readKeys = {
      ...validateReadKeys(current.readKeys || {}, currentPosts),
      ...validateReadKeys(incoming.readKeys, addedPosts)
    };
    const starredKeys = {
      ...validateReadKeys(current.starredKeys || {}, currentPosts, 'stars'),
      ...validateReadKeys(incoming.starredKeys || {}, addedPosts, 'stars')
    };
    // When there are too many, the oldest are dropped, imported or not;
    // starred posts are kept.
    const posts = root.PostView.keepNewest([...currentPosts, ...addedPosts], undefined, starredKeys);
    return {
      people: sources.sources,
      posts,
      readKeys: validateReadKeys(readKeys, posts),
      starredKeys: validateReadKeys(starredKeys, posts, 'stars'),
      lastScanAt: Math.max(validScanTime(current.lastScanAt), validScanTime(incoming.lastScanAt)),
      addedSources: sources.added,
      addedPosts: addedPosts.filter(post => posts.includes(post)).length
    };
  }

  const utils = { create, parse, merge, mergeSources, MAX_BACKUP_POSTS, MAX_BACKUP_SIZE };
  if (typeof module !== 'undefined' && module.exports) {
    root.SourceUtils = root.SourceUtils || require('./source.js');
    root.PostView = root.PostView || require('./post-view.js');
    module.exports = utils;
  }
  root.SourceBackup = utils;
})(globalThis);
