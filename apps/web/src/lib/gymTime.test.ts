import {
  formatGymClock24,
  formatGymDate,
  formatGymDateNumeric,
  formatGymDateShort,
  formatGymDateTime,
  formatGymDateTimeShort,
  formatGymDay,
  formatGymDayShort,
  formatGymMonthDay,
  formatGymStamp,
  formatGymTimeOfDay,
  formatGymWeekday,
  GYM_TIME_ZONE,
  gymDayIso,
  parseInstantAsGymTime,
} from './gymTime';

/**
 * The bug these pin: components formatted dates with
 * `toLocaleDateString(undefined, ...)`, which uses the VIEWER's timezone. CI
 * runs in UTC, so the suite was green while the same code rendered the previous
 * day on every machine in America/New_York -- including every machine in
 * Punxsutawney. thenAndNow.test.tsx failed locally and passed in CI for exactly
 * this reason.
 */
describe('gym-local date formatting', () => {
  test('midnight UTC is still the same calendar day at the gym', () => {
    // 2026-01-12T00:00:00Z is 7pm on January 11 in America/New_York. The naive
    // formatter therefore rendered "January 11" for a milestone the record says
    // was awarded on the 12th.
    expect(formatGymDate('2026-01-12T00:00:00Z')).toBe('January 11, 2026');
  });

  test('an evening session keeps the day the gym was actually open', () => {
    // 7:30pm ET on January 12 -- the case the naive formatter got right by
    // accident, and which a blunt "just use UTC" fix would break by rolling it
    // forward to the 13th.
    expect(formatGymDate('2026-01-13T00:30:00Z')).toBe('January 12, 2026');
  });

  test('holds across the daylight-saving boundary', () => {
    // EST (UTC-5) before, EDT (UTC-4) after. A fixed numeric offset would get
    // one of these wrong; a named zone gets both right.
    expect(formatGymDate('2026-03-08T04:30:00Z')).toBe('March 7, 2026');
    expect(formatGymDate('2026-03-09T03:30:00Z')).toBe('March 8, 2026');
  });

  test('renders identically regardless of the viewer, by construction', () => {
    // Both the locale and the zone are pinned, so there is no viewer-dependent
    // input left for the formatter to vary on.
    expect(GYM_TIME_ZONE).toBe('America/New_York');
    expect(formatGymDateShort('2026-07-20T00:00:00Z')).toBe('Jul 19, 2026');
  });

  test('date and time read as one gym-local instant', () => {
    expect(formatGymDateTime('2026-08-01T23:15:00Z')).toBe('August 1, 2026 at 7:15 PM');
  });

  test('a calendar date is never moved by a timezone', () => {
    // The sessions list returns `date: '2026-01-12'` -- already reduced to a
    // day, carrying no zone. Converting it can only be wrong, and converting it
    // westward is what rendered day one as January 11.
    expect(formatGymDay('2026-01-12')).toBe('January 12, 2026');
    expect(formatGymDay('2026-03-08')).toBe('March 8, 2026');
  });

  test('an instant still resolves to the gym-local day', () => {
    // Same helper, other branch: `date` is absent and the caller falls back to
    // created_at, which IS an instant and does need converting.
    expect(formatGymDay('2026-01-12T18:00:00Z')).toBe('January 12, 2026');
    expect(formatGymDay('2026-01-12T00:00:00Z')).toBe('January 11, 2026');
  });

  test('unusable input yields null rather than "Invalid Date"', () => {
    for (const input of [null, undefined, '', 'not-a-date']) {
      expect(formatGymDate(input)).toBeNull();
      expect(formatGymDateShort(input)).toBeNull();
      expect(formatGymDateTime(input)).toBeNull();
      expect(formatGymDateTimeShort(input)).toBeNull();
      expect(formatGymDay(input)).toBeNull();
      expect(formatGymDayShort(input)).toBeNull();
    }
  });

  test('the compact datetime form drops the full month name', () => {
    expect(formatGymDateTimeShort('2026-08-01T23:15:00Z')).toBe('Aug 1, 2026, 7:15 PM');
  });

  test('a compact calendar date carries no year and is never moved by a timezone', () => {
    expect(formatGymDayShort('2026-01-12')).toBe('Jan 12');
    expect(formatGymDayShort('2026-01-12T18:00:00Z')).toBe('Jan 12');
    expect(formatGymDayShort('2026-01-12T00:00:00Z')).toBe('Jan 11');
  });

  test('every formatter resolves the gym day, not the viewer day', () => {
    // 2026-01-12T02:30:00Z is 9:30pm on January 11 in America/New_York. Each of
    // these used to answer with the viewer's day, so on a machine in the gym
    // they all named the wrong date at once.
    const lateNight = '2026-01-12T02:30:00Z';
    expect(formatGymDateNumeric(lateNight)).toBe('1/11/2026');
    expect(formatGymMonthDay(lateNight)).toBe('Jan 11');
    expect(formatGymWeekday(lateNight)).toBe('Sunday');
    expect(formatGymTimeOfDay(lateNight)).toBe('9:30 PM');
    expect(formatGymClock24(lateNight)).toBe('21:30');
    expect(formatGymClock24(lateNight, { seconds: true })).toBe('21:30:00');
    expect(formatGymStamp(lateNight)).toBe('January 11, 2026 at 9:30 PM');
  });

  test('a Date is accepted as readily as an ISO string', () => {
    // Call sites pass both -- `new Date()` for a live clock, a stored string
    // for a record.
    expect(formatGymDateNumeric(new Date('2026-01-12T02:30:00Z'))).toBe('1/11/2026');
    expect(formatGymDay(new Date('2026-01-12T18:00:00Z'))).toBe('January 12, 2026');
  });

  test('a calendar date in the numeric form is the day it says, not the day before', () => {
    // A DATE column arrives as 'YYYY-MM-DD'. Read as midnight UTC and moved to the gym's zone, a grant due on March 1 was
    // printed as due on February 28.
    expect(formatGymDateNumeric('2026-03-01')).toBe('3/1/2026');
    expect(formatGymDateNumeric('2026-12-01')).toBe('12/1/2026');
    expect(formatGymDateNumeric('2026-01-01')).toBe('1/1/2026');
    // An instant is still named by the day it was at the gym.
    expect(formatGymDateNumeric('2026-03-01T02:30:00Z')).toBe('2/28/2026');
    expect(formatGymDateNumeric('2026-13-45')).toBeNull();
  });

  test('the new formatters also refuse unusable input', () => {
    for (const input of [null, undefined, '', 'not-a-date']) {
      expect(formatGymDateNumeric(input)).toBeNull();
      expect(formatGymTimeOfDay(input)).toBeNull();
      expect(formatGymClock24(input)).toBeNull();
      expect(formatGymWeekday(input)).toBeNull();
      expect(formatGymMonthDay(input)).toBeNull();
      expect(formatGymStamp(input)).toBeNull();
    }
  });
});

