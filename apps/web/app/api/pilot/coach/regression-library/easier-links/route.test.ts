// Drill easier links, the writes (CAP-D-011, lane EASYLINK-1, PR 1b). The named
// pass/fail test of the PR: who may write (the Regression Library's gate,
// unchanged), which organization is written, and each refusal the route hands
// back. The module (drillEasierLinks.ts) runs for real; its database call is
// replaced, and the database's own refusals are fed back as the guard and the
// table raise them (codes and constraint names of the 1a migration).

import { NextRequest } from 'next/server';

import { DELETE, POST } from './route';
import { requirePrincipal } from '@/src/server/pilot/http';
import { query } from '@/src/server/pilot/db';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import type { PilotRole } from '@/src/server/pilot/contracts';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockQuery = query as jest.Mock;

const LINK_ID = '6f1c2a54-1d0e-4a8b-9a51-0c3a1f8f6b10';
const URL_BASE = 'http://localhost/api/pilot/coach/regression-library/easier-links';

function principal(role: PilotRole, organizationId = 'org-own'): PilotPrincipal {
  return {
    accountId: 'acct-1', role, organizationId, athleteId: null, sessionToken: 'token', authProvider: 'microsoft',
  } as unknown as PilotPrincipal;
}

const post = (body: unknown) =>
  new NextRequest(URL_BASE, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json' } });
const del = (query = `link_id=${LINK_ID}`) => new NextRequest(`${URL_BASE}?${query}`, { method: 'DELETE' });
const ADD = { drill_id: 'hook-1', easier_drill_id: 'wall-1', note: '  Before the hook  ' };

/** A refusal as node-postgres hands it back: SQLSTATE and the constraint the guard or table names. */
const pgError = (code: string, constraint: string) => Object.assign(new Error('refused'), { code, constraint });

afterEach(() => {
  jest.clearAllMocks();
});

describe('who may write', () => {
  test.each(['coach', 'organization_admin', 'admin'] as PilotRole[])('%s adds and removes a link', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal(role));
    mockQuery.mockResolvedValue([{ link_id: LINK_ID }]);

    const added = await POST(post(ADD));
    expect(added.status).toBe(201);
    expect(await added.json()).toEqual({ link: { link_id: LINK_ID } });
    const [, insertParams] = mockQuery.mock.calls[0] as [string, unknown[]];
    // The writer's own role is recorded; the guard checks it against the seat.
    expect(insertParams).toEqual(['org-own', 'hook-1', 'wall-1', 'Before the hook', 'acct-1', role]);

    const removed = await DELETE(del());
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ link: { link_id: LINK_ID } });
    const [, removeParams] = mockQuery.mock.calls[1] as [string, unknown[]];
    expect(removeParams).toEqual(['org-own', LINK_ID, 'acct-1', role]);
  });

  // Athletes and families see nothing new; the board is not a coaching-content
  // reader; staff, volunteer and the platform owner do not read the full current library.
  test.each(['board', 'athlete', 'parent', 'volunteer', 'staff', 'platform_owner'] as PilotRole[])(
    '%s is refused before any read or body parse',
    async (role) => {
      mockRequirePrincipal.mockResolvedValue(principal(role));
      mockQuery.mockResolvedValue([{ link_id: LINK_ID }]);

      const addRequest = post(ADD);
      expect((await POST(addRequest)).status).toBe(403);
      expect(addRequest.bodyUsed).toBe(false);
      expect((await DELETE(del())).status).toBe(403);
      expect(mockQuery).not.toHaveBeenCalled();
    },
  );

  test('an unauthenticated caller is refused before anything is read', async () => {
    mockRequirePrincipal.mockRejectedValue(Object.assign(new Error('Unauthorized'), { status: 401 }));

    expect((await POST(post(ADD))).status).toBeGreaterThanOrEqual(400);
    expect((await DELETE(del())).status).toBeGreaterThanOrEqual(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });
});

