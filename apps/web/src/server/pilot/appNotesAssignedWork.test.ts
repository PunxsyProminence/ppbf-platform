// notesForAssignedWork (Backbone P14 notes on the staff saves that hand a member
// work; lane BB2-FU, FU-6; plan PR #2379, OVERWATCH Q2 A). Which saves get
// notes, on which day, recorded under which save, and what a failure reads as.
// The database is stubbed; the routes and the real recording are proved in
// appNotesAssignments.pg.test.ts.

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));
jest.mock('./usabMembership', () => ({ readMembershipIfApplied: jest.fn(async () => null) }));
jest.mock('./athletePhysicals', () => ({ ...jest.requireActual('./athletePhysicals'), listPhysicalsIfApplied: jest.fn(async () => []) }));
jest.mock('./competenceCohorts', () => ({ ...jest.requireActual('./competenceCohorts'), gymToday: jest.fn(() => '2026-06-15') }));

import { notesForAssignedWork } from './appNotes';
import { queryOne, withTransaction } from './db';
import { gymToday } from './competenceCohorts';

const mockQueryOne = queryOne as jest.Mock;
const mockWithTransaction = withTransaction as jest.Mock;

// Seven on the gym day the stub names (eight the day after), so under_8_contact
// shows only if the notes are judged on that day.
const DOB_SEVEN_ON_THE_DAY = '2018-06-16';

/** Every RECORD_SQL insert the notes make: [note key, athlete, source kind, source id, shown to]. */
let recorded: Array<[string, string, string, string, string]>;
/** The order members are read and recorded in. */
let timeline: string[];

beforeEach(() => {
  recorded = [];
  timeline = [];
  mockQueryOne.mockReset();
  mockQueryOne.mockImplementation(async (_text: string, params: unknown[]) => {
    timeline.push(`read ${params[1]}`);
    return { dob: DOB_SEVEN_ON_THE_DAY };
  });
  mockWithTransaction.mockReset();
  mockWithTransaction.mockImplementation(async (fn: (client: unknown) => Promise<unknown>) => {
    const client = {
      query: jest.fn(async (text: string, values?: unknown[]) => {
        if (text.includes('insert into pilot.app_note_events')) {
          const [, , key, athleteId, sourceKind, sourceId, shownTo] = values as string[];
          recorded.push([key, athleteId, sourceKind, sourceId, shownTo]);
          timeline.push(`record ${athleteId}`);
          return { rows: [{ display: 'full' }] };
        }
        return { rows: [] };
      }),
    };
    return fn(client);
  });
});

const base = { organizationId: 'org-1', shownToAccountId: 'acct-coach' };

