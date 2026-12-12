import { GYM_TIME_ZONE } from '../../lib/gymTime';
import { NO_ATHLETE_NOTE_PLACEHOLDER } from '../../shared/sessionNoteSemantics';

import { query, queryOne } from './db';
import {
  getTodaySessionNote,
  isSessionNoteWriter,
  isSessionRunningForAthleteToday,
  listAthletesWithSessionToday,
  listTodaySharedSessionNotes,
} from './sessionNotes';

jest.mock('./db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
}));

const mockQueryOne = queryOne as jest.Mock;
const mockQuery = query as jest.Mock;
const STARTED = '2026-09-25 22:00:00+00';
const STARTED_ISO = '2026-09-25T22:00:00.000Z';

/** The SQL and parameters of the one `query` call (getTodaySessionNote reads every row of the day). */
function lastQueryCall(): { sql: string; params: unknown[] } {
  expect(mockQuery).toHaveBeenCalledTimes(1);
  const [sql, params] = mockQuery.mock.calls[0];
  return { sql: String(sql), params: params as unknown[] };
}

afterEach(() => {
  jest.clearAllMocks();
});

const ORG = 'punxsy_prominence';
const ATHLETE = 'athlete-1';

/** The SQL and bound parameters the function actually built for this call. */
function lastCall(): { sql: string; params: unknown[] } {
  expect(mockQueryOne).toHaveBeenCalledTimes(1);
  const [sql, params] = mockQueryOne.mock.calls[0];
  return { sql: String(sql), params: params as unknown[] };
}

// The bug this module exists to avoid is a whole-evening one: a coach on the
// floor at 8pm being told the athlete in front of them has no session today,
// because the stored `date` is UTC and has already become tomorrow. These
// cases read the query the function actually constructs rather than comparing
// two date literals, so a change that quietly reintroduces the UTC day fails
// here rather than at the gym.

describe('the day it asks the database about', () => {
  it('uses the gym-evening day, not the UTC day that has already rolled over', async () => {
    mockQuery.mockResolvedValue([]);

    // 2026-09-25 20:30 in America/New_York is 2026-09-26 00:30 UTC.
    // A UTC-derived day would say 2026-09-26 and find nothing.
    await getTodaySessionNote(ORG, ATHLETE, '2026-09-26T00:30:00Z');

    const { params } = lastQueryCall();
    expect(params).toEqual([ORG, ATHLETE, '2026-09-25']);
  });

  it('still agrees with UTC earlier in the same day', async () => {
    mockQuery.mockResolvedValue([]);
    await getTodaySessionNote(ORG, ATHLETE, '2026-09-25T18:00:00Z');
    expect(lastQueryCall().params).toEqual([ORG, ATHLETE, '2026-09-25']);
  });

  it('reduces created_at in the gym zone rather than reading it in UTC', async () => {
    mockQuery.mockResolvedValue([]);
    await getTodaySessionNote(ORG, ATHLETE, '2026-09-25T18:00:00Z');

    const { sql } = lastQueryCall();
    expect(sql).toContain(`(created_at at time zone '${GYM_TIME_ZONE}')::date`);
    expect(GYM_TIME_ZONE).toBe('America/New_York');
  });

  // Not "a malformed date column is handled" -- the column is never consulted,
  // which is why nothing it contains can move a session between days.
  it('never consults the drifting date column', async () => {
    mockQuery.mockResolvedValue([]);
    await getTodaySessionNote(ORG, ATHLETE, '2026-09-25T18:00:00Z');

    // Strip the ::date casts first: those are the reduction this module does
    // ON created_at, not a reference to the stored `date` column. What must
    // not appear is the column itself.
    const sqlWithoutCasts = lastQueryCall().sql.replace(/::date/g, '');
    expect(sqlWithoutCasts).not.toMatch(/\bdate\b/);
  });

  // The database does the ordering; what this pins is that it was ASKED to.
  // A unit test with a mocked driver cannot prove Postgres sorted correctly.
  // SESSNOTE-1 PR c: every session of the day, newest first -- a later
  // session no longer hides an earlier shared note.
  it('asks for every session of the day, newest first, not one row', async () => {
    mockQuery.mockResolvedValue([]);
    await getTodaySessionNote(ORG, ATHLETE, '2026-09-25T18:00:00Z');

    const { sql } = lastQueryCall();
    expect(sql).toMatch(/order\s+by\s+created_at\s+desc/i);
    expect(sql).not.toMatch(/limit\s+1/i);
  });

  it('binds the athlete and organization rather than interpolating them', async () => {
    mockQuery.mockResolvedValue([]);
    await getTodaySessionNote(ORG, ATHLETE, '2026-09-25T18:00:00Z');

    const { sql } = lastQueryCall();
    expect(sql).not.toContain(ATHLETE);
    expect(sql).not.toContain(ORG);
    expect(sql).toContain('$1');
    expect(sql).toContain('$2');
    expect(sql).toContain('$3');
  });
});

