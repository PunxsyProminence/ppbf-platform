import { NextRequest } from 'next/server';

import { POST } from './route';
import { getAccountRoleInOrganization, setAccountActiveStatus } from '@/src/server/pilot/auth';
import { requirePrincipal } from '@/src/server/pilot/http';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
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

function owner(): PilotPrincipal {
  return {
    accountId: 'platform-owner',
    role: 'platform_owner',
    organizationId: 'platform',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
  } as PilotPrincipal;
}

function post(body: Record<string, unknown>) {
  return POST(new NextRequest('http://localhost/api/pilot/platform/users/status', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
}

beforeEach(() => {
  jest.resetAllMocks();
  mockRequirePrincipal.mockResolvedValue(owner());
  mockGetRole.mockResolvedValue('coach');
  mockSetStatus.mockResolvedValue(undefined);
});

// setAccountActiveStatus revokes every session for the account it touches.
// Session revocation for a child belongs to that child's own gym -- the same
// boundary the PIN directory, PIN reset and revoke routes hold. This route
// reached any account in any gym, athletes included.
test('refuses to deactivate an athlete account', async () => {
  mockGetRole.mockResolvedValue('athlete');

  const response = await post({
    organization_id: 'org-1',
    account_id: 'ath-001',
    active_flag: false,
  });

  expect(response.status).toBe(403);
  expect(mockSetStatus).not.toHaveBeenCalled();
});

// Reactivation is refused for the same reason: it is the gym's decision either
// way, and allowing only one direction would let the platform tier park a
// child's account in a state their own admin did not choose.
test('refuses to reactivate an athlete account', async () => {
  mockGetRole.mockResolvedValue('athlete');

  const response = await post({
    organization_id: 'org-1',
    account_id: 'ath-001',
    active_flag: true,
  });

  expect(response.status).toBe(403);
  expect(mockSetStatus).not.toHaveBeenCalled();
});

// Audit F-04, App Overwatch on #3012: a parent login's guardian links outlive a
// switch-off, so switching it back on returns its children. That is refused in
// the words an athlete target gets; switching off is the quick cut-off and stays.
test.each([
  ['parent', true],
  ['athlete', true],
  ['athlete', false],
] as const)('refuses a %s target (active_flag %s) with the one shared answer', async (role, activeFlag) => {
  mockGetRole.mockResolvedValue(role);

  const response = await post({ organization_id: 'org-1', account_id: 'acct-1', active_flag: activeFlag });

  expect(response.status).toBe(403);
  await expect(response.json()).resolves.toEqual({
    error: 'Forbidden: athlete and parent accounts are administered by their own gym',
  });
  expect(mockGetRole).toHaveBeenCalledWith('acct-1', 'org-1');
  expect(mockSetStatus).not.toHaveBeenCalled();
  expect(jest.mocked(writePilotAuditEvent)).not.toHaveBeenCalled();
});

test('switches a parent account off, and audits it in the gym', async () => {
  mockGetRole.mockResolvedValue('parent');

  const response = await post({ organization_id: 'org-1', account_id: 'parent-1', active_flag: false });

  expect(response.status).toBe(200);
  expect(mockSetStatus).toHaveBeenCalledTimes(1);
  // Its record goes with it, in the same transaction, and not on its own after.
  expect(mockSetStatus).toHaveBeenCalledWith('parent-1', 'org-1', false, 'platform', expect.objectContaining({
    actor_role: 'platform_owner', organization_id: 'org-1', entity_id: 'parent-1',
    details: { action: 'disable_user', active_flag: false },
  }));
  expect(jest.mocked(writePilotAuditEvent)).not.toHaveBeenCalled();
});

test.each(['organization_admin', 'admin', 'coach', 'board', 'staff', 'volunteer'] as const)(
  'still switches a %s account off and on',
  async (role) => {
    mockGetRole.mockResolvedValue(role);

    for (const activeFlag of [false, true]) {
      const response = await post({ organization_id: 'org-1', account_id: 'acct-1', active_flag: activeFlag });
      expect(response.status).toBe(200);
      expect(mockSetStatus).toHaveBeenLastCalledWith('acct-1', 'org-1', activeFlag, 'platform', expect.objectContaining({ details: { action: activeFlag ? 'reactivate_user' : 'disable_user', active_flag: activeFlag } }));
    }
  },
);

// The capability itself is legitimate and stays: a compromised staff account
// has to be stoppable from outside the gym that holds it.
test('still suspends a staff account in any gym', async () => {
  mockGetRole.mockResolvedValue('coach');

  const response = await post({
    organization_id: 'org-1',
    account_id: 'coach-1',
    active_flag: false,
  });

  expect(response.status).toBe(200);
  expect(mockSetStatus).toHaveBeenCalledWith('coach-1', 'org-1', false, 'platform', expect.objectContaining({ entity_id: 'coach-1' }));
});

test('refuses a caller who is not the platform owner', async () => {
  mockRequirePrincipal.mockResolvedValue({
    ...owner(),
    accountId: 'admin-1',
    role: 'organization_admin',
    organizationId: 'org-1',
  } as PilotPrincipal);

  const response = await post({
    organization_id: 'org-1',
    account_id: 'coach-1',
    active_flag: false,
  });

  expect(response.status).toBe(403);
  expect(mockSetStatus).not.toHaveBeenCalled();
});

test('requires account_id, organization_id and an explicit active_flag', async () => {
  const response = await post({ organization_id: 'org-1', account_id: 'coach-1' });

  expect(response.status).toBe(400);
  expect(mockSetStatus).not.toHaveBeenCalled();
});
