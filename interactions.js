// Identify a followed member only from a short activity header, not a mention
// inside a post or comment. LinkedIn may display different or localized markup.
(function (root) {
  // \b treats accented letters as punctuation, so end Spanish verbs explicitly.
  const patterns = [
    { type: 'commented', re: /\bcommented\b|\ba comentat\b|\bcoment[oó](?!\p{L})|\bhan? comentado\b/iu },
    { type: 'reacted', re: /\b(?:liked|reacted|celebrated|supported|loved)\b|\b(?:like|love|celebrate|support)s? this\b|\bfinds? this (?:insightful|funny|interesting)\b|\ba reac[țt]ionat\b|\bme gusta\b|\breaccion[oó](?!\p{L})|\bhan? reaccionado\b|\bles? (?:gusta|encanta)\b/iu },
    { type: 'reposted', re: /\b(?:reposted|shared)\b|\ba redistribuit\b|\bcomparti[oó](?!\p{L})|\bhan? compartido\b/iu }
  ];
  function typeOf(text) { return patterns.find(p => p.re.test(text))?.type || null; }
  function detect(card, people) {
    const body = card.querySelector?.('.feed-shared-update-v2__description, .update-components-text, .feed-shared-text, [class*="update-components-text"], [data-test-id="main-feed-activity-card__commentary"], [data-testid="expandable-text-box"]');
    const headers = card.querySelectorAll('p, header, .update-components-header, .feed-shared-update-v2__update-header');
    for (const header of Array.from(headers).slice(0, 12)) {
      // Only headers before the post body are trustworthy as social context.
      // A linked person's name inside the text or comments is not evidence.
      if (body && (body.contains(header) || !(header.compareDocumentPosition(body) & 4))) continue;
      const text = (header.innerText || header.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text || text.length > 200) continue;
      const type = typeOf(text);
      if (!type) continue;
      const links = header.querySelectorAll('a[href*="/in/"]');
      for (const link of links) {
        try {
          const parsed = root.SourceUtils.parseSource(new URL(link.href, 'https://www.linkedin.com').href);
          const person = parsed && people.find(p => p.url === parsed.url);
          if (person) return { type, person };
        } catch { /* Ignore malformed links. */ }
      }
    }
    return null;
  }
  const utils = { detect, typeOf };
  if (typeof module !== 'undefined' && module.exports) {
    root.SourceUtils = root.SourceUtils || require('./source.js');
    module.exports = utils;
  }
  root.Interactions = utils;
})(globalThis);
