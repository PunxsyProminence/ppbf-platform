import { COVER_SETTLE_MS, type CancelActor } from './schedulerCancelRule';
import { changedClassFields, classEditRefusal, type ClassEditFacts, type ClassEditFields } from './schedulerDb';

/* CLASSEDIT-1 (12B-F11): who may edit a class, and what is refused, decided by
   classEditRefusal on the row read under the class lock. Who may is the cancel
   rule (App Overwatch, GO on #2724, Q1); a private session is the office's and
   changes only start, end and place (Q2 = A); a session tied to the class
   holds its start and end (Q4 = A). */

const NOW = Date.parse('2026-12-14T15:00:00.000Z');
const HOUR = 60 * 60 * 1000;

const CLASS: ClassEditFields = {
  title: 'Boxing basics',
  start_at: '2026-12-14T23:00:00.000Z',
  end_at: '2026-12-15T00:00:00.000Z',
  location: 'Main floor',
  capacity: 12,
  coach_account_id: 'coach-own',
};

function facts(over: Partial<ClassEditFacts> = {}): ClassEditFacts {
  return {
    current: CLASS,
    status: 'open',
    scheduledByAccountId: 'office-1',
    coveringCoachAccountId: null,
    updatedAt: '2026-12-10T12:00:00.000Z',
    isPrivateSession: false,
    ended: false,
    nowMs: NOW,
    coverTakenMs: Number.POSITIVE_INFINITY,
    attendanceTaken: false,
    sessionTied: false,
    registered: 5,
    ...over,
  };
}

const office: CancelActor = { accountId: 'office-1', isOffice: true, isCoach: false };
const ownCoach: CancelActor = { accountId: 'coach-own', isOffice: false, isCoach: true };
const otherCoach: CancelActor = { accountId: 'coach-other', isOffice: false, isCoach: true };

const retitled = { ...CLASS, title: 'Boxing basics (moved)' };

describe('who may edit a class: the cancel rule (Q1)', () => {
  test('the office edits any class of its gym, before or after the start', () => {
    expect(classEditRefusal(office, facts(), CLASS, retitled)).toBeNull();
    expect(classEditRefusal(office, facts({ nowMs: Date.parse(CLASS.start_at) + 1 }), CLASS, retitled)).toBeNull();
  });

  test("the class's own coach edits it before the start, and not after", () => {
    expect(classEditRefusal(ownCoach, facts(), CLASS, retitled)).toBeNull();
    expect(classEditRefusal(ownCoach, facts({ nowMs: Date.parse(CLASS.start_at) }), CLASS, retitled)).toBe('started');
  });

  test('the coach who scheduled it edits it', () => {
    const scheduler: CancelActor = { accountId: 'coach-sched', isOffice: false, isCoach: true };
    expect(classEditRefusal(scheduler, facts({ scheduledByAccountId: 'coach-sched' }), CLASS, retitled)).toBeNull();
  });

  test('a cover coach edits only once the cover is an hour old', () => {
    const covered = { coveringCoachAccountId: 'coach-other' };
    expect(classEditRefusal(otherCoach, facts({ ...covered, coverTakenMs: NOW - HOUR + 1 }), CLASS, retitled))
      .toBe('cover_too_recent');
    expect(classEditRefusal(otherCoach, facts({ ...covered, coverTakenMs: NOW - COVER_SETTLE_MS }), CLASS, retitled))
      .toBeNull();
  });

  test('any other coach is refused', () => {
    expect(classEditRefusal(otherCoach, facts(), CLASS, retitled)).toBe('not_class_coach');
  });

  test('a stale form is answered as changed before any coach-change refusal', () => {
    // Coach A scheduled it; the office has since handed it to coach B; A's form still names A.
    const scheduler: CancelActor = { accountId: 'coach-own', isOffice: false, isCoach: true };
    const handedOn = facts({ scheduledByAccountId: 'coach-own', current: { ...CLASS, coach_account_id: 'coach-b' } });
    expect(classEditRefusal(scheduler, handedOn, CLASS, { ...CLASS, location: 'Ring two' })).toBe('changed');
  });

  test('a coach, cover included, never changes who coaches it; the office may', () => {
    const recoached = { ...CLASS, coach_account_id: 'coach-other' };
    expect(classEditRefusal(ownCoach, facts(), CLASS, recoached)).toBe('coach_office_only');
    expect(classEditRefusal(
      otherCoach,
      facts({ coveringCoachAccountId: 'coach-other', coverTakenMs: NOW - 2 * HOUR }),
      CLASS,
      recoached,
    )).toBe('coach_office_only');
    expect(classEditRefusal(office, facts(), CLASS, recoached)).toBeNull();
  });
});

