// Source backups contain profile/group/company URLs and labels only.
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
  const utils = { create, parse, merge };
  if (typeof module !== 'undefined' && module.exports) {
    root.SourceUtils = root.SourceUtils || require('./source.js');
    module.exports = utils;
  }
  root.SourceBackup = utils;
})(globalThis);
