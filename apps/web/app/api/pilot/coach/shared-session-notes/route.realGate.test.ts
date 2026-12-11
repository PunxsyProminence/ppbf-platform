import { NextRequest } from 'next/server';

import { GET } from './route';
import { queryOne } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import { listAthletesWithSessionToday, listTodaySharedSessionNotes } from '@/src/server/pilot/sessionNotes';

/**
 * COACHNEED-1 PR a, review finding: route.test.ts mocks the gate, so this file
 * runs the REAL access.ts (assertActorCanAccessAthlete) against a fake
 * pilot.athletes, as assignedCoachReads.test.ts does for the one-athlete note
 * read. Readers are the same as that route: every coach of the athlete's own
 * gym, or an organization admin (issue #1480); a deleted athlete or another
 * gym's athlete is left out before any note is read.
 */

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn(), queryOne: jest.fn() }));

jest.mock('@/src/server/pilot/sessionNotes', () => ({
  listAthletesWithSessionToday: jest.fn(),
  listTodaySharedSessionNotes: jest.fn(async () => ({ notes: [], truncated: false })),
}));

const mockRequirePrincipal = jest.mocked(requirePrincipal);
const mockQueryOne = jest.mocked(queryOne);
const mockCandidates = jest.mocked(listAthletesWithSessionToday);
const mockListNotes = jest.mocked(listTodaySharedSessionNotes);

const athletes = [
  { organization_id: 'org-1', athlete_id: 'ath-assigned', coach_id: 'coach-1', deleted_at: null as string | null },
  { organization_id: 'org-1', athlete_id: 'ath-unassigned', coach_id: 'coach-other', deleted_at: null as string | null },
  { organization_id: 'org-1', athlete_id: 'ath-deleted', coach_id: 'coach-1', deleted_at: '2026-12-01T00:00:00Z' as string | null },
  { organization_id: 'org-2', athlete_id: 'ath-elsewhere', coach_id: 'coach-elsewhere', deleted_at: null as string | null },
];

function principal(role: string) {
  return {
    accountId: 'coach-1', role, organizationId: 'org-1', athleteId: null,
    sessionToken: 'token', authProvider: 'microsoft',
  } as never;
}

beforeEach(() => {
  mockQueryOne.mockImplementation((async (sql: string, params: string[]) => {
    const text = sql.replace(/\s+/g, ' ');
    if (!text.includes('from pilot.athletes') || !text.includes('deleted_at is null')) {
      throw new Error(`unexpected SQL: ${text}`);
    }
    const [athleteId, organizationId] = params;
    const hit = athletes.find((row) => row.athlete_id === athleteId && row.organization_id === organizationId
      && row.deleted_at === null);
    return hit ? { athlete_id: hit.athlete_id } : null;
  }) as never);
  // The candidate read is per organization in the real code; another gym's id
  // is included here only to prove the gate refuses it.
  mockCandidates.mockResolvedValue(['ath-assigned', 'ath-unassigned', 'ath-deleted', 'ath-elsewhere']);
});

afterEach(() => jest.clearAllMocks());

const request = () => new NextRequest('http://localhost/api/pilot/coach/shared-session-notes');

describe('COACHNEED-1 PR a: the real gate on the shared session notes route', () => {
  test.each(['coach', 'organization_admin', 'admin'])('a %s reads every live athlete of their own gym, and no other', async (role) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal(role));

    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(mockListNotes).toHaveBeenCalledWith('org-1', ['ath-assigned', 'ath-unassigned'], 25, expect.any(Date));
  });

  test.each(['platform_owner', 'board', 'parent', 'athlete', 'volunteer', 'staff'])('a %s is refused and nothing is read', async (role) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal(role));

    const response = await GET(request());

    expect(response.status).toBe(403);
    expect(mockCandidates).not.toHaveBeenCalled();
    expect(mockListNotes).not.toHaveBeenCalled();
  });
});
