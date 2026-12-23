import { NextRequest } from 'next/server';

import { POST } from './route';
import { resolvePrincipal } from '@/src/server/pilot/auth';
import { listSeatsForAccount } from '@/src/server/pilot/boardSeats';
import { readSessionDisplayName } from '@/src/server/pilot/sessionDisplayName';

jest.mock('@/src/server/pilot/auth', () => ({
  resolvePrincipal: jest.fn(),
}));

jest.mock('@/src/server/pilot/boardSeats', () => ({
  ...jest.requireActual('@/src/server/pilot/boardSeats'),
  listSeatsForAccount: jest.fn(),
}));

jest.mock('@/src/server/pilot/sessionDisplayName', () => ({
  readSessionDisplayName: jest.fn(),
}));

const mockReadDisplayName = jest.mocked(readSessionDisplayName);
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
      session_ref: expect.any(String),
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
      session_ref: expect.any(String),
      account_id: 'coach-account',
      role: 'coach',
      organization_id: 'org-1',
      athlete_id: null,
      auth_provider: 'ppbf_local',
      pin_auth_permitted: true,
    });
  });

  test('session_ref changes with the session and with nothing else, and names nobody', async () => {
    const ref = async (overrides: Record<string, unknown>) => {
      mockResolvePrincipal.mockResolvedValueOnce(boardPrincipal({ role: 'coach', ...overrides }));
      const response = await POST(new NextRequest('https://ppbf.example/api/pilot/auth/session', { method: 'POST' }));
      return (await response.json() as { session_ref: string }).session_ref;
    };

    const first = await ref({ sessionToken: 'token-one' });
    expect(await ref({ sessionToken: 'token-one', accountId: 'another-account' })).toBe(first);
    expect(await ref({ sessionToken: 'token-two' })).not.toBe(first);
    expect(first).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(first).not.toContain('token');
    // Not the value the sessions table is keyed on.
    const { createHash } = await import('node:crypto');
    expect(createHash('sha256').update('token-one').digest('base64url').startsWith(first)).toBe(false);
    expect(createHash('sha256').update('token-one').digest('hex').startsWith(first)).toBe(false);
  });

  test('reports the signed-in person\'s own name, and leaves the field out when there is none', async () => {
    const principal = boardPrincipal({ accountId: 'coach-account', role: 'coach' });
    const ask = async () => {
      mockResolvePrincipal.mockResolvedValueOnce(principal);
      const response = await POST(new NextRequest('https://ppbf.example/api/pilot/auth/session', { method: 'POST' }));
      return await response.json() as Record<string, unknown>;
    };

    mockReadDisplayName.mockResolvedValueOnce('Test Coach');
    expect((await ask()).display_name).toBe('Test Coach');
    expect(mockReadDisplayName).toHaveBeenLastCalledWith(principal);

    mockReadDisplayName.mockResolvedValueOnce(null);
    expect(Object.keys(await ask())).not.toContain('display_name');
  });

  test('a session still on the starting PIN gets no name, and none is read', async () => {
    mockReadDisplayName.mockResolvedValue('ZZ-TEST Athlete');
    mockResolvePrincipal.mockResolvedValueOnce(boardPrincipal({
      accountId: 'athlete-account',
      role: 'athlete',
      athleteId: 'athlete-1',
      authProvider: 'ppbf_local',
      pinAuthPermitted: true,
      mustChangePin: true,
    }));

    const response = await POST(new NextRequest('https://ppbf.example/api/pilot/auth/session', { method: 'POST' }));
    const payload = await response.json() as Record<string, unknown>;

    expect(payload).toMatchObject({ authenticated: true, must_change_pin: true });
    expect(Object.keys(payload)).not.toContain('display_name');
    expect(mockReadDisplayName).not.toHaveBeenCalled();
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
