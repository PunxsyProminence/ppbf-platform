import { NextRequest } from 'next/server';

import * as routeModule from './route';
import { PATCH } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { writeEarnedChoice } from '@/src/server/pilot/earnedChoices';
import { NotFoundError } from '@/src/server/pilot/errors';
import { requirePrincipal } from '@/src/server/pilot/http';

// WHO MAY SET THE CHOICES ON A LOCKER (lane FLOORCARD, FC-2b; plan section 3;
// App Overwatch comment 7896013464 on PR 2408). The athlete only, on their own
// record, which the session names: the request never does. Which records an
// athlete may open is assertActorCanAccessAthlete's to decide (its own-id arm,
// with the live-record check), and access.ts carries its own tests; here it is
// mocked, and so is the write, whose statements earnedChoices.pg.test.ts proves.

jest.mock('@/src/server/pilot/access', () => ({
  ...jest.requireActual('@/src/server/pilot/access'),
  assertActorCanAccessAthlete: jest.fn(),
}));
jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));
jest.mock('@/src/server/pilot/earnedChoices', () => ({
  ...jest.requireActual('@/src/server/pilot/earnedChoices'),
  writeEarnedChoice: jest.fn(),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockAssertAccess = assertActorCanAccessAthlete as jest.Mock;
const mockWrite = writeEarnedChoice as jest.Mock;

/** `athleteId: null` stands for a session that carries no athlete record. */
function principal(role: string, athleteId: string | null = role === 'athlete' ? 'ath-1' : null) {
  return {
    accountId: `acct-${role}`,
    role,
    organizationId: 'org-a',
    athleteId: athleteId ?? undefined,
    sessionToken: 'token',
    authProvider: 'pin',
  };
}

function patch(body: unknown, raw?: string): NextRequest {
  return new NextRequest('https://ppbf.example/api/pilot/earned/choices', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: raw ?? JSON.stringify(body),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAssertAccess.mockResolvedValue(undefined);
  mockWrite.mockResolvedValue({ changed: true });
});

describe('PATCH /api/pilot/earned/choices', () => {
  test('the athlete sets one item on their own record; the session names the athlete', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('athlete'));
    const response = await PATCH(patch({ item: { kind: 'recognition', key: 'recog_1_abc', out: false } }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, changed: true });
    expect(mockAssertAccess).toHaveBeenCalledWith(expect.objectContaining({ role: 'athlete', athleteId: 'ath-1' }), 'ath-1');
    expect(mockWrite).toHaveBeenCalledWith({
      organizationId: 'org-a',
      athleteId: 'ath-1',
      actorAccountId: 'acct-athlete',
      actorRole: 'athlete',
      write: { field: 'item', kind: 'recognition', key: 'recog_1_abc', out: false },
    });
  });

  test('an identical retry answers changed: false', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('athlete'));
    mockWrite.mockResolvedValue({ changed: false });
    const response = await PATCH(patch({ finish: 'plank' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, changed: false });
  });

  test.each(['coach', 'parent', 'organization_admin', 'admin', 'staff', 'volunteer', 'board', 'platform_owner'])(
    '%s may read a Locker but never set its choices',
    async (role) => {
      mockRequirePrincipal.mockResolvedValue(principal(role));
      const response = await PATCH(patch({ finish: 'plank' }));
      expect(response.status).toBe(403);
      expect(mockWrite).not.toHaveBeenCalled();
    },
  );

  test('the role gate refuses a staff session even when it carries an athlete id', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach', 'ath-1'));
    const response = await PATCH(patch({ finish: 'plank' }));
    expect(response.status).toBe(403);
    expect(mockAssertAccess).not.toHaveBeenCalled();
    expect(mockWrite).not.toHaveBeenCalled();
  });

  test('an athlete session with no athlete record writes nothing', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('athlete', null));
    const response = await PATCH(patch({ finish: 'plank' }));
    expect(response.status).toBe(403);
    expect(mockAssertAccess).not.toHaveBeenCalled();
    expect(mockWrite).not.toHaveBeenCalled();
  });

  test('a record the access check refuses (deleted, another gym) writes nothing', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('athlete'));
    mockAssertAccess.mockRejectedValue(new Error('Forbidden: athlete does not belong to organization'));
    const response = await PATCH(patch({ finish: 'plank' }));
    expect(response.status).toBe(403);
    expect(mockWrite).not.toHaveBeenCalled();
  });

  test.each([
    ['naming an athlete', { athlete_id: 'ath-2', finish: 'plank' }],
    ['two fields at once', { finish: 'plank', pinned_goal_id: null }],
    ['a set of items', { item: [{ kind: 'goal', key: 'g', out: true }] }],
    ['an unknown field', { on_display: true }],
  ])('a body %s is a 400 and writes nothing', async (_label, body) => {
    mockRequirePrincipal.mockResolvedValue(principal('athlete'));
    const response = await PATCH(patch(body));
    expect(response.status).toBe(400);
    expect(mockWrite).not.toHaveBeenCalled();
    // Whatever the body says, the only athlete ever looked up is the session's.
    for (const [, athleteId] of mockAssertAccess.mock.calls) expect(athleteId).toBe('ath-1');
  });

  test('a body that is not JSON is a 400 and writes nothing', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('athlete'));
    const response = await PATCH(patch(undefined, 'finish=plank'));
    expect(response.status).toBe(400);
    expect(mockWrite).not.toHaveBeenCalled();
  });

  test('nothing live to write for is the plain 404', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('athlete'));
    mockWrite.mockRejectedValue(new NotFoundError('Not found'));
    const response = await PATCH(patch({ pinned_goal_id: 'goal_other' }));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Not found' });
  });
});

// CROSS-SITE REQUESTS (change 5). The app's defence is the session cookie's
// SameSite=Lax, which every route that sets the cookie uses (the magic-link
// and password sign-in tests pin the attribute; the PIN, activation and
// Microsoft sign-in tests do not): a browser does not send it on a PATCH from
// another site, so such a request arrives with no session. Lax does send it on
// a link from another site that opens a page, which is a GET -- so this route
// must have no GET. A PATCH from another origin of the same site needs a CORS
// preflight, which nothing here answers.
describe('cross-site requests', () => {
  test('the route answers PATCH only: no GET, HEAD or any other method that could write', () => {
    const methods = Object.keys(routeModule).filter((name) => /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(name));
    expect(methods).toEqual(['PATCH']);
  });

  test('a request that arrives without the session cookie is refused and writes nothing', async () => {
    // What requirePrincipal throws when the request carries no pilot session
    // cookie (auth.ts readSession finds no token; http.ts:39).
    mockRequirePrincipal.mockRejectedValue(new Error('Unauthorized'));
    const response = await PATCH(patch({ finish: 'plank' }));
    expect(response.status).toBe(401);
    expect(mockAssertAccess).not.toHaveBeenCalled();
    expect(mockWrite).not.toHaveBeenCalled();
  });

  test('the session is read from the request itself, the same gate every signed-in route uses', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('athlete'));
    const request = patch({ finish: 'plank' });
    await PATCH(request);
    expect(mockRequirePrincipal).toHaveBeenCalledWith(request);
  });

  test('no answer invites another origin in: no OPTIONS handler, no Access-Control-Allow-* header', async () => {
    expect(Object.keys(routeModule)).not.toContain('OPTIONS');
    mockRequirePrincipal.mockResolvedValue(principal('athlete'));
    const response = await PATCH(patch({ finish: 'plank' }));
    expect(response.status).toBe(200);
    expect([...response.headers.keys()].filter((name) => name.startsWith('access-control-'))).toEqual([]);
  });
});
