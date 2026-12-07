import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { NotFoundError } from '@/src/server/pilot/errors';
import { query } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import {
  listIndependentExecutions,
  markIndependentExecution,
  withdrawIndependentExecution,
} from '@/src/server/pilot/independentExecutions';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import type { PilotRole } from '@/src/server/pilot/contracts';

/**
 * Lane SKILL-1, PR SKILL-1b: who may read and write independent-execution
 * marks through the route. requireRole and jsonError are real; the session,
 * the athlete-record access rule and the module are faked so each test names
 * exactly which gate answered. The module's own rules (and the table's guard)
 * are proved in independentExecutions.pg.test.ts.
 */

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, assertActorCanAccessAthlete: jest.fn() };
});

jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));

jest.mock('@/src/server/pilot/achievements', () => {
  const actual = jest.requireActual('@/src/server/pilot/achievements');
  return { ...actual, getStaffAuthorName: jest.fn(async () => 'Coach Oak') };
});

jest.mock('@/src/server/pilot/independentExecutions', () => {
  const actual = jest.requireActual('@/src/server/pilot/independentExecutions');
  return {
    ...actual,
    listIndependentExecutions: jest.fn(),
    markIndependentExecution: jest.fn(),
    withdrawIndependentExecution: jest.fn(),
  };
});

const mockPrincipal = requirePrincipal as jest.Mock;
const mockAccess = assertActorCanAccessAthlete as jest.Mock;
const mockList = listIndependentExecutions as jest.Mock;
const mockMark = markIndependentExecution as jest.Mock;
const mockWithdraw = withdrawIndependentExecution as jest.Mock;

const URL = 'http://localhost/api/pilot/achievements/independent';

function principal(role: PilotRole): PilotPrincipal {
  return {
    accountId: `acct-${role}`,
    role,
    organizationId: 'org-1',
    athleteId: role === 'athlete' ? 'ath-1' : null,
    sessionToken: 'token',
    authProvider: 'ppbf_local',
  };
}

function getRequest(query = '?athlete_id=ath-1') {
  return new NextRequest(`${URL}${query}`);
}

