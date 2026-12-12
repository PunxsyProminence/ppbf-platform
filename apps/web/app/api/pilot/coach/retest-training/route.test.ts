import { NextRequest } from 'next/server';

import { GET } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { query, queryOne } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

// ADAPT-1 (CAP-D-009), the lane's named pass/fail test. The shipped GET runs with the
// real requireRole, jsonError, retestTraining module and the reused readers
// (assessmentResults, mobilityTests, attendancePrecedence, restMarks); only the
// principal, the athlete-access check and the database are mocked. Pinned:
// - staff only, and only for an athlete the caller can reach, before any read;
// - every record read is bound to the caller's organization and the requested athlete;
// - pairing: once = no pair, sides and units never mixed, another method not compared,
//   the shuttle has no computed difference;
// - the days between leave out both test days;
// - a failed part is unavailable, never zero;
// - nothing but the whitelist leaves the server, and no skill rating.

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, assertActorCanAccessAthlete: jest.fn() };
});

jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn(), queryOne: jest.fn() }));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockAccess = assertActorCanAccessAthlete as jest.Mock;
const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
});

function principal(overrides: Partial<PilotPrincipal> = {}): PilotPrincipal {
  return {
    accountId: 'acct-1',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: undefined,
    sessionToken: 'token',
    authProvider: 'microsoft',
    ...overrides,
  } as PilotPrincipal;
}

const getRequest = (q = 'athlete_id=ath-1') => new NextRequest(`http://localhost/api/pilot/coach/retest-training?${q}`);

type Row = Record<string, unknown>;
let seq = 0;

/** A history row as pilot.assessments gives it, with the fields that must not leave. */
function hist(protocolId: string, day: string, result: Row): Row {
  seq += 1;
  return {
    assessment_id: `asm-private-${seq}`, protocol_id: protocolId, assessment_type: 'physical_test', result,
    administered_on: day, assessor_role: 'coach', conditions_note: 'private note',
    created_at: `${day}T15:00:0${seq % 10}Z`,
  };
}

function mob(day: string, result: Row, name = 'Knee-to-wall (ankle)'): Row {
  return { ...hist('ppbf-mobility-knee-to-wall', day, result), test_name: name, test_active: true };
}

interface Fixture {
  history?: Row[];
  mobility?: Row[];
  attendance?: Row[] | Error;
  attempts?: Row[] | Error;
  holds?: Row[] | Error;
  marks?: Row[] | Error;
  membership?: Row | null;
  /** The gym's live athletes (organizationActionableRoster): a coach's reach since COACHREACH-1. */
  roster?: string[];
}

const isLiveRosterRead = (sql: string) => sql.includes('from pilot.athletes') && sql.includes('deleted_at is null');

function route(fx: Fixture) {
  const answer = (value: Row[] | Error | undefined) => (value instanceof Error ? Promise.reject(value) : Promise.resolve(value ?? []));
  mockQuery.mockImplementation((sql: string) => {
    // A "my athletes" read (coach of record, coverage) is no longer made for the readout.
    if (/pilot\.coach_coverage|coach_id = \$2/.test(sql)) return Promise.reject(new Error('unexpected "my athletes" read'));
    if (isLiveRosterRead(sql)) return Promise.resolve((fx.roster ?? ['ath-1']).map((athlete_id) => ({ athlete_id })));
    if (sql.includes('starts_with(a.protocol_id')) return Promise.resolve(fx.mobility ?? []);
    if (sql.includes('from pilot.assessments a')) return Promise.resolve(fx.history ?? []);
    if (sql.includes('pilot.attendance_reconciled')) return answer(fx.attendance);
    if (sql.includes('pilot.v_training_attempts_effective')) return answer(fx.attempts);
    if (sql.includes('pilot.training_holds')) return answer(fx.holds);
    if (sql.includes('pilot.athlete_rest_marks')) return answer(fx.marks);
    return Promise.reject(new Error(`unexpected query: ${sql.slice(0, 60)}`));
  });
  mockQueryOne.mockResolvedValue(fx.membership === undefined ? { role: 'coach' } : fx.membership);
}

async function readout(fx: Fixture, p: Partial<PilotPrincipal> = {}) {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockRequirePrincipal.mockResolvedValue(principal(p));
  mockAccess.mockResolvedValue(undefined);
  route(fx);
  const response = await GET(getRequest());
  expect(response.status).toBe(200);
  return response.json();
}

