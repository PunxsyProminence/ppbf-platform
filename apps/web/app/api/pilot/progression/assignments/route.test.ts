import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import { getCoachDisplayName } from '@/src/server/pilot/achievements';
import { query, queryOne, withTransaction } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { readClosedCards } from '@/src/server/pilot/drillClosedCard';

// USA Boxing medical restriction gate (lane P22b): stubbed to "nothing on
// file" so this suite keeps testing its own path; medicalRestrictions.pg.test.ts
// holds every save path to the real gate against real rows.
jest.mock('@/src/server/pilot/medicalRestrictions', () => ({
  ...jest.requireActual('@/src/server/pilot/medicalRestrictions'),
  medicalRestrictionNote: async () => null,
  assertNoMedicalRestriction: async () => undefined,
  assertSparringExposureClearOfMedicalRestriction: async () => undefined,
  drillIsAtSparringLevel: async () => false,
  assertDrillClearOfMedicalRestriction: async () => undefined,
  membersBlockedToday: async () => new Set<string>(),
  assertSessionClearOfMedicalRestriction: async () => undefined,
  sessionMedicalRestrictionNote: async () => null,
  assertCompetitionClearOfMedicalRestriction: async () => undefined,
}));

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

// The coach-name reader runs its own SQL; faking it here keeps these cases
// about the route's projection, not about pilot.accounts. The deleted-coach
// and tenancy cases of the real reader live in coachDisplayName.pg.test.ts.
jest.mock('@/src/server/pilot/achievements', () => {
  const actual = jest.requireActual('@/src/server/pilot/achievements');
  return { ...actual, getCoachDisplayName: jest.fn() };
});

// The closed card's lines (RH-1) are their own SQL, proven against real rows in
// drillClosedCard.pg.test.ts; here only who is sent them, and what a failure does.
jest.mock('@/src/server/pilot/drillClosedCard', () => ({ readClosedCards: jest.fn() }));

jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
  // The assignment insert and the gap's status change have to commit together,
  // so both statements run on a transaction client rather than the module's
  // query(). The fake hands the callback a client whose query() is the same
  // spy, keeping the call assertions meaningful.
  withTransaction: jest.fn(),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockCoachName = getCoachDisplayName as jest.Mock;
const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;
const mockWithTransaction = withTransaction as jest.Mock;
const mockReadClosedCards = readClosedCards as jest.Mock;
const CLOSED_CARDS = {
  cards: { 'asg-1': { contact_level: 'none', requires_coach_authorization: false, stop_rules: ['Stop when the guard drops.'], readiness_at_top: false, scale_levels: [], level_three_text: false } },
  top: { every_drill: [{ text: 'Stop the drill for any injury.', contact_levels: null }], before_contact: [] },
};

beforeEach(() => {
  mockReadClosedCards.mockResolvedValue(CLOSED_CARDS);
  // A transaction client returns the pg Result shape ({ rows }), unlike the
  // module's query() which returns the rows array directly.
  mockWithTransaction.mockImplementation(
    (work: (client: { query: jest.Mock }) => Promise<unknown>) => work({
      query: jest.fn(async (...args: unknown[]) => ({ rows: (await mockQuery(...args)) ?? [] })) as jest.Mock,
    }),
  );
});

afterEach(() => {
  jest.clearAllMocks();
});

function principal(overrides: Partial<PilotPrincipal>): PilotPrincipal {
  return {
    accountId: 'acct-1',
    role: 'athlete',
    organizationId: 'org-1',
    athleteId: 'ath-1',
    sessionToken: 'token',
    authProvider: 'ppbf_local',
    ...overrides,
  };
}

function getRequest(query_: string) {
  return new NextRequest(`http://localhost/api/pilot/progression/assignments?${query_}`);
}

