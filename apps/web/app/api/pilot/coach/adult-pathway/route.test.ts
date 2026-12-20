import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import {
  confirmPathwayCheckpoint,
  getAthletePathway,
  listPathwayStages,
  pathwayAccessibleAthleteIds,
  placeAthleteOnStage,
  withdrawPathwayCheckpoint,
} from '@/src/server/pilot/adultPathway';
import { ForbiddenError, ValidationError } from '@/src/server/pilot/errors';
import { requirePrincipal } from '@/src/server/pilot/http';

/*
 * The route over adultPathway.ts. Who may reach which athlete, which stages
 * exist and when a reason is needed are proven against real rows in
 * adultPathway.pg.test.ts; with the module mocked, this file asserts what
 * only the route decides: which roles are refused before the module runs,
 * that the identity handed down is the SESSION's and never anything in the
 * body, how each action is parsed, and that people come back as names, not
 * account ids.
 */

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/achievements', () => ({
  getCoachDisplayName: jest.fn(async (_org: string, accountId: string) => `Coach ${accountId}`),
  getCoachDisplayNameOrNull: jest.fn(async (_org: string, accountId: string) => (accountId === 'acct-unnamed' ? null : `Coach ${accountId}`)),
}));

jest.mock('@/src/server/pilot/adultPathway', () => {
  const actual = jest.requireActual('@/src/server/pilot/adultPathway');
  return {
    ...actual,
    getAthletePathway: jest.fn(),
    listPathwayStages: jest.fn(),
    pathwayAccessibleAthleteIds: jest.fn(),
    placeAthleteOnStage: jest.fn(async () => ({ placement_id: 'pl-1' })),
    confirmPathwayCheckpoint: jest.fn(async () => ({ confirmation_id: 'c-1' })),
    withdrawPathwayCheckpoint: jest.fn(async () => undefined),
  };
});

const mockPrincipal = requirePrincipal as jest.Mock;
const mockGet = getAthletePathway as jest.Mock;
const mockStages = listPathwayStages as jest.Mock;
const mockAccessible = pathwayAccessibleAthleteIds as jest.Mock;
const mockPlace = placeAthleteOnStage as jest.Mock;

const COACH = {
  accountId: 'acct-coach',
  role: 'coach',
  organizationId: 'org-1',
  athleteId: null,
  sessionToken: 'secret-token',
  authProvider: 'microsoft',
};
const SESSION_ACTOR = { accountId: 'acct-coach', role: 'coach', organizationId: 'org-1', athleteId: null };
const STAGES = [{ stage_key: 'T1', segment: 'trunk', ordinal: 6, name: 'Foundation', ppbf_name: 'RADIX' }];

function get(query: string) {
  return GET(new NextRequest(`http://localhost/api/pilot/coach/adult-pathway${query}`));
}

function post(body: unknown) {
  return POST(
    new NextRequest('http://localhost/api/pilot/coach/adult-pathway', {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    }),
  );
}

beforeEach(() => {
  mockPrincipal.mockResolvedValue(COACH);
  mockStages.mockResolvedValue(STAGES);
});

afterEach(() => {
  jest.clearAllMocks();
});