const jump = (day: string, cm: number) => hist('ppbf-jump-cmj-height', day, { value: cm, unit: 'cm' });
const sprint = (day: string, s: number, method = 'stopwatch') =>
  hist('ppbf-sprint-10m', day, { value: s, method, side: 'none', best_of: 3 });
const cod = (day: string, s: number, side: 'left' | 'right') =>
  hist('ppbf-cod-505-5m', day, { value: s, method: 'stopwatch', side, best_of: 3 });

function keysAndValuesDeep(value: unknown, keys = new Set<string>(), values: string[] = []) {
  if (Array.isArray(value)) value.forEach((item) => keysAndValuesDeep(item, keys, values));
  else if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      keys.add(key);
      keysAndValuesDeep(inner, keys, values);
    }
  } else if (typeof value === 'string') values.push(value);
  return { keys, values };
}

test('athletes, families, board, platform owner and other roles have no path, and nothing is read', async () => {
  for (const role of ['athlete', 'parent', 'board', 'platform_owner', 'volunteer', 'staff'] as const) {
    mockRequirePrincipal.mockResolvedValue(principal({ role, athleteId: role === 'athlete' ? 'ath-1' : undefined }));
    expect((await GET(getRequest())).status).toBe(403);
  }
  expect(mockAccess).not.toHaveBeenCalled();
  expect(mockQuery).not.toHaveBeenCalled();
  expect(mockQueryOne).not.toHaveBeenCalled();
});

test('an athlete the caller cannot reach (another gym, deleted, missing) is refused before any record is read', async () => {
  mockRequirePrincipal.mockResolvedValue(principal());
  mockAccess.mockRejectedValue(new Error('Forbidden: athlete does not belong to organization'));
  expect((await GET(getRequest())).status).toBe(403);
  expect(mockQuery).not.toHaveBeenCalled();
  expect(mockQueryOne).not.toHaveBeenCalled();
});

test('a missing athlete_id is refused before any read', async () => {
  mockRequirePrincipal.mockResolvedValue(principal());
  expect((await GET(getRequest(''))).status).toBe(400);
  expect(mockAccess).not.toHaveBeenCalled();
  expect(mockQuery).not.toHaveBeenCalled();
});

test('coach, organization_admin and admin read it; every read is bound to their gym and the athlete asked for', async () => {
  for (const role of ['coach', 'organization_admin', 'admin'] as const) {
    mockQuery.mockClear();
    mockQueryOne.mockClear();
    mockRequirePrincipal.mockResolvedValue(principal({ role, organizationId: 'org-7' }));
    mockAccess.mockResolvedValue(undefined);
    route({ history: [jump('2026-10-01', 29), jump('2026-10-20', 31)], membership: { role }, roster: ['ath-9'] });
    const response = await GET(getRequest('athlete_id=ath-9'));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(mockAccess).toHaveBeenLastCalledWith(expect.objectContaining({ role, organizationId: 'org-7' }), 'ath-9');
    // assessments, mobility, attendance, attempts, holds, rest marks (+ the gym's live roster for a coach)
    const rosterCalls = mockQuery.mock.calls.filter(([sql]) => isLiveRosterRead(String(sql)));
    expect(rosterCalls).toHaveLength(role === 'coach' ? 1 : 0);
    for (const [, params] of rosterCalls) expect(params).toEqual(['org-7']);
    const recordCalls = mockQuery.mock.calls.filter(([sql]) => !isLiveRosterRead(String(sql)));
    expect(recordCalls).toHaveLength(6);
    for (const [sql, params] of recordCalls) {
      expect(params[0]).toBe('org-7');
      expect(params[1] === 'ath-9' || (Array.isArray(params[1]) && params[1].length === 1 && params[1][0] === 'ath-9')).toBe(true);
      expect(sql).toMatch(/organization_id = \$1/);
      expect(sql).toMatch(/athlete_id = \$2|athlete_id = any\(\$2::text\[\]\)/);
    }
    const holdsSql = mockQuery.mock.calls.map(([sql]) => sql as string).find((sql) => sql.includes('pilot.training_holds'))!;
    expect(holdsSql).toMatch(/^\s*select/);
    expect(holdsSql).not.toMatch(/reason|explanation|lift_condition|lift_note|account_id|update|insert|delete/i);
    const attemptsSql = mockQuery.mock.calls.map(([sql]) => sql as string).find((sql) => sql.includes('v_training_attempts_effective'))!;
    expect(attemptsSql).not.toMatch(/\bnote\b|review_reason|achieved|target|made|attempt_id|recorded_by/);
    // The rest-mark read keeps its own membership check, in the caller's gym.
    expect(mockQueryOne.mock.calls[0][1]).toEqual(['acct-1', 'org-7', ['coach', 'organization_admin', 'admin']]);
  }
});

