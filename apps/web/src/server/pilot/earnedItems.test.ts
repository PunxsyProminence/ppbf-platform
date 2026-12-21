// What one athlete's earned page is sent (lane FLOORCARD, FC-1a; plan
// docs/current/FLOORCARD_PLAN.md). The SQL is proved against a real database in
// earnedItems.pg.test.ts; this file holds the projection: which fields reach
// which reader, and that only earned things come back.

import { query } from './db';
import {
  RECOGNITION_PAGE_MAX,
  countCompletedSessions,
  getCoachDisplayName,
  listMilestoneAwards,
  listPersonalGoals,
  listRecognitionsForAthlete,
  type PersonalGoal,
} from './achievements';
import { listConfirmedMembershipsForAthlete } from './onePercentClub';
import { readStoredChoices, type StoredChoices } from './earnedChoices';
import { SESSION_SEAL_THRESHOLDS, readEarnedItems } from './earnedItems';
import { WALL_MILESTONES } from './wallDisplay';
import { CONSISTENCY_THRESHOLDS } from '@/src/shared/achievementPaths';
import { MILESTONES as TRAINING_CARD_SEALS } from '@/components/TrainingCard';

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn() }));
jest.mock('./achievements', () => ({
  ...jest.requireActual('./achievements'),
  countCompletedSessions: jest.fn(),
  getCoachDisplayName: jest.fn(),
  listMilestoneAwards: jest.fn(),
  listPersonalGoals: jest.fn(),
  listRecognitionsForAthlete: jest.fn(),
}));
jest.mock('./onePercentClub', () => ({
  ...jest.requireActual('./onePercentClub'),
  listConfirmedMembershipsForAthlete: jest.fn(),
}));
jest.mock('./earnedChoices', () => ({
  ...jest.requireActual('./earnedChoices'),
  readStoredChoices: jest.fn(),
}));

const mockQuery = query as jest.Mock;
const mockAwards = listMilestoneAwards as jest.Mock;
const mockGoals = listPersonalGoals as jest.Mock;
const mockRecognitions = listRecognitionsForAthlete as jest.Mock;
const mockMemberships = listConfirmedMembershipsForAthlete as jest.Mock;
const mockCompleted = countCompletedSessions as jest.Mock;
const mockCoachName = getCoachDisplayName as jest.Mock;
const mockStored = readStoredChoices as jest.Mock;

/** What FC-2b stores, as readStoredChoices hands it back (earnedChoices.ts). */
function stored(overrides: Partial<StoredChoices> & { bagged?: Array<[string, string]> } = {}): StoredChoices {
  return {
    finish: overrides.finish ?? null,
    pinnedGoalId: overrides.pinnedGoalId ?? null,
    display: new Map((overrides.bagged ?? []).map(([kind, key]) => [JSON.stringify([kind, key]), false])),
    unlocked: overrides.unlocked ?? ['plank'],
  };
}

const SEAL_ROWS = [
  { sessions: 13, earned_on: '2026-11-20' },
  { sessions: 5, earned_on: '2026-10-02' },
];
const COACH_MARK_ROWS = [{ milestone_key: 'conditioning.mile_unbroken', awarded_by_account_id: 'acct-coach-1' }];

/** The two queries this module runs itself, told apart by the table each reads. */
function sealQueryCalls() {
  return mockQuery.mock.calls.filter(([sql]) => String(sql).includes('pilot.sessions'));
}

const ORG = 'org-fc';
const ATHLETE = 'ath-fc';