describe('who reaches the module', () => {
  it.each(['athlete', 'parent', 'volunteer', 'board', 'platform_owner'])('refuses a %s before the module runs', async (role) => {
    mockPrincipal.mockResolvedValue({ ...COACH, role });
    expect((await get('?athlete_id=ath-1')).status).toBe(403);
    expect((await get('')).status).toBe(403);
    expect((await post({ action: 'place', athlete_id: 'ath-1', stage_key: 'T1' })).status).toBe(403);
    expect(mockGet).not.toHaveBeenCalled();
    expect(mockStages).not.toHaveBeenCalled();
    expect(mockPlace).not.toHaveBeenCalled();
  });

  it.each(['coach', 'organization_admin', 'admin'])('lets a %s through to the module', async (role) => {
    mockPrincipal.mockResolvedValue({ ...COACH, role });
    expect((await post({ action: 'place', athlete_id: 'ath-1', stage_key: 'T1' })).status).toBe(200);
  });

  it("hands down the session's identity, never one in the body", async () => {
    await post({
      action: 'place', athlete_id: 'ath-1', stage_key: 'T1',
      actor: { accountId: 'acct-forged', role: 'organization_admin' }, organization_id: 'org-other',
    });
    expect(mockPlace).toHaveBeenCalledWith(
      { actor: SESSION_ACTOR, athleteId: 'ath-1', stageKey: 'T1', lane: '', note: '' },
    );
    await get('?organization_id=org-other');
    expect(mockStages).toHaveBeenCalledWith(SESSION_ACTOR);
  });

  it("passes the module's refusals through with their status", async () => {
    mockPlace.mockRejectedValueOnce(new ValidationError('under 18', 'PATHWAY_REASON_REQUIRED'));
    const refused = await post({ action: 'place', athlete_id: 'ath-1', stage_key: 'T1' });
    expect(refused.status).toBe(400);
    mockGet.mockRejectedValueOnce(new ForbiddenError('no', 'PATHWAY_NOT_PERMITTED'));
    expect((await get('?athlete_id=ath-1')).status).toBe(403);
    mockStages.mockRejectedValueOnce(new ForbiddenError('no', 'PATHWAY_NOT_PERMITTED'));
    expect((await get('')).status).toBe(403);
  });
});

