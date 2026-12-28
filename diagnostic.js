// Export structural information only; never export names, URLs, post text,
// comments, credentials, or the complete page.
(function (root) {
  const POST_LINK_SELECTOR = 'a[href*="/feed/update/"], a[href*="/posts/"]';

  function inspect(document, people, getPostURL) {
    const LinkedIn = root.LinkedInPage;
    const cards = [...document.querySelectorAll(LinkedIn.CARD_SELECTOR)];
    function inView(element) {
      if (!element.getBoundingClientRect) return true;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < (root.innerHeight || Infinity);
    }
    for (const card of cards.filter(inView)) {
      const candidates = [...card.querySelectorAll('p, span, header, div')].filter(el => {
        const text = LinkedIn.text(el);
        return inView(el) && text.length > 0 && text.length <= 180 && root.Interactions.typeOf(text);
      });
      if (!candidates.length) continue;
      candidates.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
      const header = candidates[0];
      const body = card.querySelector(LinkedIn.BODY_SELECTOR);
      const ancestors = [];
      let node = header;
      for (let i = 0; node && i < 8; i++, node = node.parentElement) {
        const profileLinks = [...node.querySelectorAll(LinkedIn.PROFILE_LINK_SELECTOR)];
        ancestors.push({
          tag: node.tagName.toLowerCase(),
          role: node.getAttribute('role') || null,
          profileLinks: profileLinks.length,
          includesFollowedProfile: profileLinks.some(link => Boolean(LinkedIn.followedSource(link.href, people, 'https://www.linkedin.com'))),
          postLinks: node.querySelectorAll(POST_LINK_SELECTOR).length,
          textBoxes: node.querySelectorAll('[data-testid="expandable-text-box"]').length
        });
        if (node === card) break;
      }
      return {
        kind: { commented: 'comment', reposted: 'repost', reacted: 'reaction' }[root.Interactions.typeOf(LinkedIn.text(header))],
        cardCount: cards.length,
        linkedFollowedSources: people.length,
        detectedByExtension: Boolean(root.Interactions.detect(card, people)),
        hasBody: Boolean(body),
        hasDirectPostLink: Boolean(card.querySelector(POST_LINK_SELECTOR)),
        hasPostIdentifierInCommentary: Boolean(card.querySelector(LinkedIn.COMMENTARY_SELECTOR)),
        hasRecognizedPostURL: typeof getPostURL === 'function' ? Boolean(getPostURL(card)) : null,
        candidateTag: header.tagName.toLowerCase(),
        candidateInsideBody: Boolean(body?.contains(header)),
        ancestors
      };
    }
    return {
      cardCount: cards.length,
      linkedFollowedSources: people.length,
      error: 'No visible interaction header found. Scroll until a followed person’s reaction or comment is visible, then try again.'
    };
  }

  function inspectPost(document, people, posts, getPostURL, location, getPageData) {
    const LinkedIn = root.LinkedInPage;
    const cards = [...document.querySelectorAll(LinkedIn.CARD_SELECTOR)];
    const visibleArea = element => {
      const rect = element.getBoundingClientRect();
      const height = Math.max(0, Math.min(rect.bottom, root.innerHeight) - Math.max(rect.top, 0));
      const width = Math.max(0, Math.min(rect.right, root.innerWidth) - Math.max(rect.left, 0));
      return height * width;
    };
    const card = cards.filter(el => el.querySelector(LinkedIn.BODY_SELECTOR) && visibleArea(el) > 0)
      .sort((a, b) => visibleArea(b) - visibleArea(a))[0];
    if (!card) return { error: 'No visible post with text found. Bring the post into view and try again.' };
    const listed = LinkedIn.listedSource(location);
    const pageSource = listed ? people.find(p => p.url === listed.url) : null;
    const authorSource = LinkedIn.followedAuthor(card, people, location.href);
    const interaction = root.Interactions.detect(card, people);
    const source = interaction?.person || pageSource || authorSource;
    const postUrl = getPostURL(card);
    const body = card.querySelector(LinkedIn.BODY_SELECTOR);
    const possibleMatches = postUrl && source
      ? posts.filter(p => p.authorUrl === source.url && root.PostView.identity(p) === root.PostView.identity({ url: postUrl }))
      : [];
    // The posts the Feeder panel shows before "Show older posts" is selected.
    const top = root.PostView.latest(posts, people).slice(0, root.PostView.POSTS_PER_PAGE);
    const inTop50 = possibleMatches.length ? top.some(item => item.members.includes(possibleMatches[0])) : null;
    return {
      cardCount: cards.length,
      followedSourceMatched: Boolean(source),
      matchedProfilePage: Boolean(pageSource),
      matchedAuthorLink: Boolean(authorSource),
      matchedInteraction: Boolean(interaction),
      hasBody: Boolean(body),
      hasDirectPostLink: Boolean(card.querySelector(POST_LINK_SELECTOR)),
      hasPostIdentifierInCommentary: Boolean(card.querySelector(LinkedIn.COMMENTARY_SELECTOR)),
      ...(typeof getPageData === 'function' ? getPageData(card) : {}),
      savedWithoutLink: posts.filter(p => source && p.authorUrl === source.url && root.PostDate.isLocal(p) &&
        root.PostView.sameText(p.text, body?.innerText)).length,
      hasRecognizedPostURL: Boolean(postUrl),
      matchingSavedRecords: possibleMatches.length,
      appearsInLatest50: inTop50
    };
  }

  root.InteractionDiagnostic = { inspect, inspectPost };
})(globalThis);