function postRequest(body: unknown) {
  return new NextRequest(URL, {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

const STAFF: PilotRole[] = ['coach', 'organization_admin', 'admin'];
const FAMILY: PilotRole[] = ['athlete', 'parent'];
const NEVER: PilotRole[] = ['volunteer', 'staff', 'board', 'platform_owner'];

beforeEach(() => {
  jest.clearAllMocks();
  mockAccess.mockResolvedValue(undefined);
  mockList.mockResolvedValue([]);
  mockMark.mockResolvedValue({ mark_id: 'mark-1' });
  mockWithdraw.mockResolvedValue(undefined);
});

describe('GET /api/pilot/achievements/independent', () => {
  it.each(STAFF)('%s reads the staff shape, after the athlete-record rule', async (role) => {
    mockPrincipal.mockResolvedValue(principal(role));
    const res = await GET(getRequest());
    expect(res.status).toBe(200);
    expect(mockAccess).toHaveBeenCalledWith(expect.objectContaining({ role }), 'ath-1');
    expect(mockList).toHaveBeenCalledWith('org-1', 'ath-1', 'staff');
  });

  it.each(FAMILY)('%s reads the family shape only', async (role) => {
    mockPrincipal.mockResolvedValue(principal(role));
    const res = await GET(getRequest());
    expect(res.status).toBe(200);
    expect(mockList).toHaveBeenCalledWith('org-1', 'ath-1', 'family');
    expect(mockList).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), 'staff');
  });

  it.each(NEVER)('%s is refused before any record is read', async (role) => {
    mockPrincipal.mockResolvedValue(principal(role));
    const res = await GET(getRequest());
    expect(res.status).toBe(403);
    expect(mockAccess).not.toHaveBeenCalled();
    expect(mockList).not.toHaveBeenCalled();
  });

  it('a reader the athlete-record rule refuses reads nothing (another family, another gym)', async () => {
    mockPrincipal.mockResolvedValue(principal('parent'));
    mockAccess.mockRejectedValue(new Error('Forbidden: athlete outside actor scope'));
    const res = await GET(getRequest('?athlete_id=ath-other'));
    expect(res.status).toBe(403);
    expect(mockList).not.toHaveBeenCalled();
  });

  it('answers 400 without an athlete_id', async () => {
    mockPrincipal.mockResolvedValue(principal('coach'));
    const res = await GET(getRequest(''));
    expect(res.status).toBe(400);
    expect(mockList).not.toHaveBeenCalled();
  });
});

describe('what each reader receives (the real projection over one stored row)', () => {
  const realList = jest.requireActual('@/src/server/pilot/independentExecutions').listIndependentExecutions;
  const STORED = {
    mark_id: '6f1c1e9a-1111-4222-8333-944444444444',
    drill_id: 'drill-v2',
    lineage_id: 'lineage-1',
    drill_name: 'Jab-cross',
    performed_on: '2026-12-01',
    evidence_kind: 'session',
    session_id: 'sess-1',
    attempt_id: null,
    note: 'No cue, full round.',
    marked_by_account_id: 'acct-coach-oak',
    marked_by_role: 'coach',
    marked_at: '2026-12-02T15:00:00.000Z',
  };
  const ID_VALUES = [STORED.mark_id, STORED.drill_id, STORED.lineage_id, STORED.session_id, STORED.marked_by_account_id];

  beforeEach(() => {
    mockList.mockImplementation(realList);
    (query as jest.Mock).mockResolvedValue([STORED]);
  });

  it.each(FAMILY)('%s gets drill, day, how it was seen, the note and the coach name -- no id of any kind', async (role) => {
    mockPrincipal.mockResolvedValue(principal(role));
    const res = await GET(getRequest());
    const body = await res.json();
    expect(body.items).toEqual([{
      drill_name: 'Jab-cross',
      performed_on: '2026-12-01',
      evidence_kind: 'session',
      note: 'No cue, full round.',
      marked_by_name: 'Coach Oak',
    }]);
    const text = JSON.stringify(body);
    for (const id of ID_VALUES) expect(text).not.toContain(id);
  });

  it.each(STAFF)('%s gets the ids a coach acts on', async (role) => {
    mockPrincipal.mockResolvedValue(principal(role));
    const body = await (await GET(getRequest())).json();
    expect(body.items[0]).toMatchObject({ mark_id: STORED.mark_id, session_id: 'sess-1', attempt_id: null });
    expect(JSON.stringify(body)).not.toContain('acct-coach-oak');
  });
});

describe('POST /api/pilot/achievements/independent', () => {
  const markBody = {
    athlete_id: 'ath-1',
    drill_id: 'drill-1',
    performed_on: '2026-12-01',
    evidence_kind: 'note',
    note: 'Ran it start to finish without a cue.',
  };

  it.each(STAFF)('%s marks, as the signed-in account, after the athlete-record rule', async (role) => {
    mockPrincipal.mockResolvedValue(principal(role));
    const res = await POST(postRequest({
      ...markBody,
      // A writer named in the body is ignored.
      organization_id: 'org-2',
      account_id: 'acct-someone-else',
      role: 'coach',
    }));
    expect(res.status).toBe(201);
    expect(mockAccess).toHaveBeenCalledWith(expect.objectContaining({ role }), 'ath-1');
    expect(mockMark).toHaveBeenCalledWith(
      { organizationId: 'org-1', accountId: `acct-${role}`, role },
      expect.objectContaining({ athleteId: 'ath-1', drillId: 'drill-1', performedOn: '2026-12-01', evidenceKind: 'note' }),
    );
    expect(mockWithdraw).not.toHaveBeenCalled();
  });

  it.each([...FAMILY, ...NEVER])('%s may not mark or withdraw', async (role) => {
    mockPrincipal.mockResolvedValue(principal(role));
    const marked = await POST(postRequest(markBody));
    const withdrawn = await POST(postRequest({ athlete_id: 'ath-1', withdraw: true, mark_id: 'm', reason: 'r' }));
    expect(marked.status).toBe(403);
    expect(withdrawn.status).toBe(403);
    expect(mockAccess).not.toHaveBeenCalled();
    expect(mockMark).not.toHaveBeenCalled();
    expect(mockWithdraw).not.toHaveBeenCalled();
  });

  it('a coach the athlete-record rule refuses writes nothing', async () => {
    mockPrincipal.mockResolvedValue(principal('coach'));
    mockAccess.mockRejectedValue(new NotFoundError('Athlete not found.'));
    const res = await POST(postRequest(markBody));
    expect(res.status).toBe(404);
    expect(mockMark).not.toHaveBeenCalled();
  });

  it('withdraw: true withdraws with the mark id and reason, and marks nothing', async () => {
    mockPrincipal.mockResolvedValue(principal('coach'));
    const res = await POST(postRequest({ athlete_id: 'ath-1', withdraw: true, mark_id: 'mark-1', reason: 'Wrong athlete.' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, withdrawn: true });
    expect(mockWithdraw).toHaveBeenCalledWith(
      { organizationId: 'org-1', accountId: 'acct-coach', role: 'coach' },
      { athleteId: 'ath-1', markId: 'mark-1', reason: 'Wrong athlete.' },
    );
    expect(mockMark).not.toHaveBeenCalled();
  });

  it.each(['null', '[]', '"text"', 'not json'])('a body of %s answers 400, not 500', async (raw) => {
    mockPrincipal.mockResolvedValue(principal('coach'));
    const res = await POST(postRequest(raw));
    expect(res.status).toBe(400);
    expect(mockMark).not.toHaveBeenCalled();
  });
});
