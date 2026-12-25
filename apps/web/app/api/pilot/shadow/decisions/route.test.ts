import { NextRequest } from 'next/server';

import { GET } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { requirePrincipal } from '@/src/server/pilot/http';
import { listDecisions, listDecisionTimes } from '@/src/server/pilot/shadowDecisions';
import { assertShadowRuntimeReadiness } from '@/src/server/pilot/shadowReadiness';

/**
 * SHADOW-LEDGER-1: the class screen's read (details=none) is sent no decision text, outcome or medical status.
 * The rows themselves, from the real database, are in interventionLedgerKeys.pg.test.ts. Here: which read answers,
 * and that both pass the same role and athlete checks. The role check is the real one.
 */

jest.mock('@/src/server/pilot/access', () => ({
  ...jest.requireActual('@/src/server/pilot/access'),
  assertActorCanAccessAthlete: jest.fn(),
}));
jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));
jest.mock('@/src/server/pilot/shadowReadiness', () => ({ assertShadowRuntimeReadiness: jest.fn() }));
jest.mock('@/src/server/pilot/shadowDecisions', () => ({
  ...jest.requireActual('@/src/server/pilot/shadowDecisions'),
  listDecisions: jest.fn(),
  listDecisionTimes: jest.fn(),
}));

const mockPrincipal = jest.mocked(requirePrincipal);
const mockAccess = jest.mocked(assertActorCanAccessAthlete);
const mockFull = jest.mocked(listDecisions);
const mockTimes = jest.mocked(listDecisionTimes);

const TIMES = [{ decision_id: 'dec-1', decided_at: '2026-08-10T16:00:00.000Z', status: 'active' }];
const FULL = [{ ...TIMES[0], decision_text: 'fixture decision', medical_status_on_file: 'no_record' }];
const read = (search: string) => GET(new NextRequest(`https://example.test/api/pilot/shadow/decisions${search}`));
function as(role: string) {
  mockPrincipal.mockResolvedValue({ accountId: `acct-${role}`, role, organizationId: 'org-a' } as never);
}

beforeEach(() => {
  jest.resetAllMocks();
  as('coach');
  mockAccess.mockResolvedValue(undefined as never);
  jest.mocked(assertShadowRuntimeReadiness).mockResolvedValue(undefined as never);
  mockFull.mockResolvedValue(FULL as never);
  mockTimes.mockResolvedValue(TIMES as never);
});

describe('GET /api/pilot/shadow/decisions', () => {
  test.each(['', '&details=none'])('the tables are checked before either read (%j)', async (details) => {
    jest.mocked(assertShadowRuntimeReadiness).mockRejectedValue(new Error('not ready'));
    expect((await read(`?athleteId=ath-1${details}`)).status).toBeGreaterThanOrEqual(400);
    expect(mockFull).not.toHaveBeenCalled();
    expect(mockTimes).not.toHaveBeenCalled();
  });

  test('details=none is answered by the short read, and the full one is never made', async () => {
    const response = await read('?athleteId=ath-1&details=none');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, decisions: TIMES });
    expect(mockTimes).toHaveBeenCalledWith('org-a', 'ath-1');
    expect(mockFull).not.toHaveBeenCalled();
  });

  test('without it the answer is the full one, as before', async () => {
    const response = await read('?athleteId=ath-1');
    expect(await response.json()).toEqual({ ok: true, decisions: FULL });
    expect(mockFull).toHaveBeenCalledWith('org-a', 'ath-1');
    expect(mockTimes).not.toHaveBeenCalled();
  });

  test.each(['', 'None', 'all', 'none '])('details=%j is refused, not taken for the full read', async (value) => {
    const response = await read(`?athleteId=ath-1&details=${encodeURIComponent(value)}`);
    expect(response.status).toBe(400);
    expect(mockFull).not.toHaveBeenCalled();
    expect(mockTimes).not.toHaveBeenCalled();
  });

  test.each(['', '&details=none'])('the same people may read it (%j): not a parent or an athlete, and not another coach\'s athlete', async (details) => {
    for (const role of ['coach', 'organization_admin', 'admin']) {
      as(role);
      expect((await read(`?athleteId=ath-1${details}`)).status).toBe(200);
    }
    mockFull.mockClear();
    mockTimes.mockClear();
    for (const role of ['parent', 'athlete']) {
      as(role);
      expect((await read(`?athleteId=ath-1${details}`)).status).toBe(403);
    }
    as('coach');
    mockAccess.mockRejectedValue(new Error('Forbidden: athlete is outside the caller\'s reach'));
    expect((await read(`?athleteId=ath-1${details}`)).status).toBe(403);
    expect(mockFull).not.toHaveBeenCalled();
    expect(mockTimes).not.toHaveBeenCalled();
  });
});
