import { NextRequest } from 'next/server';

import { POST } from './route';
import { requirePrincipal } from '@/src/server/pilot/http';
import { startAthleteOnTrack, TrackBlockWeeksNeededError } from '@/src/server/pilot/athleteTrackStart';
import { ValidationError } from '@/src/server/pilot/errors';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import type { PilotRole } from '@/src/server/pilot/contracts';

// Start an athlete on a class plan (lane W6-TRK, TRK-2): the same author roles
// as the development-blocks route, the organization of the principal only, a
// hidden 404 for an athlete the module will not reach, and the tick read only
// as a real boolean. The real jsonError stays in play so the status mapping is
// exercised; the write itself is covered against a real database in
// athleteTrackStart.pg.test.ts.
jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});
jest.mock('@/src/server/pilot/athleteTrackStart', () => ({
  ...jest.requireActual('@/src/server/pilot/athleteTrackStart'),
  startAthleteOnTrack: jest.fn(),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockStart = startAthleteOnTrack as jest.Mock;

afterEach(() => jest.clearAllMocks());

function principal(role: PilotRole, organizationId = 'org-1'): PilotPrincipal {
  return { accountId: 'acct-1', role, organizationId, athleteId: null, sessionToken: 't', authProvider: 'microsoft' } as PilotPrincipal;
}

function post(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/pilot/coach/class-plans/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const valid = { athlete_id: ' ath-1 ', track_id: ' trk_1 ', starts_on: ' 2026-12-01 ' };
const started = { created: true, track_id: 'trk_1', track_name: 'Plan', blocks: [] };

describe('POST /api/pilot/coach/class-plans/start: who may start', () => {
  it.each(['coach', 'organization_admin', 'admin'] as PilotRole[])('admits %s', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal(role));
    mockStart.mockResolvedValue(started);
    expect((await POST(post(valid))).status).toBe(201);
  });

  it.each(['athlete', 'parent', 'volunteer', 'staff', 'platform_owner', 'board'] as PilotRole[])(
    'refuses %s before reading the body or writing anything',
    async (role) => {
      mockRequirePrincipal.mockResolvedValue(principal(role));
      expect((await POST(post(valid))).status).toBe(403);
      expect(mockStart).not.toHaveBeenCalled();
    },
  );
});

describe('POST /api/pilot/coach/class-plans/start: what it passes and returns', () => {
  it('passes the principal as the actor, trims the fields and never reads an organization_id from the body', async () => {
    const coach = principal('coach', 'org-7');
    mockRequirePrincipal.mockResolvedValue(coach);
    mockStart.mockResolvedValue(started);
    await POST(post({ ...valid, organization_id: 'other-org' }));
    expect(mockStart).toHaveBeenCalledWith({
      actor: coach,
      athleteId: 'ath-1',
      trackId: 'trk_1',
      startsOn: '2026-12-01',
      loadTickAcknowledged: false,
    });
  });

  it('reads the tick only as a real true', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    mockStart.mockResolvedValue(started);
    await POST(post({ ...valid, load_tick: true }));
    await POST(post({ ...valid, load_tick: 'true' }));
    await POST(post({ ...valid, load_tick: 1 }));
    expect(mockStart.mock.calls.map((call) => call[0].loadTickAcknowledged)).toEqual([true, false, false]);
  });

  it('answers 201 for a new start and 200 for one that already existed', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    mockStart.mockResolvedValueOnce({ ...started, created: true });
    mockStart.mockResolvedValueOnce({ ...started, created: false });
    expect((await POST(post(valid))).status).toBe(201);
    const again = await POST(post(valid));
    expect(again.status).toBe(200);
    expect(again.headers.get('Cache-Control')).toBe('no-store');
    expect((await again.json()).created).toBe(false);
  });

  it('answers a hidden 404 when the module will not reach the athlete', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    mockStart.mockResolvedValue(null);
    const response = await POST(post(valid));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Athlete not found in this organization.' });
  });

  it('refuses a missing athlete, a body that is not JSON and one that is not an object, before the module', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    expect((await POST(post({ track_id: 'trk_1', starts_on: '2026-12-01' }))).status).toBe(400);
    expect((await POST(post('not json'))).status).toBe(400);
    expect((await POST(post('[1,2]'))).status).toBe(400);
    expect((await POST(post('null'))).status).toBe(400);
    expect(mockStart).not.toHaveBeenCalled();
  });

  it('lets the module\'s own refusals through with their message', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    mockStart.mockRejectedValue(new ValidationError('This class plan cannot be started on an athlete.', 'TRACK_NOT_STARTABLE'));
    const response = await POST(post(valid));
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain('cannot be started');
  });
});

describe('POST /api/pilot/coach/class-plans/start: typed weeks (STARTWEEKS-1)', () => {
  it('passes block_weeks through as whole numbers only', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    mockStart.mockResolvedValue(started);
    await POST(post({ ...valid, block_weeks: { trb_1: 3 } }));
    expect(mockStart.mock.calls[0][0].blockWeeks).toEqual({ trb_1: 3 });
  });

  it.each([{ trb_1: '3' }, { trb_1: 2.5 }, { trb_1: null }, [3], 'x', null])('refuses block_weeks %j before the module', async (bad) => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    expect((await POST(post({ ...valid, block_weeks: bad }))).status).toBe(400);
    expect(mockStart).not.toHaveBeenCalled();
  });

  it('returns the uncounted blocks with the refusal', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    const blocks = [{ track_block_id: 'trb_1', block_order: 1, title: 'Anatomical adaptation block' }];
    mockStart.mockRejectedValue(new TrackBlockWeeksNeededError('Type the weeks.', blocks));
    const response = await POST(post(valid));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Type the weeks.', code: 'TRACK_BLOCK_WITHOUT_WEEKS', blocks_needing_weeks: blocks });
  });
});
