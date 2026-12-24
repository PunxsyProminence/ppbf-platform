// Lane CORNERQ-1b (28C-F6). The count route answers to goals/list's own rules:
// who may ask, whose athlete, and who is told about own-words goals. Each
// refusal is compared with goals/list's answer to the same caller, so the two
// cannot drift apart. The real requireRole and assertActorCanAccessAthlete run;
// the database under them is stood in for. The numbers themselves are proved on
// real PostgreSQL in goalsStaffReach.pg.test.ts.

import { NextRequest } from 'next/server';

import { GET } from './route';
import { GET as listGET } from '../list/route';
import { query, queryOne } from '@/src/server/pilot/db';
import { isGuardianLinkedToAthlete } from '@/src/server/pilot/guardianAccess';
import { requirePrincipal } from '@/src/server/pilot/http';

jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));
jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn(), queryOne: jest.fn() }));
jest.mock('@/src/server/pilot/guardianAccess', () => ({
  ...jest.requireActual('@/src/server/pilot/guardianAccess'),
  isGuardianLinkedToAthlete: jest.fn(),
}));

const mockPrincipal = requirePrincipal as jest.Mock;
const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;
const mockLinked = isGuardianLinkedToAthlete as jest.Mock;

let athleteInGym = true;

function as(role: string, extra: Record<string, unknown> = {}) {
  return { accountId: `acct-${role}`, role, organizationId: 'org-1', athleteId: null, sessionToken: 'token', authProvider: 'ppbf_local', ...extra };
}

function goalReads(): string[] {
  return [...mockQuery.mock.calls, ...mockQueryOne.mock.calls].map(([sql]) => String(sql)).filter((sql) => sql.includes('pilot.goals'));
}

const count = (search: string) => GET(new NextRequest(`http://localhost/api/pilot/goals/active-count${search}`));
const list = (search: string) => listGET(new NextRequest(`http://localhost/api/pilot/goals/list${search}`));

beforeEach(() => {
  jest.clearAllMocks();
  athleteInGym = true;
  mockLinked.mockImplementation(async (_org: string, accountId: string) => accountId === 'acct-guardian-a');
  mockQuery.mockResolvedValue([]);
  // The database hands back every number whatever was asked, so a route that
  // passed a row straight through would leak the own-words ones and fail.
  mockQueryOne.mockImplementation(async (sql: string) => {
    if (sql.includes('pilot.goals')) return { smart_active: 3, own_words_active: 7, own_words_total: 9 };
    return athleteInGym ? { athlete_id: 'ath-a', organization_id: 'org-1' } : null;
  });
});

describe('GET /api/pilot/goals/active-count: who is told what', () => {
  test.each([
    ['the athlete', as('athlete', { athleteId: 'ath-a' })],
    ['a coach', as('coach')],
  ])('%s gets the SMART and the own-words numbers', async (_who, principal) => {
    mockPrincipal.mockResolvedValue(principal);
    const response = await count('?athlete_id=ath-a');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ smart_active: 3, own_words_active: 7, own_words_total: 9 });
  });

  test.each([
    ['the guardian', as('parent', { accountId: 'acct-guardian-a' })],
    ['the gym admin', as('organization_admin')],
    ['the gym admin under the legacy name', as('admin')],
  ])('%s gets the SMART number only, and the own-words goals are not even counted', async (_who, principal) => {
    mockPrincipal.mockResolvedValue(principal);
    const response = await count('?athlete_id=ath-a');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ smart_active: 3 });
    expect(goalReads()).toHaveLength(1);
    expect(goalReads()[0]).not.toContain('own_words_');
  });
});

describe('GET /api/pilot/goals/active-count refuses exactly as goals/list refuses', () => {
  test.each([
    ["another family's guardian", as('parent', { accountId: 'acct-guardian-b' }), '?athlete_id=ath-a', true, 403],
    ['another athlete', as('athlete', { athleteId: 'ath-b' }), '?athlete_id=ath-a', true, 403],
    ['a coach, for an athlete not in the gym', as('coach'), '?athlete_id=ath-a', false, 403],
    ['the gym admin, for an athlete not in the gym', as('organization_admin'), '?athlete_id=ath-a', false, 403],
    ['a board member', as('board'), '?athlete_id=ath-a', true, 403],
    ['a volunteer', as('volunteer'), '?athlete_id=ath-a', true, 403],
    // With no athlete named, only the role gate can answer 403.
    ['a volunteer naming no athlete', as('volunteer'), '', true, 403],
    ['staff naming no athlete', as('staff'), '', true, 403],
    ['the platform owner naming no athlete', as('platform_owner'), '', true, 403],
    ['a role nobody has named, naming no athlete', as('bogus'), '', true, 403],
    ['a coach naming no athlete', as('coach'), '', true, 400],
  ])('%s', async (_who, principal, search, inGym, status) => {
    mockPrincipal.mockResolvedValue(principal);
    athleteInGym = inGym;
    const fromList = await list(search);
    const fromCount = await count(search);
    expect(fromCount.status).toBe(status);
    expect(fromCount.status).toBe(fromList.status);
    expect(await fromCount.json()).toEqual(await fromList.json());
    expect(goalReads()).toEqual([]);
  });

  test('nobody signed in', async () => {
    mockPrincipal.mockImplementation(async () => { throw new Error('Unauthorized'); });
    const fromList = await list('?athlete_id=ath-a');
    const fromCount = await count('?athlete_id=ath-a');
    expect(fromCount.status).toBe(fromList.status);
    expect(fromCount.status).toBeGreaterThanOrEqual(400);
    expect(await fromCount.json()).toEqual(await fromList.json());
    expect(goalReads()).toEqual([]);
  });
});
