const { test } = require('node:test');
const assert = require('node:assert/strict');
const Scheduler = require('../scheduler.js');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// A fixed random source, so every spread-out choice is the same on each run.
// values are returned in order and then repeat.
function rng(...values) {
  let i = 0;
  return () => values[i++ % values.length];
}

// Midday, so the daily window is open and the local day does not change.
const NOON = new Date(2026, 5, 10, 12, 0, 0).getTime();

function profiles(count, extra = {}) {
  return Array.from({ length: count }, (_, i) => ({
    name: `P${i}`, url: `https://www.linkedin.com/in/p${i}/`, ...extra
  }));
}

function groups(count, extra = {}) {
  return Array.from({ length: count }, (_, i) => ({
    name: `G${i}`, url: `https://www.linkedin.com/groups/${i + 1}/`, ...extra
  }));
}

// A list already due, checked at the given times.
function due(people, now, agesMs) {
  return people.map((source, i) => ({ ...source, lastCheckedAt: now - agesMs[i], nextDueAt: now - 1 }));
}

test('a profile costs three pages and a group or company one', () => {
  assert.equal(Scheduler.pageCost({ url: 'https://www.linkedin.com/in/a/' }), 3);
  assert.equal(Scheduler.pageCost({ url: 'https://www.linkedin.com/groups/1/' }), 1);
  assert.equal(Scheduler.pageCost({ url: 'https://www.linkedin.com/company/a/' }), 1);
});

test('a profile is checked on its three activity pages, the last one marked', () => {
  const pages = Scheduler.sourcePages({ name: 'A', url: 'https://www.linkedin.com/in/a/' });
  assert.deepEqual(pages.map(page => page.tab), ['all', 'reactions', 'comments']);
  assert.deepEqual(pages.map(page => page.name), ['A', 'A (reactions)', 'A (comments)']);
  // Only the last page marks the source as checked, so an interrupted profile
  // stays due instead of being counted as done.
  assert.deepEqual(pages.map(page => page.checked || null), [null, null, 'https://www.linkedin.com/in/a/']);
  const group = Scheduler.sourcePages({ name: 'G', url: 'https://www.linkedin.com/groups/1/' });
  assert.equal(group.length, 1);
  assert.equal(group[0].checked, 'https://www.linkedin.com/groups/1/');
});

test('the next due time is three days away, give or take twelve hours', () => {
  assert.equal(Scheduler.nextDueAt(NOON, rng(0.5)), NOON + 3 * DAY);
  assert.equal(Scheduler.nextDueAt(NOON, rng(0)), NOON + 3 * DAY - 12 * HOUR);
  assert.equal(Scheduler.nextDueAt(NOON, rng(1)), NOON + 3 * DAY + 12 * HOUR);
  // Over many draws the interval never leaves 2.5 to 3.5 days.
  for (let i = 0; i <= 20; i++) {
    const at = Scheduler.nextDueAt(NOON, rng(i / 20));
    assert.ok(at >= NOON + 2.5 * DAY && at <= NOON + 3.5 * DAY, `draw ${i}`);
  }
});

test('a session holds at most six pages', () => {
  const people = due(profiles(5), NOON, [5 * DAY, 4 * DAY, 3 * DAY, 2 * DAY, DAY]);
  const session = Scheduler.buildSession(people, {}, NOON);
  assert.equal(session.length, 6, 'two profiles of three pages');
  assert.deepEqual([...new Set(session.map(page => page.url))], [
    'https://www.linkedin.com/in/p0/', 'https://www.linkedin.com/in/p1/'
  ], 'the two waiting longest');
});

test('the day stops at twelve pages', () => {
  const people = due(profiles(5), NOON, [5 * DAY, 4 * DAY, 3 * DAY, 2 * DAY, DAY]);
  const dayKey = Scheduler.dayKey(NOON);
  assert.equal(Scheduler.buildSession(people, { pagesToday: 9, pagesDayKey: dayKey }, NOON).length, 3);
  assert.equal(Scheduler.buildSession(people, { pagesToday: 12, pagesDayKey: dayKey }, NOON).length, 0);
  assert.equal(Scheduler.dailyRemaining({ pagesToday: 12, pagesDayKey: dayKey }, NOON), 0);
  // A count from another day does not carry over.
  assert.equal(Scheduler.dailyRemaining({ pagesToday: 12, pagesDayKey: '2000-1-1' }, NOON), 12);
  assert.equal(Scheduler.buildSession(people, { pagesToday: 12, pagesDayKey: '2000-1-1' }, NOON).length, 6);
});

