import { NextRequest } from 'next/server';

import { GET } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { query } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

// FATIGUE-1 (CAP-D-021), the lane's named pass/fail test. The shipped GET runs
// with the real requireRole, jsonError and sessionStartEnd module; only the
// principal, the athlete-access check and the database are mocked. Pinned:
// - staff only, and only for an athlete the caller can reach, before any read;
// - the read is bound to the caller's organization and the requested athlete;
// - 5 valued attempts of one measure in one session is not enough, 6 is;
// - time (at_most) and reps (at_least) are read the right way round, and two
//   directions are never mixed;
// - gym-day grouping follows the gym's calendar, a recorded session id wins,
//   and the answer says which;
// - disputed attempts are left out and counted; partly done is neither;
// - nothing but the whitelist leaves the server.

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

const getRequest = (query = 'athlete_id=ath-1') =>
  new NextRequest(`http://localhost/api/pilot/coach/session-start-end?${query}`);

type Row = Record<string, unknown>;

/** A row as the view would give it, with every field the response must NOT carry. */
function row(minute: number, achieved: number | null, extra: Row = {}): Row {
  const at = new Date(Date.UTC(2026, 11, 3, 15, minute)).toISOString(); // 10:xx at the gym, 3 Dec
  return {
    attempted_at: at,
    context_id: null,
    metric_kind: 'reps',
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

/** Rows newest first, as the query orders them. */
const newestFirst = (rows: Row[]) => [...rows].reverse();

async function readout(rows: Row[], query = 'athlete_id=ath-1') {
  mockRequirePrincipal.mockResolvedValue(principal());
  mockAccess.mockResolvedValue(undefined);
  mockQuery.mockResolvedValue(newestFirst(rows));
  const response = await GET(getRequest(query));
  expect(response.status).toBe(200);
  return response.json();
}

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

test('coach, organization_admin and admin read it, bound to their organization and the athlete asked for', async () => {
  for (const role of ['coach', 'organization_admin', 'admin'] as const) {
    mockRequirePrincipal.mockResolvedValue(principal({ role, organizationId: 'org-7' }));
    mockAccess.mockResolvedValue(undefined);
    mockQuery.mockResolvedValue([]);
    const response = await GET(getRequest('athlete_id=ath-9'));
    expect(response.status).toBe(200);
    expect(mockAccess).toHaveBeenLastCalledWith(expect.objectContaining({ role }), 'ath-9');
    const [sql, params] = mockQuery.mock.calls[mockQuery.mock.calls.length - 1];
    expect(params.slice(0, 3)).toEqual(['org-7', 'ath-9', 60]);
    expect(sql).toMatch(/v\.organization_id = \$1 and v\.athlete_id = \$2/);
    expect(sql).toMatch(/v\.context_type = 'session'/);
    // The period starts at the gym's midnight N days ago, so the oldest day is read whole.
    expect(sql).toMatch(/now\(\) at time zone 'America\/New_York'\)::date - \$3::int\)::timestamp\s+at time zone 'America\/New_York'/);
    expect(sql).not.toMatch(/\bnote\b|review_reason|did_not_hold|\bheld\b|recorded_by|athlete_name/);
  }
});

test('an athlete the caller cannot reach is refused before anything is read', async () => {
  mockRequirePrincipal.mockResolvedValue(principal());
  // What assertAthleteBelongsToOrganization throws for a missing, deleted or other-gym athlete.
  mockAccess.mockRejectedValue(new Error('Forbidden: athlete does not belong to organization'));
  expect((await GET(getRequest())).status).toBe(403);
  expect(mockQuery).not.toHaveBeenCalled();
});

test('athlete_id is required and the period is only 30, 60 or 90 days', async () => {
  mockRequirePrincipal.mockResolvedValue(principal());
  mockAccess.mockResolvedValue(undefined);
  mockQuery.mockResolvedValue([]);
  expect((await GET(getRequest(''))).status).toBe(400);
  for (const bad of ['7', '61', '0', '', 'abc', '-30']) {
    expect((await GET(getRequest(`athlete_id=ath-1&days=${bad}`))).status).toBe(400);
  }
  for (const good of [30, 60, 90]) {
    const body = await (await GET(getRequest(`athlete_id=ath-1&days=${good}`))).json();
    expect(body.days).toBe(good);
    expect(mockQuery.mock.calls[mockQuery.mock.calls.length - 1][1][2]).toBe(good);
  }
});