describe('what it gives back', () => {
  it('returns null when no session was started today', async () => {
    mockQuery.mockResolvedValue([]);
    await expect(getTodaySessionNote(ORG, ATHLETE)).resolves.toBeNull();
  });

  it('returns the athlete’s words exactly, line breaks intact', async () => {
    const written = 'Left shoulder is still sore.\n\nGoing to go light on the bag.';
    mockQuery.mockResolvedValue([{ notes: written, session_started_at: STARTED }]);
    await expect(getTodaySessionNote(ORG, ATHLETE)).resolves.toEqual({ note: written, notes: [{ note: written, session_started_at: STARTED_ISO }] });
  });

  // A session with no human note is NOT the same answer as no session, and
  // the coach screen says different things for the two.
  it('distinguishes "session, no note" from "no session"', async () => {
    mockQuery.mockResolvedValue([{ notes: NO_ATHLETE_NOTE_PLACEHOLDER, session_started_at: STARTED }]);
    await expect(getTodaySessionNote(ORG, ATHLETE)).resolves.toEqual({ note: null, notes: [] });
  });

  it.each(['GREEN', 'YELLOW', 'RED'])(
    'never hands out the historical Auto check-in readiness %s as a human note',
    async (band) => {
      mockQueryOne.mockResolvedValue({ notes: `Auto check-in readiness ${band}` });
      await expect(getTodaySessionNote(ORG, ATHLETE)).resolves.toEqual({ note: null, notes: [] });
    },
  );

  // The column is `not null`, but nothing in the schema forbids '' -- the
  // write path's requireString does, and the laptop seeder (scripts/seed-data.ts,
  // retired 2026-10-03, OD-2026-10-03-002 section 10) did not use it. A blank note rendered on a coach's screen is a note that says nothing
  // while looking like one was written.
  it.each([
    ['an empty string', ''],
    ['a single space', ' '],
    ['whitespace and newlines only', '  \n\t \n '],
  ])('treats %s as no note', async (_label, stored) => {
    mockQuery.mockResolvedValue([{ notes: stored, session_started_at: STARTED }]);
    await expect(getTodaySessionNote(ORG, ATHLETE)).resolves.toEqual({ note: null, notes: [] });
  });

  // Defensive rather than expected: the schema says not null, so this is
  // about not crashing if the driver ever hands back something else.
  it('treats a null note as no note', async () => {
    mockQuery.mockResolvedValue([{ notes: null, session_started_at: STARTED }]);
    await expect(getTodaySessionNote(ORG, ATHLETE)).resolves.toEqual({ note: null, notes: [] });
  });

  // Suppressing blank notes must not start trimming real ones: the spacing
  // and line breaks an athlete typed are theirs.
  it('keeps the surrounding whitespace of a real note', async () => {
    const typed = '  wrist is sore\n\n  ';
    mockQuery.mockResolvedValue([{ notes: typed, session_started_at: STARTED }]);
    await expect(getTodaySessionNote(ORG, ATHLETE)).resolves.toEqual({ note: typed, notes: [{ note: typed, session_started_at: STARTED_ISO }] });
  });

  it('returns only the note -- no rpe, completion or anything else off the row', async () => {
    mockQuery.mockResolvedValue([{ notes: 'ready', rpe: 7, completed_flag: true, session_id: 's-1', session_started_at: STARTED }]);
    const result = await getTodaySessionNote(ORG, ATHLETE);
    expect(result).toEqual({ note: 'ready', notes: [{ note: 'ready', session_started_at: STARTED_ISO }] });
    expect(Object.keys(result ?? {})).toEqual(['note', 'notes']);
    expect(Object.keys(result?.notes[0] ?? {})).toEqual(['note', 'session_started_at']);
  });

  it('selects only the note and the session start', async () => {
    mockQuery.mockResolvedValue([]);
    await getTodaySessionNote(ORG, ATHLETE, '2026-09-25T18:00:00Z');
    expect(lastQueryCall().sql).toMatch(/select\s+notes,\s+created_at::text\s+as\s+session_started_at\s+from/i);
  });

  it('a later session with no note does not hide an earlier shared one; note is the newest human note', async () => {
    mockQuery.mockResolvedValue([
      { notes: NO_ATHLETE_NOTE_PLACEHOLDER, session_started_at: '2026-09-25 23:00:00+00' },
      { notes: 'Second note.', session_started_at: '2026-09-25 22:30:00+00' },
      { notes: 'First note.', session_started_at: '2026-09-25 22:00:00+00' },
    ]);
    await expect(getTodaySessionNote(ORG, ATHLETE)).resolves.toEqual({
      note: 'Second note.',
      notes: [
        { note: 'Second note.', session_started_at: '2026-09-25T22:30:00.000Z' },
        { note: 'First note.', session_started_at: '2026-09-25T22:00:00.000Z' },
      ],
    });
  });
});