function goal(overrides: Partial<PersonalGoal>): PersonalGoal {
  return {
    goal_id: 'goal-1',
    athlete_id: ATHLETE,
    title: 'Run a mile without stopping',
    why_it_matters: 'My brother said I could not',
    target_date: null,
    set_by_role: 'athlete',
    reached_at: null,
    created_at: '2026-11-01T12:00:00.000Z',
    updated_at: '2026-11-01T12:00:00.000Z',
    ...overrides,
  } as PersonalGoal;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockQuery.mockImplementation(async (sql: string) =>
    (sql.includes('pilot.athlete_milestones') ? COACH_MARK_ROWS : SEAL_ROWS));
  mockCompleted.mockResolvedValue(14);
  mockCoachName.mockResolvedValue('Coach J.');
  mockStored.mockResolvedValue(stored());
  mockAwards.mockResolvedValue([
    {
      athlete_id: ATHLETE,
      milestone_key: 'conditioning.mile_unbroken',
      awarded_by_role: 'coach',
      note: 'Clean mile',
      awarded_at: '2026-11-21T18:00:00.000Z',
      awarded_by_account_id: 'acct-should-never-ride-along',
    },
  ]);
  mockRecognitions.mockResolvedValue({
    items: [
      {
        recognition_id: 'rec-1',
        athlete_id: ATHLETE,
        coach_display_name: 'Coach J.',
        kind: 'helped_someone',
        note: 'Held pads for the new kid',
        created_at: '2026-11-22T18:00:00.000Z',
        coach_account_id: 'acct-should-never-ride-along',
      },
    ],
    next: null,
  });
  mockGoals.mockResolvedValue([
    goal({ goal_id: 'goal-working', reached_at: null }),
    goal({ goal_id: 'goal-older', reached_at: '2026-10-05T12:00:00.000Z' }),
    goal({ goal_id: 'goal-newer', reached_at: '2026-11-25T12:00:00.000Z' }),
  ]);
  mockMemberships.mockResolvedValue([
    {
      nomination_id: 'nom-1',
      source: 'coach_nomination',
      milestone_key: null,
      decided_at: '2026-11-23T18:00:00.000Z',
      nominated_by_account_id: 'acct-should-never-ride-along',
      nominator_note: 'should never ride along',
    },
  ]);
});

describe('the page\'s seal ladder', () => {
  test('starts at the first session (Q-W A); the training card and the TV keep theirs from 5', () => {
    expect([...SESSION_SEAL_THRESHOLDS]).toEqual([1, 5, 13, 34, 89, 233]);
    expect([...SESSION_SEAL_THRESHOLDS]).toEqual([...CONSISTENCY_THRESHOLDS]);
    expect([...TRAINING_CARD_SEALS]).toEqual(SESSION_SEAL_THRESHOLDS.slice(1));
    expect([...WALL_MILESTONES]).toEqual(SESSION_SEAL_THRESHOLDS.slice(1));
  });
});