test('a source too large for what is left of the budget is passed over, not split', () => {
  // Two pages left: the waiting profile needs three, so the group goes first.
  const people = [
    { ...profiles(1)[0], lastCheckedAt: NOON - 5 * DAY, nextDueAt: NOON - 1 },
    { ...groups(1)[0], lastCheckedAt: NOON - 2 * DAY, nextDueAt: NOON - 1 }
  ];
  const session = Scheduler.buildSession(people, { pagesToday: 10, pagesDayKey: Scheduler.dayKey(NOON) }, NOON);
  assert.deepEqual(session.map(page => page.url), ['https://www.linkedin.com/groups/1/']);
  // The profile is still the oldest, so a full budget starts with it.
  const next = Scheduler.buildSession(people, {}, NOON);
  assert.equal(next[0].url, 'https://www.linkedin.com/in/p0/');
  assert.equal(next.length, 4, 'the profile and then the group fill six pages');
});

test('sources rotate: the one waiting longest is checked first', () => {
  const people = due(profiles(4), NOON, [DAY, 9 * DAY, 2 * DAY, 7 * DAY]);
  const order = Scheduler.dueSources(people, NOON).map(source => source.name);
  assert.deepEqual(order, ['P1', 'P3', 'P2', 'P0']);
});

test('a source checked within the last day is left alone even when marked due', () => {
  const people = [{ ...profiles(1)[0], lastCheckedAt: NOON - 2 * HOUR, nextDueAt: NOON - 1 }];
  assert.deepEqual(Scheduler.dueSources(people, NOON), []);
  assert.deepEqual(Scheduler.buildSession(people, {}, NOON), []);
  // Not even a check asked for by hand repeats one from the same day.
  assert.deepEqual(Scheduler.buildSession(people, {}, NOON, { anyDue: true }), []);
});

