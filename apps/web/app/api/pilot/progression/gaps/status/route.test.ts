import { NextRequest } from 'next/server';

import { POST } from './route';
import { requirePrincipal } from '@/src/server/pilot/http';
import { query, queryOne, withTransaction } from '@/src/server/pilot/db';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

// TRAIN-3 PR b (22C-F8). The route's access order over a mocked database; the
// transition rules and the audit row are proven against real Postgres in
// progressionGapMove.pg.test.ts.

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});
jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn() }));
jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;
const mockQuery = query as jest.Mock;
const mockWithTransaction = withTransaction as jest.Mock;

const principal = (overrides: Partial<PilotPrincipal> = {}): PilotPrincipal => ({
  accountId: 'coach-1',
  role: 'coach',
  organizationId: 'org-1',
  athleteId: null,
  sessionToken: 'token',
  authProvider: 'microsoft',
  ...overrides,
});

const post = (body: unknown) =>
  POST(new NextRequest('http://localhost/api/pilot/progression/gaps/status', { method: 'POST', body: JSON.stringify(body) }));

const gapRow = (status = 'identified') => ({
  gap_id: 'gap-1',
  athlete_id: 'ath-1',
  gap_type: 'technique',
  gap_description: 'x',
  severity: 'medium',
  status,
  created_at: '2026-01-01T00:00:00.000Z',
});

beforeEach(() => {
  mockWithTransaction.mockImplementation((work: (c: { query: jest.Mock }) => Promise<unknown>) =>
    work({ query: jest.fn(async (...args: unknown[]) => ({ rows: (await mockQuery(...args)) ?? [] })) }),
  );
});
afterEach(() => jest.clearAllMocks());

describe('POST /api/pilot/progression/gaps/status', () => {
  test('an athlete is refused before anything is read', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    const res = await post({ gap_id: 'gap-1', athlete_id: 'ath-1', action: 'defer' });
    expect(res.status).toBe(403);
    expect(mockQueryOne).not.toHaveBeenCalled();
  });

  test('an action outside defer, complete, reopen is a 400 and reads nothing', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    const res = await post({ gap_id: 'gap-1', athlete_id: 'ath-1', action: 'delete' });
    expect(res.status).toBe(400);
    expect(mockQueryOne).not.toHaveBeenCalled();
  });

  test("another gym's gap, or one under another athlete, is hidden not-found and nothing is written", async () => {
    mockRequirePrincipal.mockResolvedValue(principal());
    mockQueryOne.mockResolvedValueOnce(null);
    expect((await post({ gap_id: 'gap-x', athlete_id: 'ath-1', action: 'defer' })).status).toBe(404);
    mockQueryOne.mockResolvedValueOnce(gapRow());
    expect((await post({ gap_id: 'gap-1', athlete_id: 'ath-other', action: 'defer' })).status).toBe(404);
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  test('a coach who cannot reach the athlete gets the same not-found, with nothing written', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockQueryOne.mockResolvedValueOnce(gapRow()); // the gap
    mockQueryOne.mockResolvedValueOnce(null); // not the coach's athlete
    const res = await post({ gap_id: 'gap-1', athlete_id: 'ath-1', action: 'defer' });
    expect(res.status).toBe(404);
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  test('an assigned coach defers an open gap', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockQueryOne.mockResolvedValueOnce(gapRow()); // the gap
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }); // assertCoachAssignedToAthlete
    mockQuery
      .mockResolvedValueOnce([gapRow()]) // read for update
      .mockResolvedValueOnce([gapRow('deferred')]); // update returning
    const res = await post({ gap_id: 'gap-1', athlete_id: 'ath-1', action: 'defer' });
    expect(res.status).toBe(200);
    expect((await res.json()).gap.status).toBe('deferred');
  });

  test('reopening a completed gap is a 409: completed is final', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal());
    mockQueryOne.mockResolvedValueOnce(gapRow('completed'));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([gapRow('completed')]);
    const res = await post({ gap_id: 'gap-1', athlete_id: 'ath-1', action: 'reopen' });
    expect(res.status).toBe(409);
  });
});
