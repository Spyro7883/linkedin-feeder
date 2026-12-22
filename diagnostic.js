// Export structural information only; never export names, URLs, post text,
// comments, credentials, or the complete page.
(function (root) {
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
        return inView(el) && text.length > 0 && text.length <= 180 && root.Interactions.typeOf(text);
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
        kind: { commented: 'comment', reposted: 'repost', reacted: 'reaction' }[root.Interactions.typeOf(text)],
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
  function inspectPost(document, people, posts, getPostURL, location, getPageData) {
    const cards = [...document.querySelectorAll('article, .feed-shared-update-v2, [data-urn*="urn:li:activity"], [data-id*="urn:li:activity"], [data-test-id="main-feed-activity-card"], main [role="listitem"]')];
    const bodySelector = '.feed-shared-update-v2__description, .update-components-text, .feed-shared-text, [class*="update-components-text"], [data-test-id="main-feed-activity-card__commentary"], [data-testid="expandable-text-box"]';
    const visibleArea = element => {
      const rect = element.getBoundingClientRect();
      return Math.max(0, Math.min(rect.bottom, root.innerHeight) - Math.max(rect.top, 0)) * Math.max(0, Math.min(rect.right, root.innerWidth) - Math.max(rect.left, 0));
    };
    const card = cards.filter(el => el.querySelector(bodySelector) && visibleArea(el) > 0)
      .sort((a, b) => visibleArea(b) - visibleArea(a))[0];
    if (!card) return { error: 'No visible post with text found. Bring the post into view and try again.' };
    const parsedPage = root.SourceUtils.parseSource(location.href);
    const isSourcePage = parsedPage && (parsedPage.kind === 'groups' ||
      (parsedPage.kind === 'company' && /\/posts(?:\/|$)/i.test(location.pathname)) ||
      (parsedPage.kind === 'in' && /\/recent-activity\//i.test(location.pathname)));
    const pageSource = isSourcePage ? people.find(p => p.url === parsedPage.url) : null;
    const actor = card.querySelector('.update-components-actor, .feed-shared-actor, [class*="update-components-actor"]');
    const authorLink = (actor || card).querySelector('a[href*="/in/"]');
    let authorSource = null;
    if (authorLink) {
      try { const parsed = root.SourceUtils.parseSource(new URL(authorLink.href, location.href).href); authorSource = parsed && people.find(p => p.url === parsed.url); }
      catch { /* Report the match as unavailable. */ }
    }
    const interaction = root.Interactions.detect(card, people);
    const source = interaction?.person || pageSource || authorSource;
    const postUrl = getPostURL(card);
    const possibleMatches = postUrl && source ? posts.filter(p => p.authorUrl === source.url && root.PostView.identity(p) === root.PostView.identity({ url: postUrl })) : [];
    const top = root.PostView.latest(posts, people);
    const inTop50 = possibleMatches.length ? top.some(item => item.members.includes(possibleMatches[0])) : null;
    return {
      cardCount: cards.length,
      followedSourceMatched: Boolean(source),
      matchedProfilePage: Boolean(pageSource),
      matchedAuthorLink: Boolean(authorSource),
      matchedInteraction: Boolean(interaction),
      hasBody: Boolean(card.querySelector(bodySelector)),
      hasDirectPostLink: Boolean(card.querySelector('a[href*="/feed/update/"], a[href*="/posts/"]')),
      hasPostIdentifierInCommentary: Boolean(card.querySelector('[componentkey*="translatable-commentary"]')),
      ...(typeof getPageData === 'function' ? getPageData(card) : {}),
      savedWithoutLink: posts.filter(p => source && p.authorUrl === source.url && root.PostDate.isLocal(p) && root.PostView.sameText(p.text, card.querySelector(bodySelector)?.innerText)).length,
      hasRecognizedPostURL: Boolean(postUrl),
      matchingSavedRecords: possibleMatches.length,
      appearsInLatest50: inTop50
    };
  }
  root.InteractionDiagnostic = { inspect, inspectPost };
})(globalThis);
