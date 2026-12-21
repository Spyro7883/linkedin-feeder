// Export structural information only; never export names, URLs, post text,
// comments, credentials, or the complete page.
(function (root) {
  const actionPattern = /\b(?:likes this|liked|reacted|commented|reposted|shared)\b|\ba comentat\b|\ba reac[țt]ionat\b|\bha comentado\b/i;
  function inspect(document, people, getPostURL) {
    const cards = [...document.querySelectorAll('article, .feed-shared-update-v2, [data-urn*="urn:li:activity"], [data-id*="urn:li:activity"], [data-test-id="main-feed-activity-card"], main [role="listitem"]')];
    function inView(element) {
      if (!element.getBoundingClientRect) return true;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < (root.innerHeight || Infinity);
    }
    for (const card of cards.filter(inView)) {
      const candidates = [...card.querySelectorAll('p, span, header, div')].filter(el => {
        const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        return inView(el) && text.length > 0 && text.length <= 180 && actionPattern.test(text);
      });
      if (!candidates.length) continue;
      candidates.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
      const header = candidates[0];
      const body = card.querySelector('.feed-shared-update-v2__description, .update-components-text, .feed-shared-text, [class*="update-components-text"], [data-test-id="main-feed-activity-card__commentary"], [data-testid="expandable-text-box"]');
      const ancestors = [];
      let node = header;
      for (let i = 0; node && i < 8; i++, node = node.parentElement) {
        const profileLinks = [...node.querySelectorAll('a[href*="/in/"]')];
        const followed = profileLinks.some(a => {
          try { const source = root.SourceUtils.parseSource(new URL(a.href, 'https://www.linkedin.com').href); return source && people.some(p => p.url === source.url); }
          catch { return false; }
        });
        ancestors.push({ tag: node.tagName.toLowerCase(), role: node.getAttribute('role') || null, profileLinks: profileLinks.length, includesFollowedProfile: followed, postLinks: node.querySelectorAll('a[href*="/feed/update/"], a[href*="/posts/"]').length, textBoxes: node.querySelectorAll('[data-testid="expandable-text-box"]').length });
        if (node === card) break;
      }
      const text = (header.innerText || header.textContent || '').replace(/\s+/g, ' ').trim();
      return {
        kind: /commented|a comentat|ha comentado/i.test(text) ? 'comment' : /reposted|shared/i.test(text) ? 'repost' : 'reaction',
        cardCount: cards.length,
        linkedFollowedSources: people.length,
        detectedByExtension: Boolean(root.Interactions.detect(card, people)),
        hasBody: Boolean(body),
        hasDirectPostLink: Boolean(card.querySelector('a[href*="/feed/update/"], a[href*="/posts/"]')),
        hasPostIdentifierInCommentary: Boolean(card.querySelector('[componentkey*="translatable-commentary"]')),
        hasRecognizedPostURL: typeof getPostURL === 'function' ? Boolean(getPostURL(card)) : null,
        candidateTag: header.tagName.toLowerCase(),
        candidateInsideBody: Boolean(body?.contains(header)),
        ancestors
      };
    }
    return { cardCount: cards.length, linkedFollowedSources: people.length, error: 'No visible interaction header found. Scroll until a followed person’s reaction or comment is visible, then try again.' };
  }
  root.InteractionDiagnostic = { inspect };
})(globalThis);
