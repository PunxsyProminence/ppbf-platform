import { NextRequest } from 'next/server';

import { GET } from './route';
import { requirePrincipal } from '@/src/server/pilot/http';
import { listAthletesOnPlan } from '@/src/server/pilot/athletesOnPlan';
import { ForbiddenError } from '@/src/server/pilot/errors';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import type { PilotRole } from '@/src/server/pilot/contracts';

// "Athletes on this plan" (lane W6-TRK, TRK-7b): the same author roles as the
// development-blocks route, the organization of the principal only, and the
// module's own refusals shown as written. The real jsonError stays in play so the
// status mapping is exercised; the read itself is covered against a real database
// in athletesOnPlan.pg.test.ts.
jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});
jest.mock('@/src/server/pilot/athletesOnPlan', () => ({ listAthletesOnPlan: jest.fn() }));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockList = listAthletesOnPlan as jest.Mock;

afterEach(() => jest.clearAllMocks());

function principal(role: PilotRole, organizationId = 'org-1'): PilotPrincipal {
  return { accountId: 'acct-1', role, organizationId, athleteId: null, sessionToken: 't', authProvider: 'microsoft' } as PilotPrincipal;
}

const get = (query: string) => GET(new NextRequest(`http://localhost/api/pilot/coach/class-plans/athletes${query}`));
const LIST = [{ athlete_id: 'ath-1', full_name: 'Test Athlete One', last_marked_on: '2026-12-02' }];

describe('GET /api/pilot/coach/class-plans/athletes', () => {
  it.each(['coach', 'organization_admin', 'admin'] as PilotRole[])('admits %s and uses the principal\'s organization', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal(role, 'org-9'));
    mockList.mockResolvedValue(LIST);
    const response = await get('?track_id=%20trk_1%20&organization_id=org-elsewhere');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, track_id: 'trk_1', athletes: LIST });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(mockList).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-9' }), 'trk_1');
  });

  it.each(['athlete', 'parent', 'volunteer', 'staff', 'platform_owner', 'board'] as PilotRole[])(
    'refuses %s before reading anything',
    async (role) => {
      mockRequirePrincipal.mockResolvedValue(principal(role));
      expect((await get('?track_id=trk_1')).status).toBe(403);
      expect(mockList).not.toHaveBeenCalled();
    },
  );

  it('asks for a plan when none is named', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    expect((await get('')).status).toBe(400);
    expect((await get('?track_id=%20')).status).toBe(400);
    expect(mockList).not.toHaveBeenCalled();
  });

  it('answers an empty list for a plan nobody was started on, and shows the module\'s refusal as written', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    mockList.mockResolvedValue([]);
    expect(await (await get('?track_id=trk_1')).json()).toMatchObject({ ok: true, athletes: [] });
    mockList.mockRejectedValue(new ForbiddenError('This account may not author development blocks in this organization.', 'DEVELOPMENT_BLOCK_CREATOR_NOT_PERMITTED'));
    const response = await get('?track_id=trk_1');
    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).toContain('may not author development blocks');
  });
});
