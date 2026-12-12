import { NextRequest } from 'next/server';

import { POST } from './route';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { withdrawLibraryDrill } from '@/src/server/pilot/drillLibraryWithdraw';
import { requireMicrosoftAuthenticatedPrincipal } from '@/src/server/pilot/http';

// POST /api/pilot/drill-library/withdraw with the writer mocked: who may call
// it, and that the gym is the session's. The write itself, against a real
// database, is drillLibraryWithdraw.pg.test.ts.

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requireMicrosoftAuthenticatedPrincipal: jest.fn() };
});
jest.mock('@/src/server/pilot/drillLibraryWithdraw', () => {
  const actual = jest.requireActual('@/src/server/pilot/drillLibraryWithdraw');
  return { ...actual, withdrawLibraryDrill: jest.fn() };
});

const mockPrincipal = requireMicrosoftAuthenticatedPrincipal as jest.Mock;
const mockWithdraw = withdrawLibraryDrill as jest.Mock;

function principal(overrides: Partial<PilotPrincipal> = {}): PilotPrincipal {
  return {
    accountId: 'admin-1',
    role: 'organization_admin',
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
    ...overrides,
  };
}

function request(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/pilot/drill-library/withdraw', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockWithdraw.mockResolvedValue({ drill_id: 'drl_1', lineage_id: 'drl_1', name: 'Drill', withdrawn_drill_ids: ['drl_1'] });
});

describe('POST /api/pilot/drill-library/withdraw', () => {
  it.each(['organization_admin', 'admin'] as const)('lets %s withdraw, in the session gym only', async (role) => {
    mockPrincipal.mockResolvedValue(principal({ role }));
    const response = await POST(request({ drill_id: 'drl_1', organization_id: 'org-other' }));
    expect(response.status).toBe(200);
    expect(mockWithdraw).toHaveBeenCalledWith({ organizationId: 'org-1', actorAccountId: 'admin-1', actorRole: role, drillId: 'drl_1' });
  });

  it.each(['coach', 'athlete', 'parent', 'board', 'volunteer', 'staff', 'platform_owner'] as const)('refuses %s and writes nothing', async (role) => {
    mockPrincipal.mockResolvedValue(principal({ role }));
    const response = await POST(request({ drill_id: 'drl_1' }));
    expect(response.status).toBe(403);
    expect(mockWithdraw).not.toHaveBeenCalled();
  });

  it('refuses a session with no gym', async () => {
    mockPrincipal.mockResolvedValue(principal({ organizationId: null as unknown as string }));
    const response = await POST(request({ drill_id: 'drl_1' }));
    expect(response.status).toBe(403);
    expect(mockWithdraw).not.toHaveBeenCalled();
  });

  it('refuses a missing drill_id', async () => {
    mockPrincipal.mockResolvedValue(principal());
    const response = await POST(request({}));
    expect(response.status).toBe(400);
    expect(mockWithdraw).not.toHaveBeenCalled();
  });
});
