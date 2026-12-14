import { NextRequest } from 'next/server';

import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { listRecentSparringEntries, SPARRING_CORRECTABLE_KINDS, SPARRING_ENTRY_KINDS } from '@/src/server/pilot/formulas/repository';
import { queryOne } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import { assertShadowRuntimeReadiness } from '@/src/server/pilot/shadowReadiness';
import * as route from './route';

/**
 * GET on the observations route: the list behind the sparring page's "Fix a
 * number" (lane L50). Same two gates as POST, in the same order, and an
 * enumerated projection -- no source reference or idempotency key leaves.
 * The SQL itself is proved against Postgres in
 * src/server/pilot/formulaSparringCorrection.pg.test.ts.
 */

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});
jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, assertActorCanAccessAthlete: jest.fn() };
});
jest.mock('@/src/server/pilot/shadowReadiness', () => ({
  assertShadowRuntimeReadiness: jest.fn(),
}));
jest.mock('@/src/server/pilot/formulas/repository', () => {
  const actual = jest.requireActual('@/src/server/pilot/formulas/repository');
  return { ...actual, listRecentSparringEntries: jest.fn() };
});
jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
  withTransaction: jest.fn(),
}));

const mockRequirePrincipal = jest.mocked(requirePrincipal);
const mockAssertAccess = jest.mocked(assertActorCanAccessAthlete);
const mockReadiness = jest.mocked(assertShadowRuntimeReadiness);
const mockList = jest.mocked(listRecentSparringEntries);
const mockQueryOne = jest.mocked(queryOne);

function principal(overrides: Partial<PilotPrincipal> = {}): PilotPrincipal {
  return {
    accountId: 'athlete-account-1',
    role: 'athlete',
    organizationId: 'org-1',
    athleteId: 'athlete-1',
    sessionToken: 'session-token',
    authProvider: 'ppbf_local',
    ...overrides,
  };
}

function getRequest(query: string): NextRequest {
  return new NextRequest(`http://localhost/api/pilot/shadow/formulas/observations${query}`);
}

const STORED_LANDED = Object.freeze({
  observationId: 'obs-landed',
  organizationId: 'org-1',
  athleteId: 'athlete-1',
  contextId: 'sparring_1000',
  kind: 'punch_landed' as const,
  value: 5,
  unit: 'count' as const,
  dimensions: { punchType: 'Jab' },
  observedAt: '2026-10-17T15:00:00.000Z',
  source: { type: 'manual' as const, quality: 'moderate' as const, referenceId: 'digest-of-account' },
  idempotencyKey: 'sparring_1000-punch_landed',
  supersedesObservationId: null,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockRequirePrincipal.mockResolvedValue(principal());
  mockAssertAccess.mockResolvedValue(undefined as never);
  mockReadiness.mockResolvedValue(undefined as never);
  mockList.mockResolvedValue([
    { contextId: 'sparring_1000', observedAt: STORED_LANDED.observedAt, observations: [STORED_LANDED] },
  ]);
});

describe('GET /api/pilot/shadow/formulas/observations (recent sparring entries)', () => {
  test('exists: the sparring page has something to list entries from', () => {
    expect(typeof route.GET).toBe('function');
  });

  test('checks access to the named athlete, then answers an enumerated projection', async () => {
    const response = await route.GET(getRequest('?athlete_id=athlete-1'));

    expect(response.status).toBe(200);
    expect(mockAssertAccess).toHaveBeenCalledWith(principal(), 'athlete-1');
    expect(mockList).toHaveBeenCalledWith({ organizationId: 'org-1', athleteId: 'athlete-1', limit: 5 });
    expect(await response.json()).toEqual({
      ok: true,
      // No athlete row read back (the db is mocked): an unknown age is a minor.
      partner_note_allowed: false,
      entries: [{
        contextId: 'sparring_1000',
        observedAt: '2026-10-17T15:00:00.000Z',
        observations: [{
          observationId: 'obs-landed',
          kind: 'punch_landed',
          value: 5,
          unit: 'count',
          dimensions: { punchType: 'Jab' },
          observedAt: '2026-10-17T15:00:00.000Z',
        }],
      }],
    });
  });

  test('a refused athlete is never read', async () => {
    // The message assertActorCanAccessAthlete really throws (access.ts).
    mockAssertAccess.mockRejectedValue(new Error('Forbidden: coach not assigned to athlete'));

    const response = await route.GET(getRequest('?athlete_id=someone-else'));

    expect(response.status).toBe(403);
    expect(mockList).not.toHaveBeenCalled();
  });

  test('a parent is refused by role before any athlete is resolved', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'parent', athleteId: null }));

    const response = await route.GET(getRequest('?athlete_id=athlete-1'));

    expect(response.status).toBe(403);
    expect(mockAssertAccess).not.toHaveBeenCalled();
    expect(mockList).not.toHaveBeenCalled();
  });

  test('no athlete named is a bad request, not an empty list', async () => {
    const response = await route.GET(getRequest(''));

    expect(response.status).toBe(400);
    expect(mockList).not.toHaveBeenCalled();
  });

  // SPAR-2 (20H-F1, Overwatch answer A on #2552): the list gains contact
  // rounds, the rounds number filed a second time, and nothing else from the
  // entry. The SQL that applies this list is proved in
  // formulaSparringCorrection.pg.test.ts.
  test('SPAR-2: the listed kinds include contact rounds and never contact level, focus, weight or notes', () => {
    expect(SPARRING_CORRECTABLE_KINDS).toContain('contact_rounds');
    for (const kind of ['contact_level', 'focus_achieved', 'body_weight', 'recovery_notes']) {
      expect(SPARRING_CORRECTABLE_KINDS).not.toContain(kind);
    }
  });

  // SPAR-3 PR b (22F-F2; OVERWATCH GO A on #2596): the page offers "Who you
  // sparred with" only when this says so.
  describe('SPAR-3 partner_note_allowed', () => {
    const adultDob = `${new Date().getUTCFullYear() - 30}-01-01`;
    const minorDob = `${new Date().getUTCFullYear() - 15}-01-01`;
    const flag = async () => ((await (await route.GET(getRequest('?athlete_id=athlete-1'))).json()) as { partner_note_allowed: unknown }).partner_note_allowed;

    test('true for an adult athlete reading their own entries', async () => {
      mockQueryOne.mockResolvedValue({ dob: adultDob } as never);
      expect(await flag()).toBe(true);
      expect(String(mockQueryOne.mock.calls[0][0])).toContain('deleted_at is null');
      expect(mockQueryOne.mock.calls[0][1]).toEqual(['org-1', 'athlete-1']);
    });

    test('false for a minor, an unknown date of birth and no athlete row', async () => {
      for (const row of [{ dob: minorDob }, { dob: null }, null]) {
        mockQueryOne.mockResolvedValueOnce(row as never);
        expect(await flag()).toBe(false);
      }
    });

    test('false for staff and for an athlete id that is not their own, with no age read', async () => {
      for (const who of [principal({ role: 'coach', athleteId: null }), principal({ role: 'organization_admin', athleteId: null }),
        principal({ athleteId: 'athlete-2' })]) {
        mockRequirePrincipal.mockResolvedValueOnce(who);
        mockQueryOne.mockClear();
        expect(await flag()).toBe(false);
        expect(mockQueryOne).not.toHaveBeenCalled();
      }
    });

    test('the listed kinds add the partner note, which is never offered as a number', () => {
      expect(SPARRING_ENTRY_KINDS).toContain('sparring_partner_note');
      expect(SPARRING_CORRECTABLE_KINDS).not.toContain('sparring_partner_note');
    });
  });
});