describe('what is refused', () => {
  test('a cancelled class, and a class that has ended, even for the office', () => {
    expect(classEditRefusal(office, facts({ status: 'cancelled' }), CLASS, retitled)).toBe('cancelled');
    expect(classEditRefusal(office, facts({ ended: true }), CLASS, retitled)).toBe('ended');
  });

  test('a class whose attendance is taken', () => {
    expect(classEditRefusal(office, facts({ attendanceTaken: true }), CLASS, retitled)).toBe('attendance_taken');
  });

  test('a capacity left as it is is never refused for the count', () => {
    expect(classEditRefusal(office, facts({ registered: 13 }), CLASS, retitled)).toBeNull();
  });

  test('a capacity below the number registered; equal to it is allowed', () => {
    expect(classEditRefusal(office, facts({ registered: 5 }), CLASS, { ...CLASS, capacity: 4 })).toBe('capacity_below');
    expect(classEditRefusal(office, facts({ registered: 5 }), CLASS, { ...CLASS, capacity: 5 })).toBeNull();
  });

  test('a form opened on other values is refused as changed, each field compared', () => {
    const fields: Array<Partial<ClassEditFields>> = [
      { title: 'Old title' },
      { start_at: '2026-12-14T22:00:00.000Z' },
      { end_at: '2026-12-15T01:00:00.000Z' },
      { location: 'Back room' },
      { capacity: 10 },
      { coach_account_id: 'coach-before' },
    ];
    for (const stale of fields) {
      expect(classEditRefusal(office, facts(), { ...CLASS, ...stale }, retitled)).toBe('changed');
    }
  });

  test('the same instant written another way is not a change', () => {
    const sameInstant = { ...CLASS, start_at: '2026-12-14T18:00:00-05:00' };
    expect(changedClassFields(CLASS, sameInstant)).toEqual([]);
    expect(classEditRefusal(office, facts(), sameInstant, retitled)).toBeNull();
  });

  test('a session tied to the class holds its start and end (Q4 = A), not its other fields', () => {
    const tied = facts({ sessionTied: true });
    expect(classEditRefusal(office, tied, CLASS, { ...CLASS, start_at: '2026-12-14T22:30:00.000Z' })).toBe('session_tied');
    expect(classEditRefusal(office, tied, CLASS, { ...CLASS, end_at: '2026-12-15T00:30:00.000Z' })).toBe('session_tied');
    expect(classEditRefusal(office, tied, CLASS, { ...CLASS, location: 'Ring two' })).toBeNull();
  });

  test('a save that changes nothing is not refused for attendance or a tied session', () => {
    expect(classEditRefusal(office, facts({ attendanceTaken: true, sessionTied: true }), CLASS, CLASS)).toBeNull();
  });
});

describe('a private session (Q2 = A)', () => {
  const privateSession = facts({ isPrivateSession: true, registered: 1, current: { ...CLASS, title: 'Private session', capacity: 1 } });
  const opened = privateSession.current;

  test('only the office edits it; its assigned coach does not', () => {
    expect(classEditRefusal(ownCoach, privateSession, opened, { ...opened, location: 'Ring two' })).toBe('private_session_office');
    expect(classEditRefusal(office, privateSession, opened, { ...opened, location: 'Ring two' })).toBeNull();
  });

  test('start, end and place change; title, capacity and coach do not', () => {
    expect(classEditRefusal(office, privateSession, opened, {
      ...opened, start_at: '2026-12-14T22:00:00.000Z', end_at: '2026-12-14T23:00:00.000Z', location: 'Ring two',
    })).toBeNull();
    expect(classEditRefusal(office, privateSession, opened, { ...opened, title: 'Mitt work' })).toBe('private_session_fields');
    expect(classEditRefusal(office, privateSession, opened, { ...opened, capacity: 2 })).toBe('private_session_fields');
    expect(classEditRefusal(office, privateSession, opened, { ...opened, coach_account_id: 'coach-other' }))
      .toBe('private_session_fields');
  });
});

describe('36-F4: a moved time must still be to come (App Overwatch on #2738)', () => {
  const at = (ms: number) => new Date(ms).toISOString();

  test('moving the start or end so the class ends at or before now is refused, by the clock read under the lock', () => {
    const intoPast = { ...CLASS, start_at: at(NOW - 2 * HOUR), end_at: at(NOW - HOUR) };
    expect(classEditRefusal(office, facts(), CLASS, intoPast)).toBe('time_passed');
    const endsNow = { ...CLASS, start_at: at(NOW - HOUR), end_at: at(NOW) };
    expect(classEditRefusal(office, facts(), CLASS, endsNow)).toBe('time_passed');
    // Only the end moved, back to before now.
    expect(classEditRefusal(office, facts({ nowMs: Date.parse(CLASS.start_at) + 1 }), CLASS, { ...CLASS, end_at: at(Date.parse(CLASS.start_at) + 1) }))
      .toBe('time_passed');
  });

  test('a moved end that is still to come is allowed on a class under way (its start left alone)', () => {
    const running = facts({ nowMs: Date.parse(CLASS.start_at) + 1 });
    expect(classEditRefusal(office, running, CLASS, { ...CLASS, end_at: at(Date.parse(CLASS.start_at) + 2) })).toBeNull();
  });

  test('"now" is the database clock in the facts, not this machine\'s clock', () => {
    // The same edit, judged by two database clocks.
    const next = { ...CLASS, start_at: at(NOW + HOUR), end_at: at(NOW + 2 * HOUR) };
    expect(classEditRefusal(office, facts(), CLASS, next)).toBeNull();
    expect(classEditRefusal(office, facts({ nowMs: NOW + 2 * HOUR }), CLASS, next)).toBe('time_passed');
  });

  test('a time already passed is answered before attendance taken or a tied session (both refusals, nothing written)', () => {
    const intoPast = { ...CLASS, start_at: at(NOW - 2 * HOUR), end_at: at(NOW - HOUR) };
    expect(classEditRefusal(office, facts({ attendanceTaken: true }), CLASS, intoPast)).toBe('time_passed');
    expect(classEditRefusal(office, facts({ sessionTied: true }), CLASS, intoPast)).toBe('time_passed');
  });

  test('an edit that leaves the times alone is judged as before: a running class changes its place', () => {
    const running = facts({ nowMs: Date.parse(CLASS.start_at) + 1 });
    expect(classEditRefusal(office, running, CLASS, { ...CLASS, location: 'Ring two' })).toBeNull();
  });
});

