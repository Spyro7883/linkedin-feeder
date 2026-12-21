// Normalize supported LinkedIn sources without making a network request.
(function (root) {
  function parseSource(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || !['linkedin.com', 'www.linkedin.com'].includes(url.hostname) || url.username || url.password || url.port) return null;
      const match = url.pathname.match(/^\/(in|groups|company)\/([^/]+)(?:\/|$)/i);
      if (!match) return null;
      const kind = match[1].toLowerCase();
      const id = match[2].toLowerCase();
      if (!/^[a-z0-9_%.-]+$/i.test(id)) return null;
      const label = kind === 'groups' ? `Group ${id}` : decodeURIComponent(id).replace(/[-_]+/g, ' ');
      return { kind, url: `https://www.linkedin.com/${kind}/${id}/`, name: label };
    } catch { return null; }
  }
  function scanURL(value) {
    const source = parseSource(value);
    if (!source) return null;
    if (source.kind === 'in') return `${source.url}recent-activity/all/`;
    if (source.kind === 'company') return `${source.url}posts/`;
    return source.url;
  }
  const utils = { parseSource, scanURL };
  if (typeof module !== 'undefined' && module.exports) module.exports = utils;
  root.SourceUtils = utils;
})(globalThis);
