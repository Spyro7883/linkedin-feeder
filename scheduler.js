// When background checks run and how many pages each one opens.
//
// Checks are spread out instead of running every source every day: each source
// is checked about every three days, a session opens at most six pages and a
// day at most twelve, whatever the length of the list. A list longer than the
// daily limit allows is not checked faster; the sources stay due and the cycle
// becomes longer on its own.
//
// Everything here is a plain function taking the current time and, where a
// choice is spread out, a random source, so the schedule can be tested without
// a browser.
(function (root) {
  const MINUTE_MS = 60 * 1000;
  const HOUR_MS = 60 * MINUTE_MS;
  const DAY_MS = 24 * HOUR_MS;

  // How often one source is checked, and by how much that varies, so the
  // whole list does not come due on the same day.
  const CYCLE_MS = 3 * DAY_MS;
  const CYCLE_JITTER_MS = 12 * HOUR_MS; // 2.5 to 3.5 days.
  // The home feed is checked on its own, every three to four days.
  const FEED_CYCLE_MS = 3 * DAY_MS;
  const FEED_SPREAD_MS = DAY_MS;

  // Hard limits. A page is one address opened in a check tab: a profile has
  // three (posts, reactions, comments), a group or company one, the feed one.
  const DAILY_PAGE_LIMIT = 12;
  const SESSION_PAGE_LIMIT = 6;

  // Checks run only between these local hours.
  const WINDOW_START_HOUR = 8;
  const WINDOW_END_HOUR = 23;

  // Between two pages of a session. Chrome does not run an alarm sooner than
  // 30 seconds, so the shortest pause is its floor.
  const PAGE_PAUSE_MIN_MS = 30 * 1000;
  const PAGE_PAUSE_MAX_MS = 90 * 1000;

  // Between two sessions, so a day holds about two of them.
  const SESSION_GAP_MIN_MS = 2 * HOUR_MS;
  const SESSION_GAP_MAX_MS = 5 * HOUR_MS;

  // After the browser starts, nothing runs at once.
  const RESTART_DELAY_MIN_MS = 2 * MINUTE_MS;
  const RESTART_DELAY_MAX_MS = 10 * MINUTE_MS;

  // LinkedIn asking to sign in or checking the account stops every check for
  // this long. Only the user pressing "Check now" after it ends starts again.
  const COOLDOWN_MS = 72 * HOUR_MS;

  // A source checked this recently is left alone, even when something else
  // made it due again, such as a restored backup.
  const MIN_RECHECK_MS = DAY_MS;

  // A session is put off while the user is on LinkedIn themselves.
  const MANUAL_ACTIVITY_MS = 10 * MINUTE_MS;

  const FEED_URL = 'https://www.linkedin.com/feed/';

  // ---- Time ----

  // The local day a moment falls in, for the daily page count.
  function dayKey(now) {
    const date = new Date(now);
    return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
  }

  function inWindow(now) {
    const hour = new Date(now).getHours();
    return hour >= WINDOW_START_HOUR && hour < WINDOW_END_HOUR;
  }

  // A number between min and max. rng returns 0 to 1, as Math.random does.
  function between(rng, min, max) {
    return min + (max - min) * rng();
  }

  // ---- The daily count ----

  // The count resets at local midnight: a count saved under another day is 0.
  function pagesToday(scheduler = {}, now = Date.now()) {
    return scheduler.pagesDayKey === dayKey(now) ? scheduler.pagesToday || 0 : 0;
  }

  function dailyRemaining(scheduler = {}, now = Date.now()) {
    return Math.max(0, DAILY_PAGE_LIMIT - pagesToday(scheduler, now));
  }

  // The count after one more page, with the day it belongs to.
  function countPage(scheduler = {}, now = Date.now()) {
    return { pagesToday: pagesToday(scheduler, now) + 1, pagesDayKey: dayKey(now) };
  }

  // ---- Sources ----

  function isProfile(source) {
    return root.SourceUtils.parseSource(source.url)?.kind === 'in';
  }

  // How many pages checking this source opens.
  function pageCost(source) {
    return isProfile(source) ? root.SourceUtils.ACTIVITY_TABS.length : 1;
  }

  // The pages of one source, in order. The last one carries the source's
  // address, so a finished source can be marked as checked only once all of
  // its pages are done.
  function sourcePages(source) {
    if (!isProfile(source)) return [{ name: source.name, url: source.url, checked: source.url }];
    const tabs = root.SourceUtils.ACTIVITY_TABS;
    return tabs.map((tab, index) => ({
      name: tab === 'all' ? source.name : `${source.name} (${tab})`,
      url: source.url,
      tab,
      ...(index === tabs.length - 1 ? { checked: source.url } : {})
    }));
  }

  function feedPage() {
    return { name: 'LinkedIn home feed', url: FEED_URL, kind: 'home', feed: true };
  }

  // The sources to check now, the ones waiting longest first. A source with no
  // schedule yet counts as due; spreadSchedule gives it one before any check.
  // With anyDue, a source not yet due is included as well, for a check the
  // user asks for by hand; one checked within the last day never is.
  function dueSources(people, now = Date.now(), { anyDue = false } = {}) {
    return people
      .filter(source => (anyDue || (source.nextDueAt || 0) <= now) &&
        now - (source.lastCheckedAt || 0) >= MIN_RECHECK_MS)
      .sort((a, b) => (a.lastCheckedAt || 0) - (b.lastCheckedAt || 0));
  }

  // The feed is due only once it has been scheduled. Treating an unset time as
  // due would make the feed the very first thing a new list checks.
  function feedIsDue(scheduler = {}, now = Date.now()) {
    return scheduler.feedDueAt > 0 && scheduler.feedDueAt <= now;
  }

  // ---- Building a session ----

  // The pages of the next session: the home feed on its own when it is due,
  // otherwise the due sources, longest waiting first, until the session or the
  // day is full. A source too large for what is left of the budget is passed
  // over rather than splitting it, so its three pages stay together; it is
  // still the oldest, so the next session starts with it.
  // anyDue is for a check the user asks for when nothing is due: it takes the
  // sources waiting longest, within the same limits.
  function buildSession(people, scheduler = {}, now = Date.now(), { anyDue = false } = {}) {
    const budget = Math.min(SESSION_PAGE_LIMIT, dailyRemaining(scheduler, now));
    if (budget <= 0 || !people.length) return [];
    // The feed shows what followed people interacted with, so it is only
    // worth opening when a profile is followed.
    if (feedIsDue(scheduler, now) && people.some(isProfile)) return [feedPage()];
    const pages = [];
    let used = 0;
    for (const source of dueSources(people, now, { anyDue })) {
      const cost = pageCost(source);
      if (used + cost > budget) continue;
      pages.push(...sourcePages(source));
      used += cost;
      if (used >= budget) break;
    }
    return pages;
  }

  // How many screens to load on one page: a source page shows recent posts
  // near the top, the feed needs a little more.
  function screensFor(kind, rng = Math.random) {
    return kind === 'home' ? 2 + Math.floor(rng() * 2) : 1 + Math.floor(rng() * 2);
  }

  // ---- The next times ----

  function pagePauseMs(rng = Math.random) {
    return Math.round(between(rng, PAGE_PAUSE_MIN_MS, PAGE_PAUSE_MAX_MS));
  }

  function nextSessionAt(now = Date.now(), rng = Math.random) {
    return now + Math.round(between(rng, SESSION_GAP_MIN_MS, SESSION_GAP_MAX_MS));
  }

  function restartDelayMs(rng = Math.random) {
    return Math.round(between(rng, RESTART_DELAY_MIN_MS, RESTART_DELAY_MAX_MS));
  }

  // When a source just checked comes due again.
  function nextDueAt(now = Date.now(), rng = Math.random) {
    return now + CYCLE_MS + Math.round(between(rng, -CYCLE_JITTER_MS, CYCLE_JITTER_MS));
  }

  function nextFeedDueAt(now = Date.now(), rng = Math.random) {
    return now + FEED_CYCLE_MS + Math.round(rng() * FEED_SPREAD_MS);
  }

  function cooldownUntil(now = Date.now()) {
    return now + COOLDOWN_MS;
  }

  // A list with no schedule, after an update, a first run or a restored
  // backup, would otherwise be checked all at once. Give each source a first
  // due time spread over one cycle, the ones checked longest ago first.
  // Returns the new list, or null when every source already has one.
  function spreadSchedule(people, now = Date.now(), rng = Math.random) {
    const waiting = people.filter(source => !source.nextDueAt);
    if (!waiting.length) return null;
    const order = [...waiting].sort((a, b) => (a.lastCheckedAt || 0) - (b.lastCheckedAt || 0));
    const step = CYCLE_MS / order.length;
    const due = new Map(order.map((source, index) => [source.url, now + Math.round(index * step + rng() * step)]));
    return people.map(source => due.has(source.url) ? { ...source, nextDueAt: due.get(source.url) } : source);
  }

  // The list with one source marked as checked now and due again later.
  function markChecked(people, url, now = Date.now(), rng = Math.random) {
    return people.map(source => source.url === url
      ? { ...source, lastCheckedAt: now, nextDueAt: nextDueAt(now, rng) }
      : source);
  }

  // ---- LinkedIn pushing back ----

  // The addresses LinkedIn sends a browser to when it wants the account to
  // sign in again or be verified. Reaching one means stopping, not retrying.
  const BLOCKED_PATH = /^\/(?:checkpoint|authwall|login|uas|security)(?:\/|$)/i;
  // Only wording that no ordinary page title carries. "verify" alone is left
  // out: it appears in people's own names and headlines.
  const BLOCKED_TITLE = /unusual activity|captcha|security verification/i;

  // Why the check must stop, or '' when the page is an ordinary one.
  function blockedReason(url, title = '') {
    try {
      if (BLOCKED_PATH.test(new URL(url).pathname)) return 'LinkedIn asked for a sign-in or a security check.';
    } catch {
      // An address that cannot be read says nothing either way.
    }
    if (BLOCKED_TITLE.test(title)) return 'LinkedIn showed an unusual-activity or verification page.';
    return '';
  }

  const utils = {
    DAILY_PAGE_LIMIT, SESSION_PAGE_LIMIT, COOLDOWN_MS, MANUAL_ACTIVITY_MS, MIN_RECHECK_MS,
    CYCLE_MS, WINDOW_START_HOUR, WINDOW_END_HOUR, FEED_URL,
    dayKey, inWindow, pagesToday, dailyRemaining, countPage,
    isProfile, pageCost, sourcePages, feedPage, dueSources, feedIsDue, buildSession, screensFor,
    pagePauseMs, nextSessionAt, restartDelayMs, nextDueAt, nextFeedDueAt, cooldownUntil,
    spreadSchedule, markChecked, blockedReason
  };
  if (typeof module !== 'undefined' && module.exports) {
    root.SourceUtils = root.SourceUtils || require('./source.js');
    module.exports = utils;
  }
  root.Scheduler = utils;
})(globalThis);