/**
 * A class time typed on the schedule screen has no zone and means the gym's
 * clock. The documented way the repo resolves the two daylight-saving edge
 * cases is zonedMidnightUtc in src/server/pilot/wallDisplay.ts (two-pass
 * solve); parseInstantAsGymTime uses the same solve.
 */
describe('parseInstantAsGymTime', () => {
  const iso = (value: string) => parseInstantAsGymTime(value)?.toISOString();

  test('6:00 pm is 22:00Z in summer (EDT) and 23:00Z in winter (EST)', () => {
    expect(iso('2026-07-15T18:00')).toBe('2026-07-15T22:00:00.000Z');
    expect(iso('2026-01-15T18:00')).toBe('2026-01-15T23:00:00.000Z');
  });

  test('accepts seconds, fractions and a space separator', () => {
    expect(iso('2026-07-15 18:00')).toBe('2026-07-15T22:00:00.000Z');
    expect(iso('2026-07-15T18:00:30')).toBe('2026-07-15T22:00:30.000Z');
    expect(iso('2026-07-15T18:00:30.5')).toBe('2026-07-15T22:00:30.500Z');
    expect(iso('2026-07-15T18:00:30.1')).toBe('2026-07-15T22:00:30.100Z');
    expect(iso('2026-07-15T18:00:30.250')).toBe('2026-07-15T22:00:30.250Z');
    expect(iso('2026-07-15T18:00:30.999')).toBe('2026-07-15T22:00:30.999Z');
    expect(iso('2026-07-15t18:00:00.1234')).toBe('2026-07-15T22:00:00.123Z');
  });

  test('a value with Z or an offset is honoured as sent', () => {
    expect(iso('2026-07-15T18:00:00Z')).toBe('2026-07-15T18:00:00.000Z');
    expect(iso('2026-07-15T18:00:00-04:00')).toBe('2026-07-15T22:00:00.000Z');
    expect(iso('2026-07-15T18:00:00+09:00')).toBe('2026-07-15T09:00:00.000Z');
  });

  test('a time that exists twice (clocks fall back) is the first one, EDT', () => {
    // 2026-11-01: 1:30 am happens at 05:30Z (EDT) and again at 06:30Z (EST).
    expect(iso('2026-11-01T01:30')).toBe('2026-11-01T05:30:00.000Z');
    expect(formatGymTimeOfDay('2026-11-01T05:30:00Z')).toBe('1:30 AM');
    // Either side of the repeated hour is unambiguous.
    expect(iso('2026-11-01T00:30')).toBe('2026-11-01T04:30:00.000Z');
    expect(iso('2026-11-01T02:30')).toBe('2026-11-01T07:30:00.000Z');
  });

  test('a time that does not exist (clocks spring forward) lands on 1:30 am EST', () => {
    // 2026-03-08: 2:00 am jumps to 3:00 am, so 2:30 am never happens. The
    // two-pass solve returns 06:30Z, which reads 1:30 AM at the gym.
    expect(iso('2026-03-08T02:30')).toBe('2026-03-08T06:30:00.000Z');
    expect(formatGymTimeOfDay('2026-03-08T06:30:00Z')).toBe('1:30 AM');
    expect(iso('2026-03-08T03:30')).toBe('2026-03-08T07:30:00.000Z');
    expect(iso('2026-03-08T01:30')).toBe('2026-03-08T06:30:00.000Z');
  });

  test('impossible or unreadable values return null', () => {
    expect(parseInstantAsGymTime('2026-02-30T18:00')).toBeNull();
    expect(parseInstantAsGymTime('2026-07-15T25:00')).toBeNull();
    expect(parseInstantAsGymTime('2026-07-15T18:61')).toBeNull();
    expect(parseInstantAsGymTime('not a date')).toBeNull();
  });
});

