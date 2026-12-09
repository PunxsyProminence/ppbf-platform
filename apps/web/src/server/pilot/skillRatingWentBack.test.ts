// SKREG-1 named test: the "lower than an earlier rating" rule, and what the
// read hands the route (no account id; "you", a name read in the caller's
// organization, or a role word). The SQL itself runs against a real database
// in assessmentResults.pg.test.ts.

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn() }));
jest.mock('./achievements', () => ({ getStaffDisplayName: jest.fn() }));

import { getStaffDisplayName } from './achievements';
import { query } from './db';
import {
  findSkillRatingsWentBack,
  listSkillRatingsWentBack,
  raterRoleWord,
  type RankedSkillRating,
} from './skillRatingWentBack';

const queryMock = query as jest.MockedFunction<typeof query>;
const nameMock = getStaffDisplayName as jest.MockedFunction<typeof getStaffDisplayName>;

function rating(rank: number, level: number, account: string | null, overrides: Partial<RankedSkillRating> = {}): RankedSkillRating {
  return {
    assessment_id: `r-${overrides.skill_family_id ?? 'SKILL-02'}-${rank}`,
    skill_family_id: 'SKILL-02',
    rank,
    level,
    administered_on: `2026-11-${String(30 - rank).padStart(2, '0')}`,
    assessor_account_id: account,
    assessor_role: 'coach',
    rater_active_here: true,
    ...overrides,
  };
}

describe('findSkillRatingsWentBack (the rule)', () => {
  test('a newest rating lower than the one before it is a pair', () => {
    const newer = rating(1, 2, 'coach-a');
    const before = rating(2, 4, 'coach-a');
    expect(findSkillRatingsWentBack([before, newer])).toEqual([
      { skill_family_id: 'SKILL-02', compared_with: 'rating_before', earlier: before, newer },
    ]);
  });

  test('equal or higher is not a pair; one rating alone is not a pair', () => {
    expect(findSkillRatingsWentBack([rating(1, 3, 'a'), rating(2, 3, 'a')])).toEqual([]);
    expect(findSkillRatingsWentBack([rating(1, 4, 'a'), rating(2, 3, 'a')])).toEqual([]);
    expect(findSkillRatingsWentBack([rating(1, 1, 'a')])).toEqual([]);
  });

  test('only the newest is compared: a level brought back up shows nothing', () => {
    // 4, then 2, then back to 4.
    expect(findSkillRatingsWentBack([rating(1, 4, 'a'), rating(2, 2, 'a'), rating(3, 4, 'a')])).toEqual([]);
  });

  test('the order is the rank given, not the order the rows arrive in', () => {
    const rows = [rating(2, 4, 'a'), rating(1, 2, 'a')];
    expect(findSkillRatingsWentBack(rows)).toHaveLength(1);
    // Same two levels, ranks swapped: the newest is now the higher one.
    expect(findSkillRatingsWentBack([rating(1, 4, 'a'), rating(2, 2, 'a')])).toEqual([]);
  });

  test('when another coach rated in between, the newest is also compared with its rater\'s own previous rating', () => {
    // A rated 4, B rated 2, A now rates 3: up from B's 2, down from A's own 4.
    const newer = rating(1, 3, 'coach-a');
    const between = rating(2, 2, 'coach-b');
    const ownBefore = rating(3, 4, 'coach-a');
    expect(findSkillRatingsWentBack([newer, between, ownBefore])).toEqual([
      { skill_family_id: 'SKILL-02', compared_with: 'same_rater_before', earlier: ownBefore, newer },
    ]);
  });

  test('both comparisons can hold at once, and are two pairs', () => {
    const newer = rating(1, 1, 'coach-a');
    const between = rating(2, 3, 'coach-b');
    const ownBefore = rating(3, 4, 'coach-a');
    expect(findSkillRatingsWentBack([newer, between, ownBefore]).map((p) => [p.compared_with, p.earlier.level])).toEqual([
      ['rating_before', 3],
      ['same_rater_before', 4],
    ]);
  });

  test('when the rating before IS the rater\'s own, it is one pair, not two', () => {
    expect(findSkillRatingsWentBack([rating(1, 2, 'a'), rating(2, 4, 'a'), rating(3, 5, 'a')])).toHaveLength(1);
  });

  test('a rater with no account is compared only with the rating before', () => {
    expect(findSkillRatingsWentBack([rating(1, 2, null), rating(2, 2, 'b'), rating(3, 5, null)])).toEqual([]);
  });

  test('a level outside 1-5 is never compared and never skipped over', () => {
    expect(findSkillRatingsWentBack([rating(1, Number.NaN, 'a'), rating(2, 4, 'a'), rating(3, 5, 'a')])).toEqual([]);
    expect(findSkillRatingsWentBack([rating(1, 2, 'a'), rating(2, 9, 'a'), rating(3, 5, 'a')])).toEqual([]);
  });

  test('families are compared separately', () => {
    const rows = [
      rating(1, 2, 'a', { skill_family_id: 'SKILL-01' }),
      rating(1, 4, 'a', { skill_family_id: 'SKILL-02' }),
      rating(2, 3, 'a', { skill_family_id: 'SKILL-02' }),
      rating(2, 5, 'a', { skill_family_id: 'SKILL-03' }),
    ];
    expect(findSkillRatingsWentBack(rows)).toEqual([]);
  });
});