it('refuses rather than guessing a day it cannot resolve', async () => {
  mockQuery.mockResolvedValue([]);
  await expect(getTodaySessionNote(ORG, ATHLETE, 'not-a-date')).rejects.toThrow(
    'SESSION_NOTE_GYM_DAY_UNRESOLVED',
  );
  expect(mockQuery).not.toHaveBeenCalled();
});

// OD-2026-10-06-025 ruling 4: the writer of a session note is the athlete
// whose session it is -- a stand-in the row can support, since it records no
// author. Staff and parents are never the writer; another athlete is not.
describe('isSessionNoteWriter', () => {
  test('the athlete whose session it is', () => {
    expect(isSessionNoteWriter({ role: 'athlete', athleteId: 'ath-1' }, 'ath-1')).toBe(true);
  });

  test.each([
    ['another athlete', { role: 'athlete', athleteId: 'ath-2' }],
    ['an athlete principal with no athleteId', { role: 'athlete', athleteId: null }],
    ['a coach', { role: 'coach', athleteId: null }],
    ['an organization admin', { role: 'organization_admin', athleteId: null }],
    ['a parent', { role: 'parent', athleteId: null }],
    ['a coach whose principal somehow carries the athleteId', { role: 'coach', athleteId: 'ath-1' }],
  ])('%s is not', (_label, actor) => {
    expect(isSessionNoteWriter(actor, 'ath-1')).toBe(false);
  });
});

// F-067: whether a coach's run is under way for the athlete on the gym's day.
// The SQL's predicates are exercised against modelled rows in
// app/api/pilot/coach/athlete-session-note/route.test.ts; these cases pin the
// day it asks about and what it does with the answer.
describe('isSessionRunningForAthleteToday', () => {
  it('asks about the gym-evening day, bound, with the organization and athlete', async () => {
    mockQueryOne.mockResolvedValue({ running: false });
    await isSessionRunningForAthleteToday(ORG, ATHLETE, '2026-09-26T00:30:00Z');

    const { sql, params } = lastCall();
    expect(params).toEqual([ORG, ATHLETE, '2026-09-25']);
    expect(sql).toContain(`(r.started_at at time zone '${GYM_TIME_ZONE}')::date = $3::date`);
    expect(sql).not.toMatch(/current_date|now\(\)/i);
  });

  it('asks only of live runs in this organization, and only of marks that stand', async () => {
    mockQueryOne.mockResolvedValue({ running: false });
    await isSessionRunningForAthleteToday(ORG, ATHLETE, '2026-09-25T18:00:00Z');

    const { sql } = lastCall();
    expect(sql).toContain('from pilot.session_script_runs r');
    expect(sql).toContain('r.organization_id = $1');
    expect(sql).toContain("r.run_state = 'in_progress'");
    expect(sql).toContain('m.athlete_id = $2');
    expect(sql.match(/m\.removed_at is null/g)).toHaveLength(2);
    expect(sql).not.toMatch(/^\s*(insert|update|delete)\b/im);
  });

  it.each([
    [{ running: true }, true],
    [{ running: false }, false],
    [null, false],
  ])('row %p -> %p', async (row, expected) => {
    mockQueryOne.mockResolvedValue(row);
    await expect(isSessionRunningForAthleteToday(ORG, ATHLETE, '2026-09-25T18:00:00Z')).resolves.toBe(expected);
  });

  it('a failed read fails; it is not "no session"', async () => {
    mockQueryOne.mockRejectedValue(new Error('connection reset'));
    await expect(isSessionRunningForAthleteToday(ORG, ATHLETE, '2026-09-25T18:00:00Z')).rejects.toThrow('connection reset');
  });
});

