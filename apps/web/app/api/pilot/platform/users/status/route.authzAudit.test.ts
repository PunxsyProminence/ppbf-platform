// API authorization audit, 2026-12-24 (docs/current/API_AUTHZ_AUDIT_2026-12-24.md).
//
// F-04 (HIGH), third route. POST /api/pilot/platform/users/status lets the
// platform owner switch a parent (guardian) login off or on in any gym: the
// gym and the account id come from the request body, and only an athlete
// target is refused. setAccountActiveStatus sets active_flag on the account
// and its membership and leaves guardian links alone, so off ends that
// family's access to its linked children and on restores it. The gym's own
// admin cannot do either (admin/accounts/deactivate refuses a parent target).
// The route's own comment gives its purpose as stopping a compromised staff
// account from outside the gym; that stays.
//
// Raised by the independent review of this audit (RV-01) and ruled part of
// F-04 by App Overwatch; the audit's first version graded the row OK with a
// question.
//
// `test.failing` is jest's expected failure: each case asserts the fixed
// behaviour and fails today, so CI is green. When the path is closed jest
// reports "Failing test passed": delete `.failing` and the controls marked
// "the hole as it stands" then.

import { NextRequest } from 'next/server';

import { POST } from './route';
import { getAccountRoleInOrganization, setAccountActiveStatus } from '@/src/server/pilot/auth';
import { requirePrincipal } from '@/src/server/pilot/http';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/auth', () => ({
  getAccountRoleInOrganization: jest.fn(),
  setAccountActiveStatus: jest.fn(),
}));

jest.mock('@/src/server/pilot/audit', () => ({
  writePilotAuditEvent: jest.fn(),
}));

const mockRequirePrincipal = jest.mocked(requirePrincipal);
const mockGetRole = jest.mocked(getAccountRoleInOrganization);
const mockSetStatus = jest.mocked(setAccountActiveStatus);

// Made-up values only. The gym named is not the caller's session gym.
function post(accountId: string, activeFlag: boolean): Promise<Response> {
  return POST(new NextRequest('http://localhost/api/pilot/platform/users/status', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ organization_id: 'org-b', account_id: accountId, active_flag: activeFlag }),
  }));
}

beforeEach(() => {
  jest.resetAllMocks();
  mockRequirePrincipal.mockResolvedValue({
    accountId: 'acct-platform',
    role: 'platform_owner',
    organizationId: 'org-platform',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
  } as PilotPrincipal);
  mockSetStatus.mockResolvedValue(undefined);
});

// Control: the route's stated purpose is untouched by the case below.
test('control: the platform owner still suspends a staff account in any gym', async () => {
  mockGetRole.mockResolvedValue('coach');
  const response = await post('acct-coach-1', false);
  expect(response.status).toBe(200);
  expect(mockSetStatus).toHaveBeenCalledWith('acct-coach-1', 'org-b', false);
});

// Control: the same requests the failing cases send are, today, accepted.
test.each([false, true])(
  'control (the hole as it stands): a parent login in another gym is set active_flag %s',
  async (activeFlag) => {
    mockGetRole.mockResolvedValue('parent');
    const response = await post('acct-parent-1', activeFlag);
    expect(response.status).toBe(200);
    expect(mockSetStatus).toHaveBeenCalledWith('acct-parent-1', 'org-b', activeFlag);
  },
);

test.failing.each([false, true])(
  'F-04: the platform owner cannot set a parent login active_flag to %s',
  async (activeFlag) => {
    mockGetRole.mockResolvedValue('parent');
    const response = await post('acct-parent-1', activeFlag);
    // Any refusal (400, 403 or 404) counts; a 500 does not.
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect(mockSetStatus).not.toHaveBeenCalled();
  },
);