describe('raterRoleWord', () => {
  test('names a role, never a person', () => {
    expect(raterRoleWord('coach')).toBe('a coach');
    expect(raterRoleWord('organization_admin')).toBe('an organization admin');
    expect(raterRoleWord('admin')).toBe('an organization admin');
    expect(raterRoleWord(null)).toBe('a staff member');
    expect(raterRoleWord('something_else')).toBe('a staff member');
  });
});

describe('listSkillRatingsWentBack (what the route receives)', () => {
  const VIEWER = 'acct-viewer-0001';
  const NAMED = 'acct-named-0002';
  const ELSEWHERE = 'acct-other-org-0003';
  const DELETED = 'acct-deleted-0004';

  function stored(protocol: string, rank: number, level: string | null, account: string | null, role = 'coach', activeHere = true) {
    return {
      assessment_id: `${protocol}-${rank}`,
      protocol_id: protocol,
      family_rank: String(rank),
      level,
      administered_on: `2026-11-${String(10 + rank).padStart(2, '0')}`,
      assessor_account_id: account,
      assessor_role: role,
      rater_active_here: activeHere,
    };
  }

  beforeEach(() => {
    jest.resetAllMocks();
    nameMock.mockImplementation(async (_org, account) => (account === NAMED ? 'Alex' : null));
  });

  test('reads one athlete in the caller\'s organization, on the one scale and protocol version, and writes nothing', async () => {
    queryMock.mockResolvedValue([]);
    await expect(listSkillRatingsWentBack('org-1', 'ath-1', VIEWER)).resolves.toEqual([]);
    expect(queryMock).toHaveBeenCalledTimes(1);
    const [sql, params] = queryMock.mock.calls[0];
    expect(params).toEqual([
      'org-1',
      'ath-1',
      expect.arrayContaining(['ppbf-skill-rating-skill-01', 'ppbf-skill-rating-skill-12']),
      1,
      'ppbf-skill-1-5-v1',
    ]);
    expect((params as unknown[])[2]).toHaveLength(12);
    expect(sql).toMatch(/a\.organization_id = \$1/);
    expect(sql).toMatch(/a\.athlete_id = \$2/);
    expect(sql).toMatch(/ath\.deleted_at is null/);
    expect(sql).toMatch(/a\.result->>'scale' = \$5/);
    expect(sql).not.toMatch(/\b(insert|update|delete)\b/i);
    expect(nameMock).not.toHaveBeenCalled();
  });

  test('"you" for the viewer, a name read in the caller\'s organization, and a role word for anyone it cannot name', async () => {
    queryMock.mockResolvedValue([
      // SKILL-01: Alex rated 4, the viewer now 2.
      stored('ppbf-skill-rating-skill-01', 1, '2', VIEWER),
      stored('ppbf-skill-rating-skill-01', 2, '4', NAMED),
      // SKILL-02: a rater from another organization rated 5, a deleted account now 3.
      stored('ppbf-skill-rating-skill-02', 1, '3', DELETED, 'organization_admin'),
      stored('ppbf-skill-rating-skill-02', 2, '5', ELSEWHERE),
    ] as never);

    const items = await listSkillRatingsWentBack('org-1', 'ath-1', VIEWER);

    expect(items).toEqual([
      {
        skill_family_id: 'SKILL-01',
        skill_family_name: 'Stance / Guard / Reset',
        compared_with: 'rating_before',
        earlier: { assessment_id: 'ppbf-skill-rating-skill-01-2', level: 4, label: 'Applies', administered_on: '2026-11-12', rated_by: 'Alex', rated_by_you: false },
        newer: { assessment_id: 'ppbf-skill-rating-skill-01-1', level: 2, label: 'Developing', administered_on: '2026-11-11', rated_by: 'you', rated_by_you: true },
      },
      {
        skill_family_id: 'SKILL-02',
        skill_family_name: 'Jab System',
        compared_with: 'rating_before',
        earlier: { assessment_id: 'ppbf-skill-rating-skill-02-2', level: 5, label: 'Sharp', administered_on: '2026-11-12', rated_by: 'a coach', rated_by_you: false },
        newer: { assessment_id: 'ppbf-skill-rating-skill-02-1', level: 3, label: 'Solid', administered_on: '2026-11-11', rated_by: 'an organization admin', rated_by_you: false },
      },
    ]);
    // Names are asked of the CALLER'S organization only, never for the viewer.
    expect(nameMock.mock.calls.map(([org]) => org)).toEqual(['org-1', 'org-1', 'org-1']);
    expect(nameMock.mock.calls.map(([, account]) => account).sort()).toEqual([DELETED, ELSEWHERE, NAMED].sort());
    // No account id in what the route is handed.
    const text = JSON.stringify(items);
    for (const account of [VIEWER, NAMED, ELSEWHERE, DELETED]) expect(text).not.toContain(account);
    // SKREG-2b: each side names its own rating row, so a coach can mark the pair reviewed;
    // the history already gives these ids to the same roles. Nothing else was added.
    for (const side of [items[0].earlier, items[0].newer]) {
      expect(Object.keys(side).sort()).toEqual(
        ['administered_on', 'assessment_id', 'label', 'level', 'rated_by', 'rated_by_you']);
    }
  });

  test('a rater with no active membership here now (a coach who has left) is a role word and is not looked up', async () => {
    const LEFT = 'acct-left-0005';
    nameMock.mockResolvedValue('Would be named');
    queryMock.mockResolvedValue([
      stored('ppbf-skill-rating-skill-06', 1, '2', VIEWER),
      stored('ppbf-skill-rating-skill-06', 2, '4', LEFT, 'coach', false),
    ] as never);
    const items = await listSkillRatingsWentBack('org-1', 'ath-1', VIEWER);
    expect(items.map((i) => [i.earlier.rated_by, i.newer.rated_by])).toEqual([['a coach', 'you']]);
    expect(nameMock).not.toHaveBeenCalled();
    expect(JSON.stringify(items)).not.toContain(LEFT);
  });

  test('a rater with no account is a role word and is not looked up', async () => {
    queryMock.mockResolvedValue([
      stored('ppbf-skill-rating-skill-03', 1, '1', null),
      stored('ppbf-skill-rating-skill-03', 2, '2', null, 'admin'),
    ] as never);
    const items = await listSkillRatingsWentBack('org-1', 'ath-1', VIEWER);
    expect(items.map((i) => [i.earlier.rated_by, i.newer.rated_by])).toEqual([['an organization admin', 'a coach']]);
    expect(nameMock).not.toHaveBeenCalled();
  });

  test('a stored level that is not 1-5 is never compared', async () => {
    queryMock.mockResolvedValue([
      stored('ppbf-skill-rating-skill-04', 1, null, VIEWER),
      stored('ppbf-skill-rating-skill-04', 2, '5', VIEWER),
      stored('ppbf-skill-rating-skill-05', 1, '2', VIEWER),
      stored('ppbf-skill-rating-skill-05', 2, '7', VIEWER),
    ] as never);
    await expect(listSkillRatingsWentBack('org-1', 'ath-1', VIEWER)).resolves.toEqual([]);
  });
});
