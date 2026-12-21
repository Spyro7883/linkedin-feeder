// LinkedIn does not document these ID timestamps. Treat them as estimates:
// an activity ID may refer to a repost rather than the original publication.
(function (root) {
  const EARLIEST = Date.UTC(2013, 0, 1);
  const FUTURE_TOLERANCE = 5 * 60 * 1000;
  function fromPostURL(value, now = Date.now()) {
    if (typeof value !== 'string') return null;
    const match = value.match(/(?:urn:li:(?:activity|share|ugcPost):|[-_/](?:activity|share|ugcPost)-)(\d{19})(?!\d)/i);
    if (!match) return null;
    try {
      const timestamp = Number(BigInt(match[1]) >> 22n);
      return Number.isSafeInteger(timestamp) && timestamp >= EARLIEST && timestamp <= now + FUTURE_TOLERANCE ? timestamp : null;
    } catch { return null; }
  }
  function estimate(post, now = Date.now()) { return fromPostURL(post.url, now); }
  function sorted(posts, now = Date.now()) {
    return posts.map((post, index) => ({ post, timestamp: estimate(post, now), index }))
      .sort((a, b) => {
        if (a.timestamp === null && b.timestamp !== null) return 1;
        if (b.timestamp === null && a.timestamp !== null) return -1;
        return (b.timestamp ?? 0) - (a.timestamp ?? 0) || a.index - b.index;
      });
  }
  const utils = { fromPostURL, estimate, sorted };
  if (typeof module !== 'undefined' && module.exports) module.exports = utils;
  root.PostDate = utils;
})(globalThis);
