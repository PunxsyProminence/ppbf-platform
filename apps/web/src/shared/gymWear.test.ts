import { ownWear, wearPhase, wearShare, type WearingPhase } from './gymWear';

const phase = (phase_id: string, started_on: string, ended_on: string | null): WearingPhase => ({ phase_id, started_on, ended_on });

it('goes from nothing on the first day to all of it on the last, a little more every day', () => {
  const winter = phase('winter', '2026-01-05', '2026-03-29'); // twelve weeks
  expect(wearShare(winter, '2026-01-05')).toBe(0);
  expect(wearShare(winter, '2026-03-29')).toBe(1);
  let before = -1;
  // Over the night the clocks change too: a day is a day.
  for (let day = Date.UTC(2026, 0, 5); day <= Date.UTC(2026, 2, 29); day += 86_400_000) {
    const now = wearShare(winter, new Date(day).toISOString().slice(0, 10));
    expect(now).toBeGreaterThan(before);
    before = now;
  }
});

it('is said in hundredths, never more than has passed, so that two pages do not give the dates away', () => {
  const days = phase('x', '2026-01-01', '2026-01-15'); // fourteenths
  expect(['2026-01-02', '2026-01-04', '2026-01-08', '2026-01-14', '2026-01-15'].map((day) => wearShare(days, day))).toEqual([0.07, 0.21, 0.5, 0.92, 1]);
  const hundred = phase('y', '2026-01-01', '2026-04-11');
  for (let day = 0; day <= 100; day += 1) expect(wearShare(hundred, new Date(Date.UTC(2026, 0, 1 + day)).toISOString().slice(0, 10))).toBe(day / 100);
});

it.each([
  ['before it begins', '2026-01-04'], ['once it is over', '2026-03-30'],
])('is nothing %s', (_when, today) => {
  expect(wearPhase([phase('winter', '2026-01-05', '2026-03-29')], today)).toBeNull();
  expect(wearShare(wearPhase([phase('winter', '2026-01-05', '2026-03-29')], today), today)).toBe(0);
});

it('follows no phase that has no last day, or that is a single day', () => {
  expect(wearPhase([phase('open', '2026-01-05', null), phase('day', '2026-02-01', '2026-02-01')], '2026-02-01')).toBeNull();
});

it('follows the longest of several, in whatever order they come, so a short block never makes the gym new again', () => {
  const long = phase('long', '2026-01-05', '2026-03-29');
  const short = phase('short', '2026-02-01', '2026-02-14');
  for (const today of ['2026-01-20', '2026-02-01', '2026-02-10', '2026-02-20']) {
    expect(wearPhase([short, long], today)).toBe(long);
    expect(wearPhase([long, short], today)).toBe(long);
  }
  const twin = phase('a-twin', '2026-01-06', '2026-03-30');
  expect(wearPhase([twin, long], '2026-02-10')).toBe(long); // as long: the one that began first
  expect(wearPhase([phase('b', '2026-01-05', '2026-03-29'), phase('a', '2026-01-05', '2026-03-29')], '2026-02-10')?.phase_id).toBe('a');
});

it('is never more than all of it, less than nothing, or not a number', () => {
  expect(wearShare(phase('x', '2026-01-05', '2026-01-10'), '2027-01-01')).toBe(1);
  expect(wearShare(phase('x', '2026-01-05', '2026-01-10'), '2025-01-01')).toBe(0);
  expect(wearShare(phase('x', 'soon', 'later'), '2026-01-01')).toBe(0);
});

it("an athlete's own phone: nothing before the first minute, more with every ten hours, all of it at two thousand, and never back", () => {
  expect([0, -5, NaN, Infinity].map(ownWear)).toEqual([0, 0, 0, 0]);
  expect(ownWear(2000 * 60)).toBe(1);
  expect(ownWear(9000 * 60)).toBe(1);
  let before = 0;
  for (let hours = 10; hours <= 2000; hours += 10) {
    const now = ownWear(hours * 60);
    expect(now).toBeGreaterThan(before);
    expect(now - before).toBeLessThan(0.05);
    before = now;
  }
  // As in the mockup the owner approved: a year of two hours a week is about a sixth of the way.
  expect(ownWear(100 * 60)).toBeCloseTo(0.166, 3);
});