test('5 attempts of one measure in one session is not enough; 6 compares the first 3 and the last 3 by time', async () => {
  const five = [12, 11, 12, 10, 9].map((v, i) => row(i, v));
  const thin = await readout(five);
  expect(thin.comparisons).toEqual([]);
  expect(thin.too_small_groups).toBe(1);

  const eight = [12, 11, 12, 99, 99, 9, 10, 9].map((v, i) => row(i, v));
  const body = await readout(eight);
  expect(body.too_small_groups).toBe(0);
  expect(body.comparisons).toHaveLength(1);
  const c = body.comparisons[0];
  expect(c.attempt_count).toBe(8);
  expect(c.first.map((a: { achieved: number }) => a.achieved)).toEqual([12, 11, 12]);
  expect(c.last.map((a: { achieved: number }) => a.achieved)).toEqual([9, 10, 9]);
  expect(c.first_average).toBeCloseTo(11.667, 3);
  expect(c.last_average).toBeCloseTo(9.333, 3);
  expect(c.reading).toBe('not_as_good');
  expect(c.first_tally).toEqual({ met: 3, targeted: 3 });
  expect(c.last_tally).toEqual({ met: 1, targeted: 3 });
});

test('time (at_most) is better lower and reps (at_least) better higher; directions are never mixed', async () => {
  const time = (minute: number, seconds: number, direction = 'at_most') =>
    row(minute, seconds, {
      metric_kind: 'time_seconds',
      direction,
      effective_target_value: '60',
      effective_made: direction === 'at_most' ? seconds <= 60 : seconds >= 60,
    });

  const slower = await readout([55, 56, 55, 62, 63, 64].map((s, i) => time(i, s)));
  expect(slower.comparisons[0].direction).toBe('at_most');
  expect(slower.comparisons[0].difference).toBeCloseTo(7.667, 3);
  expect(slower.comparisons[0].reading).toBe('not_as_good');
  // Met under 60 s at the start, missed over it at the end: the writer's at_most verdict, not achieved >= target.
  expect(slower.comparisons[0].first_tally).toEqual({ met: 3, targeted: 3 });
  expect(slower.comparisons[0].last_tally).toEqual({ met: 0, targeted: 3 });

  const faster = await readout([64, 63, 62, 55, 56, 55].map((s, i) => time(i, s)));
  expect(faster.comparisons[0].reading).toBe('better');

  const moreReps = await readout([8, 9, 8, 11, 12, 11].map((v, i) => row(i, v)));
  expect(moreReps.comparisons[0].reading).toBe('better');

  const same = await readout([10, 10, 10, 10, 10, 10].map((v, i) => row(i, v)));
  expect(same.comparisons[0].reading).toBe('same');
  expect(same.comparisons[0].difference).toBe(0);

  // Three at_most and three at_least times in one session: two groups of 3, no comparison.
  const mixed = await readout([
    ...[55, 56, 55].map((s, i) => time(i, s)),
    ...[62, 63, 64].map((s, i) => time(i + 3, s, 'at_least')),
  ]);
  expect(mixed.comparisons).toEqual([]);
  expect(mixed.too_small_groups).toBe(2);
});

test('gym-day grouping follows the gym calendar; a recorded session id wins and the answer says which', async () => {
  // 22:00 at the gym on 3 Dec is 03:00Z on 4 Dec: still the gym's 3 Dec.
  const late = (minute: number, v: number) =>
    row(0, v, { attempted_at: new Date(Date.UTC(2026, 11, 4, 3, minute)).toISOString() });
  const byDay = await readout([...[12, 11, 12].map((v, i) => row(i, v)), ...[9, 10, 9].map((v, i) => late(i, v))]);
  expect(byDay.comparisons).toHaveLength(1);
  expect(byDay.comparisons[0].grouped_by).toBe('gym_day');
  expect(byDay.comparisons[0].gym_day).toBe('2026-12-03');

  // Same day, two recorded sessions of 3 each: two too-small groups, never one day group.
  const recorded = await readout([
    ...[12, 11, 12].map((v, i) => row(i, v, { context_id: 'sess-a' })),
    ...[9, 10, 9].map((v, i) => row(i + 3, v, { context_id: 'sess-b' })),
  ]);
  expect(recorded.comparisons).toEqual([]);
  expect(recorded.too_small_groups).toBe(2);

  const one = await readout([12, 11, 12, 9, 10, 9].map((v, i) => row(i, v, { context_id: 'sess-a' })));
  expect(one.comparisons[0].grouped_by).toBe('recorded_session');
  expect(JSON.stringify(one)).not.toContain('sess-a');
});

