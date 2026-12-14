/**
 * The family projection of an athlete record and a coach review
 * (familyRecordView.ts): what an athlete or a guardian receives, and above
 * all what they do not -- the coach's account id (OD-2026-10-06-025 ruling 2).
 */

import { getCoachDisplayName } from './achievements';
import type { PilotAthlete, PilotCoachReview, PilotSessionRecord } from './contracts';
import { queryOne } from './db';
import {
  athleteIsAdultOnFile,
  isFamilyRecordCaller,
  toAdultOwnSession,
  toFamilySession,
  toFamilyAthlete,
  toFamilyAthletes,
  toFamilyCoachReviews,
} from './familyRecordView';

jest.mock('./achievements', () => ({ getCoachDisplayName: jest.fn() }));
jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn() }));

const mockCoachName = jest.mocked(getCoachDisplayName);

const COACH_ID = 'coach-alvarez@punxsyprominence.org';
const OTHER_COACH_ID = 'coach-pike@punxsyprominence.org';

beforeEach(() => {
  mockCoachName.mockReset();
  mockCoachName.mockImplementation(async (_org, accountId) =>
    accountId === COACH_ID ? 'Coach Alvarez' : 'Coach Pike',
  );
});

// The storage row as `select *` returns it: the contract fields plus the
// columns the migrations added afterwards, which the projection must not
// carry either.
const athleteRow = (overrides: Partial<PilotAthlete> & Record<string, unknown> = {}): PilotAthlete => ({
  athlete_id: 'ATH-1',
  full_name: 'Marisol Vance',
  dob: '2010-03-04',
  weight_class: '132',
  gym_status: 'active',
  emergency_contact: 'Rosa Vance 814-555-0110',
  active_flag: true,
  coach_id: COACH_ID,
  created_at: '2026-08-01T00:00:00.000Z',
  updated_at: '2026-08-02T00:00:00.000Z',
  ...({ organization_id: 'org-1', emergency_contact_note: 'Rosa Vance 814-555-0110', deleted_at: null } as Record<string, unknown>),
  ...overrides,
});

const reviewRow = (overrides: Partial<PilotCoachReview> & Record<string, unknown> = {}): PilotCoachReview => ({
  review_id: 'rev-1',
  session_id: 'sess-1',
  coach_id: COACH_ID,
  decision: 'progress',
  notes: 'Jab is landing. Keep the rear hand home.',
  approved_flag: true,
  created_at: '2026-08-03T00:00:00.000Z',
  updated_at: '2026-08-03T00:00:00.000Z',
  ...({ organization_id: 'org-1' } as Record<string, unknown>),
  ...overrides,
});

describe('who is a family caller', () => {
  test.each(['athlete', 'parent'] as const)('%s is', (role) => {
    expect(isFamilyRecordCaller(role)).toBe(true);
  });
  test.each(['coach', 'admin', 'organization_admin', 'platform_owner', 'board', 'volunteer', 'staff'] as const)(
    '%s is not',
    (role) => {
      expect(isFamilyRecordCaller(role)).toBe(false);
    },
  );
});

describe('the family athlete', () => {
  test('carries the record with coach_name in place of coach_id, and nothing the row grew later', async () => {
    const [item] = await toFamilyAthletes('org-1', [athleteRow()], 'athlete');

    expect(item).toEqual({
      athlete_id: 'ATH-1',
      full_name: 'Marisol Vance',
      dob: '2010-03-04',
      weight_class: '132',
      gym_status: 'active',
      emergency_contact: 'Rosa Vance 814-555-0110',
      active_flag: true,
      coach_name: 'Coach Alvarez',
      created_at: '2026-08-01T00:00:00.000Z',
      updated_at: '2026-08-02T00:00:00.000Z',
    });
    // The whole serialised item, not one key: an id smuggled under another
    // name would pass a `not.toHaveProperty('coach_id')`.
    expect(JSON.stringify(item)).not.toContain(COACH_ID);
    expect(JSON.stringify(item)).not.toContain('org-1');
  });

  // #1558 item three; Jason 2026-10-13, Q-C (OD-2026-10-13-006): a parent is
  // not sent a contact's name, and this field has no relationship to show.
  test('a parent receives the same record without emergency_contact, under any key', async () => {
    const [item] = await toFamilyAthletes('org-1', [athleteRow()], 'parent');

    expect(Object.keys(item).sort()).toEqual([
      'active_flag', 'athlete_id', 'coach_name', 'created_at', 'dob', 'full_name', 'gym_status', 'updated_at', 'weight_class',
    ]);
    expect(JSON.stringify(item)).not.toContain('Rosa Vance');
    expect(JSON.stringify(item)).not.toContain('814-555-0110');
  });

  test('names the coach through the tenancy-scoped reader, once per distinct coach', async () => {
    const items = await toFamilyAthletes('org-7', [
      athleteRow({ athlete_id: 'ATH-1' }),
      athleteRow({ athlete_id: 'ATH-2', coach_id: OTHER_COACH_ID }),
      athleteRow({ athlete_id: 'ATH-3' }),
    ], 'parent');

    expect(items.map((item) => item.coach_name)).toEqual(['Coach Alvarez', 'Coach Pike', 'Coach Alvarez']);
    expect(mockCoachName).toHaveBeenCalledTimes(2);
    expect(mockCoachName).toHaveBeenCalledWith('org-7', COACH_ID);
    expect(mockCoachName).toHaveBeenCalledWith('org-7', OTHER_COACH_ID);
  });

  test('a coach the reader cannot name (deleted, lapsed, or a stranger) shows the floor phrase, never the id', async () => {
    mockCoachName.mockResolvedValue('Your coach');

    const item = await toFamilyAthlete('org-1', athleteRow(), 'athlete');

    expect(item.coach_name).toBe('Your coach');
    expect(JSON.stringify(item)).not.toContain(COACH_ID);
  });

  test('an empty list makes no name lookup', async () => {
    await expect(toFamilyAthletes('org-1', [], 'parent')).resolves.toEqual([]);
    expect(mockCoachName).not.toHaveBeenCalled();
  });
});