/**
 * The gym's "today". The UTC date is the wrong answer for the whole back half of
 * a training night, so the boundary is the gym's midnight, including on the two
 * days a year the clocks move.
 */
describe('gymDayIso', () => {
  test('an evening session is still the gym day although UTC has rolled over', () => {
    // 2026-07-15 23:30 EDT is 03:30Z on the 16th.
    expect(gymDayIso('2026-07-16T03:30:00Z')).toBe('2026-07-15');
    expect(gymDayIso('2026-01-16T04:30:00Z')).toBe('2026-01-15');
  });

  test('the day turns at the gym midnight, EDT and EST', () => {
    expect(gymDayIso('2026-07-16T03:59:59Z')).toBe('2026-07-15');
    expect(gymDayIso('2026-07-16T04:00:00Z')).toBe('2026-07-16');
    expect(gymDayIso('2026-01-16T04:59:59Z')).toBe('2026-01-15');
    expect(gymDayIso('2026-01-16T05:00:00Z')).toBe('2026-01-16');
  });

  test('the days the clocks move keep their own boundaries', () => {
    // Spring forward 2026-03-08: midnight is still EST (05:00Z).
    expect(gymDayIso('2026-03-08T04:59:59Z')).toBe('2026-03-07');
    expect(gymDayIso('2026-03-08T05:00:00Z')).toBe('2026-03-08');
    // The next midnight is EDT (04:00Z).
    expect(gymDayIso('2026-03-09T03:59:59Z')).toBe('2026-03-08');
    expect(gymDayIso('2026-03-09T04:00:00Z')).toBe('2026-03-09');
    // Fall back 2026-11-01: midnight is still EDT (04:00Z), the next is EST (05:00Z).
    expect(gymDayIso('2026-11-01T03:59:59Z')).toBe('2026-10-31');
    expect(gymDayIso('2026-11-01T04:00:00Z')).toBe('2026-11-01');
    expect(gymDayIso('2026-11-02T04:59:59Z')).toBe('2026-11-01');
    expect(gymDayIso('2026-11-02T05:00:00Z')).toBe('2026-11-02');
  });

  test('a Date input and the default (now) work, and unusable input is null', () => {
    expect(gymDayIso(new Date('2026-07-16T03:30:00Z'))).toBe('2026-07-15');
    expect(gymDayIso()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(gymDayIso('not a date')).toBeNull();
    expect(gymDayIso(null)).toBeNull();
  });
});
