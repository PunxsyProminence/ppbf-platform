// The gym's own staff read names a guardian by the name the gym recorded
// (pilot.parents.full_name). The platform staff list does not: the platform
// account is not given that name (lane PEOPLE-GUARDIAN-NAME; what it may see is
// OD-2026-09-28-005 and OD-2026-10-08-003 R3).
//
// The staff list reads are REAL and only the database is faked. The fake
// answers every read of pilot.parents with a name, and the last test shows the
// organization admin's route does receive it from the same fake.

import { NextRequest } from 'next/server';

import { GET } from './route';
import { GET as ORG_ADMIN_GET } from '@/app/api/pilot/admin/staff/route';
import {
  requireMicrosoftAuthenticatedPrincipal,
  requireMicrosoftOrAttestedLocalPinPrincipal,
} from '@/src/server/pilot/http';

const RECORDED = 'Test Recorded Guardian';
const statements: string[] = [];

const PARENT_ROW = {
  account_id: 'acct-g1', login_email: 'office@example.test', auth_provider: 'microsoft', role: 'parent',
  athlete_id: null, active_flag: true, has_pin: false, membership_active: true, staff_display_name: null,
};

function mockAnswer(sql: string): unknown[] {
  statements.push(sql);
  if (/pilot\.parents/.test(sql)) return [{ ...PARENT_ROW, full_name: RECORDED, dob: null }];
  return /pilot\.organization_memberships/.test(sql) ? [{ ...PARENT_ROW }] : [];
}

jest.mock('@/src/server/pilot/db', () => ({
  ...jest.requireActual('@/src/server/pilot/db'),
  query: jest.fn(async (sql: string) => mockAnswer(sql)),
  queryOne: jest.fn(async (sql: string) => mockAnswer(sql)[0] ?? null),
}));
// requireRole and jsonError stay real.
jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requireMicrosoftAuthenticatedPrincipal: jest.fn(),
  requireMicrosoftOrAttestedLocalPinPrincipal: jest.fn(),
}));

function as(role: string, organizationId: string) {
  const principal = { accountId: 'acct-caller', organizationId, role, authProvider: 'microsoft' } as never;
  jest.mocked(requireMicrosoftAuthenticatedPrincipal).mockResolvedValue(principal);
  jest.mocked(requireMicrosoftOrAttestedLocalPinPrincipal).mockResolvedValue(principal);
}

const request = () => new NextRequest('http://localhost/api/pilot/staff?organization_id=gym-a');

beforeEach(() => {
  statements.length = 0;
});

test('the platform staff list returns the guardian without the recorded name, and never reads the guardian records', async () => {
  as('platform_owner', '__platform__');
  const response = await GET(request());

  expect(response.status).toBe(200);
  // The whole answer, so a name under any key fails here.
  await expect(response.json()).resolves.toEqual({ ok: true, organization_id: 'gym-a', members: [PARENT_ROW] });
  expect(statements).toHaveLength(1);
  expect(statements.join(' ')).not.toMatch(/pilot\.parents/);
});

test("control: the gym's organization admin does receive the name from the same database", async () => {
  as('organization_admin', 'gym-a');
  const response = await ORG_ADMIN_GET(request());
  const payload = (await response.json()) as { members: unknown[] };

  expect(response.status).toBe(200);
  expect(payload.members).toEqual([{ ...PARENT_ROW, guardian_recorded_name: RECORDED }]);
});
