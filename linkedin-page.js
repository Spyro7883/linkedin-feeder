// What the extension looks for on a LinkedIn page. LinkedIn changes its markup
// often, so everything that several scripts need to recognize lives here.
(function (root) {
  // An element holding one post (a "card") in a feed or activity list.
  const CARD_SELECTOR = [
    'article',
    '.feed-shared-update-v2',
    '[data-urn*="urn:li:activity"]',
    '[data-urn*="urn:li:ugcPost"]',
    '[data-id*="urn:li:activity"]',
    '[data-test-id="main-feed-activity-card"]',
    'main [role="listitem"]'
  ].join(', ');

  // The text of the post inside a card.
  const BODY_SELECTOR = [
    '.feed-shared-update-v2__description',
    '.update-components-text',
    '.feed-shared-text',
    '[class*="update-components-text"]',
    '[data-test-id="main-feed-activity-card__commentary"]',
    '[data-testid="expandable-text-box"]'
  ].join(', ');

  // The name and picture of the author at the top of a card.
  const ACTOR_SELECTOR = '.update-components-actor, .feed-shared-actor, [class*="update-components-actor"]';

  // The post text in newer cards. Its component key can contain the post ID.
  const COMMENTARY_SELECTOR = '[componentkey*="translatable-commentary"]';

  const PROFILE_LINK_SELECTOR = 'a[href*="/in/"]';

  // The text of a short element, such as a header, on one line.
  function text(element) {
    return (element.innerText || element.textContent || '').replace(/\s+/g, ' ').trim();
  }

  // The followed source that a profile link points to, or null.
  function followedSource(href, people, base) {
    try {
      const source = root.SourceUtils.parseSource(new URL(href, base).href);
      return (source && people.find(person => person.url === source.url)) || null;
    } catch {
      return null; // A malformed link points to nobody.
    }
  }

  // The followed person linked as the author of a card, or null.
  function followedAuthor(card, people, base) {
    const actor = card.querySelector(ACTOR_SELECTOR);
    const link = (actor || card).querySelector(PROFILE_LINK_SELECTOR);
    return link ? followedSource(link.href, people, base) : null;
  }

  // The source whose own posts this page lists: a group, a company's Posts tab
  // or a profile's activity. Null on any other page, such as the home feed.
  function listedSource(location) {
    const page = root.SourceUtils.parseSource(location.href);
    if (!page) return null;
    const listsPosts = page.kind === 'groups' ||
      (page.kind === 'company' && /\/posts(?:\/|$)/i.test(location.pathname)) ||
      (page.kind === 'in' && /\/recent-activity\//i.test(location.pathname));
    return listsPosts ? page : null;
  }

  const utils = {
    CARD_SELECTOR, BODY_SELECTOR, ACTOR_SELECTOR, COMMENTARY_SELECTOR, PROFILE_LINK_SELECTOR,
    text, followedSource, followedAuthor, listedSource
  };
  if (typeof module !== 'undefined' && module.exports) {
    root.SourceUtils = root.SourceUtils || require('./source.js');
    module.exports = utils;
  }
  root.LinkedInPage = utils;
})(globalThis);
