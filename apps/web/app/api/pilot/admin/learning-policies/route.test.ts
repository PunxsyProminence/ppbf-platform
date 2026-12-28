import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { ValidationError } from '@/src/server/pilot/errors';
import { requirePrincipal } from '@/src/server/pilot/http';
import { APPROVED_ATHLETE_LESSON_V1 } from '@/src/server/pilot/learningPolicyApprovedV1';
import { APPROVED_LESSON_POLICY_V2, APPROVED_LESSON_POLICY_V2_CITATIONS } from '@/src/server/pilot/lessonPolicyApprovedV2';
import { query, withTransaction } from '@/src/server/pilot/db';
import { listLearningPolicies, ratifyLearningPolicy } from '@/src/server/pilot/learningPolicies';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  const requirePrincipal = jest.fn();
  // The real Microsoft check over the mocked session, so the test can show a
  // non-Microsoft session refused.
  const requireMicrosoftAuthenticatedPrincipal = jest.fn(async (request: unknown) => {
    const principal = await requirePrincipal(request);
    if (principal.authProvider !== 'microsoft' || principal.signInMethod !== 'microsoft') {
      throw new Error('Forbidden: Microsoft-authenticated session required');
    }
    return principal;
  });
  return { ...actual, requirePrincipal, requireMicrosoftAuthenticatedPrincipal };
});

jest.mock('@/src/server/pilot/learningPolicies', () => {
  const actual = jest.requireActual('@/src/server/pilot/learningPolicies');
  return { ...actual, listLearningPolicies: jest.fn().mockResolvedValue([]), ratifyLearningPolicy: jest.fn() };
});

jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn(), withTransaction: jest.fn() }));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockList = listLearningPolicies as jest.Mock;
const mockRatify = ratifyLearningPolicy as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
});

function principal(overrides: Partial<PilotPrincipal>): PilotPrincipal {
  return {
    accountId: 'acct-1',
    role: 'organization_admin',
    organizationId: 'org-1',
    athleteId: undefined,
    sessionToken: 'token',
    authProvider: 'microsoft',
    signInMethod: 'microsoft',
    ...overrides,
  } as PilotPrincipal;
}

const URL_BASE = 'http://localhost/api/pilot/admin/learning-policies';
const postRequest = (body: Record<string, unknown>) =>
  new NextRequest(URL_BASE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const BODY = { kind: 'pattern_formation', parameters: { minimumOccurrences: 3 }, citations: [{ source: 'A study' }] };

test('staff read the bars; athletes, parents, the board and the platform owner do not', async () => {
  for (const role of ['athlete', 'parent', 'board', 'platform_owner'] as const) {
    mockRequirePrincipal.mockResolvedValue(principal({ role }));
    expect((await GET(new NextRequest(URL_BASE))).status).toBe(403);
  }
  for (const role of ['coach', 'organization_admin', 'admin'] as const) {
    mockRequirePrincipal.mockResolvedValue(principal({ role }));
    expect((await GET(new NextRequest(URL_BASE))).status).toBe(200);
  }
  expect(mockList).toHaveBeenCalledWith('org-1');
});

test('only a gym admin ratifies: a coach reads the bar but cannot set it', async () => {
  // Gym admin only (Jason 2026-10-18): the legacy admin role, which reads as
  // organization_admin elsewhere, does not ratify.
  for (const role of ['admin', 'coach', 'athlete', 'parent', 'board', 'platform_owner'] as const) {
    mockRequirePrincipal.mockResolvedValue(principal({ role }));
    expect((await POST(postRequest(BODY))).status).toBe(403);
  }
  expect(mockRatify).not.toHaveBeenCalled();
});

test('a ratification is signed by the caller, in their role and gym', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ accountId: 'acct-office', role: 'organization_admin' }));
  mockRatify.mockResolvedValue({ policy_id: 'pol-1', version: 1 });
  const response = await POST(postRequest(BODY));
  expect(response.status).toBe(201);
  expect(mockRatify).toHaveBeenCalledWith({
    organizationId: 'org-1',
    kind: 'pattern_formation',
    parameters: { minimumOccurrences: 3 },
    citations: [{ source: 'A study' }],
    ratifiedByAccountId: 'acct-office',
    ratifiedByRole: 'organization_admin',
  });
  expect((await POST(postRequest({ parameters: {} }))).status).toBe(400);
});

