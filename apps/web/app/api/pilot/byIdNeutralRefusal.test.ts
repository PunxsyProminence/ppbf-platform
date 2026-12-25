// Audit F-10: a by-id route must not tell a caller that a record belonging to
// someone else exists. The database is the mock boundary, so the real role
// gate, the real stored-owner check and the real jsonError run.

import { NextRequest, type NextResponse } from 'next/server';

import { POST as goalsPOST } from './goals/route';
import { POST as goalsGetPOST } from './goals/get/route';
import { POST as goalsUpdatePOST } from './goals/update/route';
import { POST as intakeCasesGetPOST } from './intake/cases/get/route';
import { POST as sessionsGetPOST } from './sessions/get/route';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { query, queryOne } from '@/src/server/pilot/db';
import { isGuardianLinkedToAthlete } from '@/src/server/pilot/guardianAccess';
import { requirePrincipal } from '@/src/server/pilot/http';

jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn(), queryOne: jest.fn() }));
jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));
jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/src/server/pilot/guardianAccess', () => ({
  ...jest.requireActual('@/src/server/pilot/guardianAccess'),
  isGuardianLinkedToAthlete: jest.fn(),
}));

const mockQuery = jest.mocked(query);
const mockQueryOne = jest.mocked(queryOne);

const MINE = 'rec-mine';
const THEIRS = 'rec-theirs';
const UNUSED = 'rec-unused';
/** Belongs to an athlete with no live row in this gym (deleted). */
const GONE = 'rec-gone';
const OWNERS: Record<string, string> = { [MINE]: 'ath-1', [THEIRS]: 'ath-2', [GONE]: 'ath-gone' };

const as = (role: string, athleteId: string | null = null) => ({
  accountId: `acct-${role}`, role, organizationId: 'org-1', athleteId, sessionToken: 't', authProvider: 'ppbf_local',
});
const athlete = as('athlete', 'ath-1');

const goalBody = (id: string, athleteId = 'ath-1') => ({
  goal_id: id, athlete_id: athleteId, title: 'Jab', target_date: '2026-12-01', metric: 'reps', status: 'active',
  created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z',
});

type Handler = (request: NextRequest) => Promise<NextResponse>;
const call = (handler: Handler, body: unknown) => handler(new NextRequest('http://localhost/api/pilot/x', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}));

/** Everything the caller can see: status, headers and the exact body text. */
async function seen(response: NextResponse) {
  return { status: response.status, headers: [...response.headers.entries()], text: await response.text() };
}

const READS: Array<[string, Handler, (id: string) => unknown]> = [
  ['goals/get', goalsGetPOST, (id) => ({ goal_id: id })],
  ['sessions/get', sessionsGetPOST, (id) => ({ session_id: id })],
  ['intake/cases/get', intakeCasesGetPOST, (id) => ({ intake_case_id: id })],
];

let warn: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  (requirePrincipal as jest.Mock).mockResolvedValue(athlete);
  (isGuardianLinkedToAthlete as jest.Mock).mockImplementation(async (_org, _account, id) => id === 'ath-1');
  mockQueryOne.mockImplementation((async (sql: string, params: string[]) => {
    if (/from pilot\.(goals|sessions)\b/.test(sql)) {
      const owner = OWNERS[params[1]];
      return owner ? { goal_id: params[1], session_id: params[1], athlete_id: owner, title: 'SECRET' } : null;
    }
    if (sql.includes('from pilot.intake_cases')) {
      const owner = OWNERS[params[1]];
      return owner ? { intake_case_id: params[1], primary_athlete_id: owner, submitted_by_account_id: 'acct-x' } : null;
    }
    if (sql.includes('from pilot.athletes')) return params.includes('ath-gone') ? null : { athlete_id: 'live', dob: null };
    return null;
  }) as never);
  mockQuery.mockImplementation((async (sql: string) => (
    /(update|insert into) pilot\.goals/.test(sql) ? [{ goal_id: 'written' }] : []
  )) as never);
});

afterEach(() => warn.mockRestore());

const goalWrites = () => mockQuery.mock.calls.filter(([sql]) => /pilot\.goals/.test(String(sql)));

/** The server log names the route and the reason, and carries no record or person id. */
function expectLoggedReason(route: string, reason: RegExp) {
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0][1]).toEqual({ route, reason: expect.stringMatching(reason) });
  expect(JSON.stringify(warn.mock.calls)).not.toMatch(/rec-|ath-|acct-|org-1/);
}

