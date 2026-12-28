/*
 * A stored staff name that is really a sign-in -- the person's own account id,
 * or anything with "@" -- is never printed (OD-2026-10-06-025). One case per
 * server reader; the database is mocked, so each also pins that the reader's
 * SQL selects the id it hands the name helper.
 */
jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn() }));
jest.mock('./guardianAccess', () => ({ isGuardianLinkedToAthlete: () => Promise.resolve(true) }));

import { listAthleteCoachMessages, listGuardianCopiesOfAthleteMessages } from './athleteCoachMessages';
import { getAthleteCohortReport } from './competenceCohorts';
import { query, queryOne } from './db';
import { listFamilyGoalsForGuardian, listFamilyGoalsForStaff } from './familyGoals';
import { listSupportForStaff } from './familySupportRecords';
import { listFamilyNotesForStaff } from './parentTasks';
import { staffDisplayName } from './profileDb';

const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;

const ID = 'Coach-Login-7';
const LOGIN = 'dana.fox@example.test';
// The id as stored (any case, with or without a title), and an address.
// \uFF20 and \uFF43 are the full-width "@" and "c".
const SIGN_INS = ['coach-login-7', 'Coach COACH-LOGIN-7', 'other@example.test', 'other\uFF20example.test', '\uFF43oach-login-7'];

/** Every query answers `rows`; returns the SQL that was run. */
function answer(rows: unknown[]): () => string {
  mockQuery.mockResolvedValue(rows);
  return () => mockQuery.mock.calls.map((call) => String(call[0])).join('\n');
}

afterEach(() => {
  jest.resetAllMocks();
});

describe.each(SIGN_INS)('a stored "%s"', (stored) => {
  const note = {
    note_id: 'n1', athlete_id: 'ath-1', note_text: 'Hello', created_at: '2026-01-01T00:00:00.000Z',
    author_role: 'coach', author_account_id: ID, login_email: LOGIN, staff_display_name: stored,
  };

  test('athlete coach messages, both readers', async () => {
    const sql = answer([note]);
    const own = await listAthleteCoachMessages('org-1', 'ath-1');
    const guardian = await listGuardianCopiesOfAthleteMessages('org-1', ['ath-1']);
    for (const [message] of [own, guardian]) {
      expect(message.from_name).toBe('Coach Dana Fox');
      expect(JSON.stringify(message)).not.toMatch(/login-7/i);
    }
    expect(sql().match(/co\.coach_account_id as author_account_id/g)).toHaveLength(2);
  });

  const goal = {
    goal_id: 'g1', title: 'T', support_action: 'S', target_date: null, state: 'active', completed_at: null,
    created_by_account_id: ID, created_by_role: 'coach', login_email: LOGIN, staff_display_name: stored,
  };

  test('family goals, the guardian and the staff readers', async () => {
    const sql = answer([goal]);
    const [forGuardian] = await listFamilyGoalsForGuardian('org-1', 'parent-1', 'ath-1');
    const [forStaff] = await listFamilyGoalsForStaff('org-1', 'ath-1');
    expect(forGuardian.set_by).toBe('Coach Dana Fox');
    expect(forStaff.set_by).toBe('Coach Dana Fox');
    expect(JSON.stringify([forGuardian, forStaff])).not.toMatch(/login-7/i);
    expect(sql()).toContain('g.created_by_account_id');
  });

  test('family support records', async () => {
    const sql = answer([{
      record_id: 'r1', support_kind: 'Ride', provided_on: '2026-01-01', created_at: '2026-01-01',
      recorder_account_id: ID, recorder_email: LOGIN, recorder_display_name: stored,
    }]);
    const [record] = await listSupportForStaff('org-1', 'ath-1');
    expect(record.recorded_by_name).toBe('Dana Fox');
    expect(JSON.stringify(record)).not.toMatch(/login-7/i);
    expect(sql()).toContain('acc.account_id as recorder_account_id');
  });

  test('family notes for staff', async () => {
    const sql = answer([{
      note_id: 'n1', note_text: 'Hi', posted_at: '2026-01-01T00:00:00.000Z', author_account_id: ID,
      author_login: LOGIN, author_display_name: stored, author_role: 'admin', has_task: false,
      due_date: null, completed_at: null,
    }]);
    const [familyNote] = await listFamilyNotesForStaff('org-1', 'ath-1');
    expect(familyNote.posted_by_name).toBe('Admin Dana Fox');
    expect(JSON.stringify(familyNote)).not.toMatch(/login-7/i);
    expect(sql()).toContain('a.account_id as author_account_id');
  });

  test('cohort sign-offs', async () => {
    mockQueryOne.mockResolvedValue({ athlete_id: 'ath-1', dob: '2000-01-01' });
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('pilot.cohort_signoffs')) {
        expect(sql).toContain('acc.account_id as signer_account_id');
        return [{
          cohort_id: 'c1', signoff_id: 's1', signed_off_at: '2026-01-01T00:00:00.000Z',
          signer_account_id: ID, signer_email: LOGIN, signer_display_name: stored,
        }];
      }
      if (sql.includes('pilot.cohort_definitions')) {
        return [{ cohort_id: 'c1', cohort_name: 'Room', required_domains: '', tenure_bands: '' }];
      }
      return [];
    });
    const report = await getAthleteCohortReport('org-1', 'ath-1');
    expect(report?.fits[0].signoff?.signed_off_by_name).toBe('Dana Fox');
    expect(JSON.stringify(report)).not.toMatch(/login-7/i);
  });

  test('the profile card staff name', () => {
    expect(staffDisplayName(LOGIN, ID, stored)).toBe('Dana Fox');
  });
});