test('pairs: once is no pair, three results are two pairs newest first, and the difference is stated as recorded', async () => {
  const body = await readout({
    history: [
      jump('2026-11-20', 31), jump('2026-10-01', 29), jump('2026-10-20', 31),
      hist('ppbf-jump-broad-distance', '2026-10-01', { value: 180, unit: 'cm' }),
    ],
  });
  const cmj = body.groups.find((g: Row) => g.protocol_id === 'ppbf-jump-cmj-height');
  expect(cmj).toMatchObject({ test_name: 'Countermovement jump height', unit: 'cm', side: 'none', results: 3 });
  expect(cmj.pairs.map((p: { earlier: Row; later: Row }) => [p.earlier.administered_on, p.later.administered_on]))
    .toEqual([['2026-10-20', '2026-11-20'], ['2026-10-01', '2026-10-20']]);
  expect(cmj.pairs[0].difference).toEqual({ kind: 'same' });
  expect(cmj.pairs[1].difference).toEqual({ kind: 'more', amount: 2 });
  const broad = body.groups.find((g: Row) => g.protocol_id === 'ppbf-jump-broad-distance');
  expect(broad).toMatchObject({ results: 1, pairs: [] });
});

test('sides and units are never paired across; another method is shown and not compared; the shuttle has no difference', async () => {
  const body = await readout({
    history: [
      cod('2026-10-01', 2.61, 'left'), cod('2026-10-08', 2.55, 'right'),
      sprint('2026-10-01', 2.1, 'stopwatch'), sprint('2026-10-08', 2.0, 'timing_gates'),
      hist('ppbf-shuttle-20m', '2026-10-01', { level: 7, shuttle: 3 }),
      hist('ppbf-shuttle-20m', '2026-11-01', { level: 8, shuttle: 1 }),
      // A skill rating is not a physical test and never appears.
      hist('ppbf-skill-rating-skill-01', '2026-10-01', { level: 3, skill_family_id: 'SKILL-01' }),
      hist('ppbf-skill-rating-skill-01', '2026-11-01', { level: 4, skill_family_id: 'SKILL-01' }),
    ],
    mobility: [
      mob('2026-10-01', { value: 9, unit: 'cm', side: 'left', method: 'tape_measure' }),
      mob('2026-10-15', { value: 30, unit: 'deg', side: 'left', method: 'tape_measure' }),
      mob('2026-10-29', { value: 11, unit: 'cm', side: 'right', method: 'tape_measure' }),
      mob('2026-11-12', { value: 13, unit: 'cm', side: 'right', method: 'tape_measure' }),
    ],
  });
  const find = (id: string, side = 'none', unit?: string) =>
    body.groups.find((g: Row) => g.protocol_id === id && g.side === side && (unit === undefined || g.unit === unit));
  expect(find('ppbf-cod-505-5m', 'left').pairs).toEqual([]);
  expect(find('ppbf-cod-505-5m', 'right').pairs).toEqual([]);
  const sprintPair = find('ppbf-sprint-10m').pairs[0];
  expect(sprintPair.difference).toEqual({ kind: 'not_compared' });
  expect([sprintPair.earlier.method, sprintPair.later.method]).toEqual(['stopwatch', 'timing_gates']);
  const shuttle = find('ppbf-shuttle-20m').pairs[0];
  expect(shuttle.difference).toEqual({ kind: 'not_computed' });
  expect([shuttle.earlier.value, shuttle.earlier.shuttle, shuttle.later.value, shuttle.later.shuttle]).toEqual([7, 3, 8, 1]);
  expect(find('ppbf-mobility-knee-to-wall', 'left', 'cm').pairs).toEqual([]);
  expect(find('ppbf-mobility-knee-to-wall', 'left', 'deg').pairs).toEqual([]);
  expect(find('ppbf-mobility-knee-to-wall', 'right', 'cm').pairs[0].difference).toEqual({ kind: 'more', amount: 2 });
  expect(body.groups.some((g: Row) => String(g.protocol_id).startsWith('ppbf-skill-rating'))).toBe(false);
});

