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
