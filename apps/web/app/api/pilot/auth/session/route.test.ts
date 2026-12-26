import { NextRequest } from 'next/server';

import { POST } from './route';
import { sessionDisplayName } from '@/src/server/pilot/sessionDisplayName';
import { resolvePrincipal } from '@/src/server/pilot/auth';
import { listSeatsForAccount } from '@/src/server/pilot/boardSeats';

jest.mock('@/src/server/pilot/auth', () => ({
  resolvePrincipal: jest.fn(),
}));

jest.mock('@/src/server/pilot/sessionDisplayName', () => ({ sessionDisplayName: jest.fn() }));
jest.mock('@/src/server/pilot/boardSeats', () => ({
  ...jest.requireActual('@/src/server/pilot/boardSeats'),
  listSeatsForAccount: jest.fn(),
}));

const mockReadDisplayName = jest.mocked(sessionDisplayName);
const mockResolvePrincipal = jest.mocked(resolvePrincipal);
const mockListSeatsForAccount = jest.mocked(listSeatsForAccount);

function boardPrincipal(overrides: Record<string, unknown> = {}) {
  return {
    accountId: 'board-account',
    role: 'board',
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'opaque-token',
    authProvider: 'microsoft',
    hasMasterShadowAccess: false,
    // resolvePrincipal sets this on every principal it returns: true for a
    // ppbf_local session it admitted, false for every other provider. A
    // fixture that omits it models a principal the server never produces.
    pinAuthPermitted: false,
    ...overrides,
  } as never;
}

afterEach(() => {
  jest.clearAllMocks();
});

