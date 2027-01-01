// API authorization audit, 2026-12-24 (docs/current/API_AUTHZ_AUDIT_2026-12-24.md).
//
// F-04 (HIGH), third route. POST /api/pilot/platform/users/status lets the
// platform owner switch a parent (guardian) login off or on in any gym: the
// gym and the account id come from the request body, and only an athlete
// target is refused. setAccountActiveStatus sets active_flag on the account
// and its membership and leaves guardian links alone, so off ends that
// family's access to its linked children and on restores it.
//
// Raised by the independent review of this audit (RV-01) and ruled part of
// F-04 by App Overwatch, option B (PR #3012): the platform owner may switch a
// parent login OFF (the quick cut-off for a compromised login or a
// safeguarding concern; the gym's own admin route refuses parent targets)
// and never ON (that re-attaches a login to children, which is gym work).
//
// The ON case was a `test.failing` expected failure while the path was open.
// PR #3012 closed it on main (merged 2026-12-25), jest reported "Failing test
// passed", and `.failing` and the control that pinned the open path were
// removed. Both cases are now ordinary tests: OFF is the ruled behaviour, ON
// is refused.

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
  expect(mockSetStatus).toHaveBeenCalledWith('acct-coach-1', 'org-b', false, 'platform', expect.objectContaining({ organization_id: 'org-b', entity_id: 'acct-coach-1', details: { action: 'disable_user', active_flag: false } }));
});

// Ruled behaviour (option B): OFF is allowed.
test('ruled: the platform owner can switch a parent login off', async () => {
  mockGetRole.mockResolvedValue('parent');
  const response = await post('acct-parent-1', false);
  expect(response.status).toBe(200);
  expect(mockSetStatus).toHaveBeenCalledWith('acct-parent-1', 'org-b', false, 'platform', expect.objectContaining({ organization_id: 'org-b', entity_id: 'acct-parent-1', details: { action: 'disable_user', active_flag: false } }));
});

test('F-04: the platform owner cannot switch a parent login back on', async () => {
  mockGetRole.mockResolvedValue('parent');
  const response = await post('acct-parent-1', true);
  // Any refusal (400, 403 or 404) counts; a 500 does not.
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(response.status).toBeLessThan(500);
  expect(mockSetStatus).not.toHaveBeenCalled();
});