// The empty, cut-off and non-JSON bodies are #3003 review note N1 (comment 8037029096).
test('a body that is not an object, is empty or is not JSON is refused as a 400, not a 500', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  for (const raw of ['null', '7', '[]', '', '{', 'not json']) {
    const response = await POST(new NextRequest(URL_BASE, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: raw,
    }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('kind, parameters and citations are required.');
  }
  expect(mockRatify).not.toHaveBeenCalled();
});

test('ratifying needs a Microsoft-authenticated session; reading does not', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ signInMethod: null } as unknown as Partial<PilotPrincipal>));
  expect((await POST(postRequest(BODY))).status).toBe(403);
  expect((await GET(new NextRequest(URL_BASE))).status).toBe(200);
  expect(mockRatify).not.toHaveBeenCalled();
});

test("the module's reason reaches the admin as a 400", async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockRatify.mockRejectedValue(new ValidationError('A bar needs at least one cited source.'));
  const response = await POST(postRequest(BODY));
  expect(response.status).toBe(400);
  expect(JSON.stringify(await response.json())).toContain('cited source');
});

// SHADOW U5 step 4: the gap-outcome verdict bar (OD-2026-12-23-001) is ratified
// through this same route, under the same rule: the organization admin of the
// session's gym, on a Microsoft sign-in. learningPolicies.pg.test.ts drives this
// route against a real database for the exact-bar refusals.
describe('the gap-outcome verdict kind', () => {
  const GAP_BODY = {
    kind: 'gap_outcome_verdict',
    parameters: { version: 'gap-outcome-verdict-v2-2026-12-23' },
    citations: [{ source: 'A source' }],
  };

  test('the organization admin ratifies it for the session\'s gym, whatever gym or signer the body names', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ accountId: 'acct-office', organizationId: 'org-1' }));
    mockRatify.mockResolvedValue({ policy_id: 'pol-gap', version: 1 });
    const response = await POST(postRequest({
      ...GAP_BODY, organizationId: 'org-2', organization_id: 'org-2', ratifiedByAccountId: 'acct-other', ratifiedByRole: 'admin',
    }));
    expect(response.status).toBe(201);
    expect(mockRatify).toHaveBeenCalledTimes(1);
    expect(mockRatify).toHaveBeenCalledWith({
      organizationId: 'org-1',
      kind: 'gap_outcome_verdict',
      parameters: GAP_BODY.parameters,
      citations: GAP_BODY.citations,
      ratifiedByAccountId: 'acct-office',
      ratifiedByRole: 'organization_admin',
    });
  });

  test('the platform owner, a coach, the legacy admin role and every other role are refused, and nothing is saved', async () => {
    for (const role of ['platform_owner', 'coach', 'admin', 'athlete', 'parent', 'board', 'volunteer'] as const) {
      mockRequirePrincipal.mockResolvedValue(principal({ role }));
      expect((await POST(postRequest(GAP_BODY))).status).toBe(403);
    }
    mockRequirePrincipal.mockResolvedValue(principal({ signInMethod: 'magic_link' } as unknown as Partial<PilotPrincipal>));
    expect((await POST(postRequest(GAP_BODY))).status).toBe(403);
    expect(mockRatify).not.toHaveBeenCalled();
  });
});

// The real save behind the real route, over a mocked database (#3013 comment 8129310674).
describe('the lesson bar kind, through the real save', () => {
  const send = (parameters: unknown, citations: unknown = APPROVED_LESSON_POLICY_V2_CITATIONS) =>
    POST(postRequest({ kind: 'athlete_lesson', parameters, citations }));

  beforeEach(() => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockRatify.mockImplementation(jest.requireActual('@/src/server/pilot/learningPolicies').ratifyLearningPolicy);
  });
  afterEach(() => { mockRatify.mockReset(); });

  test('a refused body is a 400 and opens no transaction', async () => {
    const { bar, engineFields } = APPROVED_LESSON_POLICY_V2;
    for (const response of [
      await send(APPROVED_ATHLETE_LESSON_V1),
      await send({ bar }),
      await send({ bar, engineFields: { ...engineFields, minimumNonoverlap: 0.95 } }),
      await send({ bar, engineFields, version: 2 }),
      await send(APPROVED_LESSON_POLICY_V2, []),
      await send(null),
    ]) expect(response.status).toBe(400);
    expect(mockRatify).toHaveBeenCalled();
    expect(withTransaction).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  test('the approved set and its sources open one', async () => {
    (withTransaction as jest.Mock).mockResolvedValue({ policy_id: 'pol-lesson', version: 1 });
    expect((await send(APPROVED_LESSON_POLICY_V2)).status).toBe(201);
    expect(withTransaction).toHaveBeenCalledTimes(1);
  });
});