describe('POST /api/pilot/auth/session', () => {
  const ask = async (principal: never, query: string) => {
    mockResolvePrincipal.mockResolvedValueOnce(principal);
    mockReadDisplayName.mockReturnValueOnce('Test Coach');
    const response = await POST(new NextRequest(`https://ppbf.example/api/pilot/auth/session${query}`, { method: 'POST' }));
    return await response.json() as Record<string, unknown>;
  };

  test('gives the caller\'s own name only to a request that asks for it', async () => {
    const principal = boardPrincipal({ role: 'coach' });

    expect(await ask(principal, '?name=1')).toMatchObject({ authenticated: true, display_name: 'Test Coach' });
    expect(mockReadDisplayName).toHaveBeenCalledWith(principal);
    expect(mockResolvePrincipal).toHaveBeenLastCalledWith(expect.anything(), true);

    mockReadDisplayName.mockReset();
    expect(await ask(principal, '')).not.toHaveProperty('display_name');
    expect(mockResolvePrincipal).toHaveBeenLastCalledWith(expect.anything(), false);
    expect(mockReadDisplayName).not.toHaveBeenCalled();
  });

  // The one case here with the real name rule, so the header's answer is pinned
  // end to end: the "+tag" of a login is not part of the name (#3001).
  test.each([
    ['dave+test@example.test', 'Dave'],
    ['coach+jordan@example.test', undefined],
  ])('?name=1 for the login %s answers display_name %s', async (email, expected) => {
    const actual = jest.requireActual<typeof import('@/src/server/pilot/sessionDisplayName')>(
      '@/src/server/pilot/sessionDisplayName',
    );
    mockResolvePrincipal.mockResolvedValueOnce(boardPrincipal({ role: 'coach', ownName: { own_login_email: email } }));
    // ask() above can leave a queued answer unused; drop it first.
    mockReadDisplayName.mockReset().mockImplementationOnce(actual.sessionDisplayName);

    const response = await POST(new NextRequest('https://ppbf.example/api/pilot/auth/session?name=1', { method: 'POST' }));

    const payload = await response.json() as Record<string, unknown>;
    expect(payload.authenticated).toBe(true);
    // No name is an absent field, not null.
    expect(payload.display_name).toBe(expected);
  });

  test('reads no name for a session on a starting PIN', async () => {
    const answer = await ask(boardPrincipal({ role: 'athlete', mustChangePin: true }), '?name=1');

    expect(answer).not.toHaveProperty('display_name');
    expect(mockReadDisplayName).not.toHaveBeenCalled();
  });

  test('returns a non-cacheable unauthenticated response when the server session is absent or expired', async () => {
    mockResolvePrincipal.mockResolvedValueOnce(null);

    const response = await POST(new NextRequest('https://ppbf.example/api/pilot/auth/session', {
      method: 'POST',
    }));

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual({ authenticated: false });
  });

  test('returns the authoritative role, organization, athlete, and provider from the server principal', async () => {
    mockResolvePrincipal.mockResolvedValueOnce({
      accountId: 'athlete-account',
      role: 'athlete',
      organizationId: 'org-1',
      athleteId: 'athlete-1',
      sessionToken: 'opaque-token',
      authProvider: 'ppbf_local',
      hasMasterShadowAccess: false,
      pinAuthPermitted: true,
    });

    const response = await POST(new NextRequest('https://ppbf.example/api/pilot/auth/session', {
      method: 'POST',
    }));

    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual({
      authenticated: true,
      account_id: 'athlete-account',
      role: 'athlete',
      organization_id: 'org-1',
      athlete_id: 'athlete-1',
      auth_provider: 'ppbf_local',
      pin_auth_permitted: true,
    });
  });

  // BASE-04. The client cannot evaluate the offline PIN fence -- it reads
  // NODE_ENV, the offline flag and the database address, none of which may
  // reach the browser. So the route reports the server's ANSWER, and only the
  // answer. Absent for a principal that does not carry it, so no session can
  // acquire the attestation by omission.
  test('carries the server PIN-policy attestation for a local privileged session', async () => {
    mockResolvePrincipal.mockResolvedValueOnce(boardPrincipal({
      accountId: 'coach-account',
      role: 'coach',
      authProvider: 'ppbf_local',
      pinAuthPermitted: true,
    }));

    const response = await POST(new NextRequest('https://ppbf.example/api/pilot/auth/session', {
      method: 'POST',
    }));

    await expect(response.json()).resolves.toEqual({
      authenticated: true,
      account_id: 'coach-account',
      role: 'coach',
      organization_id: 'org-1',
      athlete_id: null,
      auth_provider: 'ppbf_local',
      pin_auth_permitted: true,
    });
  });

  test('keeps server failures non-cacheable', async () => {
    mockResolvePrincipal.mockRejectedValueOnce(new Error('database unavailable'));

    const response = await POST(new NextRequest('https://ppbf.example/api/pilot/auth/session', {
      method: 'POST',
    }));

    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  test('no other role pays for the seat lookup or can present a seat', async () => {
    mockResolvePrincipal.mockResolvedValueOnce({
      accountId: 'coach-account',
      role: 'coach',
      organizationId: 'org-1',
      athleteId: null,
      sessionToken: 'opaque-token',
      authProvider: 'microsoft',
      hasMasterShadowAccess: false,
      pinAuthPermitted: false,
    });

    const response = await POST(new NextRequest('https://ppbf.example/api/pilot/auth/session', {
      method: 'POST',
    }));
    const payload = await response.json() as Record<string, unknown>;

    expect(payload.pin_auth_permitted).toBe(false);
    expect(mockListSeatsForAccount).not.toHaveBeenCalled();
    expect(Object.keys(payload)).not.toContain('board_seat');
    expect(Object.keys(payload)).not.toContain('board_seats');
  });
});

describe('the board seat reaches the browser', () => {
  test('reports every seat held and the one this session lands on', async () => {
    mockResolvePrincipal.mockResolvedValueOnce(boardPrincipal());
    mockListSeatsForAccount.mockResolvedValueOnce([
      { seat: 'treasurer', is_primary: true },
      { seat: 'at-large', is_primary: false },
    ]);

    const response = await POST(new NextRequest('https://ppbf.example/api/pilot/auth/session', {
      method: 'POST',
    }));

    expect(mockListSeatsForAccount).toHaveBeenCalledWith('org-1', 'board-account');
    await expect(response.json()).resolves.toMatchObject({
      role: 'board',
      board_seat: 'treasurer',
      board_seats: [
        { seat: 'treasurer', is_primary: true },
        { seat: 'at-large', is_primary: false },
      ],
    });
  });

  test('a board member holding no seat reports none and stays on the hub', async () => {
    mockResolvePrincipal.mockResolvedValueOnce(boardPrincipal({ accountId: 'seatless-board' }));
    mockListSeatsForAccount.mockResolvedValueOnce([]);

    const response = await POST(new NextRequest('https://ppbf.example/api/pilot/auth/session', {
      method: 'POST',
    }));

    await expect(response.json()).resolves.toMatchObject({
      role: 'board',
      board_seat: null,
      board_seats: [],
    });
  });

  // The seat decides which page a member lands on; it grants nothing. Losing
  // it must not lock a board member out of the aggregate workspace they are
  // authenticated for.
  test('an unmigrated seat table costs the seat, not the session', async () => {
    mockResolvePrincipal.mockResolvedValueOnce(boardPrincipal());
    mockListSeatsForAccount.mockRejectedValueOnce(
      Object.assign(new Error('relation "pilot.board_seats" does not exist'), { code: '42P01' }),
    );

    const response = await POST(new NextRequest('https://ppbf.example/api/pilot/auth/session', {
      method: 'POST',
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      authenticated: true,
      role: 'board',
      board_seat: null,
    });
  });

  test('any other database failure still surfaces', async () => {
    mockResolvePrincipal.mockResolvedValueOnce(boardPrincipal());
    mockListSeatsForAccount.mockRejectedValueOnce(
      Object.assign(new Error('connection terminated'), { code: '08006' }),
    );

    const response = await POST(new NextRequest('https://ppbf.example/api/pilot/auth/session', {
      method: 'POST',
    }));

    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});
