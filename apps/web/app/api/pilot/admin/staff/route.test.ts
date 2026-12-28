import { NextRequest } from 'next/server';

import { DELETE, GET, PATCH, POST } from './route';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import {
  createOrUpdateMicrosoftStaffAccount,
  getOrganizationName,
  listOrganizationGuardianLinks,
  listOrganizationMembers,
  removeGuardianLink,
} from '@/src/server/pilot/staffProvisioning';
import {
  requireMicrosoftAuthenticatedPrincipal,
  requireMicrosoftOrAttestedLocalPinPrincipal,
} from '@/src/server/pilot/http';
import { setStaffDisplayName } from '@/src/server/pilot/profileDb';
import { GuardianLinkEndedError } from '@/src/server/pilot/guardianAccess';
import { listGuardianRecordedNames } from '@/src/server/pilot/guardianRecordedNames';

// requireGuardianLinkForParentInvite and the role vocabulary stay real: the
// refusal of an unlinked parent invite is the behaviour under test, and a
// stubbed guard would let the route pass this suite while shipping the silent
// failure it exists to stop.
jest.mock('@/src/server/pilot/staffProvisioning', () => ({
  ...jest.requireActual('@/src/server/pilot/staffProvisioning'),
  createOrUpdateMicrosoftStaffAccount: jest.fn(),
  getOrganizationName: jest.fn(),
  listOrganizationMembers: jest.fn(),
  listOrganizationGuardianLinks: jest.fn(),
  removeGuardianLink: jest.fn(),
}));

jest.mock('@/src/server/pilot/guardianRecordedNames', () => ({
  listGuardianRecordedNames: jest.fn(),
}));

jest.mock('@/src/server/pilot/profileDb', () => ({
  setStaffDisplayName: jest.fn(),
}));

jest.mock('@/src/server/pilot/http', () => ({
  requireMicrosoftAuthenticatedPrincipal: jest.fn(),
  requireMicrosoftOrAttestedLocalPinPrincipal: jest.fn(),
  jsonError: (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    // A PilotError carries its own status, as the real jsonError reads it.
    const carried = (error as { status?: unknown }).status;
    const status = typeof carried === 'number'
      ? carried
      : message.startsWith('Unauthorized')
      ? 401
      : message.startsWith('Forbidden')
        ? 403
        : message.startsWith('Missing') || message.startsWith('Unsupported')
          ? 400
          : message.startsWith('Not found')
            ? 404
            : 500;
    return new Response(JSON.stringify({ error: message }), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  },
}));

jest.mock('@/src/server/pilot/audit', () => ({
  writePilotAuditEvent: jest.fn().mockResolvedValue(undefined),
}));

const mockRequireMicrosoft = jest.mocked(requireMicrosoftAuthenticatedPrincipal);
const mockRequireAttested = jest.mocked(requireMicrosoftOrAttestedLocalPinPrincipal);
const mockProvision = jest.mocked(createOrUpdateMicrosoftStaffAccount);
const mockListMembers = jest.mocked(listOrganizationMembers);
const mockOrganizationName = jest.mocked(getOrganizationName);
const mockListGuardianLinks = jest.mocked(listOrganizationGuardianLinks);
const mockGuardianNames = jest.mocked(listGuardianRecordedNames);
const mockRemoveLink = jest.mocked(removeGuardianLink);
const mockAudit = jest.mocked(writePilotAuditEvent);
const mockSetName = jest.mocked(setStaffDisplayName);

function principal(role = 'organization_admin', overrides: Record<string, unknown> = {}) {
  return {
    accountId: 'admin-1',
    role,
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
    ...overrides,
  } as never;
}

// What resolvePrincipal emits for an offline organization admin the server
// admitted by PIN: the provider is local and the attestation is a real true.
function attestedLocal(role = 'organization_admin') {
  return principal(role, { authProvider: 'ppbf_local', pinAuthPermitted: true });
}

const MICROSOFT_ONLY = new Error('Forbidden: Microsoft-authenticated session required');

function jsonRequest(method: string, body: Record<string, unknown>): NextRequest {
  return new NextRequest('https://ppbf.example/api/pilot/admin/staff', {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  } as never);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRequireMicrosoft.mockResolvedValue(principal());
  mockRequireAttested.mockResolvedValue(principal());
  mockListMembers.mockResolvedValue([]);
  mockListGuardianLinks.mockResolvedValue([]);
  mockGuardianNames.mockResolvedValue(new Map());
  mockOrganizationName.mockResolvedValue('Punxsy Prominence Boxing & Fitness');
});

