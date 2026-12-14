import { NextRequest } from 'next/server';

import { POST } from './route';
import { requirePrincipal } from '@/src/server/pilot/http';
import { completeBlockAndOpenNext } from '@/src/server/pilot/athletePlanAdvance';
import { ValidationError } from '@/src/server/pilot/errors';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import type { PilotRole } from '@/src/server/pilot/contracts';

// "Complete this block and open the next" (lane W6-TRK, TRK-6b): the same author roles as the
// development-blocks route, the organization of the principal only, a hidden 404
// for a block the module will not reach, and the module's own refusals shown as
// written. The real jsonError stays in play so the status mapping is exercised;
// the writes themselves are covered against a real database in
// athletePlanAdvance.pg.test.ts.
jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});
jest.mock('@/src/server/pilot/athletePlanAdvance', () => ({ completeBlockAndOpenNext: jest.fn() }));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockAction = completeBlockAndOpenNext as jest.Mock;

afterEach(() => jest.clearAllMocks());

function principal(role: PilotRole, organizationId = 'org-1'): PilotPrincipal {
  return { accountId: 'acct-1', role, organizationId, athleteId: null, sessionToken: 't', authProvider: 'microsoft' } as PilotPrincipal;
}

function request(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/pilot/coach/class-plans/advance', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const RESULT = { completed: { block_id: 'b1', status: 'completed' }, opened: { block_id: 'b2', status: 'active' } };

describe('POST /api/pilot/coach/class-plans/advance', () => {
  it.each(['coach', 'organization_admin', 'admin'] as PilotRole[])('admits %s and uses the principal\'s organization', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal(role, 'org-9'));
    mockAction.mockResolvedValue(RESULT);
    const response = await POST(request({ block_id: ' b1 ', organization_id: 'org-elsewhere' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, ...RESULT });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(mockAction).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-9' }), 'b1');
  });

  it.each(['athlete', 'parent', 'volunteer', 'staff', 'platform_owner', 'board'] as PilotRole[])(
    'refuses %s before reading the body or writing anything',
    async (role) => {
      mockRequirePrincipal.mockResolvedValue(principal(role));
      expect((await POST(request({ block_id: 'b1' }))).status).toBe(403);
      expect(mockAction).not.toHaveBeenCalled();
    },
  );

  it('answers a hidden 404 when the module will not reach the block', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    mockAction.mockResolvedValue(null);
    expect((await POST(request({ block_id: 'b1' }))).status).toBe(404);
  });

  it('passes an empty block id on so the module names the refusal, and refuses a body that is not JSON', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    mockAction.mockRejectedValue(new ValidationError('Name the block.', 'PLAN_ADVANCE_INVALID'));
    expect((await POST(request({ block_id: 7 }))).status).toBe(400);
    expect(mockAction).toHaveBeenCalledWith(expect.anything(), '');
    mockAction.mockClear();
    expect((await POST(request('not json'))).status).toBe(400);
    expect((await POST(request('[1]'))).status).toBe(400);
    expect(mockAction).toHaveBeenCalledTimes(1);
  });

  it('shows the module\'s own refusal as written', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('admin'));
    mockAction.mockRejectedValue(new ValidationError('A cancelled block cannot be completed.', 'BLOCK_CANCELLED'));
    const response = await POST(request({ block_id: 'b1' }));
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain('A cancelled block cannot be completed.');
  });
});