describe.each(READS)('POST /api/pilot/%s', (route, handler, body) => {
  test('an athlete sees the same answer for another athlete\'s id and an unused id', async () => {
    const theirs = await seen(await call(handler, body(THEIRS)));
    expectLoggedReason(route, /^Forbidden: athlete cannot access another athlete record$/);
    const unused = await seen(await call(handler, body(UNUSED)));

    expect(theirs).toEqual(unused);
    expect(theirs).toMatchObject({ status: 200, text: '{"found":false}' });
  });

  test('a coach sees the same answer for a record whose athlete is gone and an unused id', async () => {
    (requirePrincipal as jest.Mock).mockResolvedValue(as('coach'));
    const gone = await seen(await call(handler, body(GONE)));
    expectLoggedReason(route, /^Forbidden: athlete does not belong to organization$/);
    const unused = await seen(await call(handler, body(UNUSED)));

    expect(gone).toEqual(unused);
    expect(gone.text).toBe('{"found":false}');
  });

  test('the owner still reads their own record, and a coach of the gym reads it too', async () => {
    for (const principal of [athlete, as('coach')]) {
      (requirePrincipal as jest.Mock).mockResolvedValue(principal);
      const response = await call(handler, body(MINE));
      expect(response.status).toBe(200);
      expect((await response.json()).found).toBe(true);
    }
    expect(warn).not.toHaveBeenCalled();
  });

  test('a role the route does not admit is still a 403, before any record is read', async () => {
    (requirePrincipal as jest.Mock).mockResolvedValue(as('volunteer'));
    expect((await call(handler, body(THEIRS))).status).toBe(403);
    expect((await call(handler, body(UNUSED))).status).toBe(403);
    expect(mockQueryOne).not.toHaveBeenCalled();
  });

  test('an access check that could not run is an error, never found:false and never the record', async () => {
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const normal = mockQueryOne.getMockImplementation()!;
    mockQueryOne.mockImplementation((async (sql: string, params: string[]) => {
      if (sql.includes('from pilot.athletes')) throw new Error('connection reset');
      return normal(sql, params);
    }) as never);

    const response = await seen(await call(handler, body(MINE)));

    expect(response).toMatchObject({ status: 500, text: '{"error":"Internal server error"}' });
    quiet.mockRestore();
  });
});

test('intake/cases/get: a parent sees the same answer for another family\'s case and an unused id', async () => {
  (requirePrincipal as jest.Mock).mockResolvedValue(as('parent'));
  const theirs = await seen(await call(intakeCasesGetPOST, { intake_case_id: THEIRS }));
  expectLoggedReason('intake/cases/get', /^Forbidden: parent not linked to athlete$/);
  expect(theirs).toEqual(await seen(await call(intakeCasesGetPOST, { intake_case_id: UNUSED })));

  const own = await call(intakeCasesGetPOST, { intake_case_id: MINE });
  expect((await own.json()).found).toBe(true);
});

// goals checks the athlete named in the body first, so its stored-owner check
// is the second live-athlete read; goals/update checks the stored owner first.
test.each([['goals', goalsPOST, 2], ['goals/update', goalsUpdatePOST, 1]] as Array<[string, Handler, number]>)(
  '%s: a stored-owner check that could not run is an error, and nothing is written', async (_route, handler, failingRead) => {
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const normal = mockQueryOne.getMockImplementation()!;
    let reads = 0;
    mockQueryOne.mockImplementation((async (sql: string, params: string[]) => {
      if (sql.includes('from pilot.athletes') && (reads += 1) === failingRead) throw new Error('connection reset');
      return normal(sql, params);
    }) as never);

    expect((await call(handler, goalBody(MINE))).status).toBe(500);
    expect(reads).toBe(failingRead);
    expect(goalWrites()).toHaveLength(0);
    quiet.mockRestore();
  },
);

describe('POST /api/pilot/goals/update', () => {
  // ath-3 in the body: the payload athlete is not checked before the stored
  // owner, so naming someone else there cannot separate the two cases either.
  test.each(['ath-1', 'ath-3'])('the same answer for another athlete\'s goal and an unused id (body names %s)', async (named) => {
    const theirs = await seen(await call(goalsUpdatePOST, goalBody(THEIRS, named)));
    expectLoggedReason('goals/update', /^Forbidden: athlete cannot access another athlete record$/);
    const unused = await seen(await call(goalsUpdatePOST, goalBody(UNUSED, named)));

    expect(theirs).toEqual(unused);
    expect(theirs).toMatchObject({ status: 400, text: '{"error":"Missing goal record"}' });
    expect(goalWrites()).toHaveLength(0);
    expect(writePilotAuditEvent).not.toHaveBeenCalled();
  });

  test('the owner still updates their own goal, and still may not hand it to another athlete', async () => {
    const own = await call(goalsUpdatePOST, goalBody(MINE));
    expect(own.status).toBe(200);
    expect(await own.json()).toEqual({ ok: true, goal_id: MINE });
    expect(goalWrites()).toHaveLength(1);

    expect((await call(goalsUpdatePOST, goalBody(MINE, 'ath-3'))).status).toBe(403);
    expect(goalWrites()).toHaveLength(1);
  });
});

describe('POST /api/pilot/goals', () => {
  // An unused id here CREATES the caller's goal, so the route has no
  // not-found answer of its own. The refusal is goals/update's.
  test('another athlete\'s goal id gets the neutral missing-goal answer and nothing is written', async () => {
    const theirs = await seen(await call(goalsPOST, goalBody(THEIRS)));
    expectLoggedReason('goals', /^Forbidden: athlete cannot access another athlete record$/);

    expect(theirs).toEqual(await seen(await call(goalsUpdatePOST, goalBody(UNUSED))));
    expect(theirs).toMatchObject({ status: 400, text: '{"error":"Missing goal record"}' });
    expect(goalWrites()).toHaveLength(0);
    expect(writePilotAuditEvent).not.toHaveBeenCalled();
  });

  test('an unused id still creates and the caller\'s own id still updates', async () => {
    expect((await call(goalsPOST, goalBody(UNUSED))).status).toBe(200);
    expect(String(goalWrites()[0][0])).toContain('insert into pilot.goals');
    expect((await call(goalsPOST, goalBody(MINE))).status).toBe(200);
    expect(String(goalWrites()[1][0])).toContain('update pilot.goals');
  });
});
