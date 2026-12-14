// Two ways a resend's P14 notes are answered, kept apart in memberSparringNotes
// (OVERWATCH 7428151519 on PR-c, lane SAVEFAIL-P3):
//   - a sparring save answered as a replay (`record: false`, plan Q2 A): the
//     notes are shown again in full with no showing id; nothing is recorded and
//     nothing is read back;
//   - End session's finish sent again (`replay`, lane SP14): the showings this
//     run recorded are read back, each with its display and event id; nothing
//     is recorded.
// The database is mocked: which reads and writes are asked for is the evidence.

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));
jest.mock('./usabMembership', () => ({ readMembershipIfApplied: jest.fn(async () => null) }));
jest.mock('./athletePhysicals', () => ({ ...jest.requireActual('./athletePhysicals'), listPhysicalsIfApplied: jest.fn(async () => []) }));

import { SPARRING_NOTE_KEYS, sessionRunNotes, sparringExposureNotes } from './appNotes';
import { query, queryOne, withTransaction } from './db';

const DAY = '2026-06-15';

/** The showings already recorded, by source: every note key shown once, as a badge, under its own event id. */
function recordedFor(sourceKind: string, sourceId: string) {
  return (sql: string, params: unknown[] = []) => {
    if (sql.includes('e.event_id::text as event_id') && params[1] === sourceKind && params[2] === sourceId) {
      return SPARRING_NOTE_KEYS.map((key) => ({
        event_id: `${sourceId}-${key}`, note_key: key, athlete_id: 'ath-1', display: 'badge' as const,
      }));
    }
    return null;
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  (queryOne as jest.Mock).mockResolvedValue({ dob: '2010-01-01' });
  (withTransaction as jest.Mock).mockRejectedValue(new Error('the test records nothing'));
});

/** The read-back of recorded showings (recordedShowings), not the "shown under this run" check. */
const readsOfShowings = () =>
  (query as jest.Mock).mock.calls.filter(([sql]) => String(sql).includes('e.event_id::text as event_id'));

test('a sparring save answered as a replay (record: false): every note in full with no showing id; nothing recorded, nothing read back, even with a showing on file for that save', async () => {
  const onFile = recordedFor('sparring_exposure', 'exp-1');
  (query as jest.Mock).mockImplementation(async (sql: string, params: unknown[]) => onFile(sql, params) ?? []);

  const result = await sparringExposureNotes({
    organizationId: 'org-1', shownToAccountId: 'acct-1', day: DAY,
    exposure: { exposure_id: 'exp-1', athlete_id: 'ath-1', partner_athlete_id: null },
    record: false,
  });

  expect(result.notes.length).toBeGreaterThan(0);
  for (const note of result.notes) expect(note).toMatchObject({ display: 'full', event_id: null });
  expect(withTransaction).not.toHaveBeenCalled();
  expect(readsOfShowings()).toHaveLength(0);
});

test("End session's finish sent again (replay): the showings this run recorded are read back, each with its display and event id; nothing recorded", async () => {
  const onFile = recordedFor('session_run', 'run-1');
  (query as jest.Mock).mockImplementation(async (sql: string, params: unknown[]) => {
    if (sql.includes('from pilot.athletes a')) return [{ athlete_id: 'ath-1', shown_here: true }];
    return onFile(sql, params) ?? [];
  });

  const result = await sessionRunNotes({
    organizationId: 'org-1', shownToAccountId: 'acct-1', runId: 'run-1', startedAt: `${DAY}T15:00:00Z`,
    saved: [{ athlete_id: 'ath-1', contact_level: 'controlled_sparring' }],
    replay: true,
  });

  expect(result?.notes.length).toBeGreaterThan(0);
  for (const note of result?.notes ?? []) expect(note).toMatchObject({ display: 'badge', event_id: `run-1-${note.key}` });
  expect(withTransaction).not.toHaveBeenCalled();
  expect(readsOfShowings()).toHaveLength(1);
});

test('a first sparring save (no switch) records its showings', async () => {
  (query as jest.Mock).mockResolvedValue([]);
  const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const result = await sparringExposureNotes({
      organizationId: 'org-1', shownToAccountId: 'acct-1', day: DAY,
      exposure: { exposure_id: 'exp-1', athlete_id: 'ath-1', partner_athlete_id: null },
    });

    expect(result.notes.length).toBeGreaterThan(0);
    expect(withTransaction).toHaveBeenCalledTimes(1);
    expect(readsOfShowings()).toHaveLength(0);
  } finally {
    logged.mockRestore();
  }
});
