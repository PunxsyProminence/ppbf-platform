import { NextRequest } from 'next/server';

import { PATCH, POST } from './route';
import {
  getAthleteCohortReport,
  recordCohortSignoff,
  withdrawCohortSignoff,
} from '@/src/server/pilot/competenceCohorts';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/src/server/pilot/errors';
import { requirePrincipal } from '@/src/server/pilot/http';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

// The sign-off route (lane COHORT-1 PR b, 25F-F2). The writer's own rules --
// who, which room, history, audit -- are proven against a real database in
// src/server/pilot/cohortSignoffs.pg.test.ts; this proves the route's gate,
// what it passes the writer, and how the writer's refusals reach the screen.

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/competenceCohorts', () => {
  const actual = jest.requireActual('@/src/server/pilot/competenceCohorts');
  return {
    ...actual,
    recordCohortSignoff: jest.fn(),
    withdrawCohortSignoff: jest.fn(),
    getAthleteCohortReport: jest.fn(),
  };
});

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockRecord = recordCohortSignoff as jest.Mock;
const mockWithdraw = withdrawCohortSignoff as jest.Mock;
const mockReport = getAthleteCohortReport as jest.Mock;

function principal(overrides: Partial<PilotPrincipal> = {}): PilotPrincipal {
  return {
    accountId: 'coach-1',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
    ...overrides,
  } as PilotPrincipal;
}

function request(method: 'POST' | 'PATCH', body: unknown) {
  return new NextRequest('http://localhost/api/pilot/competence-cohorts/signoffs', {
    method,
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const BODY = { athlete_id: 'ath-1', cohort_id: 'coh-1' };
const REPORT = { athlete_id: 'ath-1', fits: [{ cohort_id: 'coh-1', signoff: { signoff_id: 'cso_1' } }] };

const handlers = [
  ['POST', POST, () => mockRecord],
  ['PATCH', PATCH, () => mockWithdraw],
] as const;

beforeEach(() => {
  jest.clearAllMocks();
  mockRequirePrincipal.mockResolvedValue(principal());
  mockRecord.mockResolvedValue({ changed: true, signoff_id: 'cso_1', cohort_id: 'coh-1' });
  mockWithdraw.mockResolvedValue({ changed: true, signoff_id: 'cso_1', cohort_id: 'coh-1' });
  mockReport.mockResolvedValue(REPORT);
});

describe.each(handlers)('%s /api/pilot/competence-cohorts/signoffs', (method, handler, writer) => {
  it('passes the principal and the two ids to its writer, and returns the result with the refreshed report', async () => {
    const response = await handler(request(method, { ...BODY, organization_id: 'other-org' }));

    expect(response.status).toBe(200);
    expect(writer()).toHaveBeenCalledTimes(1);
    expect(writer()).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'coach-1', role: 'coach', organizationId: 'org-1' }),
      { athleteId: 'ath-1', cohortId: 'coh-1' },
    );
    // The report is the principal's gym's, whatever the body says.
    expect(mockReport).toHaveBeenCalledWith('org-1', 'ath-1');
    await expect(response.json()).resolves.toEqual({
      result: { changed: true, signoff_id: 'cso_1', cohort_id: 'coh-1' },
      report: REPORT,
    });
  });

  it.each(['coach', 'admin', 'organization_admin'])('admits %s past the role gate', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal({ role } as Partial<PilotPrincipal>));
    const response = await handler(request(method, BODY));
    expect(response.status).toBe(200);
    expect(writer()).toHaveBeenCalledWith(expect.objectContaining({ role }), { athleteId: 'ath-1', cohortId: 'coh-1' });
  });

  it.each(['parent', 'athlete', 'volunteer', 'staff', 'board', 'platform_owner'])(
    'refuses %s with 403 before the body is read or anything is written',
    async (role) => {
      mockRequirePrincipal.mockResolvedValue(principal({ role } as Partial<PilotPrincipal>));
      const response = await handler(request(method, BODY));
      expect(response.status).toBe(403);
      expect(mockRecord).not.toHaveBeenCalled();
      expect(mockWithdraw).not.toHaveBeenCalled();
      expect(mockReport).not.toHaveBeenCalled();
    },
  );

  it.each(['not json', '{}'])(
    'refuses a parent with 403, not 400, even when the body (%s) is broken: the role gate runs before the body is read',
    async (body) => {
      mockRequirePrincipal.mockResolvedValue(principal({ role: 'parent' }));
      const response = await handler(request(method, body));
      expect(response.status).toBe(403);
      expect(writer()).not.toHaveBeenCalled();
    },
  );

  it('answers 401 when there is no session, and writes nothing', async () => {
    // What requirePrincipal throws without a session (http.ts).
    mockRequirePrincipal.mockRejectedValue(new Error('Unauthorized'));
    const response = await handler(request(method, BODY));
    expect(response.status).toBe(401);
    expect(writer()).not.toHaveBeenCalled();
  });

  it.each([
    ['not JSON', 'not json'],
    ['no cohort_id', { athlete_id: 'ath-1' }],
    ['no athlete_id', { cohort_id: 'coh-1' }],
  ])('answers 400 for a body with %s, and writes nothing', async (_label, body) => {
    const response = await handler(request(method, body));
    expect(response.status).toBe(400);
    expect(writer()).not.toHaveBeenCalled();
  });

  it.each([
    ['another gym\'s athlete (the access guard)', new Error('Forbidden: athlete does not belong to organization'), 403],
    ['a role the writer refuses', new ForbiddenError('Only a coach or an organization admin can sign an athlete off into a cohort.'), 403],
    ['an unknown or retired room', new NotFoundError('No active cohort with that id in this gym.', 'COHORT_NOT_FOUND'), 404],
    ['a room that needs no sign-off', new ValidationError('This cohort does not need a coach to sign anyone off.', 'COHORT_NEEDS_NO_SIGNOFF'), 400],
    ['a room the athlete does not fit', new ConflictError('The athlete does not fit this cohort\'s rules yet.', 'COHORT_NOT_FIT'), 409],
  ])('passes the writer\'s refusal for %s through with its status, and reads no report', async (_label, error, status) => {
    writer().mockRejectedValue(error);
    const response = await handler(request(method, BODY));
    expect(response.status).toBe(status);
    expect(mockReport).not.toHaveBeenCalled();
  });
});

it('POST records and PATCH withdraws: each handler calls only its own writer', async () => {
  await POST(request('POST', BODY));
  expect(mockRecord).toHaveBeenCalledTimes(1);
  expect(mockWithdraw).not.toHaveBeenCalled();

  jest.clearAllMocks();
  mockRequirePrincipal.mockResolvedValue(principal());
  mockReport.mockResolvedValue(REPORT);
  await PATCH(request('PATCH', BODY));
  expect(mockWithdraw).toHaveBeenCalledTimes(1);
  expect(mockRecord).not.toHaveBeenCalled();
});
