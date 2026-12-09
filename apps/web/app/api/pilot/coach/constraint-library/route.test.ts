// The Constraint Library read (CAP-F-007, lane CONSTR-1). The named pass/fail
// test of the lane: who may read, which organization is read, and the grouping
// the route hands back.
//
// The route's own reader runs for real here; only the database is replaced, so
// the grouping asserted below is the one the route returns, not a mock's.

import { NextRequest } from 'next/server';

import { GET } from './route';
import { requirePrincipal } from '@/src/server/pilot/http';
import { query, queryOne } from '@/src/server/pilot/db';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import type { PilotRole } from '@/src/server/pilot/contracts';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;

function principal(role: PilotRole, organizationId = 'org-1'): PilotPrincipal {
  return {
    accountId: 'acct-1',
    role,
    organizationId,
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
  } as unknown as PilotPrincipal;
}

const request = (query = '') =>
  new NextRequest(`http://localhost/api/pilot/coach/constraint-library${query ? `?${query}` : ''}`);

function level(drillId: string, drillName: string, scaleLevel: 'A' | 'B' | 'C', constraint: string, extra: Record<string, unknown> = {}) {
  return {
    drill_id: drillId,
    drill_name: drillName,
    discipline: 'boxing',
    category: 'defense',
    lineage_id: `lin-${drillId}`,
    version: 1,
    scale_level: scaleLevel,
    constraint_applied: constraint,
    authoring_state: 'authored',
    ...extra,
  };
}

/** Answers each of the reader's three reads by what it selects from. */
function database(levels: unknown[], labels: unknown[] = [], lifecycles: unknown[] = []) {
  mockQuery.mockImplementation(async (sql: string) => {
    if (sql.includes('pilot.content_record_labels')) return labels;
    if (sql.includes('pilot.drill_scale_levels')) return levels;
    if (sql.includes('as operational_drill_id')) return lifecycles;
    throw new Error(`unexpected read: ${sql.slice(0, 60)}`);
  });
}

afterEach(() => {
  jest.clearAllMocks();
});

describe('who may read', () => {
  test.each(['coach', 'organization_admin', 'admin'] as PilotRole[])('%s reads it', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal(role));
    database([]);

    expect((await GET(request())).status).toBe(200);
  });

  // Athletes and families see nothing new; the board is not a coaching-content
  // reader at all; staff, volunteer and the platform owner read only adopted
  // drills on the drill-library route, and this view lists every current drill
  // (Overwatch GO at option A, 2026-12-09). Refused before any read.
  test.each(['board', 'athlete', 'parent', 'volunteer', 'staff', 'platform_owner'] as PilotRole[])(
    '%s is refused before anything is read',
    async (role) => {
      mockRequirePrincipal.mockResolvedValue(principal(role));
      database([level('d1', 'Slip line', 'A', 'Hands up')]);

      expect((await GET(request())).status).toBe(403);
      expect(mockQuery).not.toHaveBeenCalled();
      expect(mockQueryOne).not.toHaveBeenCalled();
    },
  );

  test('an unauthenticated caller is refused before anything is read', async () => {
    mockRequirePrincipal.mockRejectedValue(Object.assign(new Error('Unauthorized'), { status: 401 }));

    expect((await GET(request())).status).toBeGreaterThanOrEqual(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });
});

