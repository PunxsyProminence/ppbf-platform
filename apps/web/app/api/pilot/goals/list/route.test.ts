import { NextRequest } from 'next/server';

import { GET } from './route';
import { query, queryOne } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
});

function principal(overrides: Partial<PilotPrincipal>): PilotPrincipal {
  return {
    accountId: 'acct-coach-1',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'ppbf_local',
    ...overrides,
  };
}

function listRequest(query_?: string) {
  return new NextRequest(`http://localhost/api/pilot/goals/list${query_ ? `?${query_}` : ''}`);
}

// getGoalsByAthlete used to run an unbounded SELECT * -- see
// entities.ts#getGoalsByAthlete. Now carries a default cap since this route
// is the function's only caller and nothing else depends on completeness.
describe('GET /api/pilot/goals/list', () => {
  test('400 when athlete_id is missing', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    const res = await GET(listRequest());
    expect(res.status).toBe(400);
  });

  test('a coach of record gets goals, bounded to the default page size', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([]);

    const res = await GET(listRequest('athlete_id=ath-1'));

    expect(res.status).toBe(200);
    const [, params] = mockQuery.mock.calls[0];
    expect(params).toEqual(['org-1', 'ath-1', 200, 0]);
  });

  // 16D-F4: the coach's SMART-goals list filters in SQL BEFORE the limit.
  test("smart_only=1: a coach's read leaves own-words rows out in SQL, so the limit counts SMART goals only", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([{ goal_id: 'g-old', goal_kind: 'smart' }]);

    const res = await GET(listRequest('athlete_id=ath-1&smart_only=1'));

    expect(res.status).toBe(200);
    expect((await res.json()).items).toEqual([{ goal_id: 'g-old', goal_kind: 'smart' }]);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toContain("goal_kind <> 'own_words'");
    expect(params).toEqual(['org-1', 'ath-1', 200, 0]);
  });

  test('without smart_only the coach read is exactly as before: no own-words filter', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([]);

    await GET(listRequest('athlete_id=ath-1'));

    // own_words is a column the coach is sent; the filter is what must not be there.
    expect(mockQuery.mock.calls[0][0]).not.toContain("'own_words'");
    expect(mockQuery.mock.calls[0][0]).not.toContain('goal_kind <>');
  });

  test('an explicit limit is clamped to the max', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([]);

    const res = await GET(listRequest('athlete_id=ath-1&limit=999999'));

    expect(res.status).toBe(200);
    const [, params] = mockQuery.mock.calls[0];
    expect(params).toEqual(['org-1', 'ath-1', 500, 0]);
  });

  test('an invalid limit is rejected with 400 before any goals read', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));

    const res = await GET(listRequest('athlete_id=ath-1&limit=-1'));

    expect(res.status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  // ATHWORK-1 (21B-F1): paging past the limit so no SMART goal drops off.
  test('offset is passed through to the page read, with smart_only', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([]);

    const res = await GET(listRequest('athlete_id=ath-1&smart_only=1&offset=200'));

    expect(res.status).toBe(200);
    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toContain("goal_kind <> 'own_words'");
    expect(params).toEqual(['org-1', 'ath-1', 200, 200]);
  });

  test('a guardian read also honours offset and stays SMART-only', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'parent', accountId: 'acct-p' }));
    mockQueryOne.mockResolvedValue({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([]);

    await GET(listRequest('athlete_id=ath-1&offset=200'));

    const call = mockQuery.mock.calls.find(([sql]) => String(sql).includes('pilot.goals'));
    expect(call?.[0]).toContain("goal_kind <> 'own_words'");
    expect(call?.[1]).toEqual(['org-1', 'ath-1', 200, 200]);
  });

  test.each(['-1', 'abc', '1.5', ''])('an invalid offset %p is 400 before any read', async (bad) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));

    const res = await GET(listRequest(`athlete_id=ath-1&offset=${bad}`));

    expect(res.status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });
});
