import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { requirePrincipal } from '@/src/server/pilot/http';
import { getDecisionAthleteId } from '@/src/server/pilot/shadowDecisions';
import { evaluateDecisionOutcome, listDecisionOutcomes } from '@/src/server/pilot/shadowDecisionOutcomes';
import { assertShadowRuntimeReadiness } from '@/src/server/pilot/shadowReadiness';

/**
 * SHADOW-1 PR c (17F-F5, Overwatch Q2 comment): a recorded outcome also writes
 * the decision's one row in pilot.shadow_recommendation_effectiveness, so the
 * POST's readiness check names that table. The GET reads outcomes only and
 * keeps its list: no new readiness refusal on the read. Roles and the
 * per-athlete check are the real ones, unchanged.
 */

jest.mock('@/src/server/pilot/access', () => ({
  ...jest.requireActual('@/src/server/pilot/access'),
  assertActorCanAccessAthlete: jest.fn(),
}));
jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));
jest.mock('@/src/server/pilot/shadowReadiness', () => ({
  assertShadowRuntimeReadiness: jest.fn(),
}));
jest.mock('@/src/server/pilot/shadowDecisions', () => ({
  getDecisionAthleteId: jest.fn(),
}));
jest.mock('@/src/server/pilot/shadowDecisionOutcomes', () => ({
  evaluateDecisionOutcome: jest.fn(),
  listDecisionOutcomes: jest.fn(),
}));

const mockRequirePrincipal = jest.mocked(requirePrincipal);
const mockReadiness = jest.mocked(assertShadowRuntimeReadiness);
const mockAthleteOf = jest.mocked(getDecisionAthleteId);
const mockAccess = jest.mocked(assertActorCanAccessAthlete);
const mockEvaluate = jest.mocked(evaluateDecisionOutcome);
const mockList = jest.mocked(listDecisionOutcomes);

const URL_BASE = 'https://example.test/api/pilot/shadow/decision-outcomes';
const READ_TABLES = ['shadow_decision_outcomes', 'shadow_decisions', 'shadow_audit_entries'];

function as(role: string) {
  mockRequirePrincipal.mockResolvedValue({ accountId: `acct-${role}`, role, organizationId: 'org-a' } as never);
}

function post(body: unknown) {
  return POST(new NextRequest(URL_BASE, { method: 'POST', body: JSON.stringify(body) }));
}

const VALID = { decisionId: 'dec-1', observationIds: [], matchState: 'match' };

beforeEach(() => {
  jest.clearAllMocks();
  mockReadiness.mockResolvedValue(undefined as never);
  mockAthleteOf.mockResolvedValue('ath-1' as never);
  mockAccess.mockResolvedValue(undefined as never);
  mockEvaluate.mockResolvedValue({ outcomeId: 'out-1' } as never);
  mockList.mockResolvedValue([] as never);
});

describe('decision-outcomes readiness (17F-F5)', () => {
  test('the POST checks the effectiveness table it now writes, with the tables it already needed', async () => {
    as('coach');
    const response = await post(VALID);
    expect(response.status).toBe(200);
    expect(mockReadiness).toHaveBeenCalledTimes(1);
    expect(mockReadiness).toHaveBeenCalledWith({
      requiredTables: [...READ_TABLES, 'shadow_recommendation_effectiveness'],
    });
    expect(mockEvaluate).toHaveBeenCalledTimes(1);
  });

  test('the GET keeps its list: the read does not need the effectiveness table', async () => {
    as('coach');
    const response = await GET(new NextRequest(`${URL_BASE}?decisionId=dec-1`));
    expect(response.status).toBe(200);
    expect(mockReadiness).toHaveBeenCalledWith({ requiredTables: READ_TABLES });
    expect(mockList).toHaveBeenCalledWith('org-a', 'dec-1');
  });

  test('a readiness refusal on the POST stops before any decision read or write', async () => {
    as('coach');
    mockReadiness.mockRejectedValueOnce(new Error('not ready'));
    const response = await post(VALID);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(mockAthleteOf).not.toHaveBeenCalled();
    expect(mockEvaluate).not.toHaveBeenCalled();
  });

  test.each(['coach', 'organization_admin', 'admin'])('%s may still record an outcome', async (role) => {
    as(role);
    expect((await post(VALID)).status).toBe(200);
  });

  test.each(['athlete', 'parent', 'board', 'platform_owner'])('%s is still refused before readiness or any write', async (role) => {
    as(role);
    const response = await post(VALID);
    expect(response.status).toBe(403);
    expect(mockReadiness).not.toHaveBeenCalled();
    expect(mockEvaluate).not.toHaveBeenCalled();
  });
});