// COACHNEED-1 PR a (23B-F4): the coach home's list of shared notes. The same
// day rule, the same newest row and the same three "no human note" forms as
// getTodaySessionNote, so the list and the one-athlete panel never disagree.
describe('COACHNEED-1 PR a: listAthletesWithSessionToday and listTodaySharedSessionNotes', () => {
  const mockQuery = query as jest.Mock;
  const row = (athleteId: string, notes: string) => ({
    athlete_id: athleteId,
    athlete_name: `Name ${athleteId}`,
    notes,
    session_started_at: '2026-09-25 22:00:00+00',
  });

  it('candidates are athlete ids on the gym-evening day, and no note is selected', async () => {
    mockQuery.mockResolvedValue([{ athlete_id: 'a1' }, { athlete_id: 'a2' }]);
    await expect(listAthletesWithSessionToday(ORG, '2026-09-26T00:30:00Z')).resolves.toEqual(['a1', 'a2']);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(params).toEqual([ORG, '2026-09-25']);
    expect(String(sql)).toContain(`(created_at at time zone '${GYM_TIME_ZONE}')::date = $2::date`);
    expect(String(sql)).not.toMatch(/\bnotes\b/);
    expect(String(sql)).toContain('where organization_id = $1');
  });

  it('reads nothing when no athlete is allowed', async () => {
    await expect(listTodaySharedSessionNotes(ORG, [], 25)).resolves.toEqual({ notes: [], truncated: false });
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('asks for every row of the gym day, only for the allowed athletes, in this organization', async () => {
    mockQuery.mockResolvedValue([]);
    await listTodaySharedSessionNotes(ORG, ['a1'], 25, '2026-09-26T00:30:00Z');
    const [sql, params] = mockQuery.mock.calls[0];
    expect(params).toEqual([ORG, ['a1'], '2026-09-25']);
    // SESSNOTE-1 PR c: one entry per session, not the newest per athlete.
    expect(String(sql)).not.toContain('distinct on');
    expect(String(sql)).toContain('s.athlete_id = any($2::text[])');
    expect(String(sql)).toContain(`(s.created_at at time zone '${GYM_TIME_ZONE}')::date = $3::date`);
    expect(String(sql)).not.toMatch(/\brpe\b/);
    // Another gym's session or name is never read: athlete ids repeat across
    // gyms (pilot.athletes is keyed by organization and athlete).
    expect(String(sql)).toContain('where s.organization_id = $1');
    expect(String(sql)).toMatch(/on ath\.organization_id = \$1 and ath\.athlete_id = s\.athlete_id and ath\.deleted_at is null/);
    // Newest session first, as the strip shows them.
    expect(String(sql)).toMatch(/order by s\.created_at desc\s*$/);
  });

  it('a withdrawn note, a system line and an empty note are not shared notes', async () => {
    mockQuery.mockResolvedValue([
      row('a1', NO_ATHLETE_NOTE_PLACEHOLDER),
      row('a2', 'Auto check-in readiness GREEN'),
      row('a3', '   \n '),
      row('a4', 'Knee hurts going down stairs.\nStill want to spar.'),
    ]);
    const result = await listTodaySharedSessionNotes(ORG, ['a1', 'a2', 'a3', 'a4'], 25);
    expect(result).toEqual({
      notes: [{
        athlete_id: 'a4',
        athlete_name: 'Name a4',
        note: 'Knee hurts going down stairs.\nStill want to spar.',
        // Postgres's text form leaves as ISO.
        session_started_at: '2026-09-25T22:00:00.000Z',
      }],
      truncated: false,
    });
  });

  it('two shared notes from one athlete today are two entries; a later empty session hides neither', async () => {
    mockQuery.mockResolvedValue([row('a1', NO_ATHLETE_NOTE_PLACEHOLDER), row('a1', 'Later note.'), row('a1', 'Earlier note.')]);
    const result = await listTodaySharedSessionNotes(ORG, ['a1'], 25);
    expect(result.notes.map((note) => note.note)).toEqual(['Later note.', 'Earlier note.']);
  });

  it('more than the limit is cut and says so', async () => {
    mockQuery.mockResolvedValue([row('a1', 'one'), row('a2', 'two'), row('a3', 'three')]);
    const result = await listTodaySharedSessionNotes(ORG, ['a1', 'a2', 'a3'], 2);
    expect(result.notes.map((note) => note.athlete_id)).toEqual(['a1', 'a2']);
    expect(result.truncated).toBe(true);
  });

  it('a failed read fails; it is not "no notes"', async () => {
    mockQuery.mockRejectedValue(new Error('connection reset'));
    await expect(listTodaySharedSessionNotes(ORG, ['a1'], 25)).rejects.toThrow('connection reset');
  });
});