describe('GET', () => {
  // BASE04-D004. The read behind /admin/people admits a session the server
  // attested by PIN as well as a Microsoft one; the writes below do not.
  test('admits a server-attested local organization admin the Microsoft-only gate would refuse', async () => {
    mockRequireAttested.mockResolvedValue(attestedLocal());
    mockRequireMicrosoft.mockRejectedValue(MICROSOFT_ONLY);

    const response = await GET(new NextRequest('https://ppbf.example/api/pilot/admin/staff'));
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.organization_id).toBe('org-1');
    expect(mockListMembers).toHaveBeenCalledWith('org-1');
    expect(mockRequireAttested).toHaveBeenCalledTimes(1);
    expect(mockRequireMicrosoft).not.toHaveBeenCalled();
  });

  test("answers the gym's registered name for the header, read for the session's own organization (F-008)", async () => {
    const response = await GET(new NextRequest('https://ppbf.example/api/pilot/admin/staff'));
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.organization_name).toBe('Punxsy Prominence Boxing & Fitness');
    expect(mockOrganizationName).toHaveBeenCalledWith('org-1');
  });

  test('a gym with no registered name answers null, not the id', async () => {
    mockOrganizationName.mockResolvedValue(null);

    const response = await GET(new NextRequest('https://ppbf.example/api/pilot/admin/staff'));
    const payload = await response.json();

    expect(payload.organization_name).toBeNull();
  });

  test('an attested local coach passes the credential gate and is refused by the role gate', async () => {
    mockRequireAttested.mockResolvedValue(attestedLocal('coach'));

    const response = await GET(new NextRequest('https://ppbf.example/api/pilot/admin/staff'));
    const payload = await response.json();

    expect(response.status).toBe(403);
    expect(payload.error).toBe('Forbidden: role not allowed');
    expect(mockListMembers).not.toHaveBeenCalled();
    expect(mockListGuardianLinks).not.toHaveBeenCalled();
  });

  test('returns guardian links alongside the members', async () => {
    mockListGuardianLinks.mockResolvedValue([
      {
        account_id: 'dana@example.com',
        parent_id: 'par-dana@example.com',
        athlete_id: 'ath-1',
        athlete_full_name: 'Alex Johnson',
        relationship_to_athlete: 'mother',
        link_ended: false,
      },
    ]);

    const response = await GET(new NextRequest('https://ppbf.example/api/pilot/admin/staff'));
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.guardian_links).toHaveLength(1);
    // Both reads are scoped to the session's organization, never a parameter.
    expect(mockListGuardianLinks).toHaveBeenCalledWith('org-1');
    expect(mockListMembers).toHaveBeenCalledWith('org-1');
    // The Microsoft organization admin still arrives through the credential
    // gate; the Microsoft-only gate is no longer on this read at all.
    expect(mockRequireAttested).toHaveBeenCalledTimes(1);
    expect(mockRequireMicrosoft).not.toHaveBeenCalled();
  });

  test('refuses a caller who is not an organization admin', async () => {
    mockRequireAttested.mockResolvedValue(principal('coach'));

    const response = await GET(new NextRequest('https://ppbf.example/api/pilot/admin/staff'));

    expect(response.status).toBe(403);
    expect(mockListGuardianLinks).not.toHaveBeenCalled();
  });

  test.each(['organization_admin', 'admin'])("gives %s each guardian's recorded name, or null, and no other row the field", async (role) => {
    mockRequireAttested.mockResolvedValue(principal(role));
    mockListMembers.mockResolvedValue([
      { account_id: 'acct-g1', role: 'parent' },
      { account_id: 'acct-g2', role: 'parent' },
      { account_id: 'acct-c1', role: 'coach' },
    ] as never);
    // A coach's own guardian record is not put on the coach's row.
    mockGuardianNames.mockResolvedValue(new Map([['acct-g1', 'Test Guardian One'], ['acct-c1', 'Test Coach Record']]));

    const response = await GET(new NextRequest('https://ppbf.example/api/pilot/admin/staff?organization_id=org-2'));

    expect(response.status).toBe(200);
    expect((await response.json()).members).toEqual([
      { account_id: 'acct-g1', role: 'parent', guardian_recorded_name: 'Test Guardian One' },
      { account_id: 'acct-g2', role: 'parent', guardian_recorded_name: null },
      { account_id: 'acct-c1', role: 'coach' },
    ]);
    // The session's gym, never one the request names.
    expect(mockGuardianNames.mock.calls).toEqual([['org-1']]);
  });

  test.each(['coach', 'parent', 'athlete', 'staff', 'volunteer', 'board', 'platform_owner'])(
    'refuses %s, and reads no guardian name',
    async (role) => {
      mockRequireAttested.mockResolvedValue(principal(role));

      const response = await GET(new NextRequest('https://ppbf.example/api/pilot/admin/staff'));

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({ error: 'Forbidden: role not allowed' });
      expect(mockGuardianNames).not.toHaveBeenCalled();
      expect(mockListMembers).not.toHaveBeenCalled();
    },
  );
});

