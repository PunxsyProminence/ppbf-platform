import { NextRequest } from 'next/server';

import * as routeModule from './route';
import { GET } from './route';
import { query, queryOne } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { WELLNESS_SCALE_KEYS } from '@/src/shared/wellnessScales';
import * as independentExecutions from '@/src/server/pilot/independentExecutions';

/**
 * READY-1 (CAP-J-013, OVERWATCH GO on #2533). requirePrincipal, the database
 * and the staff-name lookup are faked; the route, access.ts and the three
 * existing readers (listRecentCheckIns, listAttempts, listIndependentExecutions)
 * are real. The fake filters on deleted_at and organization_id only when the
 * SQL carries them, so dropping either predicate from the gate turns the
 * refusals red. The gym's today is pinned to 2026-09-22 (window 09-09..09-22).
 */

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
  withTransaction: jest.fn(),
}));

jest.mock('@/src/server/pilot/achievements', () => ({
  getStaffAuthorName: jest.fn(async () => 'Coach Sam'),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;

const athletes = [
  { organization_id: 'org-1', athlete_id: 'ath-1', deleted_at: null as string | null },
  { organization_id: 'org-1', athlete_id: 'ath-deleted', deleted_at: '2026-09-01T00:00:00Z' },
  { organization_id: 'org-2', athlete_id: 'ath-other-gym', deleted_at: null as string | null },
];

/** Full stored rows: the route must pass on only the projection. */
const checkIns = [
  {
    organization_id: 'org-1', athlete_id: 'ath-1', check_in_id: 'c2', checked_in_on: '2026-09-22',
    energy: 4, soreness: 2, focus: 4, sleep_hours: 7.5, hydration: null, motivation: 5, mental_clarity: 3,
    stress: 4, nutrition_compliance: null, mood: 3, fatigue: 2, sleep_opportunity_hours: 8, note: 'private note', created_at: '2026-09-22T12:00:00Z',
  },
  {
    organization_id: 'org-1', athlete_id: 'ath-1', check_in_id: 'c0', checked_in_on: '2026-09-08',
    energy: 1, soreness: 1, focus: 1, sleep_hours: 4, hydration: 1, motivation: 1, mental_clarity: 1,
    stress: 1, nutrition_compliance: 1, mood: 1, fatigue: 1, sleep_opportunity_hours: 1, note: 'old note', created_at: '2026-09-08T12:00:00Z',
  },
  {
    organization_id: 'org-1', athlete_id: 'ath-deleted', check_in_id: 'c9', checked_in_on: '2026-09-22',
    energy: 1, soreness: 1, focus: 1, sleep_hours: 3, hydration: 1, motivation: 1, mental_clarity: 1,
    stress: 1, nutrition_compliance: 1, mood: 1, fatigue: 1, sleep_opportunity_hours: 1, note: 'deleted athlete note', created_at: '2026-09-22T12:00:00Z',
  },
  // The same athlete id in another gym: a reader that dropped its gym scope would return it.
  {
    organization_id: 'org-2', athlete_id: 'ath-1', check_in_id: 'cx', checked_in_on: '2026-09-21',
    energy: 1, soreness: 1, focus: 1, sleep_hours: 2, hydration: 1, motivation: 1, mental_clarity: 1,
    stress: 1, nutrition_compliance: 1, mood: 1, fatigue: 1, sleep_opportunity_hours: 1, note: 'other gym note', created_at: '2026-09-21T12:00:00Z',
  },
];

function attemptRow(id: string, attemptedAt: string, extra: Record<string, unknown> = {}) {
  return {
    organization_id: 'org-1', attempt_id: id, athlete_id: 'ath-1', athlete_name: 'Private Name',
    context_type: 'open_floor', context_id: 'ctx-1', metric_kind: 'reps', direction: 'at_least',
    target_value: '10', achieved_value: '8', made: false, note: 'attempt note',
    attempted_at: new Date(attemptedAt), recorded_by_role: 'coach', current_review_id: null,
    review_state: null, corrected_target_value: null, corrected_achieved_value: null, corrected_made: null,
    review_reason: null, reviewed_at: null, effective_target_value: '10', effective_achieved_value: '8',
    effective_made: false, partial_held: null, partial_did_not_hold: null, ...extra,
  };
}

let attempts: ReturnType<typeof attemptRow>[];

const marks = [
  {
    organization_id: 'org-1', athlete_id: 'ath-1', mark_id: 'mark-1', drill_id: 'drill-1', lineage_id: 'lin-1', drill_name: 'Slip line', performed_on: '2026-09-20',
    evidence_kind: 'note', session_id: null, attempt_id: null, note: 'mark note',
    marked_by_account_id: 'coach-1', marked_by_role: 'coach', marked_at: '2026-09-20T22:00:00Z',
  },
  {
    organization_id: 'org-1', athlete_id: 'ath-1', mark_id: 'mark-0', drill_id: 'drill-0', lineage_id: 'lin-0', drill_name: 'Old drill', performed_on: '2026-08-01',
    evidence_kind: 'note', session_id: null, attempt_id: null, note: '',
    marked_by_account_id: 'coach-1', marked_by_role: 'coach', marked_at: '2026-08-01T22:00:00Z',
  },
  {
    organization_id: 'org-2', athlete_id: 'ath-1', mark_id: 'mark-x', drill_id: 'drill-x', lineage_id: 'lin-x',
    drill_name: 'Other gym drill', performed_on: '2026-09-21', evidence_kind: 'note', session_id: null, attempt_id: null,
    note: '', marked_by_account_id: 'coach-9', marked_by_role: 'coach', marked_at: '2026-09-21T22:00:00Z',
  },
];

let statements: string[];
const normalize = (sql: string) => sql.replace(/\s+/g, ' ').trim();

beforeAll(() => {
  jest.useFakeTimers({
    doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'clearImmediate'],
  });
  jest.setSystemTime(new Date('2026-09-22T16:00:00Z'));
});
afterAll(() => jest.useRealTimers());

beforeEach(() => {
  statements = [];
  attempts = [
    // 03:30 UTC on 09-22 is 23:30 on 09-21 at the gym: it belongs to 09-21.
    attemptRow('att-late', '2026-09-22T03:30:00Z', { partial_held: 'the slip', partial_did_not_hold: 'the counter' }),
    attemptRow('att-corrected', '2026-09-21T22:00:00Z', {
      review_state: 'corrected', corrected_target_value: '10', corrected_achieved_value: '10', corrected_made: true,
      review_reason: 'counted wrong on the floor',
    }),
    attemptRow('att-old', '2026-09-01T22:00:00Z'),
    attemptRow('att-other-gym', '2026-09-21T20:00:00Z', { organization_id: 'org-2' }),
  ];
  mockQueryOne.mockImplementation(async (sql: string, params: string[]) => {
    const text = normalize(sql);
    statements.push(text);
    if (text.includes('from pilot.coach_coverage')) return null;
    if (!text.includes('from pilot.athletes')) throw new Error(`unexpected SQL: ${text}`);
    if (text.includes('coach_id = $2') && params[1] !== 'coach-1') return null;
    const orgPredicate = /organization_id = \$(\d+)/.exec(text);
    const organizationId = orgPredicate ? params[Number(orgPredicate[1]) - 1] : null;
    const liveOnly = text.includes('deleted_at is null');
    const hit = athletes.find((row) => row.athlete_id === params[0]
      && (organizationId === null || row.organization_id === organizationId)
      && (!liveOnly || row.deleted_at === null));
    return hit ? { athlete_id: hit.athlete_id } : null;
  });
  mockQuery.mockImplementation(async (sql: string, params: unknown[]) => {
    const text = normalize(sql);
    statements.push(text);
    const [organizationId, athleteId] = params as [string, string];
    // Each predicate is applied only when the reader's SQL carries it, so a
    // reader that dropped its gym or athlete scope would leak rows here.
    const byOrg = /\borganization_id = \$1\b/.test(text);
    const byAthlete = /\bathlete_id = \$2\b/.test(text);
    const mine = <T extends { organization_id?: string; athlete_id?: string }>(rows: T[]) =>
      rows.filter((row) => (!byOrg || row.organization_id === organizationId) && (!byAthlete || row.athlete_id === athleteId));
    if (text.includes('from pilot.athlete_check_ins')) return mine(checkIns).slice(0, params[2] as number);
    if (text.includes('from pilot.v_training_attempts_effective')) return mine(attempts);
    if (text.includes('from pilot.independent_executions')) return mine(marks);
    throw new Error(`unexpected list SQL: ${text}`);
  });
});

afterEach(() => jest.clearAllMocks());

function principal(overrides: Partial<PilotPrincipal>): PilotPrincipal {
  return {
    accountId: 'coach-1', role: 'coach', organizationId: 'org-1', athleteId: null,
    sessionToken: 'token', authProvider: 'microsoft', ...overrides,
  } as PilotPrincipal;
}

async function readAs(caller: Partial<PilotPrincipal>, qs = 'athlete_id=ath-1') {
  mockRequirePrincipal.mockResolvedValue(principal(caller));
  const response = await GET(new NextRequest(`http://localhost/api/pilot/coach/learning-days?${qs}`));
  return { status: response.status, payload: (await response.json()) as Record<string, unknown> };
}

const recordReads = () => statements.filter((sql) =>
  /pilot\.(athlete_check_ins|v_training_attempts_effective|independent_executions)/.test(sql));

const CHECK_IN_KEYS = ['checked_in_on', 'sleep_hours', ...WELLNESS_SCALE_KEYS].sort();
const ATTEMPT_KEYS = [
  'attempted_at', 'metric_kind', 'direction', 'context_type', 'target_value', 'achieved_value', 'made',
  'review_state', 'corrected_target_value', 'corrected_achieved_value', 'corrected_made', 'partly_done',
].sort();
const MARK_KEYS = ['performed_on', 'drill_name', 'marked_by_name'].sort();

test('coach, organization_admin and admin read the exact projection, window only', async () => {
  for (const role of ['coach', 'organization_admin', 'admin'] as const) {
    const { status, payload } = await readAs({ role });
    expect({ role, status }).toEqual({ role, status: 200 });
    expect(Object.keys(payload).sort()).toEqual(['attempts', 'attempts_truncated', 'check_ins', 'from', 'independent', 'to']);
    expect(payload.from).toBe('2026-09-09');
    expect(payload.to).toBe('2026-09-22');

    const checkInsOut = payload.check_ins as Record<string, unknown>[];
    expect(checkInsOut).toHaveLength(1);
    expect(Object.keys(checkInsOut[0]).sort()).toEqual(CHECK_IN_KEYS);
    expect(checkInsOut[0]).toMatchObject({ checked_in_on: '2026-09-22', sleep_hours: 7.5, hydration: null, stress: 4 });

    const attemptsOut = payload.attempts as Record<string, unknown>[];
    expect(attemptsOut).toHaveLength(2);
    for (const attempt of attemptsOut) expect(Object.keys(attempt).sort()).toEqual(ATTEMPT_KEYS);
    expect(attemptsOut[0]).toMatchObject({ attempted_at: '2026-09-22T03:30:00.000Z', partly_done: true });
    expect(attemptsOut[1]).toMatchObject({ review_state: 'corrected', corrected_made: true, partly_done: false });

    const marksOut = payload.independent as Record<string, unknown>[];
    expect(marksOut).toEqual([{ performed_on: '2026-09-20', drill_name: 'Slip line', marked_by_name: 'Coach Sam' }]);
    expect(Object.keys(marksOut[0]).sort()).toEqual(MARK_KEYS);
    expect(payload.attempts_truncated).toBe(false);
  }
});

test('no note, reason, partial text, name or id leaves, and nothing is derived', async () => {
  const { payload } = await readAs({});
  const text = JSON.stringify(payload);
  for (const hidden of ['private note', 'attempt note', 'counted wrong', 'the slip', 'the counter', 'mark note',
    'Private Name', 'att-', 'mark-', 'drill-', 'lin-', 'ctx-1', 'c2', 'coach-1', 'org-1', 'ath-1']) {
    expect(text).not.toContain(hidden);
  }
  expect(text).not.toMatch(/average|score|band|ready|readiness|GREEN|YELLOW|RED/i);
});

test('the route passes the session organization and this athlete to every reader', async () => {
  await readAs({}, 'athlete_id=ath-1&organization_id=org-2');
  const reads = mockQuery.mock.calls.map((call) => (call[1] as unknown[]).slice(0, 2));
  expect(reads).toHaveLength(3);
  for (const params of reads) expect(params).toEqual(['org-1', 'ath-1']);
  expect(mockQuery.mock.calls.find((call) => normalize(call[0]).includes('athlete_check_ins'))?.[1]).toEqual(['org-1', 'ath-1', 14]);
  expect(mockQuery.mock.calls.find((call) => normalize(call[0]).includes('independent_executions'))?.[0]).not.toMatch(/withdrawn_at is not null/);
});

test('athlete, parent, platform_owner and board are refused before any read', async () => {
  for (const role of ['athlete', 'parent', 'platform_owner', 'board'] as const) {
    statements = [];
    const { status } = await readAs({ role, athleteId: 'ath-1' });
    expect({ role, status }).toEqual({ role, status: 403 });
    expect(statements).toEqual([]);
  }
});

test('another gym, a soft-deleted athlete and an unknown id are refused alike for every staff role, with no record read', async () => {
  for (const role of ['coach', 'organization_admin', 'admin'] as const) {
    statements = [];
    const crossOrg = await readAs({ role, organizationId: 'org-2' }, 'athlete_id=ath-1');
    const otherGym = await readAs({ role }, 'athlete_id=ath-other-gym');
    const deleted = await readAs({ role }, 'athlete_id=ath-deleted');
    const nobody = await readAs({ role }, 'athlete_id=ath-nobody');
    expect({ role, statuses: [crossOrg.status, otherGym.status, deleted.status, nobody.status] })
      .toEqual({ role, statuses: [403, 403, 403, 403] });
    expect(deleted.payload).toEqual(nobody.payload);
    expect(otherGym.payload).toEqual(nobody.payload);
    expect(JSON.stringify(deleted.payload)).not.toContain('deleted athlete note');
    expect(recordReads()).toHaveLength(0);
  }
});

test('independent marks are read through the staff variant only', async () => {
  const spy = jest.spyOn(independentExecutions, 'listIndependentExecutions');
  await readAs({});
  expect(spy).toHaveBeenCalledTimes(1);
  expect(spy).toHaveBeenCalledWith('org-1', 'ath-1', 'staff');
  spy.mockRestore();
});

test('a missing athlete_id is a 400 and reads nothing', async () => {
  const { status } = await readAs({}, '');
  expect(status).toBe(400);
  expect(statements).toEqual([]);
});

test('200 attempts read with the oldest still in the window says the read was cut short', async () => {
  attempts = Array.from({ length: 200 }, (_, i) => attemptRow(`att-${i}`, `2026-09-2${i % 2}T15:00:00Z`));
  const { payload } = await readAs({});
  expect(payload.attempts_truncated).toBe(true);
});

test('200 attempts read with the oldest before the window is not cut short', async () => {
  attempts = Array.from({ length: 200 }, (_, i) => attemptRow(`att-${i}`, i === 199 ? '2026-09-01T15:00:00Z' : '2026-09-21T15:00:00Z'));
  const { payload } = await readAs({});
  expect(payload.attempts_truncated).toBe(false);
});

test('GET is the only handler, and it issues no write', async () => {
  const handlers = Object.keys(routeModule).filter((name) => /^(GET|POST|PUT|PATCH|DELETE)$/.test(name));
  expect(handlers).toEqual(['GET']);
  await readAs({});
  expect(statements.length).toBeGreaterThan(0);
  for (const sql of statements) expect(sql).toMatch(/^select\b/i);
});
