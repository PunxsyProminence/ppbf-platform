import { NextRequest } from 'next/server';

import { GET } from './route';
import { query, queryOne } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import { sweepInactiveSessionsOnRead } from '@/src/server/pilot/sessionAutoClose';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

// The lazy auto-close sweep is faked here: its rule has its own real-Postgres
// suite (sessionAutoClose.pg.test.ts). What this file pins is WHEN the route
// runs it -- after authorization, before the read -- and for whose organization.
jest.mock('@/src/server/pilot/sessionAutoClose', () => ({
  sweepInactiveSessionsOnRead: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

// The db layer is the mock boundary, NOT the access module: these tests run
// the real requireRole and assertActorCanAccessAthlete, so what they pin is
// the route's actual authorization, not a stub of it. queryOne answers the
// org-membership lookup (a coach's reach is the whole gym since issue #1480,
// so coaches and admins share it); query answers the sessions read.
jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;
const mockSweep = sweepInactiveSessionsOnRead as jest.Mock;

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

function listRequest(athleteId?: string) {
  const search = athleteId === undefined ? '' : `?athlete_id=${encodeURIComponent(athleteId)}`;
  return new NextRequest(`http://localhost/api/pilot/sessions/list${search}`);
}

describe('GET /api/pilot/sessions/list', () => {
  test('401 when unauthenticated', async () => {
    mockRequirePrincipal.mockRejectedValueOnce(new Error('Unauthorized'));
    const res = await GET(listRequest('ath-1'));
    expect(res.status).toBe(401);
  });

  test('400 when athlete_id is missing', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    const res = await GET(listRequest());
    expect(res.status).toBe(400);
  });

  test.each(['parent', 'board', 'staff', 'volunteer', 'platform_owner'] as const)(
    'role %s cannot list training sessions',
    async (role) => {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role }));
      const res = await GET(listRequest('ath-1'));
      expect(res.status).toBe(403);
      expect(mockQuery).not.toHaveBeenCalled();
    },
  );

  test('a coach of the athlete\'s gym gets the sessions, scoped to their own organization in SQL', async () => {
    // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym.
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    // The organization lookup finds a live athlete of this gym.
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    const rows = [
      { session_id: 's-2', athlete_id: 'ath-1', date: '2026-08-12', rpe: 7, notes: 'n', completed_flag: true },
      { session_id: 's-1', athlete_id: 'ath-1', date: '2026-08-10', rpe: 5, notes: 'n', completed_flag: true },
    ];
    mockQuery.mockResolvedValueOnce(rows);

    const res = await GET(listRequest('ath-1'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: rows });

    // The access check carries the athlete AND the organization, and nothing
    // about which coach is asking.
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
    expect(mockQueryOne).toHaveBeenCalledWith(
      expect.stringContaining('organization_id = $2'),
      ['ath-1', 'org-1'],
    );
    expect(String(mockQueryOne.mock.calls[0][0])).not.toContain('coach_id');
    // The sessions read is pinned to the principal's organization -- a
    // session from another organization cannot match this predicate, so
    // foreign-org sessions can never appear in the response.
    const [sessionsSql, sessionsParams] = mockQuery.mock.calls[0];
    expect(String(sessionsSql)).toContain('organization_id = $1');
    // Now carries a bounded default (limit 200, offset 0) instead of an
    // unbounded SELECT * -- see entities.ts#getSessionsByAthlete.
    expect(sessionsParams).toEqual(['org-1', 'ath-1', 200, 0]);
  });

  test('an explicit limit is passed through and clamped to the max', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([]);

    const req = new NextRequest('http://localhost/api/pilot/sessions/list?athlete_id=ath-1&limit=999999');
    const res = await GET(req);

    expect(res.status).toBe(200);
    const [, sessionsParams] = mockQuery.mock.calls[0];
    expect(sessionsParams).toEqual(['org-1', 'ath-1', 500, 0]);
  });

  test('an invalid limit is rejected with 400 before any sessions read', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));

    const req = new NextRequest('http://localhost/api/pilot/sessions/list?athlete_id=ath-1&limit=-1');
    const res = await GET(req);

    expect(res.status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('a coach asking for an athlete outside their gym is refused before any sessions read', async () => {
    // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym -- and
    // no further. The organization lookup finds no such live athlete here.
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce(null);

    const res = await GET(listRequest('ath-other-org'));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Forbidden: athlete does not belong to organization' });
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('a same-gym coach with no assignment and no coverage gets the sessions', async () => {
    // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym. One
    // organization lookup decides; no coverage lookup follows.
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-unassigned' });
    mockQuery.mockResolvedValueOnce([]);

    const res = await GET(listRequest('ath-unassigned'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [] });
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
  });

  test('an organization admin is refused a cross-organization athlete_id', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin', accountId: 'acct-admin-1' }));
    // The org-membership lookup finds no such athlete in this organization.
    mockQueryOne.mockResolvedValueOnce(null);

    const res = await GET(listRequest('ath-other-org'));
    expect(res.status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('an athlete cannot read another athlete\'s sessions', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-self' }));
    const res = await GET(listRequest('ath-someone-else'));
    expect(res.status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });
});

describe('GET /api/pilot/sessions/list sweeps inactive sessions before it reads', () => {
  test("sweeps the caller's organization once, after the access check and before the sessions read", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    const order: string[] = [];
    mockQueryOne.mockImplementationOnce(async () => { order.push('access'); return { athlete_id: 'ath-1' }; });
    mockSweep.mockImplementationOnce(async () => { order.push('sweep'); });
    mockQuery.mockImplementationOnce(async () => { order.push('read'); return []; });

    const res = await GET(listRequest('ath-1'));

    expect(res.status).toBe(200);
    expect(mockSweep).toHaveBeenCalledTimes(1);
    expect(mockSweep).toHaveBeenCalledWith('org-1');
    expect(order).toEqual(['access', 'sweep', 'read']);
  });

  test('a refused caller never triggers a sweep', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-self' }));
    const res = await GET(listRequest('ath-someone-else'));
    expect(res.status).toBe(403);
    expect(mockSweep).not.toHaveBeenCalled();
  });

  test('an invalid request never triggers a sweep', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    const res = await GET(listRequest());
    expect(res.status).toBe(400);
    expect(mockSweep).not.toHaveBeenCalled();
  });
});