// Invariant, not a D004 feature: provisioning and link removal stay behind
// the Microsoft-only gate. An attested local admin who can read the roster
// still cannot write it, and the new credential gate is never consulted.
describe('writes stay Microsoft-only', () => {
  test.each([
    ['POST', () => POST(jsonRequest('POST', { login_email: 'coach@example.com', role: 'coach' }))],
    ['DELETE', () => DELETE(jsonRequest('DELETE', { account_id: 'dana@example.com', athlete_id: 'ath-2' }))],
    ['PATCH', () => PATCH(jsonRequest('PATCH', { account_id: 'coach-1', display_name: 'Mike Neale' }))],
  ])('%s refuses an attested local organization admin at the credential gate', async (_method, call) => {
    mockRequireAttested.mockResolvedValue(attestedLocal());
    mockRequireMicrosoft.mockRejectedValue(MICROSOFT_ONLY);

    const response = await call();
    const payload = await response.json();

    expect(response.status).toBe(403);
    expect(payload.error).toMatch(/Microsoft-authenticated session required/);
    expect(mockRequireMicrosoft).toHaveBeenCalledTimes(1);
    expect(mockRequireAttested).not.toHaveBeenCalled();
    expect(mockProvision).not.toHaveBeenCalled();
    expect(mockRemoveLink).not.toHaveBeenCalled();
    expect(mockSetName).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });
});