describe('the family coach review', () => {
  test('carries the review with coach_name in place of coach_id', async () => {
    const items = await toFamilyCoachReviews('org-1', [reviewRow()]);

    expect(items).toEqual([
      {
        review_id: 'rev-1',
        session_id: 'sess-1',
        coach_name: 'Coach Alvarez',
        decision: 'progress',
        notes: 'Jab is landing. Keep the rear hand home.',
        approved_flag: true,
        created_at: '2026-08-03T00:00:00.000Z',
        updated_at: '2026-08-03T00:00:00.000Z',
      },
    ]);
    expect(JSON.stringify(items)).not.toContain(COACH_ID);
    expect(JSON.stringify(items)).not.toContain('org-1');
  });

  test('a deleted coach shows the floor phrase on every review they wrote', async () => {
    mockCoachName.mockResolvedValue('Your coach');

    const items = await toFamilyCoachReviews('org-1', [reviewRow(), reviewRow({ review_id: 'rev-2' })]);

    expect(items.map((item) => item.coach_name)).toEqual(['Your coach', 'Your coach']);
    expect(JSON.stringify(items)).not.toContain(COACH_ID);
    expect(mockCoachName).toHaveBeenCalledTimes(1);
  });
});

/* D18 (lane ADULTVIEW-1; an AI decision under Jason's 2026-12-11 words, not
   his own ruling). */
describe('toAdultOwnSession and athleteIsAdultOnFile (D18)', () => {
  const mockQueryOne = jest.mocked(queryOne);
  const session = (overrides: Partial<PilotSessionRecord> = {}): PilotSessionRecord => ({
    session_id: 's1', athlete_id: 'ATH-1', date: '2026-10-01', rpe: 6, rpe_method: 'athlete_post_session_self_report',
    duration_minutes: 40, notes: '', completed_flag: true, created_at: '2026-10-01T22:00:00.000Z',
    updated_at: '2026-10-01T23:00:00.000Z', checked_out_at: '2026-10-01T23:00:00.000Z', close_method: 'athlete_check_out',
    last_activity_at: '2026-10-01T23:00:00.000Z', inactivity_minutes: null, session_type: 'technique', enjoyment: 3,
    ...overrides,
  } as PilotSessionRecord);

  test('the adult projection is the family projection plus exactly the two stored answers', () => {
    const row = session();
    expect(toAdultOwnSession(row)).toEqual({ ...toFamilySession(row), session_type: 'technique', enjoyment: 3 });
    expect(Object.keys(toFamilySession(row))).not.toEqual(expect.arrayContaining(['session_type']));
    expect(Object.keys(toFamilySession(row))).not.toEqual(expect.arrayContaining(['enjoyment']));
  });

  test('an answer not given is null on the adult projection, never absent or a default', () => {
    expect(toAdultOwnSession(session({ session_type: undefined, enjoyment: undefined }))).toEqual(
      expect.objectContaining({ session_type: null, enjoyment: null }),
    );
  });

  const NOON = new Date('2026-12-12T17:00:00.000Z'); // 2026-12-12 at the gym
  const EVENING = new Date('2026-12-13T03:00:00.000Z'); // still 2026-12-12 at the gym, already 12-13 in UTC

  test.each([
    ['18 today', { dob: '2008-12-12' }, NOON, true],
    ['well over 18', { dob: '1980-01-31' }, NOON, true],
    ['18 tomorrow', { dob: '2008-12-13' }, NOON, false],
    ['18 tomorrow at the gym, today in UTC', { dob: '2008-12-13' }, EVENING, false],
    ['no date of birth', { dob: null }, NOON, false],
    ['an unreadable date of birth', { dob: 'unknown' }, NOON, false],
    ['no live row (removed, or another gym)', null, NOON, false],
  ])('%s', async (_label, row, now, expected) => {
    mockQueryOne.mockResolvedValueOnce(row as never);
    await expect(athleteIsAdultOnFile('org-1', 'ATH-1', now)).resolves.toBe(expected);
    const [sql, params] = mockQueryOne.mock.calls[mockQueryOne.mock.calls.length - 1];
    expect(String(sql)).toContain('deleted_at is null');
    expect(String(sql)).toContain('organization_id = $1 and athlete_id = $2');
    expect(params).toEqual(['org-1', 'ATH-1']);
  });
});