test('every read takes the caller organization, never one from the request', async () => {
  mockRequirePrincipal.mockResolvedValue(principal('coach', 'org-own'));
  database([level('d1', 'Slip line', 'A', 'Hands up')], [], [{ drill_id: 'd1', state: 'operational', operational_drill_id: 'op-1' }]);

  const response = await GET(request('org=org-victim&organization_id=org-victim&organizationId=org-victim'));

  expect(response.status).toBe(200);
  expect(mockQuery).toHaveBeenCalledTimes(3);
  for (const [sql, params] of mockQuery.mock.calls as [string, unknown[]][]) {
    expect(params[0]).toBe('org-own');
    expect(sql).toMatch(/organization_id = \$1/);
  }
  // The scale-level read is current versions only, the set the drill pages show a coach.
  const levelsSql = (mockQuery.mock.calls as [string][]).map(([sql]) => sql).find((sql) => sql.includes('drill_scale_levels'));
  // Drill ids are per-organization keys: the join matches the drill in the SAME gym, not any gym's drill of that id.
  expect(levelsSql).toMatch(/on d\.organization_id = s\.organization_id and d\.drill_id = s\.drill_id/);
  // The label read is filtered by the caller's organization itself, not only through its lineage ids.
  const labelsSql = (mockQuery.mock.calls as [string][]).map(([sql]) => sql).find((sql) => sql.includes('content_record_labels'));
  expect(labelsSql).toMatch(/l\.organization_id = \$1/);
  expect(levelsSql).toMatch(/d\.active = true/);
  expect(levelsSql).toMatch(/d\.superseded_at is null/);
});

test('identical text after trimming and letter case is one entry; other wording never merges', async () => {
  mockRequirePrincipal.mockResolvedValue(principal('coach'));
  database(
    [
      level('d1', 'Slip line', 'A', 'Hands up '),
      level('d2', 'Catch and pass', 'C', 'hands up'),
      level('d3', 'Parry ladder', 'B', 'Hands high'),
      level('d3', 'Parry ladder', 'A', '   '),
      level('d4', 'Wall work', 'B', ''),
    ],
    [],
    [
      { drill_id: 'd1', state: 'operational', operational_drill_id: 'op-1' },
      { drill_id: 'd2', state: 'available', operational_drill_id: null },
    ],
  );

  const body = await (await GET(request())).json();

  expect(body.levels_without_constraint).toBe(2);
  expect(body.entries.map((entry: { text: string }) => entry.text)).toEqual(['Hands high', 'Hands up']);
  const handsUp = body.entries[1];
  expect(handsUp.also_written).toEqual(['hands up']);
  expect(handsUp.uses.map((use: { drill_id: string; scale_level: string; lifecycle: string | null }) =>
    [use.drill_id, use.scale_level, use.lifecycle])).toEqual([
    ['d2', 'C', 'available'],
    ['d1', 'A', 'operational'],
  ]);
});

test("a level's draft state follows the drill page's rule, and an unknown never reads as not a draft", async () => {
  mockRequirePrincipal.mockResolvedValue(principal('coach'));
  database(
    [
      level('d1', 'Slip line', 'A', 'Hands up', { lineage_id: 'lin-1', version: 2 }),
      level('d1', 'Slip line', 'B', 'Chin down', { lineage_id: 'lin-1', version: 2 }),
      level('d2', 'Parry ladder', 'A', 'Elbows in', { authoring_state: 'scaffold_needs_coach_review' }),
    ],
    [{ target_lineage_id: 'lin-1', target_version: 2, field_labels: { scale_levels: { draft: {}, B: { edited: {} } } } }],
  );

  const body = await (await GET(request())).json();
  const uses = Object.fromEntries(body.entries.flatMap((entry: { uses: Record<string, unknown>[] }) =>
    entry.uses.map((use) => [`${use.drill_id}${use.scale_level}`, use])));

  expect(uses.d1A).toMatchObject({ labelled: true, draft: true });
  expect(uses.d1B).toMatchObject({ labelled: true, draft: false });
  // No label row for d2's version: nothing records it.
  expect(uses.d2A).toMatchObject({ labelled: false, draft: null, authoring_state: 'scaffold_needs_coach_review' });
});

test('a failed label read answers not checked for every level, and the constraints still show', async () => {
  mockRequirePrincipal.mockResolvedValue(principal('coach'));
  const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  mockQuery.mockImplementation(async (sql: string) => {
    if (sql.includes('pilot.content_record_labels')) throw Object.assign(new Error('boom'), { code: '57014' });
    if (sql.includes('pilot.drill_scale_levels')) return [level('d1', 'Slip line', 'A', 'Hands up')];
    return [];
  });

  const response = await GET(request());
  const body = await response.json();

  expect(response.status).toBe(200);
  expect(body.entries[0].uses[0]).toMatchObject({ labelled: null, draft: null });
  spy.mockRestore();
});