describe('POST', () => {
  /* Lane L31: a role change is made only when the page confirms the role it
     is changing from; the refusal names that role back. */
  test('an unconfirmed role change answers 409 with the current role, and no audit row', async () => {
    const { RoleChangeUnconfirmedError } = jest.requireActual('@/src/server/pilot/staffProvisioning');
    mockProvision.mockRejectedValue(new RoleChangeUnconfirmedError('coach@example.com', 'coach', 'volunteer'));

    const response = await POST(jsonRequest('POST', { login_email: 'coach@example.com', role: 'volunteer' }));
    const payload = await response.json();

    expect(response.status).toBe(409);
    expect(payload).toEqual({
      error: expect.stringContaining('coach@example.com is a coach in this organization'),
      code: 'ROLE_CHANGE_UNCONFIRMED',
      current_role: 'coach',
    });
    expect(mockProvision).toHaveBeenCalledWith(expect.objectContaining({ roleChangeConfirmedFrom: null }));
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('the confirmation the page sends reaches provisioning', async () => {
    mockProvision.mockResolvedValue({
      accountId: 'coach-1',
      organizationId: 'org-1',
      role: 'volunteer',
      loginEmail: 'coach@example.com',
      created: false,
    } as never);

    const response = await POST(
      jsonRequest('POST', { login_email: 'coach@example.com', role: 'volunteer', confirm_role_change_from: 'coach' }),
    );

    expect(response.status).toBe(200);
    expect(mockProvision).toHaveBeenCalledWith(expect.objectContaining({ role: 'volunteer', roleChangeConfirmedFrom: 'coach' }));
  });

  test('refuses a parent invite that names no athlete, and provisions nothing', async () => {
    const response = await POST(
      jsonRequest('POST', { login_email: 'dana@example.com', role: 'parent' }),
    );
    const payload = await response.json();

    expect(response.status).toBe(400);
    expect(payload.error).toMatch(/Missing guardian link/);
    expect(mockProvision).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('passes the chosen athlete through so the link is written with the account', async () => {
    mockProvision.mockResolvedValue({
      accountId: 'dana@example.com',
      organizationId: 'org-1',
      role: 'parent',
      loginEmail: 'dana@example.com',
      created: true,
      guardianLink: { parentId: 'par-dana@example.com', athleteId: 'ath-1' },
    });

    const response = await POST(
      jsonRequest('POST', {
        login_email: 'dana@example.com',
        role: 'parent',
        guardian: { athlete_id: 'ath-1', full_name: 'Dana Johnson', relationship_to_athlete: 'mother' },
      }),
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mockProvision).toHaveBeenCalledWith(
      expect.objectContaining({
        role: 'parent',
        organizationId: 'org-1',
        guardian: { athleteId: 'ath-1', fullName: 'Dana Johnson', relationshipToAthlete: 'mother' },
      }),
    );
    expect(payload.guardian_link).toEqual({ parent_id: 'par-dana@example.com', athlete_id: 'ath-1' });
    // Which adult was given access to which minor is the part of this write a
    // safeguarding review has to be able to reconstruct.
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ guardian_athlete_id: 'ath-1' }),
      }),
    );
  });

  // Lane GA: a parent invite naming an athlete who is 18 or over.
  // createOrUpdateMicrosoftStaffAccount refuses it on its transaction before
  // the guardian record and the link (staffProvisioning.test.ts and
  // guardianInviteLink.pg.test.ts prove that); this pins the route's answer.
  test('a parent invite for an athlete 18 or over answers 403 with the refusal, and audits nothing', async () => {
    mockProvision.mockRejectedValue(new GuardianLinkEndedError());

    const response = await POST(
      jsonRequest('POST', {
        login_email: 'dana@example.com',
        role: 'parent',
        guardian: { athlete_id: 'ath-adult', full_name: 'Dana Johnson', relationship_to_athlete: 'mother' },
      }),
    );
    const payload = await response.json();

    expect(response.status).toBe(403);
    expect(payload.error).toBe('Forbidden: this athlete is 18 or older; guardian access has ended');
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('refuses a guardian link attached to a non-parent role', async () => {
    const response = await POST(
      jsonRequest('POST', {
        login_email: 'coach@example.com',
        role: 'coach',
        guardian: { athlete_id: 'ath-1', full_name: 'Dana Johnson', relationship_to_athlete: 'mother' },
      }),
    );

    expect(response.status).toBe(403);
    expect(mockProvision).not.toHaveBeenCalled();
  });

  test('an organization admin still cannot invite another organization admin', async () => {
    const response = await POST(
      jsonRequest('POST', { login_email: 'peer@example.com', role: 'organization_admin' }),
    );

    expect(response.status).toBe(400);
    expect(mockProvision).not.toHaveBeenCalled();
  });

  test('a coach invite carries no guardian and still succeeds', async () => {
    mockProvision.mockResolvedValue({
      accountId: 'coach@example.com',
      organizationId: 'org-1',
      role: 'coach',
      loginEmail: 'coach@example.com',
      created: true,
      guardianLink: null,
    });

    const response = await POST(jsonRequest('POST', { login_email: 'coach@example.com', role: 'coach' }));
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.guardian_link).toBeNull();
    expect(mockProvision).toHaveBeenCalledWith(expect.objectContaining({ guardian: undefined }));
  });
});

