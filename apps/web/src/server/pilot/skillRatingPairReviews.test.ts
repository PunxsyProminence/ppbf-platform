/** @jest-environment node */

// The SKREG-2b module (plan docs/current/SKREG2_PLAN.md section 5; OVERWATCH: GO
// on #2516) with the database mocked: what it reads, what it writes, what it
// refuses, and that no account id leaves it. The table's own refusals are
// proven on a real database in skillRatingPairReviews.pg.test.ts.

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn() }));
jest.mock('./achievements', () => ({ getStaffDisplayName: jest.fn() }));
jest.mock('./skillRatingWentBack', () => {
  const actual = jest.requireActual('./skillRatingWentBack');
  return { ...actual, listSkillRatingsWentBack: jest.fn() };
});

import { getStaffDisplayName } from './achievements';
import { query } from './db';
import { PilotError } from './errors';
import {
  SKILL_RATING_REVIEW_NOTE_MAX,
  listSkillRatingPairReviews,
  recordSkillRatingPairReview,
} from './skillRatingPairReviews';
import { listSkillRatingsWentBack, type SkillRatingWentBack } from './skillRatingWentBack';

const queryMock = query as jest.MockedFunction<typeof query>;
const nameMock = getStaffDisplayName as jest.MockedFunction<typeof getStaffDisplayName>;
const wentBackMock = listSkillRatingsWentBack as jest.MockedFunction<typeof listSkillRatingsWentBack>;

const VIEWER = 'acct-viewer-0001';
const NAMED = 'acct-named-0002';
const LEFT = 'acct-left-0003';

const E1 = '00000000-0000-4000-8000-000000000001';
const N1 = '00000000-0000-4000-8000-000000000002';
const E2 = '00000000-0000-4000-8000-000000000003';
const N2 = '00000000-0000-4000-8000-000000000004';

function pair(earlier: string, newer: string, family: 'SKILL-01' | 'SKILL-02' = 'SKILL-01'): SkillRatingWentBack {
  return {
    skill_family_id: family,
    skill_family_name: family === 'SKILL-01' ? 'Stance / Guard / Reset' : 'Jab System',
    compared_with: 'rating_before',
    earlier: { assessment_id: earlier, level: 4, label: 'Applies', administered_on: '2026-11-03', rated_by: 'a coach', rated_by_you: false },
    newer: { assessment_id: newer, level: 2, label: 'Developing', administered_on: '2026-12-01', rated_by: 'you', rated_by_you: true },
  };
}

function row(earlier: string, newer: string, account: string | null, role: string, at: string, note = '', activeHere = true) {
  return {
    earlier_assessment_id: earlier,
    newer_assessment_id: newer,
    note,
    reviewed_by_account_id: account,
    reviewed_by_role: role,
    reviewed_at: new Date(at),
    reviewer_active_here: activeHere,
  };
}

const WRITER = { organizationId: 'org-1', accountId: VIEWER, role: 'coach' };
const MARK = { athleteId: 'ath-1', earlierAssessmentId: E1, newerAssessmentId: N1, note: '  A hard day.  ' };

beforeEach(() => {
  jest.resetAllMocks();
  nameMock.mockImplementation(async (_org, account) => (account === NAMED ? 'Alex' : 'Would be named'));
});

describe('listSkillRatingPairReviews', () => {
  test('no pairs shown: nothing is read', async () => {
    await expect(listSkillRatingPairReviews('org-1', 'ath-1', [], VIEWER)).resolves.toEqual([]);
    expect(queryMock).not.toHaveBeenCalled();
  });

  test('reads one athlete in the caller\'s organization, for exactly the pairs shown, and writes nothing', async () => {
    queryMock.mockResolvedValue([]);
    const pairs = [pair(E1, N1), pair(E2, N2, 'SKILL-02')];
    await expect(listSkillRatingPairReviews('org-1', 'ath-1', pairs, VIEWER)).resolves.toEqual(
      pairs.map((p) => ({ ...p, reviews: [] })),
    );
    expect(queryMock).toHaveBeenCalledTimes(1);
    const [sql, params] = queryMock.mock.calls[0];
    expect(params).toEqual(['org-1', 'ath-1', [E1, E2], [N1, N2]]);
    expect(sql).toMatch(/r\.organization_id = \$1/);
    expect(sql).toMatch(/r\.athlete_id = \$2/);
    expect(sql).toMatch(/from pilot\.skill_rating_pair_reviews r/);
    expect(sql).not.toMatch(/\b(insert|update|delete)\b/i);
    expect(sql).not.toMatch(/pilot\.assessments/);
  });

  test('each pair gets its own marks, newest first; "you", a name for an active member here, else a role word', async () => {
    queryMock.mockResolvedValue([
      row(E1, N1, NAMED, 'organization_admin', '2026-12-09T10:00:00Z', 'Different standard.'),
      row(E2, N2, LEFT, 'coach', '2026-12-08T10:00:00Z', 'Real change.', false),
      row(E1, N1, VIEWER, 'coach', '2026-12-07T10:00:00Z', 'A hard day.'),
      row(E1, N1, null, 'admin', '2026-12-06T10:00:00Z'),
    ] as never);

    const items = await listSkillRatingPairReviews('org-1', 'ath-1', [pair(E1, N1), pair(E2, N2, 'SKILL-02')], VIEWER);

    expect(items[0].reviews).toEqual([
      { reviewed_by: 'Alex', reviewed_by_you: false, reviewed_at: '2026-12-09T10:00:00.000Z', note: 'Different standard.' },
      { reviewed_by: 'you', reviewed_by_you: true, reviewed_at: '2026-12-07T10:00:00.000Z', note: 'A hard day.' },
      // A deleted account: the row keeps its role, and reads as one.
      { reviewed_by: 'an organization admin', reviewed_by_you: false, reviewed_at: '2026-12-06T10:00:00.000Z', note: '' },
    ]);
    // A coach who has left is a role word and is not looked up.
    expect(items[1].reviews).toEqual([
      { reviewed_by: 'a coach', reviewed_by_you: false, reviewed_at: '2026-12-08T10:00:00.000Z', note: 'Real change.' },
    ]);
    expect(nameMock.mock.calls).toEqual([['org-1', NAMED]]);
    // The pair itself is passed through unchanged.
    expect(items[0]).toEqual({ ...pair(E1, N1), reviews: items[0].reviews });
    const text = JSON.stringify(items);
    for (const account of [VIEWER, NAMED, LEFT]) expect(text).not.toContain(account);
    expect(text).not.toMatch(/account_id|reviewed_by_role/);
  });
});

