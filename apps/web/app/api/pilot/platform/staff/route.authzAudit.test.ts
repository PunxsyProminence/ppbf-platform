// API authorization audit, 2026-12-24 (docs/current/API_AUTHZ_AUDIT_2026-12-24.md).
//
// F-04 (HIGH). POST /api/pilot/platform/staff lets the platform owner create
// a parent login with a guardian link to a named athlete in any gym: the gym
// and the athlete id both come from the request body, and the athlete access
// check (assertActorCanAccessAthlete, which refuses platform_owner first) is
// never asked. The new parent login then reads that athlete's family pages.
// The role model gives the platform owner "assign organization admin", and
// OD-2026-09-28-005 says the platform account never opens an athlete's record.
// Lane GA built and tested this path on purpose (route.test.ts), so the audit
// also asks App Overwatch whether it is meant to stay; this case states the
// role model's answer.
//
// `test.failing` is jest's expected failure: the case asserts the fixed
// behaviour and fails today, so CI is green. If the path is closed jest
// reports "Failing test passed": delete `.failing` then, and delete the
// first control below, which pins the hole as it stands today. If the owner rules
// that the path stays, delete this file and record the ruling.

import { NextRequest } from 'next/server';

import { POST } from './route';
import { requireMicrosoftAuthenticatedPrincipal } from '@/src/server/pilot/http';
import { createOrUpdateMicrosoftStaffAccount } from '@/src/server/pilot/staffProvisioning';

// requireRole and jsonError stay real.
jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requireMicrosoftAuthenticatedPrincipal: jest.fn(),
}));
jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn() }));
jest.mock('@/src/server/pilot/staffProvisioning', () => ({
  ...jest.requireActual('@/src/server/pilot/staffProvisioning'),
  createOrUpdateMicrosoftStaffAccount: jest.fn(),
}));

const mockPrincipal = jest.mocked(requireMicrosoftAuthenticatedPrincipal);
const mockProvision = jest.mocked(createOrUpdateMicrosoftStaffAccount);

function post(body: Record<string, unknown>): Promise<Response> {
  return POST(new NextRequest('http://localhost/api/pilot/platform/staff', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
}

// Made-up values only.
const PARENT_INVITE_FOR_ANOTHER_GYM = {
  organization_id: 'org-b',
  login_email: 'new-parent@example.org',
  role: 'parent',
  guardian: { athlete_id: 'ath-1', full_name: 'New Parent', relationship_to_athlete: 'guardian' },
};

beforeEach(() => {
  jest.clearAllMocks();
  mockPrincipal.mockResolvedValue({
    accountId: 'acct-platform', organizationId: 'org-platform', role: 'platform_owner', authProvider: 'microsoft',
  } as never);
  mockProvision.mockResolvedValue({ accountId: 'acct-new-parent', created: true } as never);
});

// Control 1: the request the failing case sends is, today, accepted and
// reaches provisioning with the gym and the athlete taken from the body. So
// the failing case below fails because of that and nothing else.
test('control (the hole as it stands): the parent invite reaches provisioning for the gym and athlete named in the body', async () => {
  const response = await post(PARENT_INVITE_FOR_ANOTHER_GYM);
  expect(response.status).toBe(200);
  expect(mockProvision).toHaveBeenCalledWith(expect.objectContaining({
    organizationId: 'org-b', role: 'parent', guardian: expect.objectContaining({ athleteId: 'ath-1' }),
  }));
});

// Control 2: a role the platform owner does provision (the role model's
// "assign organization admin") goes through, so the fix is not "refuse
// everything".
test('control: the platform owner provisions an organization admin in the gym named', async () => {
  const response = await post({ organization_id: 'org-b', login_email: 'new-admin@example.org', role: 'organization_admin' });
  expect(response.status).toBe(200);
  expect(mockProvision).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-b', role: 'organization_admin' }));
});

test.failing('F-04: the platform owner cannot write a guardian link to a named athlete', async () => {
  const response = await post(PARENT_INVITE_FOR_ANOTHER_GYM);
  // Any refusal (400, 403 or 404) counts; a 500 does not.
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(response.status).toBeLessThan(500);
  expect(mockProvision).not.toHaveBeenCalled();
});