describe('DELETE', () => {
  test('removes a guardian link within the caller\'s own organization', async () => {
    mockRemoveLink.mockResolvedValue({ parentId: 'par-1', athleteId: 'ath-2' });

    const response = await DELETE(
      jsonRequest('DELETE', { account_id: 'dana@example.com', athlete_id: 'ath-2' }),
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.athlete_id).toBe('ath-2');
    expect(mockRemoveLink).toHaveBeenCalledWith({
      organizationId: 'org-1',
      accountId: 'dana@example.com',
      athleteId: 'ath-2',
    });
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({ action: 'organization_admin_remove_guardian_link' }),
      }),
    );
  });

  test('surfaces the refusal to strand a guardian rather than reporting success', async () => {
    mockRemoveLink.mockRejectedValue(
      new Error('Forbidden: this is the only athlete this guardian is linked to'),
    );

    const response = await DELETE(
      jsonRequest('DELETE', { account_id: 'dana@example.com', athlete_id: 'ath-1' }),
    );
    const payload = await response.json();

    expect(response.status).toBe(403);
    expect(payload.error).toMatch(/only athlete this guardian is linked to/);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('refuses a caller who is not an organization admin', async () => {
    mockRequireMicrosoft.mockResolvedValue(principal('coach'));

    const response = await DELETE(
      jsonRequest('DELETE', { account_id: 'dana@example.com', athlete_id: 'ath-2' }),
    );

    expect(response.status).toBe(403);
    expect(mockRemoveLink).not.toHaveBeenCalled();
  });

  test('requires both identifiers', async () => {
    const response = await DELETE(jsonRequest('DELETE', { account_id: 'dana@example.com' }));

    expect(response.status).toBe(400);
    expect(mockRemoveLink).not.toHaveBeenCalled();
  });

  // A guardian with no login (OD-2026-10-07-009) is named by record. The
  // provisioning helper refuses this form for a record that has a login, so
  // the route only has to pass the right identifier through and audit it as
  // a guardian record rather than an account.
  test('removes a paper-only guardian by parent_id and audits it against the record', async () => {
    mockRemoveLink.mockResolvedValue({ parentId: 'par-paper-1', athleteId: 'ath-2' });

    const response = await DELETE(
      jsonRequest('DELETE', { parent_id: 'par-paper-1', athlete_id: 'ath-2' }),
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload).toEqual({ ok: true, account_id: null, parent_id: 'par-paper-1', athlete_id: 'ath-2' });
    expect(mockRemoveLink).toHaveBeenCalledWith({
      organizationId: 'org-1',
      parentId: 'par-paper-1',
      athleteId: 'ath-2',
    });
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_type: 'guardian',
        entity_id: 'par-paper-1',
        details: expect.objectContaining({ action: 'organization_admin_remove_guardian_link', paper_only: true }),
      }),
    );
  });

  test('a parent_id removal is organization admin only, like the account form', async () => {
    mockRequireMicrosoft.mockResolvedValue(principal('coach'));

    const response = await DELETE(jsonRequest('DELETE', { parent_id: 'par-paper-1', athlete_id: 'ath-2' }));

    expect(response.status).toBe(403);
    expect(mockRemoveLink).not.toHaveBeenCalled();
  });

  // GUARDREC-1, 8A-F3: one login can hold two guardian records linked to the
  // same child, and the removal takes both. The audit row names every one.
  test('GUARDREC-1 the audit row and the answer name every guardian record whose link was removed', async () => {
    mockRemoveLink.mockResolvedValue({ parentId: 'par-a', parentIds: ['par-a', 'par-b'], athleteId: 'ath-2' });

    const response = await DELETE(jsonRequest('DELETE', { account_id: 'dana@example.com', athlete_id: 'ath-2' }));
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload).toEqual({ ok: true, account_id: 'dana@example.com', parent_id: 'par-a', parent_ids: ['par-a', 'par-b'], athlete_id: 'ath-2' });
    expect(mockAudit).toHaveBeenCalledTimes(1);
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_type: 'account',
        entity_id: 'dana@example.com',
        details: {
          action: 'organization_admin_remove_guardian_link',
          guardian_parent_id: 'par-a',
          guardian_parent_ids: ['par-a', 'par-b'],
          guardian_athlete_id: 'ath-2',
        },
      }),
    );
  });

  test('GUARDREC-1 a one-link removal answers and audits exactly as before (no parent_ids)', async () => {
    mockRemoveLink.mockResolvedValue({ parentId: 'par-1', athleteId: 'ath-2' });

    const response = await DELETE(jsonRequest('DELETE', { account_id: 'dana@example.com', athlete_id: 'ath-2' }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, account_id: 'dana@example.com', parent_id: 'par-1', athlete_id: 'ath-2' });
    const details = mockAudit.mock.calls[0][0].details;
    expect(details).toMatchObject({ guardian_parent_id: 'par-1', guardian_athlete_id: 'ath-2' });
    expect(details).not.toHaveProperty('guardian_parent_ids');
  });

  test('a parent_id alone, with no athlete, is refused', async () => {
    const response = await DELETE(jsonRequest('DELETE', { parent_id: 'par-paper-1' }));

    expect(response.status).toBe(400);
    expect(mockRemoveLink).not.toHaveBeenCalled();
  });
});

