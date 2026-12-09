// The Regression Library read (CAP-D-011, lane REGLAD-1). The named pass/fail
// test of the lane: who may read, which organization is read, a missing drill,
// and the earlier-band rule the route hands back.
//
// The route's own composer (regressionLibrary.ts) runs for real; the drill
// page's readers it composes are replaced at their module boundary, and the
// label read's database call is replaced, so what is asserted is what the
// route returns.

import { NextRequest } from 'next/server';

import { GET } from './route';
import { requirePrincipal } from '@/src/server/pilot/http';
import { query, queryOne } from '@/src/server/pilot/db';
import { getDrillWithDetail, listDrillLibrary, listReferenceLifecycles } from '@/src/server/pilot/drillLibraryV3';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import type { PilotRole } from '@/src/server/pilot/contracts';
import type { EasierOptions } from '@/src/server/pilot/regressionLibrary';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn(), queryOne: jest.fn() }));

jest.mock('@/src/server/pilot/drillLibraryV3', () => {
  const actual = jest.requireActual('@/src/server/pilot/drillLibraryV3');
  return { ...actual, getDrillWithDetail: jest.fn(), listDrillLibrary: jest.fn(), listReferenceLifecycles: jest.fn() };
});

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;
const mockDetail = getDrillWithDetail as jest.Mock;
const mockList = listDrillLibrary as jest.Mock;
const mockLifecycles = listReferenceLifecycles as jest.Mock;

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

const request = (query = 'drill_id=hook-1') => new NextRequest(`http://localhost/api/pilot/coach/regression-library?${query}`);

function row(drillId: string, name: string, difficulty: string, extra: Record<string, unknown> = {}) {
  return {
    organization_id: 'org-1', drill_id: drillId, lineage_id: drillId, version: 1, supersedes_drill_id: null,
    superseded_at: null, name, discipline: 'boxing', category: 'offense', difficulty, skill_id: 'SK-HOOK-01',
    active: true, ...extra,
  };
}

function level(scaleLevel: 'A' | 'B' | 'C', demand: string) {
  return {
    organization_id: 'org-1', scale_id: `s-${scaleLevel}`, drill_id: 'hook-1', scale_level: scaleLevel,
    is_starting_point: scaleLevel === 'B', demand_description: demand, constraint_applied: '', contact_level: 'none',
    coach_watch_point: '', authoring_state: 'authored',
  };
}

const theDrill = {
  ...row('hook-1', 'Lead hook on pads', 'intermediate'),
  scale_levels: [level('A', 'Slow hook, hold the finish'), level('B', 'Hook at pace'), level('C', 'Hook under pressure')],
  stop_rules: [], universal_stop_rules: [], cues: [], secondary_skills: [],
  field_drafts: { difficulty: true, labelled: true, scale_levels: { A: false, B: false, C: false } },
};

function library() {
  mockDetail.mockResolvedValue(theDrill);
  mockList.mockResolvedValue([
    row('hook-1', 'Lead hook on pads', 'intermediate'),
    row('hook-v1', 'Lead hook, old wording', 'beginner', { lineage_id: 'hook-1' }),
    row('hook-wall', 'Hook against the wall', 'beginner'),
    row('hook-advanced', 'Hook off the slip', 'advanced'),
    row('hook-same', 'Hook from the guard', 'intermediate'),
  ]);
  mockLifecycles.mockResolvedValue({ 'hook-1': { state: 'operational', operational_drill_id: 'op-1' } });
  mockQuery.mockResolvedValue([]);
}

afterEach(() => {
  jest.clearAllMocks();
});

describe('who may read', () => {
  test.each(['coach', 'organization_admin', 'admin'] as PilotRole[])('%s reads it', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal(role));
    library();

    expect((await GET(request())).status).toBe(200);
  });

  // Athletes and families see nothing new; the board is not a coaching-content
  // reader; staff, volunteer and the platform owner read only adopted drills on
  // the drill-library route, and the same-skill list is every current drill.
  test.each(['board', 'athlete', 'parent', 'volunteer', 'staff', 'platform_owner'] as PilotRole[])(
    '%s is refused before anything is read',
    async (role) => {
      mockRequirePrincipal.mockResolvedValue(principal(role));
      library();

      expect((await GET(request())).status).toBe(403);
      for (const reader of [mockDetail, mockList, mockLifecycles, mockQuery, mockQueryOne]) {
        expect(reader).not.toHaveBeenCalled();
      }
    },
  );

  test('an unauthenticated caller is refused before anything is read', async () => {
    mockRequirePrincipal.mockRejectedValue(Object.assign(new Error('Unauthorized'), { status: 401 }));

    expect((await GET(request())).status).toBeGreaterThanOrEqual(400);
    expect(mockDetail).not.toHaveBeenCalled();
  });
});

test('every read takes the caller organization, never one from the request', async () => {
  mockRequirePrincipal.mockResolvedValue(principal('coach', 'org-own'));
  library();
  mockQuery.mockResolvedValue([{ target_lineage_id: 'hook-wall', target_version: 1, field_labels: { difficulty: { draft: {} } } }]);

  const response = await GET(request('drill_id=hook-1&org=org-victim&organization_id=org-victim'));

  expect(response.status).toBe(200);
  expect(mockDetail).toHaveBeenCalledWith('org-own', 'hook-1');
  expect(mockList).toHaveBeenCalledWith('org-own', { skillId: 'SK-HOOK-01' });
  expect(mockLifecycles.mock.calls.every(([org]) => org === 'org-own')).toBe(true);
  expect(mockQuery).toHaveBeenCalledTimes(1);
  const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
  expect(params[0]).toBe('org-own');
  expect(sql).toMatch(/l\.organization_id = \$1/);
});

test('no drill id is a 400 and a drill the gym cannot open is a 404, after the gate', async () => {
  mockRequirePrincipal.mockResolvedValue(principal('coach'));
  mockDetail.mockResolvedValue(null);

  expect((await GET(request('drill_id=%20'))).status).toBe(400);
  expect(mockDetail).not.toHaveBeenCalled();

  const missing = await GET(request('drill_id=other-gym-drill'));
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual({ error: 'DRILL_NOT_FOUND' });
  expect(mockList).not.toHaveBeenCalled();
});

test('the drill keeps its own levels; the same-skill list keeps only earlier bands and never the drill itself', async () => {
  mockRequirePrincipal.mockResolvedValue(principal('coach'));
  library();
  mockQuery.mockResolvedValue([{ target_lineage_id: 'hook-wall', target_version: 1, field_labels: { difficulty: { draft: {} } } }]);

  const body = (await (await GET(request())).json()) as EasierOptions;

  expect(body.as_designed?.demand_description).toBe('Hook at pace');
  expect(body.easier?.demand_description).toBe('Slow hook, hold the finish');
  expect(body.drill).toMatchObject({ difficulty: 'intermediate', difficulty_draft: true, lifecycle: 'operational', current_version: true });
  // A same-skill beginner drill is kept; the advanced and same-band drills are not;
  // the drill's own other version (same lineage) is the same drill and is left out.
  expect(body.earlier_bands).toEqual({
    status: 'listed',
    bands: [{
      band: 'beginner',
      drills: [expect.objectContaining({ drill_id: 'hook-wall', difficulty_draft: true, labelled: true })],
    }],
  });
  expect(JSON.stringify(body)).not.toContain('hook-advanced');
  expect(JSON.stringify(body)).not.toContain('hook-v1');
});
