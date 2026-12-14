import { NextRequest } from 'next/server';

import { GET } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { query } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { CONTROLLED_CONTEXTS, LIVE_CONTEXTS } from '@/src/server/pilot/falseProgress';
import { PRESSURE_DEFAULT_DAYS, PRESSURE_PERIOD_DAYS } from '@/src/server/pilot/pressureContactSteps';

// PRESS-1a (CAP-G-009), the lane's named pass/fail test. The shipped GET runs
// with the real requireRole, jsonError and pressureContactSteps module; only the
// principal, the athlete-access check and the database are mocked. Pinned:
// - staff only, and only for an athlete the caller can reach, before any read;
// - both reads are bound to the caller's organization and the requested athlete;
// - the two steps are the Transfer Check's own context classes, in their order;
//   open floor and film study are counted, never placed;
// - disputed attempts are left out and counted; partly done is neither met nor
//   missed; met and missed are the stored verdict (a time keeps its direction);
// - no rate, difference or verdict is computed, and nothing but the whitelist
//   leaves the server.
// The SQL itself runs against the real view in pressureContactSteps.pg.test.ts.

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, assertActorCanAccessAthlete: jest.fn() };
});

jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn() }));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockAccess = assertActorCanAccessAthlete as jest.Mock;
const mockQuery = query as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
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

const getRequest = (q = 'athlete_id=ath-1&metric_kind=reps') =>
  new NextRequest(`http://localhost/api/pilot/coach/pressure-contact-steps?${q}`);

type Row = Record<string, unknown>;

let minute = 0;
/** A row as the view would give it, with every field the response must NOT carry. */
function row(context: string, achieved: number | null, extra: Row = {}): Row {
  minute += 1;
  return {
    attempted_at: new Date(Date.UTC(2026, 11, 3, 15, 59 - (minute % 60))).toISOString(),
    context_type: context,
    direction: 'at_least',
    effective_target_value: '10',
    effective_achieved_value: achieved === null ? null : String(achieved),
    effective_made: achieved === null ? null : achieved >= 10,
    partly_done: false,
    // Never to be returned:
    attempt_id: `att-${minute}`,
    athlete_id: 'ath-1',
    athlete_name: 'Private Name',
    note: 'private note',
    review_reason: 'private reason',
    partial_held: 'private held',
    partial_did_not_hold: 'private did not hold',
    recorded_by_role: 'coach',
    recorded_by_account_id: 'acct-private',
    reviewed_by_account_id: 'acct-reviewer',
    ...extra,
  };
}

async function readout(rows: Row[], q?: string) {
  mockRequirePrincipal.mockResolvedValue(principal());
  mockAccess.mockResolvedValue(undefined);
  mockQuery.mockResolvedValueOnce([{ metric_kind: 'reps', attempts: String(rows.length) }]).mockResolvedValueOnce(rows);
  const response = await GET(getRequest(q));
  expect(response.status).toBe(200);
  return response.json();
}

type Line = Record<string, unknown> & { context_type: string; shown: Array<Record<string, unknown>> };
const line = (body: { steps: Array<{ contexts: Line[] }> }, context: string) =>
  body.steps.flatMap((s) => s.contexts).find((c) => c.context_type === context) as Line;

function keysDeep(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((item) => keysDeep(item, into));
  else if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      into.add(key);
      keysDeep(inner, into);
    }
  }
  return into;
}

test('athletes, families, board, platform owner, volunteers and other staff have no path, and nothing is read', async () => {
  for (const role of ['athlete', 'parent', 'board', 'platform_owner', 'volunteer', 'staff'] as const) {
    mockRequirePrincipal.mockResolvedValue(principal({ role }));
    expect((await GET(getRequest())).status).toBe(403);
  }
  expect(mockAccess).not.toHaveBeenCalled();
  expect(mockQuery).not.toHaveBeenCalled();
});

test('an athlete the caller cannot reach is refused before anything is read', async () => {
  mockRequirePrincipal.mockResolvedValue(principal());
  // What assertAthleteBelongsToOrganization throws for a missing, deleted or other-gym athlete.
  mockAccess.mockRejectedValue(new Error('Forbidden: athlete does not belong to organization'));
  expect((await GET(getRequest())).status).toBe(403);
  expect(mockQuery).not.toHaveBeenCalled();
});