describe('readEarnedItems: only what is earned, from named fields', () => {
  test('reads one athlete, and asks the seal query for exactly the ladder', async () => {
    await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'athlete' });

    expect(sealQueryCalls()).toHaveLength(1);
    const [sql, params] = sealQueryCalls()[0];
    expect(sql).toContain('completed_flag = true');
    expect(sql).toContain('row_number() over (order by date asc, session_id asc)');
    expect(params).toEqual([ORG, ATHLETE, [1, 5, 13, 34, 89, 233]]);
    for (const read of [mockAwards, mockGoals, mockMemberships]) {
      expect(read).toHaveBeenCalledWith(ORG, ATHLETE);
    }
    expect(mockCompleted).toHaveBeenCalledWith(ORG, ATHLETE);
    expect(mockRecognitions).toHaveBeenCalledWith(ORG, ATHLETE, RECOGNITION_PAGE_MAX);
  });

  test('a goal still being worked on is not on the page; reached goals are newest first', async () => {
    const earned = await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'athlete' });
    expect(earned.goals_reached.map((g) => g.goal_id)).toEqual(['goal-newer', 'goal-older']);
  });

  test.each(['athlete', 'coach'] as const)('"why it matters" goes to the %s (OD-2026-10-12-011)', async (role) => {
    const earned = await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: role });
    expect(earned.goals_reached[0]).toEqual({
      goal_id: 'goal-newer',
      title: 'Run a mile without stopping',
      reached_at: '2026-11-25T12:00:00.000Z',
      why_it_matters: 'My brother said I could not',
      out: true,
    });
  });

  test('"why it matters" never goes to a guardian: the key is absent, not empty', async () => {
    const earned = await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'parent' });
    for (const reached of earned.goals_reached) {
      expect(Object.keys(reached).sort()).toEqual(['goal_id', 'out', 'reached_at', 'title']);
    }
    expect(JSON.stringify(earned)).not.toContain('My brother said I could not');
  });

  test('no account id, nominator or vote of anyone reaches the page', async () => {
    for (const role of ['athlete', 'coach', 'parent'] as const) {
      const text = JSON.stringify(await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: role }));
      expect(text).not.toContain('account_id');
      expect(text).not.toContain('should-never-ride-along');
      expect(text).not.toContain('should never ride along');
      expect(text).not.toContain('nominator');
      expect(text).not.toContain('vote');
    }
  });

  test('each kind comes back with the fields that say what earned it', async () => {
    const earned = await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'coach' });
    expect(earned.athlete_id).toBe(ATHLETE);
    expect(earned.session_seals).toEqual([
      { sessions: 13, earned_on: '2026-11-20', out: true },
      { sessions: 5, earned_on: '2026-10-02', out: true },
    ]);
    expect(earned.milestones).toEqual([
      {
        milestone_key: 'conditioning.mile_unbroken',
        awarded_by_role: 'coach',
        coach_display_name: 'Coach J.',
        note: 'Clean mile',
        awarded_at: '2026-11-21T18:00:00.000Z',
        out: true,
      },
    ]);
    expect(earned.recognitions).toEqual([
      {
        recognition_id: 'rec-1',
        coach_display_name: 'Coach J.',
        kind: 'helped_someone',
        note: 'Held pads for the new kid',
        created_at: '2026-11-22T18:00:00.000Z',
        out: true,
      },
    ]);
    expect(earned.one_percent_club).toEqual([
      { nomination_id: 'nom-1', source: 'coach_nomination', milestone_key: null, decided_at: '2026-11-23T18:00:00.000Z', out: true },
    ]);
  });

  test('no total, score, rank or count field anywhere in the answer', async () => {
    const earned = await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'athlete' });
    expect(Object.keys(earned).sort()).toEqual([
      'athlete_id',
      'finish',
      'finish_waiting',
      'finishes_unlocked',
      'goals_reached',
      'milestones',
      'one_percent_club',
      'pinned_goal',
      'recognitions',
      'recognitions_capped',
      'recognitions_next',
      'session_seals',
    ]);
    expect(JSON.stringify(earned)).not.toMatch(/"(total|score|rank|points|count)[a-z_]*"\s*:/i);
  });

  test('a coach\'s mark carries the coach\'s name; the athlete\'s own mark and a parent\'s carry none', async () => {
    mockAwards.mockResolvedValue([
      { milestone_key: 'conditioning.mile_unbroken', awarded_by_role: 'coach', note: '', awarded_at: '2026-11-21T18:00:00.000Z' },
      { milestone_key: 'craft.wraps_own_hands', awarded_by_role: 'self', note: '', awarded_at: '2026-11-20T18:00:00.000Z' },
      { milestone_key: 'conditioning.plank_one_minute', awarded_by_role: 'parent', note: '', awarded_at: '2026-11-19T18:00:00.000Z' },
    ]);

    const earned = await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'parent' });

    expect(earned.milestones.map((m) => [m.awarded_by_role, m.coach_display_name])).toEqual([
      ['coach', 'Coach J.'],
      ['self', null],
      ['parent', null],
    ]);
    expect(mockCoachName).toHaveBeenCalledTimes(1);
    expect(mockCoachName).toHaveBeenCalledWith(ORG, 'acct-coach-1');
    expect(JSON.stringify(earned)).not.toContain('acct-coach-1');
  });

  test('a membership names its milestone only while the athlete still holds it', async () => {
    mockCompleted.mockResolvedValue(3);
    mockAwards.mockResolvedValue([
      { milestone_key: 'conditioning.mile_unbroken', awarded_by_role: 'coach', note: '', awarded_at: '2026-11-21T18:00:00.000Z' },
    ]);
    mockMemberships.mockResolvedValue([
      // Held: a live award.
      { nomination_id: 'nom-award', source: 'milestone_surfaced', milestone_key: 'conditioning.mile_unbroken', decided_at: null },
      // Held: three completed sessions have crossed the first one.
      { nomination_id: 'nom-count', source: 'milestone_surfaced', milestone_key: 'consistency.first_session', decided_at: null },
      // Taken back since: no live award and no count behind it.
      { nomination_id: 'nom-gone', source: 'milestone_surfaced', milestone_key: 'conditioning.three_rounds', decided_at: null },
    ]);

    const earned = await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'athlete' });

    expect(earned.one_percent_club.map((m) => [m.nomination_id, m.source, m.milestone_key])).toEqual([
      ['nom-award', 'milestone_surfaced', 'conditioning.mile_unbroken'],
      ['nom-count', 'milestone_surfaced', 'consistency.first_session'],
      ['nom-gone', 'milestone_surfaced', null],
    ]);
  });

  test('older ones are said to exist only when the read found one past the page, with where to start', async () => {
    const first = await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'athlete' });
    expect(first.recognitions_capped).toBe(false);
    expect(first.recognitions_next).toBeNull();

    // Exactly a full page and nothing older: not capped (the old length check said it was).
    const row = (i: number) => ({
      recognition_id: `rec-${i}`,
      athlete_id: ATHLETE,
      coach_display_name: 'Coach J.',
      kind: 'good_partner',
      note: '',
      created_at: '2026-11-22T18:00:00.000Z',
    });
    mockRecognitions.mockResolvedValue({
      items: Array.from({ length: RECOGNITION_PAGE_MAX }, (_, i) => row(i)),
      next: null,
    });
    const full = await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'athlete' });
    expect(full.recognitions_capped).toBe(false);

    const position = { created_at: '2026-11-22 18:00:00.000123+00', recognition_id: `rec-${RECOGNITION_PAGE_MAX - 1}` };
    mockRecognitions.mockResolvedValue({
      items: Array.from({ length: RECOGNITION_PAGE_MAX }, (_, i) => row(i)),
      next: position,
    });
    const cut = await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'athlete' });
    expect(cut.recognitions_capped).toBe(true);
    expect(cut.recognitions_next).toEqual(position);
  });

  test('a failed read fails the whole page rather than showing part of it as complete', async () => {
    mockMemberships.mockRejectedValue(new Error('connection reset'));
    await expect(readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'athlete' }))
      .rejects.toThrow('connection reset');
  });
});