test('a check asked for by hand takes the sources waiting longest, within the same limits', () => {
  const later = profiles(3).map((source, i) => ({ ...source, lastCheckedAt: NOON - (i + 2) * DAY, nextDueAt: NOON + DAY }));
  assert.deepEqual(Scheduler.buildSession(later, {}, NOON), [], 'nothing is due yet');
  const session = Scheduler.buildSession(later, {}, NOON, { anyDue: true });
  assert.equal(session.length, 6, 'still at most six pages');
  assert.deepEqual([...new Set(session.map(page => page.name.replace(/ \(.*/, '')))], ['P2', 'P1']);
});

test('the home feed is a session of its own and needs a followed profile', () => {
  const people = due(profiles(3), NOON, [5 * DAY, 4 * DAY, 3 * DAY]);
  const session = Scheduler.buildSession(people, { feedDueAt: NOON - 1 }, NOON);
  assert.deepEqual(session, [{ name: 'LinkedIn home feed', url: 'https://www.linkedin.com/feed/', kind: 'home', feed: true }]);
  // Groups alone have no followed interactions to show in the feed.
  const onlyGroups = due(groups(3), NOON, [5 * DAY, 4 * DAY, 3 * DAY]);
  const noFeed = Scheduler.buildSession(onlyGroups, { feedDueAt: NOON - 1 }, NOON);
  assert.equal(noFeed.every(page => page.kind !== 'home'), true);
  assert.equal(noFeed.length, 3);
  // The feed comes round every three to four days.
  assert.equal(Scheduler.nextFeedDueAt(NOON, rng(0)), NOON + 3 * DAY);
  assert.equal(Scheduler.nextFeedDueAt(NOON, rng(1)), NOON + 4 * DAY);
});

test('one to two screens on a source page, two to three on the feed', () => {
  assert.equal(Scheduler.screensFor('source', rng(0)), 1);
  assert.equal(Scheduler.screensFor('source', rng(0.99)), 2);
  assert.equal(Scheduler.screensFor('home', rng(0)), 2);
  assert.equal(Scheduler.screensFor('home', rng(0.99)), 3);
});

test('the pause between pages stays between thirty and ninety seconds', () => {
  assert.equal(Scheduler.pagePauseMs(rng(0)), 30000);
  assert.equal(Scheduler.pagePauseMs(rng(1)), 90000);
  // Chrome refuses an alarm under thirty seconds, so the shortest pause is
  // exactly half a minute once turned into the unit alarms take.
  assert.ok(Scheduler.pagePauseMs(rng(0)) / 60000 >= 0.5);
});

test('sessions are two to five hours apart and nothing runs right after a restart', () => {
  assert.equal(Scheduler.nextSessionAt(NOON, rng(0)), NOON + 2 * HOUR);
  assert.equal(Scheduler.nextSessionAt(NOON, rng(1)), NOON + 5 * HOUR);
  assert.equal(Scheduler.restartDelayMs(rng(0)), 2 * MINUTE);
  assert.equal(Scheduler.restartDelayMs(rng(1)), 10 * MINUTE);
});

test('checks run only between 08:00 and 23:00 local time', () => {
  const at = hour => new Date(2026, 5, 10, hour, 30).getTime();
  assert.equal(Scheduler.inWindow(at(7)), false);
  assert.equal(Scheduler.inWindow(at(8)), true);
  assert.equal(Scheduler.inWindow(at(22)), true);
  assert.equal(Scheduler.inWindow(at(23)), false);
  assert.equal(Scheduler.inWindow(at(3)), false);
});

test('a new list is spread over one cycle instead of being checked at once', () => {
  const people = profiles(12);
  const spread = Scheduler.spreadSchedule(people, NOON, rng(0));
  assert.equal(spread.length, 12);
  const times = spread.map(source => source.nextDueAt);
  assert.equal(times[0], NOON, 'the first is due at once');
  assert.ok(times.every((time, i) => i === 0 || time > times[i - 1]), 'each later than the last');
  assert.ok(times.at(-1) < NOON + Scheduler.CYCLE_MS, 'all inside one cycle');
  // No more than the daily limit falls on any one day of the cycle.
  for (let day = 0; day < 3; day++) {
    const sameDay = spread.filter(source =>
      source.nextDueAt >= NOON + day * DAY && source.nextDueAt < NOON + (day + 1) * DAY);
    const pages = sameDay.reduce((sum, source) => sum + Scheduler.pageCost(source), 0);
    assert.ok(pages <= Scheduler.DAILY_PAGE_LIMIT, `day ${day} asks for ${pages} pages`);
  }
  assert.equal(Scheduler.spreadSchedule(spread, NOON), null, 'a list with a schedule is left alone');
});

test('spreading puts the sources checked longest ago first', () => {
  const people = [
    { name: 'recent', url: 'https://www.linkedin.com/in/recent/', lastCheckedAt: NOON - DAY },
    { name: 'old', url: 'https://www.linkedin.com/in/old/', lastCheckedAt: NOON - 20 * DAY },
    { name: 'never', url: 'https://www.linkedin.com/in/never/' }
  ];
  const spread = Scheduler.spreadSchedule(people, NOON, rng(0));
  const byName = Object.fromEntries(spread.map(source => [source.name, source.nextDueAt]));
  assert.ok(byName.never < byName.old && byName.old < byName.recent);
});

test('a restored backup loses the schedule and is spread again, not checked at once', () => {
  // backup.js rebuilds each source from its address, name and placeholder flag
  // only, so lastCheckedAt and nextDueAt never come back from a backup.
  const Backup = require('../backup.js');
  const people = Scheduler.spreadSchedule(profiles(4), NOON, rng(0))
    .map(source => ({ ...source, lastCheckedAt: NOON - DAY }));
  const restored = Backup.parse(JSON.stringify(Backup.create({ people }))).sources;
  assert.equal(restored.every(source => !source.nextDueAt && !source.lastCheckedAt), true);
  const spread = Scheduler.spreadSchedule(restored, NOON, rng(0));
  assert.ok(spread, 'the restored list is given a schedule before anything is checked');
  assert.equal(spread.filter(source => source.nextDueAt <= NOON).length, 1, 'only one is due at once');
});

test('marking a source checked moves only that source', () => {
  const people = due(profiles(3), NOON, [5 * DAY, 4 * DAY, 3 * DAY]);
  const marked = Scheduler.markChecked(people, 'https://www.linkedin.com/in/p1/', NOON, rng(0.5));
  assert.equal(marked[1].lastCheckedAt, NOON);
  assert.equal(marked[1].nextDueAt, NOON + 3 * DAY);
  assert.equal(marked[0].lastCheckedAt, NOON - 5 * DAY, 'the others keep their times');
  assert.equal(marked[2].nextDueAt, NOON - 1);
  assert.deepEqual(Scheduler.dueSources(marked, NOON).map(source => source.name), ['P0', 'P2']);
});

test('a missed check is not made up for in a burst: it stays due and drains at the daily limit', () => {
  // Nothing ran for a week, so every source is due.
  const people = due(profiles(10).concat(groups(1)), NOON, Array.from({ length: 11 }, (_, i) => (11 - i) * DAY));
  assert.equal(Scheduler.dueSources(people, NOON).length, 11);
  let scheduler = { pagesToday: 0, pagesDayKey: Scheduler.dayKey(NOON) };
  let opened = 0;
  // Four sessions in one day: the limit stops the day at twelve pages.
  for (let session = 0; session < 4; session++) {
    const pages = Scheduler.buildSession(people, scheduler, NOON);
    assert.ok(pages.length <= Scheduler.SESSION_PAGE_LIMIT);
    opened += pages.length;
    scheduler = { ...scheduler, pagesToday: scheduler.pagesToday + pages.length };
  }
  assert.equal(opened, 12, 'a backlog never pushes a day past twelve pages');
});

test('works with no sources, one source, a small list and a hundred', () => {
  assert.deepEqual(Scheduler.buildSession([], {}, NOON), []);
  assert.equal(Scheduler.spreadSchedule([], NOON), null);
  const one = due(profiles(1), NOON, [4 * DAY]);
  assert.equal(Scheduler.buildSession(one, {}, NOON).length, 3);
  // The list the plan is written around: ten profiles and one group.
  const small = due(profiles(10).concat(groups(1)), NOON, Array.from({ length: 11 }, (_, i) => (11 - i) * DAY));
  assert.equal(small.reduce((sum, source) => sum + Scheduler.pageCost(source), 0) + 1, 32, '32 pages a cycle with the feed');
  assert.equal(Scheduler.buildSession(small, {}, NOON).length, 6);
  // A hundred sources are not checked faster; the cycle simply gets longer.
  const hundred = Scheduler.spreadSchedule(profiles(90).concat(groups(10)), NOON, rng(0));
  assert.equal(hundred.length, 100);
  assert.equal(Scheduler.dueSources(hundred, NOON).length, 1, 'spreading leaves one due at a time');
  assert.ok(Scheduler.buildSession(hundred, {}, NOON).length <= Scheduler.SESSION_PAGE_LIMIT);
  // Even with every one of them overdue, a session is still six pages.
  const allOverdue = hundred.map((source, i) => ({ ...source, nextDueAt: NOON - 1, lastCheckedAt: NOON - (200 - i) * DAY }));
  assert.equal(Scheduler.dueSources(allOverdue, NOON).length, 100);
  assert.equal(Scheduler.buildSession(allOverdue, {}, NOON).length, 6);
});

test('a sign-in, checkpoint or verification page stops the checks', () => {
  const stops = [
    'https://www.linkedin.com/checkpoint/challenge/',
    'https://www.linkedin.com/authwall',
    'https://www.linkedin.com/login',
    'https://www.linkedin.com/uas/login',
    'https://www.linkedin.com/security/verify'
  ];
  for (const url of stops) assert.notEqual(Scheduler.blockedReason(url), '', url);
  const ordinary = [
    'https://www.linkedin.com/in/a/recent-activity/all/',
    'https://www.linkedin.com/feed/',
    'https://www.linkedin.com/groups/123/',
    'https://www.linkedin.com/company/a/posts/'
  ];
  for (const url of ordinary) assert.equal(Scheduler.blockedReason(url), '', url);
  // The page title is read too, but only for wording no ordinary page carries.
  assert.notEqual(Scheduler.blockedReason(ordinary[0], 'Unusual activity | LinkedIn'), '');
  assert.notEqual(Scheduler.blockedReason(ordinary[0], 'Please complete this CAPTCHA'), '');
  assert.equal(Scheduler.blockedReason(ordinary[0], 'Verify Solutions Ltd | LinkedIn'), '',
    'a name containing "verify" is not a security page');
  assert.equal(Scheduler.blockedReason('not a url'), '');
});

test('the cooldown lasts three days', () => {
  assert.equal(Scheduler.cooldownUntil(NOON), NOON + 72 * HOUR);
  assert.equal(Scheduler.COOLDOWN_MS, 72 * HOUR);
});

test('the daily count is kept per local day', () => {
  const evening = new Date(2026, 5, 10, 22, 0).getTime();
  const nextMorning = new Date(2026, 5, 11, 9, 0).getTime();
  assert.equal(Scheduler.dayKey(evening), Scheduler.dayKey(NOON));
  assert.notEqual(Scheduler.dayKey(nextMorning), Scheduler.dayKey(NOON));
  const counted = Scheduler.countPage({ pagesToday: 4, pagesDayKey: Scheduler.dayKey(NOON) }, evening);
  assert.deepEqual(counted, { pagesToday: 5, pagesDayKey: Scheduler.dayKey(NOON) });
  assert.deepEqual(Scheduler.countPage(counted, nextMorning), { pagesToday: 1, pagesDayKey: Scheduler.dayKey(nextMorning) });
});