test('coach, organization_admin and admin read it, both reads bound to their organization and the athlete asked for', async () => {
  for (const role of ['coach', 'organization_admin', 'admin'] as const) {
    mockQuery.mockReset();
    mockRequirePrincipal.mockResolvedValue(principal({ role, organizationId: 'org-7' }));
    mockAccess.mockResolvedValue(undefined);
    mockQuery.mockResolvedValue([]);
    const response = await GET(getRequest('athlete_id=ath-9&metric_kind=time_seconds'));
    expect(response.status).toBe(200);
    expect(mockAccess).toHaveBeenLastCalledWith(expect.objectContaining({ role }), 'ath-9');
    expect(mockQuery).toHaveBeenCalledTimes(2);
    for (const [sql, params] of mockQuery.mock.calls) {
      expect(params.slice(0, 3)).toEqual(['org-7', 'ath-9', PRESSURE_DEFAULT_DAYS]);
      expect(sql).toMatch(/v\.organization_id = \$1 and v\.athlete_id = \$2/);
      expect(sql).toMatch(/pilot\.v_training_attempts_effective v/);
      // The Transfer Check's own rolling window (falseProgress.getTransferReadout).
      expect(sql).toMatch(/v\.attempted_at >= now\(\) - make_interval\(days => \$3\)/);
      expect(sql).not.toMatch(/\bnote\b|review_reason|did_not_hold|\bheld\b|recorded_by|athlete_name|full_name/);
    }
    const [, stepParams] = mockQuery.mock.calls[1];
    expect(stepParams[3]).toBe('time_seconds');
    expect(mockQuery.mock.calls[1][0]).toMatch(/v\.metric_kind = \$4/);
  }
});

test('athlete_id is required, the measure must be a known one, and the period is only 30, 60 or 90 days', async () => {
  mockRequirePrincipal.mockResolvedValue(principal());
  mockAccess.mockResolvedValue(undefined);
  mockQuery.mockResolvedValue([]);
  expect((await GET(getRequest('metric_kind=reps'))).status).toBe(400);
  for (const bad of ['punches', 'REPS', 'reps;drop']) {
    expect((await GET(getRequest(`athlete_id=ath-1&metric_kind=${encodeURIComponent(bad)}`))).status).toBe(400);
  }
  for (const bad of ['7', '61', '0', '', 'abc', '-30']) {
    expect((await GET(getRequest(`athlete_id=ath-1&metric_kind=reps&days=${bad}`))).status).toBe(400);
  }
  expect(PRESSURE_PERIOD_DAYS).toContain(PRESSURE_DEFAULT_DAYS);
  for (const good of PRESSURE_PERIOD_DAYS) {
    mockQuery.mockClear();
    const body = await (await GET(getRequest(`athlete_id=ath-1&metric_kind=reps&days=${good}`))).json();
    expect(body.days).toBe(good);
    expect(mockQuery.mock.calls[0][1][2]).toBe(good);
    expect(mockQuery.mock.calls[1][1][2]).toBe(good);
  }
});

test('with no measure asked, only the measures are read and listed; no step is built', async () => {
  mockRequirePrincipal.mockResolvedValue(principal());
  mockAccess.mockResolvedValue(undefined);
  mockQuery.mockResolvedValueOnce([{ metric_kind: 'reps', attempts: '4' }, { metric_kind: 'time_seconds', attempts: 2 }]);
  const body = await (await GET(getRequest('athlete_id=ath-1'))).json();
  expect(mockQuery).toHaveBeenCalledTimes(1);
  expect(body.measures).toEqual([{ metric_kind: 'reps', attempts: 4 }, { metric_kind: 'time_seconds', attempts: 2 }]);
  expect(body.metric_kind).toBeNull();
  expect(body.steps).toBeNull();
});