/*
 * #1558 item three: the athlete reads named fields, never the storage row.
 * Nothing on pilot.sessions is staff-only today; this is so a column added
 * later reaches the athlete only when somebody decides it should. The row
 * below carries organization_id and a column no list names; neither may come
 * out. Staff keep the row.
 */
describe('what an athlete receives from the sessions read', () => {
  const STORED = {
    organization_id: 'org-1', session_id: 'sess-1', athlete_id: 'ATH-1', date: '2026-10-01', rpe: 6,
    rpe_method: 'athlete_post_session_self_report', duration_minutes: 75, notes: 'Hands up.', completed_flag: true,
    created_at: '2026-10-01T17:00:00.000Z', updated_at: '2026-10-01T19:00:00.000Z',
    checked_out_at: '2026-10-01T19:00:00.000Z', close_method: 'athlete_check_out',
    last_activity_at: '2026-10-01T18:55:00.000Z', inactivity_minutes: null,
    a_column_added_later: 'must not reach the athlete',
  };
  const FAMILY = {
    session_id: 'sess-1', athlete_id: 'ATH-1', date: '2026-10-01', rpe: 6,
    rpe_method: 'athlete_post_session_self_report', duration_minutes: 75, notes: 'Hands up.', completed_flag: true,
    created_at: '2026-10-01T17:00:00.000Z', updated_at: '2026-10-01T19:00:00.000Z',
    checked_out_at: '2026-10-01T19:00:00.000Z', close_method: 'athlete_check_out',
    last_activity_at: '2026-10-01T18:55:00.000Z', inactivity_minutes: null,
  };

  test('the athlete gets exactly the named fields', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'athlete', accountId: 'acct-ath-1', athleteId: 'ATH-1' }));
    mockQueryOne.mockResolvedValue({ athlete_id: 'ATH-1' });
    mockQuery.mockResolvedValue([STORED]);

    const response = await GET(new NextRequest('http://localhost/api/pilot/sessions/list?athlete_id=ATH-1'));
    const raw = await response.text();

    expect(response.status).toBe(200);
    expect(JSON.parse(raw)).toEqual({ items: [FAMILY] });
    expect(raw).not.toContain('org-1');
    expect(raw).not.toContain('a_column_added_later');
  });

  test('a coach gets the row as the database returned it', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'coach' }));
    mockQueryOne.mockResolvedValue({ athlete_id: 'ATH-1' });
    mockQuery.mockResolvedValue([STORED]);

    const body = await (await GET(new NextRequest('http://localhost/api/pilot/sessions/list?athlete_id=ATH-1'))).json();

    expect(body).toEqual({ items: [STORED] });
  });

  // CAPS-1 (19E-F1): the training card's totals, opt-in.
  test('summary=1 adds the completed count, total count and earliest date for the checked athlete and org', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1' }) // access check
      .mockResolvedValueOnce({ completed_count: '240', total_count: '251', first_session_date: '2025-03-04' });
    const rows = [{ session_id: 's-2', athlete_id: 'ath-1', date: '2026-08-12', rpe: 7, notes: 'n', completed_flag: true }];
    mockQuery.mockResolvedValueOnce(rows);

    const res = await GET(new NextRequest('http://localhost/api/pilot/sessions/list?athlete_id=ath-1&limit=60&summary=1'));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      items: rows,
      summary: { completed_count: 240, total_count: 251, first_session_date: '2025-03-04' },
    });
    const [sql, params] = mockQueryOne.mock.calls[1];
    expect(String(sql)).toContain('organization_id = $1 and athlete_id = $2');
    expect(params).toEqual(['org-1', 'ath-1']);
    expect(mockQuery.mock.calls[0][1]).toEqual(['org-1', 'ath-1', 60, 0]);
  });

  test('an athlete with no sessions gets zero counts and a null first date', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'ath-1' })
      .mockResolvedValueOnce({ completed_count: '0', total_count: '0', first_session_date: null });
    mockQuery.mockResolvedValueOnce([]);

    const res = await GET(new NextRequest('http://localhost/api/pilot/sessions/list?athlete_id=ath-1&summary=1'));

    expect((await res.json()).summary).toEqual({ completed_count: 0, total_count: 0, first_session_date: null });
  });

  test('without summary=1 the body is exactly { items } and no aggregate runs', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([]);

    const res = await GET(listRequest('ath-1'));

    expect(await res.json()).toEqual({ items: [] });
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
  });

  test('a refused athlete never reaches the summary read', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({}));
    mockQueryOne.mockResolvedValueOnce(null);

    const res = await GET(new NextRequest('http://localhost/api/pilot/sessions/list?athlete_id=ath-x&summary=1'));

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
  });
});
