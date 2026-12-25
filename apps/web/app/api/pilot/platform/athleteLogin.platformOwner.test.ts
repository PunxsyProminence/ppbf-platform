// Audit finding F-05: the platform owner bound a login to a named athlete
// record in any gym through POST /api/pilot/platform/athlete-shell. Preparing
// an athlete login is gym work (OD-2026-10-07-011 ruling 2, as applied in
// issue #3005, A-006), so that route is gone and the gym's own admin does it at
// /api/pilot/admin/athlete-accounts.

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

// The same hole under another path: every route that calls one of the
// functions that write an athlete's login row must name its roles inline, and
// only gym roles. A role list the walker cannot read, or none, fails too.
test('every route that writes an athlete login admits gym roles only', () => {
  const writers = /\b(createAthleteAccount\w*|createOrUpdateAthleteAccount\w*|provisionAthleteActivation)\s*\(/;
  const gymRoles = ['organization_admin', 'admin', 'coach'];
  const handlers = walkApiRoutes().filter((h) => {
    const file = path.join(WEB_ROOT, h.id.split('#')[0]);
    return writers.test(fs.readFileSync(file, 'utf8'));
  });

  // Not blind: the gym admin's own route is among them.
  expect(handlers.map((h) => h.id)).toContain('app/api/pilot/admin/athlete-accounts/route.ts#POST');
  expect(handlers
    .filter((h) => {
      const roles = h.roleLiterals.flatMap((list) => list.split(','));
      return roles.length === 0 || roles.some((role) => !gymRoles.includes(role));
    })
    .map((h) => h.id)).toEqual([]);
});
