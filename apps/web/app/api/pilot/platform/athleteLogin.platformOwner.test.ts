// Audit finding F-05: the platform owner bound a login to a named athlete
// record in any gym through POST /api/pilot/platform/athlete-shell. Preparing
// an athlete login is gym work (OD-2026-10-02-015 D3), so that route is gone
// and the gym's own admin does it at /api/pilot/admin/athlete-accounts.

import fs from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';

import { requireMicrosoftAuthenticatedPrincipal } from '@/src/server/pilot/http';
import { walkApiRoutes, WEB_ROOT } from '@/src/server/pilot/routeGateWalk';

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

const SHELL_ROUTE = path.join(WEB_ROOT, 'app/api/pilot/platform/athlete-shell/route.ts');

/** The answer the app gives: the handler's own, or 404 when no route file serves the path. */
async function postShell(): Promise<number> {
  if (!fs.existsSync(SHELL_ROUTE)) return 404;
  const { POST } = jest.requireActual(SHELL_ROUTE) as { POST: (r: NextRequest) => Promise<Response> };
  const response = await POST(new NextRequest('http://localhost/api/pilot/platform/athlete-shell', {
    method: 'POST',
    // Made-up ids. The gym named is not the caller's session gym.
    body: JSON.stringify({ organization_id: 'org-b', account_id: 'acct-new-1', athlete_id: 'ath-1' }),
  }));
  return response.status;
}

test('F-05: the platform owner cannot bind a login to a named athlete record', async () => {
  (requireMicrosoftAuthenticatedPrincipal as jest.Mock).mockResolvedValue({
    accountId: 'acct-platform',
    role: 'platform_owner',
    organizationId: 'org-platform',
    athleteId: null,
    authProvider: 'microsoft',
  });

  const status = await postShell();

  // Any refusal (400, 403 or 404) counts; a 500 does not.
  expect(status).toBeGreaterThanOrEqual(400);
  expect(status).toBeLessThan(500);
  expect(client.query.mock.calls.filter(([sql]) => /insert into pilot\.accounts/.test(sql))).toHaveLength(0);
});

// The same hole under another path: a route that calls one of the functions
// that write an athlete's login row must not list platform_owner.
test('no route that writes an athlete login admits the platform owner', () => {
  const writers = /\b(createAthleteAccount\w*|createOrUpdateAthleteAccount\w*|provisionAthleteActivation)\s*\(/;
  const handlers = walkApiRoutes().filter((h) => {
    const file = path.join(WEB_ROOT, h.id.split('#')[0]);
    return writers.test(fs.readFileSync(file, 'utf8'));
  });

  // Not blind: the gym admin's own route is among them, with its role read.
  expect(handlers.find((h) => h.id === 'app/api/pilot/admin/athlete-accounts/route.ts#POST')?.roleLiterals)
    .toEqual(['organization_admin']);
  expect(handlers.filter((h) => h.roleLiterals.some((list) => list.split(',').includes('platform_owner'))).map((h) => h.id))
    .toEqual([]);
});