function postRequest(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/pilot/progression/assignments', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('GET /api/pilot/progression/assignments', () => {
  test('403 when athlete requests another athlete_id (cross-athlete)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    const res = await GET(getRequest('athlete_id=ath-other'));
    expect(res.status).toBe(403);
  });

  test('athlete can read their own assignments', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }); // live athlete row (assertActorCanAccessAthlete)
    mockQuery.mockResolvedValueOnce([]);
    const res = await GET(getRequest('athlete_id=ath-1'));
    expect(res.status).toBe(200);
  });

  test('linked parent can read assignments for their athlete', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'parent', athleteId: null }));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }); // guardian link found
    mockQuery.mockResolvedValueOnce([]);
    const res = await GET(getRequest('athlete_id=ath-1'));
    expect(res.status).toBe(200);
  });

  test('unlinked parent is denied', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'parent', athleteId: null }));
    mockQueryOne.mockResolvedValueOnce(null); // no guardian link
    const res = await GET(getRequest('athlete_id=ath-other'));
    expect(res.status).toBe(403);
  });

  // WHO ASSIGNED IT -- OD-2026-10-06-025 ruling 2 (Jason: "Show coach name,
  // hide ID"). A family reader gets the assigning coach's display name and
  // never the account id; staff get the row unchanged. The id is removed at
  // the server, so no screen can show it by accident.
  describe('who assigned it: families get a name, never an account id', () => {
    const ROW = {
      assignment_id: 'asg-1',
      gap_id: 'gap-1',
      athlete_id: 'ath-1',
      drill_id: 'drill-1',
      drill_name: 'Pivot drill',
      drill_description: 'Rounds on the line.',
      drill_display_name: 'Pivot drill',
      drill_display_description: 'Rounds on the line.',
      drill_category: 'footwork',
      drill_cues: ['Heel up'],
      drill_difficulty: 'beginner',
      rep_count: 10,
      duration_minutes: null,
      frequency_per_week: 3,
      due_date: null,
      status: 'assigned',
      completion_percentage: 0,
      assigned_by_account_id: 'acct-coach-1',
      assigned_at: '2026-10-01T10:00:00.000Z',
      created_at: '2026-10-01T10:00:00.000Z',
    };
    const SECOND_ROW = { ...ROW, assignment_id: 'asg-2', assigned_by_account_id: 'acct-coach-2' };

    beforeEach(() => {
      mockCoachName.mockImplementation(async (_org: string, accountId: string) =>
        accountId === 'acct-coach-1' ? 'Coach J Rivera' : 'Your coach',
      );
    });

    async function itemsFor(role: 'athlete' | 'parent' | 'coach' | 'organization_admin', rows: unknown[]) {
      mockRequirePrincipal.mockResolvedValueOnce(
        principal({ role, athleteId: role === 'athlete' ? 'ath-1' : null, accountId: `acct-${role}` }),
      );
      // Every arm of assertActorCanAccessAthlete makes one queryOne read and
      // takes a row as "yes": live athlete row, guardian link, coach of record,
      // or the athlete in the admin's gym.
      mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
      mockQuery.mockResolvedValueOnce(rows);
      // The workout-shape read follows for every reader when there is an
      // assignment to ask about; none of these rows is a workout step.
      if (rows.length > 0) mockQuery.mockResolvedValueOnce([]);
      const res = await GET(getRequest('athlete_id=ath-1'));
      expect(res.status).toBe(200);
      const body = (await res.json()) as { items: Record<string, unknown>[] };
      return body.items;
    }

    test('an athlete receives the coach name and no account id', async () => {
      const [item] = await itemsFor('athlete', [ROW]);
      expect(item.assigned_by_name).toBe('Coach J Rivera');
      expect(item).not.toHaveProperty('assigned_by_account_id');
      // Nothing else the screen renders is lost in the projection.
      expect(item.drill_display_name).toBe('Pivot drill');
      expect(item.drill_cues).toEqual(['Heel up']);
      expect(item.status).toBe('assigned');
      expect(mockCoachName).toHaveBeenCalledWith('org-1', 'acct-coach-1');
    });

    test('a linked parent receives the coach name and no account id', async () => {
      const [item] = await itemsFor('parent', [ROW]);
      expect(item.assigned_by_name).toBe('Coach J Rivera');
      expect(item).not.toHaveProperty('assigned_by_account_id');
    });

    // RECOVERY HOMEWORK (lane REC-1, CAP-L-008). A family is told the work is
    // recovery work, as a yes or no; nothing else about the need behind it.
    // The row carries a stray gap text here, as a spread would let one
    // through, and the family item must not.
    test('a linked parent is told the work is recovery work, as a boolean, and nothing about the need behind it', async () => {
      const recovery = { ...ROW, is_recovery: true, gap_description: 'Load up, wellness down: 900 vs a usual 400 (2.3x)' };
      const [item, other] = await itemsFor('parent', [recovery, { ...SECOND_ROW, is_recovery: false }]);
      expect(item.is_recovery).toBe(true);
      expect(other.is_recovery).toBe(false);
      expect(JSON.stringify(item)).not.toContain('wellness');
      expect(JSON.stringify(item)).not.toContain('2.3x');
      expect(item).not.toHaveProperty('gap_description');
    });

    // ALGO-IMPROVE slice 14a: a family is sent the level and nothing about where it came from.
    test('a linked parent is sent the level a drill was issued at, null where none was, and no other new field', async () => {
      const [item, other] = await itemsFor('parent', [{ ...ROW, demand_level: 'C', limit_rows: { supervision: 'not_set' }, acceptance_id: 'acc-1' }, { ...SECOND_ROW, demand_level: null }]);
      expect(item.demand_level).toBe('C');
      expect(other.demand_level).toBeNull();
      for (const field of ['limit_rows', 'acceptance_id', 'confirmations']) expect(item).not.toHaveProperty(field);
    });

    // LIFE-SKILL HOMEWORK (lane LIFE-1, CAP-L-009). The same: a yes or no,
    // nothing about the need behind it on the assignment.
    test('a linked parent is told the work is life-skill work, as a boolean, and nothing about the need behind it', async () => {
      const lifeSkill = { ...ROW, is_recovery: false, is_life_skill: true, gap_description: 'Private coach wording' };
      const [item, other] = await itemsFor('parent', [lifeSkill, { ...SECOND_ROW, is_recovery: false, is_life_skill: false }]);
      expect(item.is_life_skill).toBe(true);
      expect(item.is_recovery).toBe(false);
      expect(other.is_life_skill).toBe(false);
      expect(JSON.stringify(item)).not.toContain('Private coach wording');
      expect(item).not.toHaveProperty('gap_description');
    });

    test('no family item carries any account id, under any key', async () => {
      // The projection is field by field; this is the check that a spread
      // (or a renamed column) cannot sneak the id back under another name.
      const items = await itemsFor('athlete', [ROW, SECOND_ROW]);
      for (const item of items) {
        expect(JSON.stringify(item)).not.toContain('acct-coach');
      }
    });

    test('a coach no longer nameable (deleted, left, or a stranger) shows the neutral label', async () => {
      // The reader's floor is the phrase; the route passes it through, never
      // an id in its place.
      const [item] = await itemsFor('parent', [SECOND_ROW]);
      expect(item.assigned_by_name).toBe('Your coach');
      expect(item).not.toHaveProperty('assigned_by_account_id');
    });

    test('the name is read once per distinct coach, not once per row', async () => {
      await itemsFor('athlete', [ROW, { ...ROW, assignment_id: 'asg-3' }, SECOND_ROW]);
      expect(mockCoachName).toHaveBeenCalledTimes(2);
    });

    test('a coach receives the row unchanged: account id present, no name lookup', async () => {
      const [item] = await itemsFor('coach', [ROW]);
      expect(item.assigned_by_account_id).toBe('acct-coach-1');
      expect(item).not.toHaveProperty('assigned_by_name');
      expect(mockCoachName).not.toHaveBeenCalled();
    });

    test('an organization admin receives the row unchanged', async () => {
      const [item] = await itemsFor('organization_admin', [ROW]);
      expect(item.assigned_by_account_id).toBe('acct-coach-1');
      expect(item).not.toHaveProperty('assigned_by_name');
      expect(mockCoachName).not.toHaveBeenCalled();
    });
  });
});

