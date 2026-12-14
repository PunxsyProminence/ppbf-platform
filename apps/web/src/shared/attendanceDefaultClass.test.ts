import { defaultStaffAttendanceClassId, type PickableClass } from './attendanceDefaultClass';

// Pilot blocker B2: the staff attendance picker opened on the oldest class on the list. The clock
// is pinned so each case is about the gym's day, not the day the suite runs. The gym keeps
// America/New_York time: 2026-10-21T22:50Z is 6:50 PM on October 21 there.

const NOW = Date.parse('2026-10-21T22:50:00.000Z');

function cls(class_id: string, start_at: string, end_at: string, status = 'open'): PickableClass {
  return { class_id, start_at, end_at, status };
}

// As the scheduler lists them: oldest first.
const OLD_TEST_CLASS = cls('old', '2026-10-05T22:00:00.000Z', '2026-10-05T23:00:00.000Z');
const LAST_NIGHT = cls('last-night', '2026-10-20T23:00:00.000Z', '2026-10-21T00:00:00.000Z');
const TONIGHT_6PM = cls('tonight-6', '2026-10-21T22:00:00.000Z', '2026-10-21T23:00:00.000Z');
const TONIGHT_8PM = cls('tonight-8', '2026-10-22T00:00:00.000Z', '2026-10-22T01:00:00.000Z');
const TOMORROW = cls('tomorrow', '2026-10-22T22:00:00.000Z', '2026-10-22T23:00:00.000Z');

describe('the class the staff attendance picker opens on', () => {
  test('the class running now, not the oldest on the list', () => {
    expect(defaultStaffAttendanceClassId([OLD_TEST_CLASS, LAST_NIGHT, TONIGHT_6PM, TONIGHT_8PM, TOMORROW], NOW)).toBe('tonight-6');
  });

  test('ten minutes before tonight\'s first class, that class', () => {
    expect(defaultStaffAttendanceClassId([OLD_TEST_CLASS, TONIGHT_6PM, TONIGHT_8PM], Date.parse('2026-10-21T21:50:00.000Z'))).toBe('tonight-6');
  });

  test('between two classes today, the nearer one by its start or its end', () => {
    // 7:20 PM: the 6-7 class ended 20 minutes ago, the 8 PM class is 40 minutes away.
    expect(defaultStaffAttendanceClassId([TONIGHT_6PM, TONIGHT_8PM], Date.parse('2026-10-21T23:20:00.000Z'))).toBe('tonight-6');
    // 7:45 PM: the 8 PM class is 15 minutes away.
    expect(defaultStaffAttendanceClassId([TONIGHT_6PM, TONIGHT_8PM], Date.parse('2026-10-21T23:45:00.000Z'))).toBe('tonight-8');
  });

  test('a cancelled class is never the default, even when it is the one running now', () => {
    const cancelled = { ...TONIGHT_6PM, status: 'cancelled' };
    expect(defaultStaffAttendanceClassId([OLD_TEST_CLASS, cancelled, TONIGHT_8PM], NOW)).toBe('tonight-8');
  });

  // SCHED-2 32C-F1 (App Overwatch's ruling): with no group class today, nothing is chosen and the
  // page asks the coach to choose. A class of another day is never the default. These two cases
  // replace "the latest class that has already begun" and "the next one".
  test('with no class today, nothing: not the latest class of an earlier day', () => {
    expect(defaultStaffAttendanceClassId([OLD_TEST_CLASS, LAST_NIGHT, TOMORROW], NOW)).toBeNull();
  });

  test('with every class still ahead on later days, nothing: not the next one', () => {
    const later = cls('later', '2026-10-29T22:00:00.000Z', '2026-10-29T23:00:00.000Z');
    expect(defaultStaffAttendanceClassId([TOMORROW, later], NOW)).toBeNull();
  });

  test('a class whose start does not read is skipped; one whose end does not read is placed by its start', () => {
    const noStart = cls('no-start', 'not a date', '2026-10-21T23:00:00.000Z');
    const noEnd = cls('no-end', '2026-10-21T22:40:00.000Z', '');
    expect(defaultStaffAttendanceClassId([noStart, TONIGHT_8PM], NOW)).toBe('tonight-8');
    expect(defaultStaffAttendanceClassId([OLD_TEST_CLASS, noEnd], NOW)).toBe('no-end');
  });

  test('no class that is not cancelled: nothing to open on', () => {
    expect(defaultStaffAttendanceClassId([], NOW)).toBeNull();
    expect(defaultStaffAttendanceClassId([{ ...TONIGHT_6PM, status: 'cancelled' }], NOW)).toBeNull();
  });
});

// SCHED-2 31B-F1 (App Overwatch's ruling on #2700): a private session, a class booked by approving a
// coaching request, is never the default. It stays on the list the picker offers.
describe('a private session is not the class the staff picker opens on (SCHED-2 31B-F1)', () => {
  const private5pm = { ...cls('private-5', '2026-10-21T21:00:00.000Z', '2026-10-21T22:00:00.000Z'), coaching_request_id: 'req-1' };
  const FIVE_FIFTY_FIVE = Date.parse('2026-10-21T21:55:00.000Z');

  test('at 5:55, the 6 PM class, not the 5-6 PM private session running now', () => {
    expect(defaultStaffAttendanceClassId([private5pm, TONIGHT_6PM], FIVE_FIFTY_FIVE)).toBe('tonight-6');
  });

  test('the control: the same 5-6 PM class, not private, is the one running now and wins', () => {
    const ordinary = { ...private5pm, coaching_request_id: null };
    expect(defaultStaffAttendanceClassId([ordinary, TONIGHT_6PM], FIVE_FIFTY_FIVE)).toBe('private-5');
  });

  test('with only private sessions today, nothing to open on', () => {
    expect(defaultStaffAttendanceClassId([private5pm], FIVE_FIFTY_FIVE)).toBeNull();
  });

  // SCHED-2 32C-F1: the day 31B-F1 left open. Only private sessions today, group classes on other
  // days: the register opened on the latest earlier group class, with Save showing.
  test('with only private sessions today, nothing: not an earlier day\'s group class, nor a later one', () => {
    expect(defaultStaffAttendanceClassId([OLD_TEST_CLASS, LAST_NIGHT, private5pm, TOMORROW], FIVE_FIFTY_FIVE)).toBeNull();
  });

  test('a null coaching_request_id is an ordinary class', () => {
    expect(defaultStaffAttendanceClassId([{ ...TONIGHT_6PM, coaching_request_id: null }], NOW)).toBe('tonight-6');
  });
});
