import { NextRequest } from 'next/server';

import { GET } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { requirePrincipal } from '@/src/server/pilot/http';
import { listAthletesWithSessionToday, listTodaySharedSessionNotes } from '@/src/server/pilot/sessionNotes';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, assertActorCanAccessAthlete: jest.fn() };
});

jest.mock('@/src/server/pilot/sessionNotes', () => ({
  listAthletesWithSessionToday: jest.fn(),
  listTodaySharedSessionNotes: jest.fn(),
}));

const mockRequirePrincipal = jest.mocked(requirePrincipal);
const mockAssertAccess = jest.mocked(assertActorCanAccessAthlete);
const mockListAthletes = jest.mocked(listAthletesWithSessionToday);
const mockListNotes = jest.mocked(listTodaySharedSessionNotes);

function principal(overrides: Record<string, unknown> = {}) {
  return {
    accountId: 'coach-1',
    role: 'coach' as const,
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft' as const,
    ...overrides,
  } as never;
}

function shared(athleteId: string) {
  return {
    athlete_id: athleteId,
    athlete_name: 'Rosa Delgado',
    note: 'My left wrist is sore from yesterday.',
    session_started_at: '2026-12-11 21:05:00+00',
  };
}

function request(url = 'http://localhost/api/pilot/coach/shared-session-notes'): NextRequest {
  return new NextRequest(url);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAssertAccess.mockResolvedValue(undefined);
  mockListAthletes.mockResolvedValue([]);
  mockListNotes.mockResolvedValue({ notes: [], truncated: false });
});

// COACHNEED-1 PR a (23B-F4): the coach home's needs-you list of shared notes,
// read by exactly the readers of /api/pilot/coach/athlete-session-note.
describe('COACHNEED-1 PR a: shared session notes route', () => {
  test('a coach gets the note of an athlete they may read', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockListAthletes.mockResolvedValueOnce(['ath-1']);
    mockListNotes.mockResolvedValueOnce({ notes: [shared('ath-1')], truncated: false });

    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const payload = (await response.json()) as { sharedNotes: unknown[]; truncated: boolean };
    expect(payload.sharedNotes).toEqual([shared('ath-1')]);
    expect(payload.truncated).toBe(false);
    expect(mockListAthletes).toHaveBeenCalledWith('org-1', expect.any(Date));
    expect(mockListNotes).toHaveBeenCalledWith('org-1', ['ath-1'], 25, expect.any(Date));
  });

  test('an athlete the caller may not read is left out before any note is read', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockListAthletes.mockResolvedValueOnce(['ath-mine', 'ath-other']);
    mockAssertAccess.mockImplementation(async (_principal, athleteId) => {
      if (athleteId === 'ath-other') throw new Error('Forbidden: athlete does not belong to organization');
    });

    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(mockListNotes).toHaveBeenCalledWith('org-1', ['ath-mine'], 25, expect.any(Date));
  });

  test('every candidate is asked with the caller\'s own principal', async () => {
    const caller = principal({ accountId: 'coach-cover' });
    mockRequirePrincipal.mockResolvedValueOnce(caller);
    mockListAthletes.mockResolvedValueOnce(['ath-1', 'ath-2']);

    await GET(request());

    expect(mockAssertAccess).toHaveBeenCalledTimes(2);
    expect(mockAssertAccess).toHaveBeenCalledWith(caller, 'ath-1');
    expect(mockAssertAccess).toHaveBeenCalledWith(caller, 'ath-2');
  });

  test('a failure in the access check fails the read, never a shorter list', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockListAthletes.mockResolvedValueOnce(['ath-1', 'ath-2']);
    mockAssertAccess.mockImplementation(async (_principal, athleteId) => {
      if (athleteId === 'ath-2') throw new Error('connection terminated unexpectedly');
    });

    const response = await GET(request());

    expect(response.status).toBe(500);
    expect(mockListNotes).not.toHaveBeenCalled();
  });

  test('a rejection that is not an Error fails the read too', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockListAthletes.mockResolvedValueOnce(['ath-1']);
    mockAssertAccess.mockImplementation(async () => {
      throw 'Forbidden: not an Error object';
    });

    const response = await GET(request());

    expect(response.status).toBe(500);
    expect(mockListNotes).not.toHaveBeenCalled();
  });

  test('both reads ask about the same instant', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockListAthletes.mockResolvedValueOnce(['ath-1']);

    await GET(request());

    const asked = mockListAthletes.mock.calls[0][1];
    expect(asked).toBeInstanceOf(Date);
    expect(mockListNotes.mock.calls[0][3]).toBe(asked);
  });

  test.each(['athlete', 'parent', 'volunteer', 'platform_owner'])('the %s role is refused before anything is read', async (role) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role }));

    const response = await GET(request());

    expect(response.status).toBe(403);
    expect(mockListAthletes).not.toHaveBeenCalled();
    expect(mockListNotes).not.toHaveBeenCalled();
  });

  test.each(['coach', 'organization_admin', 'admin'])('the %s role may read', async (role) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role }));

    const response = await GET(request());

    expect(response.status).toBe(200);
  });

  test('the limit is capped and a bad one is refused', async () => {
    mockRequirePrincipal.mockResolvedValue(principal());
    mockListAthletes.mockResolvedValue(['ath-1']);

    await GET(request('http://localhost/api/pilot/coach/shared-session-notes?limit=500'));
    expect(mockListNotes).toHaveBeenLastCalledWith('org-1', ['ath-1'], 50, expect.any(Date));

    const bad = await GET(request('http://localhost/api/pilot/coach/shared-session-notes?limit=abc'));
    expect(bad.status).toBe(400);
  });

  test('more notes than the limit says so', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockListAthletes.mockResolvedValueOnce(['ath-1']);
    mockListNotes.mockResolvedValueOnce({ notes: [shared('ath-1')], truncated: true });

    const payload = (await (await GET(request())).json()) as { truncated: boolean };
    expect(payload.truncated).toBe(true);
  });

  test('the organization is the session\'s own: a query string cannot aim it at another gym', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());

    await GET(request('http://localhost/api/pilot/coach/shared-session-notes?organization_id=org-2'));

    expect(mockListAthletes).toHaveBeenCalledWith('org-1', expect.any(Date));
  });
});