// THE SHAPE OF AN ISSUED WORKOUT (lane P7c, OD-2026-10-10-004 ruling 5). The
// read gains `workouts`: which of the returned assignments are steps of an
// issued workout template, in the coach's order, with each step's block, scale
// level, contact level and note. The real workoutIssues module runs here over
// the faked query(), so these cases cover the route AND the read's grouping.
describe('GET /api/pilot/progression/assignments: the shape of an issued workout', () => {
  const assignment = (id: string) => ({
    assignment_id: id,
    gap_id: null,
    athlete_id: 'ath-1',
    drill_id: `drill-${id}`,
    drill_name: `Drill ${id}`,
    drill_description: '',
    drill_display_name: `Drill ${id}`,
    drill_display_description: '',
    drill_category: 'footwork',
    drill_cues: [],
    drill_difficulty: 'beginner',
    rep_count: null,
    duration_minutes: 5,
    frequency_per_week: null,
    due_date: null,
    status: 'assigned',
    completion_percentage: 0,
    assigned_by_account_id: 'acct-coach-1',
    assigned_at: '2026-10-11T10:00:00.000Z',
    created_at: '2026-10-11T10:00:00.000Z',
  });
  const ASSIGNMENTS = [assignment('asg-loose'), assignment('asg-2'), assignment('asg-1'), assignment('asg-3')];

  // One row per step, as the read's SQL returns them: workout fields repeated.
  const stepRow = (ordinal: number, overrides: Record<string, unknown> = {}) => ({
    issue_id: 'issue-1',
    athlete_id: 'ath-1',
    template_name: 'Technical Tuesday',
    template_version: 2,
    issued_at: '2026-10-11T10:00:00.000Z',
    issued_by_account_id: 'acct-coach-1',
    ordinal,
    block: 'technical',
    scale_level: 'B',
    contact_level: 'none',
    coach_note: null,
    assignment_id: `asg-${ordinal}`,
    ...overrides,
  });
  const STEP_ROWS = [
    stepRow(1, { block: 'warmup', scale_level: 'A', coach_note: 'Easy pace.' }),
    stepRow(2, { scale_level: null, contact_level: 'light_technical' }),
    stepRow(3, { scale_level: 'C', contact_level: 'controlled_sparring', coach_note: 'Two rounds, coach watching.' }),
  ];
  const STEPS = [
    { ordinal: 1, block: 'warmup', scale_level: 'A', contact_level: 'none', coach_note: 'Easy pace.', assignment_id: 'asg-1', free_text_step: false },
    { ordinal: 2, block: 'technical', scale_level: null, contact_level: 'light_technical', coach_note: null, assignment_id: 'asg-2', free_text_step: false },
    { ordinal: 3, block: 'technical', scale_level: 'C', contact_level: 'controlled_sparring', coach_note: 'Two rounds, coach watching.', assignment_id: 'asg-3', free_text_step: false },
  ];
  // What a family is sent: the same steps, with no step note (STEPNOTE-1, 31E-F1).
  const FAMILY_STEPS = STEPS.map((step) => ({ ...step, coach_note: null }));

  beforeEach(() => {
    mockCoachName.mockResolvedValue('Coach J Rivera');
  });

  async function read(
    role: 'athlete' | 'parent' | 'coach' | 'organization_admin' | 'admin',
    assignments: unknown[],
    stepRows: unknown[] | Error,
    queryString = 'athlete_id=ath-1',
  ) {
    mockRequirePrincipal.mockResolvedValueOnce(
      principal({ role, athleteId: role === 'athlete' ? 'ath-1' : null, accountId: `acct-${role}` }),
    );
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce(assignments);
    if (assignments.length > 0) {
      if (stepRows instanceof Error) mockQuery.mockRejectedValueOnce(stepRows);
      else mockQuery.mockResolvedValueOnce(stepRows);
    }
    const res = await GET(getRequest(queryString));
    return { res, body: (await res.json()) as Record<string, unknown> };
  }

  test("the athlete receives the workout: its steps in the coach's order, each with its block and levels, no step note, and the coach by name", async () => {
    const { res, body } = await read('athlete', ASSIGNMENTS, STEP_ROWS);

    expect(res.status).toBe(200);
    expect(body.workouts).toEqual([
      {
        issue_id: 'issue-1',
        athlete_id: 'ath-1',
        template_name: 'Technical Tuesday',
        template_version: 2,
        issued_at: '2026-10-11T10:00:00.000Z',
        issued_by_name: 'Coach J Rivera',
        steps: FAMILY_STEPS,
      },
    ]);
    // No account id reaches a family reader, under any key.
    expect(JSON.stringify(body.workouts)).not.toContain('acct-coach');
    expect(JSON.stringify(body.workouts)).not.toContain('account_id');
    // One name read for the whole answer: the items and the workout name the same coach.
    expect(mockCoachName).toHaveBeenCalledTimes(1);
  });

  test('a level the coach left open stays null, and the contact level is passed as written', async () => {
    const { body } = await read('athlete', ASSIGNMENTS, STEP_ROWS);
    const [workout] = body.workouts as Array<{ steps: Array<Record<string, unknown>> }>;

    expect(workout.steps[1]).toMatchObject({ scale_level: null, contact_level: 'light_technical' });
    expect(workout.steps[2]).toMatchObject({ contact_level: 'controlled_sparring' });
    // Nothing is added beside what the coach wrote: no warning or verdict key. The one fact
    // beside it is free_text_step (a step with no linked drill; OD-2026-12-02-005 item 6).
    expect(Object.keys(workout.steps[2]).sort()).toEqual(
      ['assignment_id', 'block', 'coach_note', 'contact_level', 'free_text_step', 'ordinal', 'scale_level'],
    );
  });

  test('athletes and parents are sent no step note; coaches and admins are', async () => {
    const notes = (body: Record<string, unknown>) =>
      (body.workouts as Array<{ steps: Array<{ coach_note: unknown }> }>).flatMap((workout) => workout.steps.map((step) => step.coach_note));

    for (const role of ['athlete', 'parent'] as const) {
      const { res, body } = await read(role, ASSIGNMENTS, STEP_ROWS);
      expect(res.status).toBe(200);
      // The key stays, as null, so every screen's reader still reads the answer.
      expect(notes(body)).toEqual([null, null, null]);
      expect(JSON.stringify(body)).not.toContain('Easy pace.');
      expect(JSON.stringify(body)).not.toContain('Two rounds, coach watching.');
      // Everything else about the step is still sent.
      expect(body.workouts).toEqual([expect.objectContaining({ steps: FAMILY_STEPS })]);
    }
    for (const role of ['coach', 'organization_admin', 'admin'] as const) {
      const { body } = await read(role, ASSIGNMENTS, STEP_ROWS);
      expect(notes(body)).toEqual(['Easy pace.', null, 'Two rounds, coach watching.']);
    }
  });

  test('a step with no linked drill is passed as free_text_step true', async () => {
    const rows = [stepRow(1, { free_text_step: true }), stepRow(2, {}), stepRow(3, {})];
    const { body } = await read('athlete', ASSIGNMENTS, rows);
    const [workout] = body.workouts as Array<{ steps: Array<Record<string, unknown>> }>;
    expect(workout.steps.map((step) => step.free_text_step)).toEqual([true, false, false]);
  });

  test.each(['coach', 'organization_admin', 'admin'] as const)(
    '%s receives the workout with the issuing account id and no name lookup',
    async (role) => {
      const { body } = await read(role, ASSIGNMENTS, STEP_ROWS);

      expect(body.workouts).toEqual([
        {
          issue_id: 'issue-1',
          athlete_id: 'ath-1',
          template_name: 'Technical Tuesday',
          template_version: 2,
          issued_at: '2026-10-11T10:00:00.000Z',
          issued_by_account_id: 'acct-coach-1',
          steps: STEPS,
        },
      ]);
      expect(mockCoachName).not.toHaveBeenCalled();
    },
  );

  test('items are exactly what they were: the workout is said beside them, not instead of them', async () => {
    const withShape = await read('coach', ASSIGNMENTS, STEP_ROWS);
    const without = await read('coach', ASSIGNMENTS, []);

    expect(withShape.body.items).toEqual(ASSIGNMENTS);
    expect(without.body.items).toEqual(ASSIGNMENTS);
    // Assignments in no workout: an empty list, never a missing key.
    expect(without.body.workouts).toEqual([]);
  });

  test("the shape is asked only about the assignments this read returned, in the session's organization", async () => {
    await read('athlete', ASSIGNMENTS, STEP_ROWS, 'athlete_id=ath-1&status=assigned');

    expect(mockQuery).toHaveBeenCalledTimes(2);
    const [assignmentSql, assignmentParams] = mockQuery.mock.calls[0];
    expect(assignmentSql).toContain('from pilot.drill_assignments a');
    expect(assignmentParams).toEqual(['org-1', 'ath-1', 'assigned']);
    const [shapeSql, shapeParams] = mockQuery.mock.calls[1];
    expect(shapeSql).toContain('from pilot.workout_issue_steps s');
    expect(shapeParams).toEqual(['org-1', ['asg-loose', 'asg-2', 'asg-1', 'asg-3']]);
  });

  test('with no assignments there is nothing to ask about: no shape read, an empty list', async () => {
    const { body } = await read('athlete', [], []);

    expect(body).toEqual({ items: [], workouts: [], closed_cards: CLOSED_CARDS });
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  test('a linked guardian receives what their child receives: the same workout, the coach by name, no account id', async () => {
    const guardian = await read('parent', ASSIGNMENTS, STEP_ROWS);
    const athlete = await read('athlete', ASSIGNMENTS, STEP_ROWS);

    expect(guardian.res.status).toBe(200);
    expect(guardian.body.workouts).toEqual([
      {
        issue_id: 'issue-1',
        athlete_id: 'ath-1',
        template_name: 'Technical Tuesday',
        template_version: 2,
        issued_at: '2026-10-11T10:00:00.000Z',
        issued_by_name: 'Coach J Rivera',
        steps: FAMILY_STEPS,
      },
    ]);
    // Key for key what the athlete is sent, and nothing more: the closed
    // card's lines (RH-1) are the athlete's alone.
    const { closed_cards: athleteOnly, ...athleteRest } = athlete.body;
    expect(athleteOnly).toEqual(CLOSED_CARDS);
    expect(guardian.body).toEqual(athleteRest);
    expect(JSON.stringify(guardian.body)).not.toContain('acct-coach');
    expect(JSON.stringify(guardian.body)).not.toContain('account_id');
  });

  test("the guardian's read runs the guardian-link check as that guardian, for that child, in the session's organization, and asks the shape about that child's assignments only", async () => {
    await read('parent', ASSIGNMENTS, STEP_ROWS);

    // The link check (assertActorCanAccessAthlete) ran once. That a failed
    // check stops the read before anything else is the next case.
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
    // It is the guardian-link read, not another role's reach check with the same values.
    expect(mockQueryOne.mock.calls[0][0]).toContain('from pilot.guardian_links gl');
    for (const part of ['org-1', 'acct-parent', 'ath-1']) {
      expect(JSON.stringify(mockQueryOne.mock.calls[0])).toContain(part);
    }
    // The assignments read is for that child, in that organization.
    expect(mockQuery.mock.calls[0][1]).toEqual(['org-1', 'ath-1']);
    expect(mockQuery).toHaveBeenCalledTimes(2);
    const [shapeSql, shapeParams] = mockQuery.mock.calls[1];
    expect(shapeSql).toContain('from pilot.workout_issue_steps s');
    expect(shapeParams).toEqual(['org-1', ['asg-loose', 'asg-2', 'asg-1', 'asg-3']]);
  });

  test('the workout names the coach who ISSUED it, each drill the coach who assigned it, and neither by account id', async () => {
    mockCoachName.mockImplementation(async (_org: string, accountId: string) =>
      (accountId === 'acct-coach-2' ? 'Coach A Chen' : 'Coach J Rivera'));
    const issuedByAnother = STEP_ROWS.map((row) => ({ ...row, issued_by_account_id: 'acct-coach-2' }));

    const { body } = await read('parent', ASSIGNMENTS, issuedByAnother);

    const [issued] = body.workouts as Array<{ issued_by_name: string }>;
    expect(issued.issued_by_name).toBe('Coach A Chen');
    const items = body.items as Array<{ assigned_by_name: string }>;
    expect(items.map((item) => item.assigned_by_name)).toEqual(Array(4).fill('Coach J Rivera'));
    expect(JSON.stringify(body)).not.toContain('acct-coach');
  });

  test('a guardian who is not linked to the child is refused before anything is read: no assignments, no shape', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'parent', athleteId: null, accountId: 'acct-parent' }));
    mockQueryOne.mockResolvedValueOnce(null); // no guardian link

    const res = await GET(getRequest('athlete_id=ath-1'));

    expect(res.status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
    expect(JSON.stringify(await res.json())).not.toContain('workouts');
  });

  test('a shape read that fails fails the read: a flat list is never returned as if it were the whole answer', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { res, body } = await read('athlete', ASSIGNMENTS, new Error('relation does not exist'));

      expect(res.status).toBe(500);
      expect(body).not.toHaveProperty('items');
    } finally {
      consoleError.mockRestore();
    }
  });

  describe("the closed card's lines (RH-1): the athlete's alone", () => {
    test("the athlete is sent them, read once for this read's own assignments in the session's organization", async () => {
      const { res, body } = await read('athlete', ASSIGNMENTS, STEP_ROWS);

      expect(res.status).toBe(200);
      expect(body.closed_cards).toEqual(CLOSED_CARDS);
      expect(mockReadClosedCards).toHaveBeenCalledTimes(1);
      const [organizationId, work] = mockReadClosedCards.mock.calls[0];
      expect(organizationId).toBe('org-1');
      expect((work as Array<{ assignment_id: string }>).map((item) => item.assignment_id)).toEqual(['asg-loose', 'asg-2', 'asg-1', 'asg-3']);
    });

    test("a guardian's answer is the same keys as before, and the read never runs for them", async () => {
      const { body } = await read('parent', ASSIGNMENTS, STEP_ROWS);

      expect(Object.keys(body).sort()).toEqual(['items', 'workouts']);
      expect(mockReadClosedCards).not.toHaveBeenCalled();
    });

    test('staff are not sent them and the read never runs for them', async () => {
      for (const role of ['coach', 'organization_admin'] as const) {
        const { body } = await read(role, ASSIGNMENTS, STEP_ROWS);
        expect(body).not.toHaveProperty('closed_cards');
      }
      expect(mockReadClosedCards).not.toHaveBeenCalled();
    });

    test('a read that fails never fails the list: the answer says null, and the work is all there', async () => {
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        mockReadClosedCards.mockRejectedValueOnce(new Error('relation does not exist'));
        const { res, body } = await read('athlete', ASSIGNMENTS, STEP_ROWS);

        expect(res.status).toBe(200);
        expect(body.closed_cards).toBeNull();
        expect((body.items as unknown[]).length).toBe(4);
        expect((body.workouts as unknown[]).length).toBe(1);
      } finally {
        consoleError.mockRestore();
      }
    });
  });

  test('two workouts come back in the order the read gave them, each with its own steps', async () => {
    const rows = [
      stepRow(1, { issue_id: 'issue-new', template_name: 'Friday Pads', assignment_id: 'asg-3' }),
      stepRow(1, { issue_id: 'issue-old', assignment_id: 'asg-1' }),
      stepRow(2, { issue_id: 'issue-old', assignment_id: 'asg-2' }),
    ];
    const { body } = await read('coach', ASSIGNMENTS, rows);
    const workouts = body.workouts as Array<{ issue_id: string; template_name: string; steps: Array<{ assignment_id: string }> }>;

    expect(workouts.map((workout) => [workout.issue_id, workout.template_name, workout.steps.map((step) => step.assignment_id)])).toEqual([
      ['issue-new', 'Friday Pads', ['asg-3']],
      ['issue-old', 'Technical Tuesday', ['asg-1', 'asg-2']],
    ]);
  });
});

