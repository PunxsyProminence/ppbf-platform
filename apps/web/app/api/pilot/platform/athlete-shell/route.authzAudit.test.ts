// API authorization audit, 2026-12-24 (docs/current/API_AUTHZ_AUDIT_2026-12-24.md).
//
// F-05 (HIGH). POST /api/pilot/platform/athlete-shell lets the platform owner
// bind a login row to a named athlete record in any gym: the gym, the account
// id and the athlete id all come from the request body, and the athlete
// access check (assertActorCanAccessAthlete, which refuses platform_owner
// first) is never asked. The answers also say whether that athlete id exists
// in that gym and whether it already has a login. The shell cannot sign in
// (no PIN, inactive; route.test.ts proves that) and the activation code stays
// with the gym's admin.
//
// The route is deliberate and tested (route.test.ts, "a platform owner can
// still prepare an athlete shell"), and no owner ruling was found that gives
// the platform owner this write, so the audit asks App Overwatch whether it
// stays. This case states the role model's answer ("Never write a
// platform_owner exemption into an athlete-scoped route").
//
// `test.failing` is jest's expected failure: the case asserts the fixed
// behaviour and fails today, so CI is green. If the path is closed jest
// reports "Failing test passed": delete `.failing` and the control then. If
// the owner rules that the path stays, delete this file and record the ruling.

import { NextRequest } from 'next/server';

import { POST } from './route';
import { requireMicrosoftAuthenticatedPrincipal } from '@/src/server/pilot/http';

jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requireMicrosoftAuthenticatedPrincipal: jest.fn(),
}));
jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn(async () => undefined) }));

const client = {
  query: jest.fn(async (sql: string, ...params: unknown[]) => {
    void params;
    // The athlete record exists in the gym named; nothing is bound to it.
    if (/from pilot\.athletes/.test(sql)) return { rows: [{ athlete_id: 'ath-1' }] };
    return { rows: [] };
  }),
};

jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(async () => []),
  queryOne: jest.fn(async () => null),
  withTransaction: jest.fn(async (fn: (c: unknown) => Promise<unknown>) => fn(client)),
  sanitizedSqlState: jest.fn(() => undefined),
}));

const mockPrincipal = requireMicrosoftAuthenticatedPrincipal as jest.Mock;

// Made-up values only. The gym named is not the caller's session gym.
const SHELL_FOR_ANOTHER_GYM = { organization_id: 'org-b', account_id: 'acct-new-1', athlete_id: 'ath-1' };

function post(): Promise<Response> {
  return POST(new NextRequest('http://localhost/api/pilot/platform/athlete-shell', {
    method: 'POST',
    body: JSON.stringify(SHELL_FOR_ANOTHER_GYM),
  }));
}

function accountInserts(): unknown[][] {
  return client.query.mock.calls.filter(([sql]) => /insert into pilot\.accounts/.test(String(sql)));
}

beforeEach(() => {
  client.query.mockClear();
  mockPrincipal.mockReset();
  mockPrincipal.mockResolvedValue({
    accountId: 'acct-platform',
    role: 'platform_owner',
    organizationId: 'org-platform',
    athleteId: null,
    authProvider: 'microsoft',
  });
});

// Control: the request the failing case sends is, today, accepted, and the
// login row is written for the gym and athlete named in the body.
test('control (the hole as it stands): the shell is written for the gym and athlete named in the body', async () => {
  const response = await post();
  expect(response.status).toBe(200);
  expect(accountInserts()).toHaveLength(1);
  expect(accountInserts()[0][1]).toEqual(['acct-new-1', 'org-b', 'ath-1']);
});

test.failing('F-05: the platform owner cannot bind a login to a named athlete record', async () => {
  const response = await post();
  // Any refusal (400, 403 or 404) counts; a 500 does not.
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(response.status).toBeLessThan(500);
  expect(accountInserts()).toHaveLength(0);
});
