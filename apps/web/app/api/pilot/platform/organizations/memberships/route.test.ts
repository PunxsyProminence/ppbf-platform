import { NextRequest } from 'next/server';

import { POST } from './route';
import { upsertOrganizationMembership } from '@/src/server/pilot/auth';
import { requireMicrosoftAuthenticatedPrincipal, requirePrincipal } from '@/src/server/pilot/http';

// Platform work signs in with Microsoft, as transfer-admin does (lane L31).
// The plain session read refuses here, so a route that reached for it instead
// of the Microsoft gate fails every case (lane L44).
jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return {
    ...actual,
    requireMicrosoftAuthenticatedPrincipal: jest.fn(),
    requirePrincipal: jest.fn(),
  };
});

jest.mock('@/src/server/pilot/auth', () => ({
  upsertOrganizationMembership: jest.fn(),
}));
// Nobody has been asked. The questions themselves: gymInvitations.pg.test.ts.
jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(async () => []),
  withTransaction: (run: (client: unknown) => unknown) => run({ query: async () => ({ rows: [], rowCount: 0 }) }),
}));

jest.mock('@/src/server/pilot/audit', () => ({
  writePilotAuditEvent: jest.fn(),
}));

const mockRequirePrincipal = jest.mocked(requireMicrosoftAuthenticatedPrincipal);
const mockPlainSession = jest.mocked(requirePrincipal);
const mockUpsertMembership = jest.mocked(upsertOrganizationMembership);

beforeEach(() => {
  jest.resetAllMocks();
  mockRequirePrincipal.mockResolvedValue({
    accountId: 'platform-owner',
    role: 'platform_owner',
    organizationId: 'platform',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
    signInMethod: 'microsoft',
  });
  mockPlainSession.mockRejectedValue(new Error('Forbidden: the plain session read is not the gate of this route'));
  mockUpsertMembership.mockResolvedValue({ thisGymOnly: false, loginOff: false });
});

test('allows the platform-authorized membership path to assign Board', async () => {
  const response = await POST(new NextRequest(
    'http://localhost/api/pilot/platform/organizations/memberships',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        organization_id: 'org-1',
        account_id: 'board-account',
        role: 'board',
        active_flag: true,
      }),
    },
  ));

  expect(response.status).toBe(200);
  expect(mockUpsertMembership).toHaveBeenCalledWith(
    'board-account',
    'org-1',
    'board',
    true,
    // Its record goes with it, in the same transaction.
    expect.objectContaining({ organization_id: 'org-1', entity_id: 'org-1:board-account', details: { action: 'manage_organization_membership', role: 'board', active_flag: true } }),
  );
  await expect(response.json()).resolves.toMatchObject({
    ok: true,
    role: 'board',
    active_flag: true,
  });
});

test('refuses to assign the athlete role (audit CL-A5)', async () => {
  const response = await POST(new NextRequest(
    'http://localhost/api/pilot/platform/organizations/memberships',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        organization_id: 'org-1',
        account_id: 'coach-account',
        role: 'athlete',
        active_flag: true,
      }),
    },
  ));

  expect(response.status).toBe(400);
  expect(mockUpsertMembership).not.toHaveBeenCalled();
});

// Audit F-04, App Overwatch on #3012.
test.each([
  ['switched on', 'parent', true],
  ['switched off', 'parent', false],
  ['with spaces around the role', ' parent ', true],
])('refuses to assign the parent role, %s', async (_label, role, activeFlag) => {
  const response = await POST(new NextRequest(
    'http://localhost/api/pilot/platform/organizations/memberships',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        organization_id: 'org-1',
        account_id: 'coach-account',
        role,
        active_flag: activeFlag,
      }),
    },
  ));

  expect(response.status).toBe(403);
  await expect(response.json()).resolves.toEqual({
    error: "Forbidden: the platform account does not set the parent role. Guardian invites are made by the gym's organization admin.",
  });
  expect(mockUpsertMembership).not.toHaveBeenCalled();
});

test.each(['organization_admin', 'admin', 'coach', 'volunteer', 'staff'])('still assigns %s', async (role) => {
  const response = await POST(new NextRequest(
    'http://localhost/api/pilot/platform/organizations/memberships',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        organization_id: 'org-1',
        account_id: 'coach-account',
        role,
        active_flag: true,
      }),
    },
  ));

  expect(response.status).toBe(200);
  expect(mockUpsertMembership).toHaveBeenCalledWith('coach-account', 'org-1', role, true, expect.objectContaining({ entity_id: 'org-1:coach-account' }));
});

test('a session that did not sign in with Microsoft is refused, and no membership is written', async () => {
  mockRequirePrincipal.mockRejectedValue(new Error('Forbidden: Microsoft-authenticated session required'));

  const response = await POST(new NextRequest(
    'http://localhost/api/pilot/platform/organizations/memberships',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        organization_id: 'org-1',
        account_id: 'coach-account',
        role: 'coach',
        active_flag: true,
      }),
    },
  ));

  expect(response.status).toBe(403);
  expect(mockPlainSession).not.toHaveBeenCalled();
  expect(mockUpsertMembership).not.toHaveBeenCalled();
});
