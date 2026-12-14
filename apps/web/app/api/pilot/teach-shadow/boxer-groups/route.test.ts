import { NextRequest } from 'next/server';

import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { ConflictError } from '@/src/server/pilot/errors';
import { requirePrincipal } from '@/src/server/pilot/http';
import { createBoxerGroup, listBoxerGroups } from '@/src/server/pilot/teachShadow/takeMarks';

import { GET, POST } from './route';

/*
 * The boxer-groups route (lane PUNCH-1, PR 1b). Only the session and the two
 * takeMarks functions are stood in for; their SQL runs against a real database
 * in teachShadowTakeMarks.pg.test.ts. jsonError and requireAnnotator run for real: the
 * statuses and the role list are this route's contract.
 */

jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));

jest.mock('@/src/server/pilot/teachShadow/takeMarks', () => ({
  listBoxerGroups: jest.fn(),
  createBoxerGroup: jest.fn(),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockList = listBoxerGroups as jest.Mock;
const mockCreate = createBoxerGroup as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
});

function principal(overrides: Partial<PilotPrincipal> = {}): PilotPrincipal {
  return {
    accountId: 'coach-1',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'ppbf_local',
    ...overrides,
  };
}

const URL_ = 'http://localhost/api/pilot/teach-shadow/boxer-groups';
const getRequest = (url = URL_) => new NextRequest(url);
const postRequest = (body?: string) => new NextRequest(URL_, { method: 'POST', ...(body === undefined ? {} : { body }) });

const BOXERS = [
  { boxerGroupId: 'g-1', label: 'Boxer A', lastFilmedAt: '2026-11-30T18:00:00.000Z' },
  { boxerGroupId: 'g-2', label: 'Boxer B', lastFilmedAt: null },
];

describe('GET: the gym\'s boxers, by letter and last-filmed date', () => {
  test('401 when unauthenticated, and nothing is read', async () => {
    mockRequirePrincipal.mockRejectedValueOnce(new Error('Unauthorized'));
    expect((await GET(getRequest())).status).toBe(401);
    expect(mockList).not.toHaveBeenCalled();
  });

  test.each(['athlete', 'parent', 'volunteer', 'staff', 'board', 'platform_owner'])(
    'a %s is refused, and nothing is read',
    async (role) => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: role as PilotPrincipal['role'] }));
      expect((await GET(getRequest())).status).toBe(403);
      expect(mockList).not.toHaveBeenCalled();
    },
  );

  test.each(['coach', 'organization_admin'])('a %s gets the letter and last-filmed date only, for their own gym', async (role) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: role as PilotPrincipal['role'] }));
    mockList.mockResolvedValueOnce(BOXERS);
    // A gym named by the caller is ignored: the gym comes from the session.
    const response = await GET(getRequest(`${URL_}?organization_id=org-2`));
    expect(response.status).toBe(200);
    expect(mockList).toHaveBeenCalledWith('org-1');
    expect(await response.json()).toEqual({
      ok: true,
      available: true,
      boxers: [
        { boxer_group_id: 'g-1', label: 'Boxer A', last_filmed_at: '2026-11-30T18:00:00.000Z' },
        { boxer_group_id: 'g-2', label: 'Boxer B', last_filmed_at: null },
      ],
    });
  });

  test('before the migration is applied the list says it is not available, and is not an error', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockList.mockResolvedValueOnce('not_applied');
    const response = await GET(getRequest());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, available: false, boxers: [] });
  });
});

describe('POST: adds the gym\'s next boxer; the server gives the letter', () => {
  test('401 when unauthenticated, and nothing is added', async () => {
    mockRequirePrincipal.mockRejectedValueOnce(new Error('Unauthorized'));
    expect((await POST(postRequest())).status).toBe(401);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test.each(['athlete', 'parent', 'volunteer', 'staff', 'board', 'platform_owner'])(
    'a %s is refused, and nothing is added',
    async (role) => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: role as PilotPrincipal['role'] }));
      expect((await POST(postRequest())).status).toBe(403);
      expect(mockCreate).not.toHaveBeenCalled();
    },
  );

  test.each([
    ['no body', undefined],
    ['an empty body', ''],
    ['an empty object', '{}'],
    ['an empty object with spaces', ' { } '],
  ])('%s adds the next boxer for the session\'s gym', async (_label, body) => {
    const coach = principal({ role: 'organization_admin' });
    mockRequirePrincipal.mockResolvedValueOnce(coach);
    mockCreate.mockResolvedValueOnce({ boxerGroupId: 'g-3', label: 'Boxer C', lastFilmedAt: null });
    const response = await POST(postRequest(body));
    expect(response.status).toBe(201);
    expect(mockCreate).toHaveBeenCalledWith(coach);
    expect(await response.json()).toEqual({ ok: true, boxer: { boxer_group_id: 'g-3', label: 'Boxer C', last_filmed_at: null } });
  });

  test.each([
    ['a name', '{"name":"someone"}'],
    ['a label', '{"label":"Boxer Q"}'],
    ['an athlete id', '{"athlete_id":"a-1"}'],
    ['another gym', '{"organization_id":"org-2"}'],
    ['a field set to null', '{"name":null}'],
    ['a list', '[]'],
    ['a bare value', '"Boxer Q"'],
    ['null', 'null'],
    ['broken JSON', '{"name":'],
  ])('a body with %s is refused with a 400, and nothing is added', async (_label, body) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    const response = await POST(postRequest(body));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Request body must be empty: the server gives each boxer a letter' });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test('before the migration is applied, adding a boxer is a 409 that says why', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockCreate.mockResolvedValueOnce('not_applied');
    const response = await POST(postRequest());
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Boxers cannot be added yet: this part of the database is not set up' });
  });

  test('too many added at once reaches the coach as the module wrote it', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockCreate.mockRejectedValueOnce(new ConflictError('Could not add a boxer: too many were added at once. Try again.'));
    const response = await POST(postRequest());
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Could not add a boxer: too many were added at once. Try again.' });
  });
});