test('every write takes the caller organization, never one from the request', async () => {
  mockRequirePrincipal.mockResolvedValue(principal('coach', 'org-own'));
  mockQuery.mockResolvedValue([{ link_id: LINK_ID }]);

  await POST(post({ ...ADD, organization_id: 'org-victim', org: 'org-victim', drill_lineage_id: 'forged' }));
  await DELETE(del(`link_id=${LINK_ID}&organization_id=org-victim`));

  expect(mockQuery).toHaveBeenCalledTimes(2);
  for (const [sql, params] of mockQuery.mock.calls as [string, unknown[]][]) {
    expect(params[0]).toBe('org-own');
    expect(sql).toMatch(/organization_id/);
    expect(JSON.stringify(params)).not.toContain('org-victim');
    expect(JSON.stringify(params)).not.toContain('forged');
  }
  // The removal names the gym as well as the id: link_id is unique only within a gym.
  expect((mockQuery.mock.calls[1] as [string])[0]).toMatch(/where organization_id = \$1 and link_id = \$2::uuid and removed_at is null/);
});

describe('refusals', () => {
  beforeEach(() => mockRequirePrincipal.mockResolvedValue(principal('coach')));

  test.each([
    ['another gym\'s or a missing drill', pgError('23503', 'pilot_drill_easier_links_drill_of_this_gym'), 404, 'DRILL_NOT_FOUND'],
    ['a drill id the foreign key refuses', pgError('23503', 'pilot_drill_easier_links_easier_drill_fk'), 404, 'DRILL_NOT_FOUND'],
    ['a version that is not current', pgError('23514', 'pilot_drill_easier_links_current_version'), 409, 'NOT_CURRENT_VERSION'],
    ['the same drill twice', pgError('23514', 'pilot_drill_easier_links_two_drills_check'), 409, 'SAME_DRILL'],
    ['a live link already recorded', pgError('23505', 'uq_drill_easier_links_live_pair'), 409, 'LINK_EXISTS'],
  ])('%s', async (_name, error, status, code) => {
    mockQuery.mockRejectedValue(error);

    const response = await POST(post(ADD));
    expect(response.status).toBe(status);
    expect((await response.json()).code).toBe(code);
  });

  test('a seat the guard refuses is a 403', async () => {
    mockQuery.mockRejectedValue(pgError('23514', 'pilot_drill_easier_links_writer_of_this_gym'));

    expect((await POST(post(ADD))).status).toBe(403);
    expect((await DELETE(del())).status).toBe(403);
  });

  test.each([
    ['no drill_id', { easier_drill_id: 'wall-1' }],
    ['no easier_drill_id', { drill_id: 'hook-1', easier_drill_id: '   ' }],
    ['a note that is not text', { ...ADD, note: 7 }],
    ['a note over 300 characters', { ...ADD, note: 'x'.repeat(301) }],
    ['a body that is not an object', '[1]'],
    ['a body that is not JSON', 'not json'],
  ])('%s is a 400 before any write', async (_name, body) => {
    const response = await POST(post(body));
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe('VALIDATION');
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('a blank note is no note', async () => {
    mockQuery.mockResolvedValue([{ link_id: LINK_ID }]);

    expect((await POST(post({ ...ADD, note: '   ' }))).status).toBe(201);
    expect((mockQuery.mock.calls[0] as [string, unknown[]])[1][3]).toBeNull();
  });

  test('a removal names a link of this gym, live, or it is a 404', async () => {
    const missing = await DELETE(del('link_id='));
    expect(missing.status).toBe(400);
    expect((await missing.json()).code).toBe('VALIDATION');

    // Not a uuid: names no link, and never reaches the database.
    const forged = await DELETE(del('link_id=not-a-uuid'));
    expect(forged.status).toBe(404);
    expect((await forged.json()).code).toBe('LINK_NOT_FOUND');
    expect(mockQuery).not.toHaveBeenCalled();

    // Another gym's link, one already removed and one that never was answer alike.
    mockQuery.mockResolvedValue([]);
    const gone = await DELETE(del());
    expect(gone.status).toBe(404);
    expect((await gone.json()).code).toBe('LINK_NOT_FOUND');
  });
});
