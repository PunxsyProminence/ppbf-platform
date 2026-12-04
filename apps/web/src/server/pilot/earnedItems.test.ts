// What one athlete's earned page is sent (lane FLOORCARD, FC-1a; plan
// docs/current/FLOORCARD_PLAN.md). The SQL is proved against a real database in
// earnedItems.pg.test.ts; this file holds the projection: which fields reach
// which reader, and that only earned things come back.

import { query } from './db';
import {
  RECOGNITION_PAGE_MAX,
  listMilestoneAwards,
  listPersonalGoals,
  listRecognitionsForAthlete,
  type PersonalGoal,
} from './achievements';
import { listConfirmedMembershipsForAthlete } from './onePercentClub';
import { SESSION_SEAL_THRESHOLDS, readEarnedItems } from './earnedItems';
import { WALL_MILESTONES } from './wallDisplay';
import { MILESTONES as TRAINING_CARD_SEALS } from '@/components/TrainingCard';

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn() }));
jest.mock('./achievements', () => ({
  ...jest.requireActual('./achievements'),
  listMilestoneAwards: jest.fn(),
  listPersonalGoals: jest.fn(),
  listRecognitionsForAthlete: jest.fn(),
}));
jest.mock('./onePercentClub', () => ({
  ...jest.requireActual('./onePercentClub'),
  listConfirmedMembershipsForAthlete: jest.fn(),
}));

const mockQuery = query as jest.Mock;
const mockAwards = listMilestoneAwards as jest.Mock;
const mockGoals = listPersonalGoals as jest.Mock;
const mockRecognitions = listRecognitionsForAthlete as jest.Mock;
const mockMemberships = listConfirmedMembershipsForAthlete as jest.Mock;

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
  mockQuery.mockResolvedValue([
    { sessions: 13, earned_on: '2026-11-20' },
    { sessions: 5, earned_on: '2026-10-02' },
  ]);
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
  mockRecognitions.mockResolvedValue([
    {
      recognition_id: 'rec-1',
      athlete_id: ATHLETE,
      coach_display_name: 'Coach J.',
      kind: 'helped_someone',
      note: 'Held pads for the new kid',
      created_at: '2026-11-22T18:00:00.000Z',
      coach_account_id: 'acct-should-never-ride-along',
    },
  ]);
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
      decided_at: '2026-11-23 18:00:00+00',
      nominated_by_account_id: 'acct-should-never-ride-along',
      nominator_note: 'should never ride along',
    },
  ]);
});

describe('the seal ladder is the training card\'s and the TV\'s', () => {
  test('one ladder in three places', () => {
    expect([...SESSION_SEAL_THRESHOLDS]).toEqual([...TRAINING_CARD_SEALS]);
    expect([...SESSION_SEAL_THRESHOLDS]).toEqual([...WALL_MILESTONES]);
  });
});

describe('readEarnedItems: only what is earned, from named fields', () => {
  test('reads one athlete, and asks the seal query for exactly the ladder', async () => {
    await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'athlete' });

    expect(mockQuery).toHaveBeenCalledTimes(1);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toContain('completed_flag = true');
    expect(sql).toContain('row_number() over (order by date asc, session_id asc)');
    expect(params).toEqual([ORG, ATHLETE, [5, 13, 34, 89, 233]]);
    for (const read of [mockAwards, mockGoals, mockMemberships]) {
      expect(read).toHaveBeenCalledWith(ORG, ATHLETE);
    }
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
    });
  });

  test('"why it matters" never goes to a guardian: the key is absent, not empty', async () => {
    const earned = await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'parent' });
    for (const reached of earned.goals_reached) {
      expect(Object.keys(reached).sort()).toEqual(['goal_id', 'reached_at', 'title']);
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
      { sessions: 13, earned_on: '2026-11-20' },
      { sessions: 5, earned_on: '2026-10-02' },
    ]);
    expect(earned.milestones).toEqual([
      {
        milestone_key: 'conditioning.mile_unbroken',
        awarded_by_role: 'coach',
        note: 'Clean mile',
        awarded_at: '2026-11-21T18:00:00.000Z',
      },
    ]);
    expect(earned.recognitions).toEqual([
      {
        recognition_id: 'rec-1',
        coach_display_name: 'Coach J.',
        kind: 'helped_someone',
        note: 'Held pads for the new kid',
        created_at: '2026-11-22T18:00:00.000Z',
      },
    ]);
    expect(earned.one_percent_club).toEqual([
      { nomination_id: 'nom-1', source: 'coach_nomination', milestone_key: null, decided_at: '2026-11-23 18:00:00+00' },
    ]);
  });

  test('no total, score, rank or count field anywhere in the answer', async () => {
    const earned = await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'athlete' });
    expect(Object.keys(earned).sort()).toEqual([
      'athlete_id',
      'goals_reached',
      'milestones',
      'one_percent_club',
      'recognitions',
      'recognitions_capped',
      'session_seals',
    ]);
    expect(JSON.stringify(earned)).not.toMatch(/"(total|score|rank|points|count)[a-z_]*"\s*:/i);
  });

  test('a full page of recognitions says older ones may exist; a short one does not', async () => {
    expect((await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'athlete' })).recognitions_capped)
      .toBe(false);

    mockRecognitions.mockResolvedValue(
      Array.from({ length: RECOGNITION_PAGE_MAX }, (_, i) => ({
        recognition_id: `rec-${i}`,
        athlete_id: ATHLETE,
        coach_display_name: 'Coach J.',
        kind: 'good_partner',
        note: '',
        created_at: '2026-11-22T18:00:00.000Z',
      })),
    );
    expect((await readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'athlete' })).recognitions_capped)
      .toBe(true);
  });

  test('a failed read fails the whole page rather than showing part of it as complete', async () => {
    mockMemberships.mockRejectedValue(new Error('connection reset'));
    await expect(readEarnedItems({ organizationId: ORG, athleteId: ATHLETE, readerRole: 'athlete' }))
      .rejects.toThrow('connection reset');
  });
});
