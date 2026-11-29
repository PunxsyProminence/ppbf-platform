import { NextRequest } from 'next/server';

import { DELETE, GET, POST } from './route';
import { requirePrincipal } from '@/src/server/pilot/http';
import { getAthletePlanProgress } from '@/src/server/pilot/athletePlanProgress';
import { markTrackSession, unmarkTrackSession } from '@/src/server/pilot/athleteTrackProgress';
import { ValidationError } from '@/src/server/pilot/errors';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import type { PilotRole } from '@/src/server/pilot/contracts';

// The coach's marks on a started class plan (lane W6-TRK, TRK-5): the same
// author roles as the development-blocks route, the organization of the
// principal only, a hidden 404 for a block the module will not reach, and the
// module's own refusals shown as written. The real jsonError stays in play so
// the status mapping is exercised; the writes themselves are covered against a
// real database in athleteTrackProgress.pg.test.ts.
jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});
jest.mock('@/src/server/pilot/athletePlanProgress', () => ({ getAthletePlanProgress: jest.fn() }));
jest.mock('@/src/server/pilot/athleteTrackProgress', () => ({
  markTrackSession: jest.fn(),
  unmarkTrackSession: jest.fn(),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockMark = markTrackSession as jest.Mock;
const mockUnmark = unmarkTrackSession as jest.Mock;
const mockProgress = getAthletePlanProgress as jest.Mock;

afterEach(() => jest.clearAllMocks());

function principal(role: PilotRole, organizationId = 'org-1'): PilotPrincipal {
  return { accountId: 'acct-1', role, organizationId, athleteId: null, sessionToken: 't', authProvider: 'microsoft' } as PilotPrincipal;
}

function request(method: 'POST' | 'DELETE', body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/pilot/coach/class-plans/progress', {
    method,
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const markBody = { block_id: ' blk-1 ', block_session_id: ' tbs_1 ', state: 'done', marked_on: '2026-01-15', issue_id: '' };
const aMark = { block_id: 'blk-1', block_session_id: 'tbs_1', state: 'done', marked_on: '2026-01-15', issue_id: null, updated_at: 't' };

describe('POST and DELETE /api/pilot/coach/class-plans/progress: who may', () => {
  it.each(['coach', 'organization_admin', 'admin'] as PilotRole[])('admits %s', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal(role));
    mockMark.mockResolvedValue(aMark);
    mockUnmark.mockResolvedValue({ removed: true });
    expect((await POST(request('POST', markBody))).status).toBe(200);
    expect((await DELETE(request('DELETE', markBody))).status).toBe(200);
  });

  it.each(['athlete', 'parent', 'volunteer', 'staff', 'platform_owner', 'board'] as PilotRole[])(
    'refuses %s before reading the body or writing anything',
    async (role) => {
      mockRequirePrincipal.mockResolvedValue(principal(role));
      expect((await POST(request('POST', markBody))).status).toBe(403);
      expect((await DELETE(request('DELETE', markBody))).status).toBe(403);
      expect(mockMark).not.toHaveBeenCalled();
      expect(mockUnmark).not.toHaveBeenCalled();
    },
  );
});

describe('POST: marking', () => {
  it('passes the principal as the actor, trims the fields, turns a blank issue into none and never reads an organization_id', async () => {
    const coach = principal('coach', 'org-7');
    mockRequirePrincipal.mockResolvedValue(coach);
    mockMark.mockResolvedValue(aMark);
    const response = await POST(request('POST', { ...markBody, organization_id: 'other-org' }));
    expect(mockMark).toHaveBeenCalledWith({
      actor: coach,
      blockId: 'blk-1',
      blockSessionId: 'tbs_1',
      state: 'done',
      markedOn: '2026-01-15',
      issueId: null,
    });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ ok: true, mark: aMark });
  });

  it('passes an issued workout reference through when one is given', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    mockMark.mockResolvedValue(aMark);
    await POST(request('POST', { ...markBody, issue_id: '00000000-0000-4000-8000-000000000001' }));
    expect(mockMark.mock.calls[0][0].issueId).toBe('00000000-0000-4000-8000-000000000001');
  });

  it('answers a hidden 404 when the module will not reach the block', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    mockMark.mockResolvedValue(null);
    const response = await POST(request('POST', markBody));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Block not found in this organization.' });
  });

  it('refuses a body that is not JSON or not an object, before the module', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    expect((await POST(request('POST', 'not json'))).status).toBe(400);
    expect((await POST(request('POST', '[1]'))).status).toBe(400);
    expect((await POST(request('POST', 'null'))).status).toBe(400);
    expect(mockMark).not.toHaveBeenCalled();
  });

  it('shows the module\'s own refusals as written', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    mockMark.mockRejectedValue(new ValidationError('That session is not one of this block\'s sessions.', 'SESSION_NOT_IN_BLOCK'));
    const response = await POST(request('POST', markBody));
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain('not one of this block');
  });
});