test('the days between leave out both test days; each record is counted inside them only', async () => {
  const body = await readout({
    history: [jump('2026-10-01', 29), jump('2026-10-10', 31)],
    attendance: [
      { attendance_date: '2026-10-01', status: 'present' },
      { attendance_date: '2026-10-02', status: 'present' },
      { attendance_date: '2026-10-05', status: 'absent' },
      { attendance_date: '2026-10-07', status: 'excused' },
      { attendance_date: '2026-10-09', status: 'present' },
      { attendance_date: '2026-10-10', status: 'present' },
    ],
    attempts: [
      { day: '2026-10-01', metric_kind: 'reps', n: 50 },
      { day: '2026-10-02', metric_kind: 'reps', n: 4 },
      { day: '2026-10-09', metric_kind: 'time_seconds', n: 3 },
      { day: '2026-10-10', metric_kind: 'reps', n: 50 },
    ],
    holds: [
      { scope: 'contact_only', placed_day: '2026-09-20', end_day: '2026-10-01' },
      { scope: 'all_training', placed_day: '2026-10-03', end_day: '2026-10-04' },
      { scope: 'conditioning_only', placed_day: '2026-10-08', end_day: null },
      { scope: 'contact_only', placed_day: '2026-10-10', end_day: null },
    ],
    marks: [
      { mark_id: 'mark-private', athlete_id: 'ath-1', kind: 'rest', first_day: '2026-09-25', last_day: '2026-10-01', marked_at: 'x' },
      { mark_id: 'mark-private-2', athlete_id: 'ath-1', kind: 'away', first_day: '2026-10-09', last_day: '2026-10-12', marked_at: 'x' },
    ],
  });
  const between = body.groups[0].pairs[0].between;
  expect(between).toMatchObject({ first_day: '2026-10-02', last_day: '2026-10-09', days: 8 });
  expect(between.register).toEqual({ status: 'read', value: { present: 2, absent: 1, excused: 1 } });
  expect(between.attempts).toEqual({
    status: 'read',
    value: { total: 7, by_measure: [{ metric_kind: 'reps', count: 4 }, { metric_kind: 'time_seconds', count: 3 }] },
  });
  expect(between.holds).toEqual({ status: 'read', value: [
    { scope: 'all_training', first_day: '2026-10-03', last_day: '2026-10-04' },
    { scope: 'conditioning_only', first_day: '2026-10-08', last_day: null },
  ] });
  expect(between.rest_marks).toEqual({ status: 'read', value: [{ kind: 'away', first_day: '2026-10-09', last_day: '2026-10-12' }] });
  // The training reads span exactly the days between, test days excluded.
  const attemptCall = mockQuery.mock.calls.find(([sql]) => String(sql).includes('v_training_attempts_effective'))!;
  expect(attemptCall[1]).toEqual(['org-1', 'ath-1', '2026-10-02', '2026-10-09']);
});

test('tests on the same or neighbouring days have no days between, and no training is read for them', async () => {
  const body = await readout({ history: [jump('2026-10-01', 29), jump('2026-10-01', 30), jump('2026-10-02', 31)] });
  expect(body.groups[0].pairs.map((p: Row) => p.between)).toEqual([null, null]);
  expect(mockQuery).toHaveBeenCalledTimes(2);
  expect(mockQueryOne).not.toHaveBeenCalled();
});

test('a failed or refused part is unavailable, never zero, and the rest still reads', async () => {
  const body = await readout({
    history: [jump('2026-10-01', 29), jump('2026-10-10', 31)],
    attendance: new Error('boom'),
    attempts: [{ day: '2026-10-03', metric_kind: 'reps', n: 2 }],
    holds: new Error('boom'),
    membership: null, // no active rest-mark membership here: restMarks.ts refuses
  });
  const between = body.groups[0].pairs[0].between;
  expect(between.register).toEqual({ status: 'unavailable' });
  expect(between.holds).toEqual({ status: 'unavailable' });
  expect(between.rest_marks).toEqual({ status: 'unavailable' });
  expect(between.attempts).toEqual({ status: 'read', value: { total: 2, by_measure: [{ metric_kind: 'reps', count: 2 }] } });
});