describe('36-F5: a class that already holds what was sent is unchanged (App Overwatch on #2738)', () => {
  test('a second press after a lost reply, on the form opened before the first, is unchanged, not changed', () => {
    // The first press saved retitled; its answer was lost. The form still carries CLASS as opened.
    const afterFirst = facts({ current: retitled });
    expect(classEditRefusal(office, afterFirst, CLASS, retitled)).toBeNull();
    expect(classEditRefusal(ownCoach, afterFirst, CLASS, retitled)).toBeNull();
  });

  test('a stale form that sends anything else is still answered as changed', () => {
    const afterFirst = facts({ current: retitled });
    expect(classEditRefusal(office, afterFirst, CLASS, { ...retitled, location: 'Ring two' })).toBe('changed');
    expect(classEditRefusal(office, afterFirst, CLASS, CLASS)).toBe('changed');
  });

  test('the checks on who may edit still come first', () => {
    const afterFirst = facts({ current: retitled });
    expect(classEditRefusal(otherCoach, afterFirst, CLASS, retitled)).toBe('not_class_coach');
    expect(classEditRefusal(ownCoach, { ...afterFirst, nowMs: Date.parse(CLASS.start_at) }, CLASS, retitled)).toBe('started');
    expect(classEditRefusal(ownCoach, { ...afterFirst, isPrivateSession: true }, CLASS, retitled)).toBe('private_session_office');
    expect(classEditRefusal(office, { ...afterFirst, status: 'cancelled' }, CLASS, retitled)).toBe('cancelled');
    expect(classEditRefusal(office, { ...afterFirst, ended: true }, CLASS, retitled)).toBe('ended');
  });
});

describe('PR d item 1: a start moved into the past (App Overwatch on #2756)', () => {
  const at = (ms: number) => new Date(ms).toISOString();

  test('moving a future class\'s start to a time already gone is refused, though its end is still to come', () => {
    const startGone = { ...CLASS, start_at: at(NOW - HOUR), end_at: at(NOW + HOUR) };
    expect(classEditRefusal(office, facts(), CLASS, startGone)).toBe('time_passed');
    expect(classEditRefusal(ownCoach, facts(), CLASS, startGone)).toBe('time_passed');
    // A start of exactly now has passed.
    expect(classEditRefusal(office, facts(), CLASS, { ...startGone, start_at: at(NOW) })).toBe('time_passed');
  });

  test('a start moved to a time still to come is allowed, by the database clock in the facts', () => {
    const later = { ...CLASS, start_at: at(NOW + 1), end_at: at(NOW + HOUR) };
    expect(classEditRefusal(office, facts(), CLASS, later)).toBeNull();
    expect(classEditRefusal(office, facts({ nowMs: NOW + 1 }), CLASS, later)).toBe('time_passed');
  });

  test('an edit that leaves the start alone is judged as now: a class under way changes its place or places', () => {
    const running = facts({ nowMs: Date.parse(CLASS.start_at) + 1 });
    expect(classEditRefusal(office, running, CLASS, { ...CLASS, location: 'Ring two' })).toBeNull();
    expect(classEditRefusal(office, running, CLASS, { ...CLASS, capacity: 14 })).toBeNull();
  });
});

describe('PR d item 3: a private session is held to booking\'s length limit', () => {
  const at = (ms: number) => new Date(ms).toISOString();
  const privateSession = facts({ isPrivateSession: true, registered: 1, current: { ...CLASS, title: 'Private session', capacity: 1 } });
  const opened = privateSession.current;
  const start = Date.parse(CLASS.start_at);
  const MINUTE = 60 * 1000;

  test('an end moved past 480 minutes after the start is refused; 480 exactly is allowed', () => {
    expect(classEditRefusal(office, privateSession, opened, { ...opened, end_at: at(start + 481 * MINUTE) })).toBe('session_too_long');
    expect(classEditRefusal(office, privateSession, opened, { ...opened, end_at: at(start + 480 * MINUTE) })).toBeNull();
  });

  test('a class that is not a private session keeps no such limit', () => {
    expect(classEditRefusal(office, facts(), CLASS, { ...CLASS, end_at: at(start + 600 * MINUTE) })).toBeNull();
  });
});