describe('DELETE: taking a mark back', () => {
  it('passes the principal as the actor and says whether anything was removed', async () => {
    const admin = principal('admin', 'org-9');
    mockRequirePrincipal.mockResolvedValue(admin);
    mockUnmark.mockResolvedValueOnce({ removed: true });
    mockUnmark.mockResolvedValueOnce({ removed: false });
    expect(await (await DELETE(request('DELETE', markBody))).json()).toEqual({ ok: true, removed: true });
    expect(await (await DELETE(request('DELETE', markBody))).json()).toEqual({ ok: true, removed: false });
    expect(mockUnmark).toHaveBeenCalledWith({ actor: admin, blockId: 'blk-1', blockSessionId: 'tbs_1' });
  });

  it('answers a hidden 404 when the module will not reach the block', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    mockUnmark.mockResolvedValue(null);
    expect((await DELETE(request('DELETE', markBody))).status).toBe(404);
  });

  it('refuses a body that is not JSON, before the module', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    expect((await DELETE(request('DELETE', 'nope'))).status).toBe(400);
    expect(mockUnmark).not.toHaveBeenCalled();
  });
});

function get(query: string): NextRequest {
  return new NextRequest(`http://localhost/api/pilot/coach/class-plans/progress${query}`);
}

describe('GET: where an athlete is in their plans', () => {
  it.each(['coach', 'organization_admin', 'admin'] as PilotRole[])('admits %s', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal(role));
    mockProgress.mockResolvedValue({ athlete_id: 'ath-1', plans: [] });
    expect((await GET(get('?athlete_id=ath-1'))).status).toBe(200);
  });

  it.each(['athlete', 'parent', 'volunteer', 'staff', 'platform_owner', 'board'] as PilotRole[])(
    'refuses %s before reading anything',
    async (role) => {
      mockRequirePrincipal.mockResolvedValue(principal(role));
      expect((await GET(get('?athlete_id=ath-1'))).status).toBe(403);
      expect(mockProgress).not.toHaveBeenCalled();
    },
  );

  it('passes the principal as the actor with the trimmed athlete id, and returns the read as it is, uncached', async () => {
    const coach = principal('coach', 'org-7');
    mockRequirePrincipal.mockResolvedValue(coach);
    const progress = { athlete_id: 'ath-1', plans: [{ track_id: 'trk_1', next: null }] };
    mockProgress.mockResolvedValue(progress);
    const response = await GET(get('?athlete_id=%20ath-1%20&organization_id=other-org'));
    expect(mockProgress).toHaveBeenCalledWith(coach, 'ath-1', null);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ ok: true, ...progress });
  });

  it('forwards a trimmed track_id so only that plan\'s starts are read, whichever version each was started on', async () => {
    const coach = principal('coach', 'org-7');
    mockRequirePrincipal.mockResolvedValue(coach);
    mockProgress.mockResolvedValue({ athlete_id: 'ath-1', plans: [] });
    await GET(get('?athlete_id=ath-1&track_id=%20trk_1%20'));
    expect(mockProgress).toHaveBeenCalledWith(coach, 'ath-1', 'trk_1');
  });

  it('asks for an athlete when none is named, before the module', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    expect((await GET(get(''))).status).toBe(400);
    expect((await GET(get('?athlete_id=%20'))).status).toBe(400);
    expect(mockProgress).not.toHaveBeenCalled();
  });

  it('answers a hidden 404 when the module will not reach the athlete', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    mockProgress.mockResolvedValue(null);
    const response = await GET(get('?athlete_id=ath-9'));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Athlete not found in this organization.' });
  });
});