test('nothing but the whitelist leaves the server', async () => {
  const body = await readout({
    history: [sprint('2026-10-01', 2.1), sprint('2026-10-10', 2.04)],
    mobility: [mob('2026-10-01', { value: 9, unit: 'cm', side: 'left', method: 'tape_measure' }),
      mob('2026-10-10', { value: 10, unit: 'cm', side: 'left', method: 'tape_measure' })],
    attendance: [{ organization_id: 'org-1', athlete_id: 'ath-1', attendance_date: '2026-10-03', status: 'present', source: 'activity_log', class_marks_that_day: 2, contributing_sources: 1 }],
    attempts: [{ day: '2026-10-03', metric_kind: 'reps', n: 2 }],
    holds: [{ scope: 'contact_only', placed_day: '2026-10-03', end_day: null }],
    marks: [{ mark_id: 'mark-private', athlete_id: 'ath-1', kind: 'rest', first_day: '2026-10-04', last_day: '2026-10-05', marked_at: '2026-10-04T12:00:00Z' }],
  });
  const { keys, values } = keysAndValuesDeep(body);
  for (const forbidden of [
    'assessment_id', 'note', 'conditions_note', 'assessor_role', 'recorded_at', 'mark_id', 'marked_at', 'organization_id',
    'source', 'class_marks_that_day', 'contributing_sources', 'reason_text', 'reason_category', 'athlete_explanation',
    'lift_condition_text', 'account_id', 'accountId', 'name', 'full_name', 'test_active',
  ]) {
    expect(keys.has(forbidden)).toBe(false);
  }
  expect(values.some((v) => v.includes('private'))).toBe(false);
  expect(values).not.toContain('acct-1');
});

test('a history cut at its limit says so', async () => {
  const many = Array.from({ length: 501 }, (_, i) => jump(`2026-0${1 + Math.floor(i / 100)}-${String(1 + (i % 28)).padStart(2, '0')}`, 30));
  const body = await readout({ history: many });
  expect(body.truncated).toBe(true);
});

// COACHREACH-1 PR c: the rest-marks list a coach reads is every live athlete of their gym (PR a),
// so the readout follows it. The route's gate already admits only such an athlete; one deleted
// since then is 'not_on_roster'.
test('COACHREACH-1: rest marks follow the rest-marks list: a coach assigned nobody reads them for a live gym athlete', async () => {
  const body = await readout({
    history: [jump('2026-10-01', 29), jump('2026-10-10', 31)],
    marks: [{ mark_id: 'm', athlete_id: 'ath-1', kind: 'rest', first_day: '2026-10-03', last_day: '2026-10-04', marked_at: 'x' }],
    roster: ['ath-1', 'ath-2'],
  });
  expect(body.groups[0].pairs[0].between.rest_marks).toEqual({
    status: 'read', value: [{ kind: 'rest', first_day: '2026-10-03', last_day: '2026-10-04' }],
  });
});

test('rest marks for an athlete no longer on the gym roster are not_on_roster for a coach; an admin reads the gym', async () => {
  const fx = {
    history: [jump('2026-10-01', 29), jump('2026-10-10', 31)],
    marks: [{ mark_id: 'm', athlete_id: 'ath-1', kind: 'rest', first_day: '2026-10-03', last_day: '2026-10-04', marked_at: 'x' }],
    roster: ['ath-other'],
  };
  const coach = await readout(fx);
  expect(coach.groups[0].pairs[0].between.rest_marks).toEqual({ status: 'not_on_roster' });
  expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes('pilot.athlete_rest_marks'))).toBe(false);
  // The other parts still read for the coach.
  expect(coach.groups[0].pairs[0].between.register.status).toBe('read');
  mockQuery.mockClear();
  const admin = await readout({ ...fx, membership: { role: 'organization_admin' } }, { role: 'organization_admin' });
  expect(admin.groups[0].pairs[0].between.rest_marks).toEqual({
    status: 'read', value: [{ kind: 'rest', first_day: '2026-10-03', last_day: '2026-10-04' }],
  });
  expect(mockQuery.mock.calls.some(([sql]) => isLiveRosterRead(String(sql)))).toBe(false);
});