describe('POST /api/pilot/progression/assignments', () => {
  // W-D3, OD-2026-09-18-001. Every new assignment is anchored to an ACTIVE
  // operational drill in the caller's gym, and its wording is snapshotted from
  // pilot.drills by assignDrill. These cases pin the ROUTE half of that; the
  // writer half is pinned in progression.test.ts, and what the SQL actually
  // refuses against a real database is pinned in coachCards.pg.test.ts and
  // drillsPersistence.pg.test.ts.
  //
  // queryOne order inside the route: assertActorCanAccessAthlete, then
  // getProgressionGapById, then getDrill; then, inside assignDrill, the
  // cue-rule read (assertNewAssignmentMeetsCueRule, #1318); and after the
  // write, for staff, the hold read (#1325). Every validation check runs
  // before the first of those, so a 400 case needs no queryOne at all.
  // A case that queues a value for a LATER read must queue every earlier
  // one too: an unconsumed once-value leaks into the next test, because
  // clearAllMocks does not empty the once-queue.
  const ACTIVE_DRILL = {
    organization_id: 'org-1',
    drill_id: 'drill-jab',
    name: 'Straight Jab Retraction Snap',
    focus: 'Quick fist return to protect the chin.',
    difficulty: 'advanced',
    active: true,
  };

  function coach() {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: null }));
  }

  /** Access granted, gap found, and getDrill answering with `drill`. */
  function reachesTheDrill(drill: Record<string, unknown> | null) {
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1' }) // assertActorCanAccessAthlete
      .mockResolvedValueOnce({ gap_id: 'gap-1', athlete_id: 'ath-1' }) // getProgressionGapById
      .mockResolvedValueOnce(drill); // getDrill
  }

  const VALID = { athlete_id: 'ath-1', gap_id: 'gap-1', drill_id: 'drill-jab' };

  test('parent cannot create an assignment (writes remain denied)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'parent', athleteId: null }));
    const res = await POST(postRequest(VALID));
    expect(res.status).toBe(403);
  });

  test('403 when coach assigns a drill to an unassigned athlete', async () => {
    coach();
    mockQueryOne.mockResolvedValueOnce(null);
    const res = await POST(postRequest({ ...VALID, athlete_id: 'ath-other' }));
    expect(res.status).toBe(403);
  });

  test("201 for an active operational drill in the caller's gym", async () => {
    coach();
    reachesTheDrill(ACTIVE_DRILL);
    mockQuery.mockResolvedValueOnce([{ assignment_id: 'asg-1' }]).mockResolvedValueOnce([]);

    const res = await POST(postRequest(VALID));

    expect(res.status).toBe(201);
    const [insertSql, insertParams] = mockQuery.mock.calls[0];
    expect(insertParams[1]).toBe('org-1');
    expect(insertParams[2]).toBe('drill-jab');
    expect(insertParams[3]).toBe('gap-1');
    expect(insertParams[4]).toBe('ath-1');
    // The wording is snapshotted from pilot.drills by the insert itself...
    expect(insertSql).toMatch(/from pilot\.drills d\s+where d\.organization_id = \$2 and d\.drill_id = \$3 and d\.active/);
    expect(insertSql).toContain('d.name, d.focus');
    // ...so there is no parameter carrying a name or a description.
    expect(insertParams).toHaveLength(11);
    expect(insertParams).not.toContain('Straight Jab Retraction Snap');
  });

  // OD-2026-10-06-024 ruling 1, "Warn only, both places": an active training
  // hold does not stop an assignment. The staff caller is told in the answer.
  describe('an active training hold warns and does not block', () => {
    // What getActiveTrainingHold selects. reason_text is staff free text and
    // must never ride along.
    const HOLD_ROW = {
      hold_id: 'hold-1',
      athlete_id: 'ath-1',
      scope: 'contact_only',
      reason_category: 'medical',
      reason_text: 'RIGHT HAND: SUSPECTED FRACTURE, XRAY PENDING',
      athlete_explanation: 'Your hand needs a rest.',
      lift_condition_text: 'Cleared by the doctor.',
      placed_by_account_id: 'acct-9',
      placed_by_role: 'coach',
      placed_at: '2026-10-01 10:00:00+00',
      expires_at: null,
      status: 'active',
    };

    function assignWithHold(role: 'coach' | 'organization_admin' | 'admin', hold: Record<string, unknown> | null) {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role, athleteId: null }));
      reachesTheDrill(ACTIVE_DRILL);
      mockQueryOne
        .mockResolvedValueOnce(null) // cue-rule read: not found here, so the insert decides
        .mockResolvedValueOnce(hold); // getActiveTrainingHold, after the write
      mockQuery.mockResolvedValueOnce([{ assignment_id: 'asg-1' }]).mockResolvedValueOnce([]);
    }

    test.each(['coach', 'organization_admin', 'admin'] as const)(
      '%s: the assignment is created (201) and the answer carries the hold facts',
      async (role) => {
        assignWithHold(role, HOLD_ROW);
        const res = await POST(postRequest(VALID));

        expect(res.status).toBe(201);
        const body = await res.json();
        expect(body.hold_warning).toEqual({
          hold_id: 'hold-1',
          scope: 'contact_only',
          reason_category: 'medical',
          athlete_explanation: 'Your hand needs a rest.',
          lift_condition_text: 'Cleared by the doctor.',
          expires_at: null,
        });
        // The write happened: the insert ran before the hold was read.
        expect(mockQuery.mock.calls[0][0]).toMatch(/insert into pilot\.drill_assignments/i);
        // Staff free text stays behind the role rules.
        expect(JSON.stringify(body)).not.toContain('FRACTURE');
        expect(body.hold_warning).not.toHaveProperty('reason_text');
      },
    );

    test('no hold: the answer has no hold_warning key at all', async () => {
      assignWithHold('coach', null);
      const res = await POST(postRequest(VALID));
      expect(res.status).toBe(201);
      expect(await res.json()).not.toHaveProperty('hold_warning');
    });

    test('a hold read that fails never fails the assignment; it says "unreadable", not "no hold"', async () => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: null }));
      reachesTheDrill(ACTIVE_DRILL);
      mockQueryOne
        .mockResolvedValueOnce(null) // cue-rule read: not found here, so the insert decides
        .mockRejectedValueOnce(new Error('connection reset')); // the hold read
      mockQuery.mockResolvedValueOnce([{ assignment_id: 'asg-1' }]).mockResolvedValueOnce([]);
      const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      const res = await POST(postRequest(VALID));

      expect(res.status).toBe(201);
      expect((await res.json()).hold_warning).toBe('unreadable');
      errors.mockRestore();
    });

    test('an athlete cannot assign, so no hold fact can reach one through this route', async () => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
      const res = await POST(postRequest(VALID));
      expect(res.status).toBe(403);
      expect(mockQueryOne).not.toHaveBeenCalled();
    });
  });

  test("an explicit valid difficulty overrides the drill's; none lets the drill decide", async () => {
    coach();
    reachesTheDrill(ACTIVE_DRILL);
    mockQuery.mockResolvedValueOnce([{ assignment_id: 'asg-1' }]).mockResolvedValueOnce([]);
    await POST(postRequest({ ...VALID, drill_difficulty: 'beginner' }));
    expect(mockQuery.mock.calls[0][1][6]).toBe('beginner');

    mockQuery.mockClear();
    coach();
    reachesTheDrill(ACTIVE_DRILL);
    mockQuery.mockResolvedValueOnce([{ assignment_id: 'asg-2' }]).mockResolvedValueOnce([]);
    await POST(postRequest(VALID));
    expect(mockQuery.mock.calls[0][1][6]).toBeNull();
  });

  test('cross-organization gap_id returns a hidden not-found response', async () => {
    coach();
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1' }) // assertActorCanAccessAthlete
      .mockResolvedValueOnce(null); // gap not found in this organization
    const res = await POST(postRequest({ ...VALID, gap_id: 'gap-other-org' }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
  });

  test('gap belonging to another athlete returns a hidden not-found response', async () => {
    coach();
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1' })
      .mockResolvedValueOnce({ gap_id: 'gap-1', athlete_id: 'ath-2' });
    const res = await POST(postRequest(VALID));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
  });

  describe('drill_id is required, and must be a real string', () => {
    test.each([
      ['absent', {}],
      ['null', { drill_id: null }],
      ['an empty string', { drill_id: '' }],
      ['whitespace', { drill_id: '   ' }],
      // Used to reach `.trim()` on a number and 500 with a TypeError.
      ['a number', { drill_id: 42 }],
      ['an object', { drill_id: { id: 'drill-jab' } }],
    ])('%s -> 400 before any read or write', async (_label, drill) => {
      coach();
      const res = await POST(postRequest({ athlete_id: 'ath-1', gap_id: 'gap-1', ...drill }));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'DRILL_ID_REQUIRED' });
      expect(mockQueryOne).not.toHaveBeenCalled();
      expect(mockQuery).not.toHaveBeenCalled();
    });

    // INVERTED. This case used to be 'a typed assignment still works and
    // carries no anchor' -- the very behaviour the owner ruling ends.
    test('the old free-text-only payload is refused, and nothing is written', async () => {
      coach();
      const res = await POST(postRequest({
        athlete_id: 'ath-1', gap_id: 'gap-1', drill_name: 'Jab discipline', drill_description: 'Three rounds',
      }));
      expect(res.status).toBe(400);
      expect(mockQuery).not.toHaveBeenCalled();
    });
  });

  describe('THE STALE-CLIENT RULE: typed drill wording is refused, not discarded', () => {
    test.each([
      ['drill_name', { drill_name: 'Jab retraction (Tuesday floor)' }],
      ['drill_description', { drill_description: 'Three rounds, focus on the elbow' }],
      ['both', { drill_name: 'Jab', drill_description: 'Three rounds' }],
      // A non-string is still an attempt to supply wording.
      ['a non-string drill_name', { drill_name: 7 }],
    ])('non-empty %s alongside a valid drill_id -> 400, nothing written', async (_label, text) => {
      coach();
      const res = await POST(postRequest({ ...VALID, ...text }));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'DRILL_TEXT_NOT_ACCEPTED' });
      // Refused before the drill was even looked up -- silently accepting the
      // drill while dropping the coach's words is exactly what this prevents.
      expect(mockQueryOne).not.toHaveBeenCalled();
      expect(mockQuery).not.toHaveBeenCalled();
    });

    test('absent, null or empty legacy fields say nothing and are tolerated', async () => {
      coach();
      reachesTheDrill(ACTIVE_DRILL);
      mockQuery.mockResolvedValueOnce([{ assignment_id: 'asg-1' }]).mockResolvedValueOnce([]);
      const res = await POST(postRequest({ ...VALID, drill_name: '', drill_description: '   ' }));
      expect(res.status).toBe(201);

      coach();
      reachesTheDrill(ACTIVE_DRILL);
      mockQuery.mockResolvedValueOnce([{ assignment_id: 'asg-2' }]).mockResolvedValueOnce([]);
      const res2 = await POST(postRequest({ ...VALID, drill_name: null, drill_description: null }));
      expect(res2.status).toBe(201);
    });
  });

  describe('only an active operational drill in this gym can anchor', () => {
    test('a drill_id from another organization returns a hidden not-found response', async () => {
      coach();
      reachesTheDrill(null); // getDrill is org-scoped: another gym's drill is absent
      const res = await POST(postRequest({ ...VALID, drill_id: 'drill-other-org' }));
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'Not found' });
      expect(mockQuery).not.toHaveBeenCalled();
    });

    test('a reference-library id is not assignable, and reads exactly like an unknown id', async () => {
      // getDrill reads pilot.drills only, so a pilot.drill_library id finds
      // nothing -- the same hidden 404 as a drill that does not exist.
      coach();
      reachesTheDrill(null);
      const res = await POST(postRequest({ ...VALID, drill_id: 'drl_3c2aad1eb8baa9' }));
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'Not found' });
      expect(mockQuery).not.toHaveBeenCalled();
    });

    test('a retired drill cannot be newly assigned', async () => {
      coach();
      reachesTheDrill({ ...ACTIVE_DRILL, drill_id: 'drill-retired', active: false });
      const res = await POST(postRequest({ ...VALID, drill_id: 'drill-retired' }));
      expect(res.status).toBe(400);
      expect(mockQuery).not.toHaveBeenCalled();
    });

    test("a drill retired between the route's check and the write is still refused", async () => {
      // The route saw an active drill; by the time the INSERT ... SELECT ran it
      // was retired, so the statement selected nothing. The writer refuses
      // rather than returning an empty assignment.
      coach();
      reachesTheDrill(ACTIVE_DRILL);
      mockQuery.mockResolvedValueOnce([]);
      const res = await POST(postRequest(VALID));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'DRILL_NOT_ASSIGNABLE' });
    });
  });

  test('a difficulty outside the shared vocabulary is refused before the write', async () => {
    coach();
    const res = await POST(postRequest({ ...VALID, drill_difficulty: 'expert' }));
    expect(res.status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });
});