test('a disputed attempt is left out and counted; a partly-done one keeps its value and is neither met nor missed', async () => {
  const rows = [
    row(0, 12), row(1, null, { review_state: 'disputed' }), row(2, 11), row(3, 12, { partly_done: true }),
    row(4, 9), row(5, 10), row(6, 9),
  ];
  const body = await readout(rows);
  const c = body.comparisons[0];
  expect(c.attempt_count).toBe(6);
  expect(c.disputed_count).toBe(1);
  expect(c.partly_done_count).toBe(1);
  expect(c.first.map((a: { outcome: string }) => a.outcome)).toEqual(['met', 'met', 'partly_done']);
  expect(c.first_tally).toEqual({ met: 2, targeted: 2 });

  // Only 5 valued plus a disputed one: not enough.
  const thin = await readout([row(0, 12), row(1, null), row(2, 11), row(3, 9), row(4, 10), row(5, 9)]);
  expect(thin.comparisons).toEqual([]);
});

test('targets that differ are said; an attempt with no target is neither met nor missed', async () => {
  const rows = [12, 11, 12, 9, 10, 9].map((v, i) =>
    i === 5 ? row(i, v, { effective_target_value: null, effective_made: null }) : row(i, v, i > 2 ? { effective_target_value: '12', effective_made: v >= 12 } : {}),
  );
  const c = (await readout(rows)).comparisons[0];
  expect(c.targets_differ).toBe(true);
  expect(c.last[2].outcome).toBe('no_target');
  expect(c.last_tally).toEqual({ met: 0, targeted: 2 });
});

test('nothing but the whitelist leaves the server', async () => {
  const body = await readout([12, 11, 12, 9, 10, 9].map((v, i) => row(i, v)));
  const allowed = new Set([
    'days', 'comparisons', 'too_small_groups', 'read_full',
    'grouped_by', 'gym_day', 'metric_kind', 'direction', 'attempt_count', 'disputed_count', 'partly_done_count',
    'first', 'last', 'first_average', 'last_average', 'difference', 'reading', 'first_tally', 'last_tally',
    'targets_differ', 'attempted_at', 'achieved', 'target', 'outcome', 'met', 'targeted',
  ]);
  expect([...keysDeep(body)].filter((key) => !allowed.has(key))).toEqual([]);
  const text = JSON.stringify(body);
  for (const secret of ['Private Name', 'private', 'acct-', 'att-', 'ath-1']) expect(text).not.toContain(secret);
  expect(body.read_full).toBe(false);
});

test('a full read leaves out the oldest session read, which may have lost its start', async () => {
  const at = (day: number, second: number) => new Date(Date.UTC(2026, 11, day, 15, 0, second)).toISOString();
  // 1990 attempts on 3 Dec, then the 11 newest of 2 Dec's session: 2001 rows, one past the
  // read limit (the query asks for limit+1; the extra row proves older rows exist).
  const dec3 = Array.from({ length: 1990 }, (_, i) => row(0, 12, { attempted_at: at(3, i) }));
  const dec2 = Array.from({ length: 11 }, (_, i) => row(0, 12, { attempted_at: at(2, i) }));
  const body = await readout([...dec2, ...dec3]);
  expect(body.read_full).toBe(true);
  expect(body.comparisons.map((c: { gym_day: string }) => c.gym_day)).toEqual(['2026-12-03']);
  expect(body.too_small_groups).toBe(0);
});

test('exactly the read limit in rows is a complete read: nothing is left out', async () => {
  const at = (day: number, second: number) => new Date(Date.UTC(2026, 11, day, 15, 0, second)).toISOString();
  const dec3 = Array.from({ length: 1990 }, (_, i) => row(0, 12, { attempted_at: at(3, i) }));
  const dec2 = Array.from({ length: 10 }, (_, i) => row(0, 12, { attempted_at: at(2, i) }));
  const body = await readout([...dec2, ...dec3]);
  expect(body.read_full).toBe(false);
  expect(body.comparisons.map((c: { gym_day: string }) => c.gym_day).sort()).toEqual(['2026-12-02', '2026-12-03']);
});