describe('the athlete\'s choices, as the read applies them (FC-2b)', () => {
  test('reads this athlete\'s stored choices in this gym', async () => {
    await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'coach' });
    expect(mockStored).toHaveBeenCalledWith(ORG, ATHLETE);
  });

  test('every item is out unless the athlete put it in the bag, by its own kind and key; every reader sees the same', async () => {
    mockStored.mockResolvedValue(stored({
      bagged: [['session_seal', '5'], ['recognition', 'rec-1'], ['goal', 'goal-older'], ['one_percent_club', 'nom-1'],
        // The milestone's key under another kind, and a choice for an item that is not live: neither moves anything.
        ['recognition', 'conditioning.mile_unbroken'], ['goal', 'goal-working']],
    }));
    for (const readerRole of ['athlete', 'coach', 'parent'] as const) {
      const earned = await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole });
      expect(earned.session_seals.map((seal) => [seal.sessions, seal.out])).toEqual([[13, true], [5, false]]);
      expect(earned.milestones.map((entry) => entry.out)).toEqual([true]);
      expect(earned.recognitions.map((entry) => entry.out)).toEqual([false]);
      expect(earned.goals_reached.map((entry) => [entry.goal_id, entry.out])).toEqual([['goal-newer', true], ['goal-older', false]]);
      expect(earned.one_percent_club.map((entry) => entry.out)).toEqual([false]);
    }
  });

  test('the finish comes from the stored choice and the unlock statement, not from the lists on the page', async () => {
    mockStored.mockResolvedValue(stored({ finish: 'hide', unlocked: ['plank', 'canvas', 'hide', 'brass'] }));
    const all = await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'parent' });
    expect([all.finish, all.finishes_unlocked, all.finish_waiting]).toEqual(['hide', ['plank', 'canvas', 'hide', 'brass'], false]);

    // No recognition on the page, yet hide stays unlocked: the second seal unlocks it too.
    mockRecognitions.mockResolvedValue({ items: [], next: null });
    mockStored.mockResolvedValue(stored({ finish: 'hide', unlocked: ['plank', 'hide'] }));
    expect((await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'athlete' })).finish).toBe('hide');

    // Its award went: plank shows, the choice is kept, and the picker is told it is waiting.
    mockStored.mockResolvedValue(stored({ finish: 'hide', unlocked: ['plank', 'canvas'] }));
    const fewer = await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'athlete' });
    expect([fewer.finish, fewer.finishes_unlocked, fewer.finish_waiting]).toEqual(['plank', ['plank', 'canvas'], true]);
  });

  test('the pin carries the goal\'s own words and whether it is reached, to every reader, never why it matters', async () => {
    mockStored.mockResolvedValue(stored({ pinnedGoalId: 'goal-working' }));
    for (const readerRole of ['athlete', 'coach', 'parent'] as const) {
      const earned = await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole });
      expect(earned.pinned_goal).toEqual({ goal_id: 'goal-working', title: 'Run a mile without stopping', reached: false });
    }
    expect(JSON.stringify(await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'parent' })))
      .not.toContain('My brother said I could not');

    mockStored.mockResolvedValue(stored({ pinnedGoalId: 'goal-gone' }));
    expect((await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'athlete' })).pinned_goal).toBeNull();
  });
});