describe('recordSkillRatingPairReview', () => {
  test('a shown pair: one insert, in the writer\'s own name and role, with the trimmed note; no rating is written', async () => {
    wentBackMock.mockResolvedValue([pair(E2, N2, 'SKILL-02'), pair(E1, N1)]);
    queryMock.mockResolvedValue([]);
    await recordSkillRatingPairReview({ ...WRITER, role: 'admin' }, MARK);

    expect(wentBackMock).toHaveBeenCalledWith('org-1', 'ath-1', VIEWER);
    expect(queryMock).toHaveBeenCalledTimes(1);
    const [sql, params] = queryMock.mock.calls[0];
    expect(sql).toMatch(/^\s*insert into pilot\.skill_rating_pair_reviews\b/);
    expect(sql).not.toMatch(/pilot\.assessments|\b(update|delete)\b/i);
    expect(params).toEqual(['org-1', 'ath-1', E1, N1, 'A hard day.', VIEWER, 'admin']);
  });

  test('no note is an empty note', async () => {
    wentBackMock.mockResolvedValue([pair(E1, N1)]);
    queryMock.mockResolvedValue([]);
    await recordSkillRatingPairReview(WRITER, { ...MARK, note: undefined });
    expect(queryMock.mock.calls[0][1]?.[4]).toBe('');
  });

  test('a pair the rule does not show now is 409 and nothing is written', async () => {
    wentBackMock.mockResolvedValue([pair(E1, N2), pair(E2, N1)]);
    await expect(recordSkillRatingPairReview(WRITER, MARK)).rejects.toMatchObject({
      status: 409, code: 'SKILL_RATING_REVIEW_PAIR_NOT_SHOWN',
    });
    expect(queryMock).not.toHaveBeenCalled();
  });

  test.each([
    ['an earlier id that is not a rating id', { earlierAssessmentId: 'r-1' }],
    ['a newer id that is not text', { newerAssessmentId: 7 }],
    ['a note that is not text', { note: { text: 'x' } }],
    ['a note over the cap', { note: 'x'.repeat(SKILL_RATING_REVIEW_NOTE_MAX + 1) }],
  ])('%s is 400 before anything is read or written', async (_label, change) => {
    await expect(recordSkillRatingPairReview(WRITER, { ...MARK, ...change })).rejects.toMatchObject({
      status: 400, code: 'SKILL_RATING_REVIEW_INVALID',
    });
    expect(wentBackMock).not.toHaveBeenCalled();
    expect(queryMock).not.toHaveBeenCalled();
  });

  test.each([
    ['the table not there yet (migration not applied)', { code: '42P01' }, 503, 'SKILL_RATING_REVIEWS_UNAVAILABLE'],
    ['the guard: the pair stopped being one athlete\'s pair', { code: '23514', constraint: 'pilot_skill_rating_pair_reviews_pair_of_athlete' }, 409, 'SKILL_RATING_REVIEW_PAIR_NOT_SHOWN'],
    ['a rating deleted since the check (foreign key)', { code: '23503', constraint: 'pilot_skill_rating_pair_reviews_newer_fk' }, 409, 'SKILL_RATING_REVIEW_PAIR_NOT_SHOWN'],
    ['the guard: no active seat here in that role', { code: '23514', constraint: 'pilot_skill_rating_pair_reviews_writer_of_gym' }, 403, 'SKILL_RATING_REVIEW_WRITER'],
  ])('%s gets its own status and code', async (_label, dbError, status, code) => {
    wentBackMock.mockResolvedValue([pair(E1, N1)]);
    queryMock.mockRejectedValue(Object.assign(new Error('db'), dbError));
    const error = await recordSkillRatingPairReview(WRITER, MARK).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PilotError);
    expect(error).toMatchObject({ status, code });
  });

  test('any other database fault stays an internal error, not a disclosed message', async () => {
    wentBackMock.mockResolvedValue([pair(E1, N1)]);
    const fault = Object.assign(new Error('connection reset'), { code: '08006' });
    queryMock.mockRejectedValue(fault);
    await expect(recordSkillRatingPairReview(WRITER, MARK)).rejects.toBe(fault);
  });
});