describe('which saves get notes', () => {
  test('below sparring: undefined, nothing read or recorded (the route answer stays as it was)', async () => {
    const result = await notesForAssignedWork({
      ...base, kind: 'drill_assignment', members: [{ athleteId: 'ath-1', sourceId: 'asg-1' }], isSparringLevel: async () => false,
    });
    expect(result).toBeUndefined();
    expect(mockQueryOne).not.toHaveBeenCalled();
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  test('nobody was issued anything (a group card that reached no one): undefined, and the level is not even read', async () => {
    const isSparringLevel = jest.fn(async () => true);
    expect(await notesForAssignedWork({ ...base, kind: 'drill_assignment', members: [], isSparringLevel })).toBeUndefined();
    expect(isSparringLevel).not.toHaveBeenCalled();
  });

  test('the level cannot be read: null (the screen says the notes could not be checked), only the event logged', async () => {
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await notesForAssignedWork({
        ...base, kind: 'workout_issue', members: [{ athleteId: 'ath-1', sourceId: 'iss-1' }],
        isSparringLevel: async () => {
          throw Object.assign(new Error('read failed'), { code: '57014' });
        },
      });
      expect(result).toBeNull();
      expect(logged).toHaveBeenCalledWith({ event: 'app-notes-contact-level-read-failed', name: 'Error', code: '57014' });
      expect(mockWithTransaction).not.toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });
});

describe('at sparring level', () => {
  test('anything else that fails after the level read: null (not checked), only the event logged', async () => {
    (gymToday as jest.Mock).mockImplementationOnce(() => {
      throw new Error('clock');
    });
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await notesForAssignedWork({
        ...base, kind: 'drill_assignment', members: [{ athleteId: 'ath-1', sourceId: 'asg-1' }], isSparringLevel: async () => true,
      });
      expect(result).toBeNull();
      expect(logged).toHaveBeenCalledWith({ event: 'app-notes-assigned-work-failed', name: 'Error', code: null });
      expect(mockWithTransaction).not.toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });

  test("one member: the five notes judged on the gym's today, each recorded under the save's kind and id; the pairing unchecked", async () => {
    const result = await notesForAssignedWork({
      ...base, kind: 'workout_issue', members: [{ athleteId: 'ath-1', sourceId: 'iss-1' }], isSparringLevel: async () => true,
    });
    expect(result!.notes.map((note) => [note.key, note.athlete_id, note.display])).toEqual([
      ['under_8_contact', 'ath-1', 'full'], ['no_current_physical', 'ath-1', 'full'], ['not_covered_usab', 'ath-1', 'full'],
    ]);
    expect(result!.unchecked.map(({ key, athlete_id, reason }) => `${key}:${athlete_id}:${reason}`)).toEqual(['usab_pairing:ath-1:not_recorded']);
    expect(recorded).toEqual([
      ['under_8_contact', 'ath-1', 'workout_issue', 'iss-1', 'acct-coach'],
      ['no_current_physical', 'ath-1', 'workout_issue', 'iss-1', 'acct-coach'],
      ['not_covered_usab', 'ath-1', 'workout_issue', 'iss-1', 'acct-coach'],
    ]);
  });

  test("a group: each member under their own assignment, one member after another (one member's reads at a time)", async () => {
    const result = await notesForAssignedWork({
      ...base,
      kind: 'drill_assignment',
      members: [{ athleteId: 'ath-1', sourceId: 'asg-1' }, { athleteId: 'ath-2', sourceId: 'asg-2' }],
      isSparringLevel: async () => true,
    });
    expect(result!.notes.map((note) => `${note.athlete_id}:${note.key}`)).toEqual([
      'ath-1:under_8_contact', 'ath-1:no_current_physical', 'ath-1:not_covered_usab',
      'ath-2:under_8_contact', 'ath-2:no_current_physical', 'ath-2:not_covered_usab',
    ]);
    expect(result!.unchecked.map(({ key, athlete_id }) => `${athlete_id}:${key}`)).toEqual(['ath-1:usab_pairing', 'ath-2:usab_pairing']);
    expect(recorded.map(([, athleteId, kind, sourceId]) => `${athleteId}:${kind}:${sourceId}`)).toEqual([
      ...Array(3).fill('ath-1:drill_assignment:asg-1'), ...Array(3).fill('ath-2:drill_assignment:asg-2'),
    ]);
    expect(timeline.indexOf('read ath-2')).toBeGreaterThan(timeline.lastIndexOf('record ath-1'));
  });

  test("one member's date of birth cannot be read: their notes that need the age are unchecked; the next member's still show", async () => {
    mockQueryOne.mockImplementation(async (_text: string, params: unknown[]) => {
      timeline.push(`read ${params[1]}`);
      if (params[1] === 'ath-1') throw new Error('APP_NOTES_MEMBER_NOT_FOUND');
      return { dob: DOB_SEVEN_ON_THE_DAY };
    });
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await notesForAssignedWork({
        ...base,
        kind: 'drill_assignment',
        members: [{ athleteId: 'ath-1', sourceId: 'asg-1' }, { athleteId: 'ath-2', sourceId: 'asg-2' }],
        isSparringLevel: async () => true,
      });
      const of = (athleteId: string) => ({
        notes: result!.notes.filter((note) => note.athlete_id === athleteId).map((note) => note.key),
        unchecked: result!.unchecked.filter((entry) => entry.athlete_id === athleteId).map(({ key, reason }) => `${key}:${reason}`),
      });
      expect(of('ath-1').notes).not.toContain('under_8_contact');
      expect(of('ath-1').unchecked).toContain('under_8_contact:could_not_read');
      expect(of('ath-2')).toEqual({
        notes: ['under_8_contact', 'no_current_physical', 'not_covered_usab'],
        unchecked: ['usab_pairing:not_recorded'],
      });
      expect(logged).toHaveBeenCalledWith({ event: 'app-notes-dob-read-failed', name: 'Error', code: null });
    } finally {
      logged.mockRestore();
    }
  });
});