test('the two steps are the Transfer Check classes in their own order; open floor and film study are counted, not placed', async () => {
  const body = await readout([
    row('session', 12), row('assessment', 8), row('sparring_drills', 11),
    row('open_sparring', 6), row('open_floor', 12), row('film_study', 3), row('film_study', null),
  ]);
  expect(body.context_order).toBe('list_order');
  expect(body.steps.map((s: { step: string }) => s.step)).toEqual(['controlled_practice', 'live_sparring']);
  expect(body.steps[0].contexts.map((c: { context_type: string }) => c.context_type)).toEqual([...CONTROLLED_CONTEXTS]);
  expect(body.steps[1].contexts.map((c: { context_type: string }) => c.context_type)).toEqual([...LIVE_CONTEXTS]);
  expect(body.steps[0].attempts).toBe(2);
  expect(body.steps[1].attempts).toBe(2);
  expect(body.not_placed).toBe(2);
  expect(body.not_placed_disputed).toBe(1);
  // A context with nothing recorded is an empty line, never left out.
  expect(line(body, 'drill_assignment')).toMatchObject({ attempts: 0, met: 0, missed: 0, disputed: 0, shown: [], more: 0 });
});

test('a line counts met, missed, partly done, without a target and disputed; disputed is left out of attempts and values', async () => {
  const body = await readout([
    row('sparring_drills', 12),
    row('sparring_drills', 7),
    row('sparring_drills', 11, { partly_done: true }), // made by its numbers, but partly done
    row('sparring_drills', 5, { effective_target_value: null, effective_made: null }),
    row('sparring_drills', null),
  ]);
  const drills = line(body, 'sparring_drills');
  expect(drills).toMatchObject({ attempts: 4, met: 1, missed: 1, partly_done: 1, no_target: 1, disputed: 1, more: 0 });
  expect(drills.shown.map((a) => a.outcome)).toEqual(['met', 'missed', 'partly_done', 'no_target']);
  expect(drills.shown[3]).toMatchObject({ achieved: 5, target: null });
  expect(body.steps[1].attempts).toBe(4);
});

test('met and missed are the stored verdict: a time (at_most) under its target reads met and keeps its direction', async () => {
  const body = await readout([
    row('session', 42, { direction: 'at_most', effective_target_value: '45', effective_made: true }),
    row('session', 48, { direction: 'at_most', effective_target_value: '45', effective_made: false }),
  ]);
  expect(line(body, 'session').shown).toEqual([
    expect.objectContaining({ achieved: 42, target: 45, direction: 'at_most', outcome: 'met' }),
    expect.objectContaining({ achieved: 48, target: 45, direction: 'at_most', outcome: 'missed' }),
  ]);
});

test('ten attempts are shown per line, newest first as read, the rest counted; the gym day is the gym calendar day', async () => {
  const rows = Array.from({ length: 13 }, (_, i) => row('technical_sparring', 20 - i));
  // 03:30 UTC on 4 Dec is still 3 Dec at the gym.
  rows[0].attempted_at = '2026-12-04T03:30:00.000Z';
  const technical = line(await readout(rows), 'technical_sparring');
  expect(technical.attempts).toBe(13);
  expect(technical.shown).toHaveLength(10);
  expect(technical.more).toBe(3);
  expect(technical.shown.map((a) => a.achieved)).toEqual([20, 19, 18, 17, 16, 15, 14, 13, 12, 11]);
  expect(technical.shown[0].gym_day).toBe('2026-12-03');
});

test('the limit is hit only when more than 2000 attempts exist; the extra row is never counted', async () => {
  const rows = Array.from({ length: 2001 }, () => row('session', 10));
  const hit = await readout(rows);
  expect(hit.read_limit_hit).toBe(true);
  expect(line(hit, 'session').attempts).toBe(2000);
  expect(mockQuery.mock.calls[1][1][4]).toBe(2001);
  const exact = await readout(rows.slice(1));
  expect(exact.read_limit_hit).toBe(false);
  expect(line(exact, 'session').attempts).toBe(2000);
});

test('nothing but the whitelist leaves the server: no rate, difference, verdict, note, id or name', async () => {
  const body = await readout([row('session', 12), row('open_sparring', 4), row('open_floor', 9), row('session', null)]);
  const allowed = new Set([
    'days', 'measures', 'metric_kind', 'attempts', 'context_order', 'steps', 'step', 'contexts', 'context_type',
    'met', 'missed', 'partly_done', 'no_target', 'disputed', 'shown', 'more', 'attempted_at', 'gym_day',
    'achieved', 'target', 'direction', 'outcome', 'not_placed', 'not_placed_disputed', 'read_limit_hit',
  ]);
  const keys = keysDeep(body);
  expect([...keys].filter((key) => !allowed.has(key))).toEqual([]);
  expect(JSON.stringify(body)).not.toMatch(/Private Name|private|acct-|att-|ath-1/);
});
