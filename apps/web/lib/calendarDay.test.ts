import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { calendarDayKey, formatCalendarDay } from './calendarDay';

/**
 * The bug this replaced: an athlete's drill due date rendered one day early.
 *
 * pilot.drill_assignments.due_date is a pg DATE and db.ts hands it back verbatim
 * as "2026-08-15". The page then did `new Date(value).toLocaleDateString()`,
 * which parses a bare date as midnight UTC and renders it in the viewer's zone
 * -- the previous day everywhere west of Greenwich, which is everywhere this
 * platform runs.
 */
describe('formatCalendarDay', () => {
  it('renders the day that was stored, not the day before it', () => {
    expect(formatCalendarDay('2026-08-15')).toBe('Aug 15, 2026');
  });

  // The failing case, pinned. Anywhere behind UTC, `new Date('2026-01-01')`
  // renders as December 31st -- a due date in the wrong YEAR.
  it('does not roll backwards across a year boundary', () => {
    expect(formatCalendarDay('2026-01-01')).toBe('Jan 1, 2026');
    expect(formatCalendarDay('2026-12-31')).toBe('Dec 31, 2026');
  });

  // Demonstrates the defect directly, so this file records WHY the helper
  // exists rather than only what it does. In a negative-offset zone the old
  // expression disagrees with the stored day; in UTC it happens to agree, which
  // is exactly why this shipped -- CI runs in UTC.
  it('disagrees with the old new Date() expression in a negative-offset zone', () => {
    const stored = '2026-08-15';
    const viaUtcParse = new Date(stored);

    // The instant is UTC midnight regardless of where this test runs.
    expect(viaUtcParse.toISOString()).toBe('2026-08-15T00:00:00.000Z');
    // And the local calendar day of that instant is the 14th for any viewer
    // behind UTC. Asserted through the offset rather than the runner's zone so
    // this means the same thing everywhere.
    const shifted = new Date(viaUtcParse.getTime() - 5 * 60 * 60 * 1000);
    expect(shifted.getUTCDate()).toBe(14);

    // The formatter is unmoved.
    expect(formatCalendarDay(stored)).toBe('Aug 15, 2026');
  });

  it('passes through anything that is not a bare calendar day', () => {
    // A timestamp is somebody else's problem -- guessing is how the bug
    // happened.
    expect(formatCalendarDay('2026-08-15T13:45:00.000Z')).toBe('2026-08-15T13:45:00.000Z');
  });

  it('renders nothing for a null or absent date', () => {
    expect(formatCalendarDay(null)).toBe('');
    expect(formatCalendarDay(undefined)).toBe('');
    expect(formatCalendarDay('')).toBe('');
  });
});

describe('calendarDayKey', () => {
  it('reads a Date at local midnight as the day it was parsed from', () => {
    expect(calendarDayKey(new Date(2012, 3, 17))).toBe('2012-04-17');
    expect(calendarDayKey(new Date(2026, 0, 1))).toBe('2026-01-01');
  });

  it('trims a string and otherwise leaves it as written', () => {
    expect(calendarDayKey(' 2012-04-17 ')).toBe('2012-04-17');
    expect(calendarDayKey('2012-04-17T00:00:00.000Z')).toBe('2012-04-17T00:00:00.000Z');
  });

  it('stringifies anything else', () => {
    expect(calendarDayKey(true)).toBe('true');
    expect(calendarDayKey(null)).toBe('null');
  });
});

/**
 * The same bug a second time: formatGymDateNumeric reads a bare day as midnight UTC and moves it to the gym's time, so
 * a grant due March 1 said 2/28. A stored day goes through formatCalendarDay (or carries a time, T12:00:00Z, first).
 */
describe('no page prints a stored day through the clock that moves it', () => {
  const root = path.join(__dirname, '..');
  const files = ['app', 'components'].flatMap((folder) => readdirSync(path.join(root, folder), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\./.test(file)).map((file) => path.join(folder, file)));
  // The stored days (DATE columns) people see, and gymDayIso(), which gives a bare day back.
  const moved = /formatGymDate(?:Numeric|Short|Time|TimeShort)?\((?:[\w.?[\]]*\b(?:\w+_(?:on|date)|first_recorded|last_recorded)\)|gymDayIso\()/;

  it('knows the old spellings when it sees them', () => {
    for (const old of ['formatGymDateNumeric(row.due_date)', 'formatGymDateNumeric(personRows[0].first_recorded)', 'formatGymDateShort(day.logged_on)', "formatGymDateNumeric(gymDayIso(new Date(time)) ?? '')"]) expect(old).toMatch(moved);
    for (const fine of ['formatGymDateNumeric(row.created_at)', 'formatGymDateShort(value)', 'formatCalendarDay(row.due_date)', 'formatGymDateNumeric(`${day}T12:00:00Z`)']) expect(fine).not.toMatch(moved);
  });

  it('finds none in the app', () => {
    expect(files.length).toBeGreaterThan(300);
    expect(files.filter((file) => moved.test(readFileSync(path.join(root, file), 'utf8')))).toEqual([]);
  });
});
