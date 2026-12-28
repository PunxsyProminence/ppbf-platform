// Audit finding F-04 (PR #2997): the platform owner could create a parent login
// linked to a named athlete in any gym. The platform account never opens an
// athlete's record (OD-2026-09-28-005), so this route refuses the parent role;
// guardian invites are made by the gym's organization admin.
//
// Provisioning is REAL here and only the database is faked, so "nothing is
// written" and "no athlete is looked up" are read off the SQL itself. The last
// describe sends the same guardian through the organization admin's route on
// the same fake database, which shows the fake does see those statements.

import { NextRequest } from 'next/server';

import { POST } from './route';
import { POST as ORG_ADMIN_POST } from '@/app/api/pilot/admin/staff/route';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { requireMicrosoftAuthenticatedPrincipal } from '@/src/server/pilot/http';

const statements: string[] = [];
let athleteRows: Array<{ athlete_id: string; deleted: boolean; dob: string | null }> = [];

function answer(sql: string): { rows: unknown[]; rowCount: number } {
  statements.push(sql.replace(/\s+/g, ' ').trim());
  let rows: unknown[] = [];
  if (sql.includes('from pilot.organizations')) rows = [{ organization_id: 'org-b' }];
  if (sql.includes('from pilot.athletes')) rows = athleteRows;
  if (sql.includes('insert into pilot.accounts')) rows = [{ account_id: 'acct-new' }];
  return { rows, rowCount: rows.length };
}

jest.mock('@/src/server/pilot/db', () => ({
  ...jest.requireActual('@/src/server/pilot/db'),
  query: jest.fn(async (sql: string) => answer(sql).rows),
  queryOne: jest.fn(async (sql: string) => answer(sql).rows[0] ?? null),
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn({
    query: async (sql: string) => answer(sql),
  })),
}));
// requireRole and jsonError stay real.
jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requireMicrosoftAuthenticatedPrincipal: jest.fn(),
}));
jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn() }));

const mockPrincipal = jest.mocked(requireMicrosoftAuthenticatedPrincipal);
const mockAudit = jest.mocked(writePilotAuditEvent);

const REFUSAL = {
  error: "Forbidden: the platform account does not create parent logins. Guardian invites are made by the gym's organization admin.",
};

// Made-up values only.
const PARENT_INVITE = {
  organization_id: 'org-b',
  login_email: 'new-parent@example.org',
  role: 'parent',
  guardian: { athlete_id: 'ath-1', full_name: 'New Parent', relationship_to_athlete: 'guardian' },
};
const LIVE_MINOR = [{ athlete_id: 'ath-1', deleted: false, dob: null }];

function as(role: string, organizationId: string) {
  mockPrincipal.mockResolvedValue({ accountId: 'acct-caller', organizationId, role, authProvider: 'microsoft' } as never);
}

function send(handler: typeof POST, body: Record<string, unknown>): Promise<Response> {
  return handler(new NextRequest('http://localhost/api/pilot/staff', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
}

beforeEach(() => {
  jest.clearAllMocks();
  statements.length = 0;
  athleteRows = LIVE_MINOR;
  as('platform_owner', 'org-platform');
});

describe('F-04: the platform owner cannot create a parent login', () => {
  test('a parent invite for a named athlete is a 403 with a plain message', async () => {
    const response = await send(POST, PARENT_INVITE);

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual(REFUSAL);
  });

  test('no account, membership, guardian record or guardian link is written, and nothing is audited as done', async () => {
    await send(POST, PARENT_INVITE);

    expect(statements).toEqual([]);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  // Provisioning answers each of these differently, which told the caller
  // whether an athlete id exists, was deleted, or is an adult.
  test.each([
    ['a live minor', LIVE_MINOR],
    ['an unknown id', []],
    ['a deleted athlete', [{ athlete_id: 'ath-1', deleted: true, dob: null }]],
    ['an adult', [{ athlete_id: 'ath-1', deleted: false, dob: '1990-01-01' }]],
  ])('the answer for %s is the same refusal, with no athlete lookup', async (_label, rows) => {
    athleteRows = rows;

    const response = await send(POST, PARENT_INVITE);

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual(REFUSAL);
    expect(statements.filter((sql) => sql.includes('pilot.athletes'))).toEqual([]);
  });

  test.each([
    ['no guardian', { ...PARENT_INVITE, guardian: undefined }],
    ['spaces around the role', { ...PARENT_INVITE, role: ' parent ' }],
    ["the caller's own gym", { ...PARENT_INVITE, organization_id: 'org-platform' }],
  ])('a parent invite with %s is refused the same way', async (_label, body) => {
    const response = await send(POST, body);

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual(REFUSAL);
    expect(statements).toEqual([]);
  });
});

describe('what stays', () => {
  test('a guardian on any other role is still refused, with nothing read or written', async () => {
    const response = await send(POST, { ...PARENT_INVITE, role: 'coach' });

    expect(response.status).toBe(403);
    expect(statements).toEqual([]);
  });

  test.each(['organization_admin', 'coach', 'board', 'staff', 'volunteer'])('the platform owner still provisions %s in the gym named', async (role) => {
    const response = await send(POST, {
      organization_id: 'org-b', login_email: 'new-person@example.org', role,
    });

    expect(response.status).toBe(200);
    expect(statements.some((sql) => sql.startsWith('insert into pilot.accounts'))).toBe(true);
    expect(statements.some((sql) => sql.includes('guardian_links'))).toBe(false);
  });

  test("the gym's organization admin still invites a guardian: the account and the link are written", async () => {
    as('organization_admin', 'org-b');

    const response = await send(ORG_ADMIN_POST, PARENT_INVITE);

    expect(response.status).toBe(200);
    expect(statements.some((sql) => sql.includes('from pilot.athletes'))).toBe(true);
    expect(statements.some((sql) => sql.startsWith('insert into pilot.accounts'))).toBe(true);
    expect(statements.some((sql) => sql.startsWith('insert into pilot.guardian_links'))).toBe(true);
  });

  // The answer route.test.ts used to pin on the platform route.
  test("the organization admin's invite for an athlete 18 or over is still a 403 with GUARDIAN_LINK_ENDED, and no link", async () => {
    as('organization_admin', 'org-b');
    athleteRows = [{ athlete_id: 'ath-1', deleted: false, dob: '1990-01-01' }];

    const response = await send(ORG_ADMIN_POST, PARENT_INVITE);

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: 'Forbidden: this athlete is 18 or older; guardian access has ended',
      code: 'GUARDIAN_LINK_ENDED',
    });
    expect(statements.some((sql) => sql.startsWith('insert into pilot.guardian_links'))).toBe(false);
  });
});