describe('PATCH (staff display name, Q1 part B)', () => {
  const STAFF_ROLES = ['coach', 'staff', 'organization_admin', 'admin', 'volunteer'];

  test("sets the name as normalised, in the session's own organization, for staff roles only, and audits it", async () => {
    mockSetName.mockResolvedValue(true);

    const response = await PATCH(
      jsonRequest('PATCH', { account_id: ' coach-1 ', display_name: '  Mike \t Neale ', organization_id: 'org-2' }),
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload).toEqual({ ok: true, account_id: 'coach-1', staff_display_name: 'Mike Neale' });
    expect(mockSetName).toHaveBeenCalledWith('org-1', 'coach-1', 'Mike Neale', STAFF_ROLES);
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        event_type: 'update',
        organization_id: 'org-1',
        entity_type: 'account',
        entity_id: 'coach-1',
        details: { action: 'organization_admin_set_staff_display_name', staff_display_name: 'Mike Neale' },
      }),
    );
  });

  test('a blank name clears it, and the audit row says cleared', async () => {
    mockSetName.mockResolvedValue(true);

    const response = await PATCH(jsonRequest('PATCH', { account_id: 'coach-1', display_name: '   ' }));

    expect(response.status).toBe(200);
    expect((await response.json()).staff_display_name).toBeNull();
    expect(mockSetName).toHaveBeenCalledWith('org-1', 'coach-1', null, STAFF_ROLES);
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        details: { action: 'organization_admin_clear_staff_display_name', staff_display_name: null },
      }),
    );
  });

  test('an account that is not staff in this gym answers 404 and nothing is audited', async () => {
    mockSetName.mockResolvedValue(false);

    const response = await PATCH(jsonRequest('PATCH', { account_id: 'athlete-1', display_name: 'Someone' }));

    expect(response.status).toBe(404);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a name the rule refuses answers 400 and writes nothing', async () => {
    for (const displayName of ['m'.repeat(61), 'Mike\u0007', 42]) {
      const response = await PATCH(jsonRequest('PATCH', { account_id: 'coach-1', display_name: displayName }));
      expect(response.status).toBe(400);
    }
    expect(mockSetName).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test("the database check's refusal answers 400; any other database error stays a server error", async () => {
    mockSetName.mockRejectedValueOnce(
      Object.assign(new Error('new row violates check constraint'), {
        code: '23514',
        constraint: 'pilot_account_profiles_staff_display_name_check',
      }),
    );
    const refused = await PATCH(jsonRequest('PATCH', { account_id: 'coach-1', display_name: 'Mike Neale' }));
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toBe(
      'That name cannot be saved. Use letters, numbers, spaces and ordinary punctuation.',
    );

    mockSetName.mockRejectedValueOnce(
      Object.assign(new Error('new row violates check constraint'), { code: '23514', constraint: 'some_other_check' }),
    );
    expect((await PATCH(jsonRequest('PATCH', { account_id: 'coach-1', display_name: 'Mike Neale' }))).status).toBe(500);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('missing account_id or display_name answers 400', async () => {
    expect((await PATCH(jsonRequest('PATCH', { display_name: 'Mike' }))).status).toBe(400);
    expect((await PATCH(jsonRequest('PATCH', { account_id: 'coach-1' }))).status).toBe(400);
    expect(mockSetName).not.toHaveBeenCalled();
  });

  test('refuses a caller who is not an organization admin', async () => {
    mockRequireMicrosoft.mockResolvedValue(principal('coach'));

    const response = await PATCH(jsonRequest('PATCH', { account_id: 'coach-1', display_name: 'Mike' }));

    expect(response.status).toBe(403);
    expect(mockSetName).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });
});