describe('parsing', () => {
  it('needs an athlete id and a known action', async () => {
    expect((await get('?athlete_id=')).status).toBe(400);
    expect((await get('?athlete_id=%20')).status).toBe(400);
    expect((await post({ action: 'promote', athlete_id: 'ath-1' })).status).toBe(400);
    expect((await post({ athlete_id: 'ath-1', stage_key: 'T1' })).status).toBe(400);
    expect((await post({ action: 'place', stage_key: 'T1' })).status).toBe(400);
    expect((await post('not json')).status).toBe(400);
    expect((await post([1, 2])).status).toBe(400);
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('the allowance actions are gone (D3)', async () => {
    expect((await post({ action: 'grant_allowance', athlete_id: 'ath-1', reason: 'x' })).status).toBe(400);
    expect((await post({ action: 'withdraw_allowance', athlete_id: 'ath-1' })).status).toBe(400);
  });

  it('routes each action to its module function', async () => {
    await post({ action: 'place', athlete_id: 'ath-1', stage_key: 'AM1', lane: 'non_contact', note: 'Adult open class.' });
    expect(mockPlace).toHaveBeenCalledWith(
      { actor: SESSION_ACTOR, athleteId: 'ath-1', stageKey: 'AM1', lane: 'non_contact', note: 'Adult open class.' },
    );
    expect((await post({ action: 'place', athlete_id: 'ath-1', stage_key: 'AM1', lane: 3 })).status).toBe(400);
    await post({ action: 'confirm', athlete_id: 'ath-1', stage_key: 'T1', goal_key: 'footwork' });
    expect(confirmPathwayCheckpoint).toHaveBeenCalledWith(
      { actor: SESSION_ACTOR, athleteId: 'ath-1', stageKey: 'T1', goalKey: 'footwork' },
    );
    await post({ action: 'withdraw_checkpoint', athlete_id: 'ath-1', goal_key: 'footwork' });
    expect(withdrawPathwayCheckpoint).toHaveBeenCalledWith({ actor: SESSION_ACTOR, athleteId: 'ath-1', goalKey: 'footwork' });
  });

  it('caps and checks the roster list', async () => {
    mockAccessible.mockResolvedValue(new Set(['ath-1']));
    const ok = await post({ action: 'accessible_athletes', athlete_ids: ['ath-1', 'ath-2'] });
    expect(await ok.json()).toEqual({ ok: true, athlete_ids: ['ath-1'] });
    expect((await post({ action: 'accessible_athletes', athlete_ids: [1] })).status).toBe(400);
    expect((await post({ action: 'accessible_athletes', athlete_ids: Array(1001).fill('a') })).status).toBe(400);
  });
});

describe('the read', () => {
  it('with no athlete, returns the stage list only', async () => {
    const res = await get('');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ ok: true, stages: STAGES });
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('no account id of a writer leaves the server: not in a read, not in the place or confirm answers', async () => {
    mockGet.mockResolvedValue({
      ageBasis: 'no_date_of_birth',
      stages: STAGES,
      current: { placement_id: 'pl-1', stage_key: 'T1', lane: 'standard', set_by_role: 'coach', set_by_account_id: 'acct-a', ended_by_account_id: null },
      history: [{ placement_id: 'pl-0', stage_key: 'T1', lane: 'standard', set_by_account_id: 'acct-a', ended_by_account_id: 'acct-b' }],
      checkpoints: [{ goal_key: 'footwork', confirmed_by_account_id: 'acct-b', confirmed_by_role: 'coach' }],
      gates: [],
    });
    const body = await (await get('?athlete_id=ath-1')).json();
    expect(body.current).toMatchObject({ set_by_name: 'Coach acct-a', set_by_role: 'coach' });
    expect(body.history[0]).toMatchObject({ set_by_name: 'Coach acct-a', ended_by_name: 'Coach acct-b' });
    expect(body.checkpoints[0]).toMatchObject({ confirmed_by_name: 'Coach acct-b', confirmed_by_role: 'coach' });
    expect(JSON.stringify(body)).not.toMatch(/_by_account_id/);

    mockPlace.mockResolvedValueOnce({ placement_id: 'pl-2', set_by_account_id: 'acct-a', set_by_role: 'coach', ended_by_account_id: null });
    const placed = await (await post({ action: 'place', athlete_id: 'ath-1', stage_key: 'T1' })).json();
    expect(placed.placement).toMatchObject({ placement_id: 'pl-2', set_by_role: 'coach' });
    expect(JSON.stringify(placed)).not.toMatch(/_by_account_id/);

    (confirmPathwayCheckpoint as jest.Mock).mockResolvedValueOnce({ confirmation_id: 'c-2', confirmed_by_account_id: 'acct-a' });
    const confirmed = await (await post({ action: 'confirm', athlete_id: 'ath-1', stage_key: 'T1', goal_key: 'footwork' })).json();
    expect(confirmed.checkpoint).toEqual({ confirmation_id: 'c-2' });
  });

  it('a setter or confirmer who cannot be named reads null; the ender keeps its own rule', async () => {
    mockGet.mockResolvedValue({
      ageBasis: 'no_date_of_birth',
      stages: STAGES,
      current: { placement_id: 'pl-1', stage_key: 'T1', lane: 'standard', set_by_account_id: 'acct-unnamed', ended_by_account_id: 'acct-unnamed' },
      history: [],
      checkpoints: [{ goal_key: 'footwork', confirmed_by_account_id: 'acct-unnamed' }],
      gates: [],
    });
    const body = await (await get('?athlete_id=ath-1')).json();
    expect(body.current.set_by_name).toBeNull();
    expect(body.checkpoints[0].confirmed_by_name).toBeNull();
    // ended_by_name is untouched by this change: getCoachDisplayName's answer, or "A coach".
    expect(body.current.ended_by_name).toBe('Coach acct-unnamed');
  });

  it('names people instead of returning account ids alone', async () => {
    mockGet.mockResolvedValue({
      ageBasis: 'no_date_of_birth',
      stages: STAGES,
      current: { placement_id: 'pl-1', stage_key: 'T1', lane: 'standard', set_by_account_id: 'acct-a', ended_by_account_id: null },
      history: [{ placement_id: 'pl-1', stage_key: 'T1', lane: 'standard', set_by_account_id: 'acct-a', ended_by_account_id: null }],
      checkpoints: [{ goal_key: 'footwork', confirmed_by_account_id: 'acct-b' }],
      gates: [{ gate_id: 'pgt_a', stage_key: 'T1', gate_kind: 'exit', criteria: [] }],
    });
    const res = await get('?athlete_id=ath-1');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    expect(body.age_basis).toBe('no_date_of_birth');
    expect(body.stages).toEqual(STAGES);
    expect(body.gates).toEqual([{ gate_id: 'pgt_a', stage_key: 'T1', gate_kind: 'exit', criteria: [] }]);
    expect(body).not.toHaveProperty('allowance');
    expect(body).not.toHaveProperty('eligibility');
    expect(body.current).toMatchObject({ lane: 'standard', set_by_name: 'Coach acct-a', ended_by_name: null });
    expect(body.checkpoints[0]).toMatchObject({ confirmed_by_name: 'Coach acct-b' });
    expect(mockGet).toHaveBeenCalledWith(SESSION_ACTOR, 'ath-1');
  });
});
