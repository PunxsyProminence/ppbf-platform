import { NextRequest } from 'next/server';

import { GET, PATCH, POST } from './route';
import { accessibleAthleteIds, assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { requirePrincipal } from '@/src/server/pilot/http';
import {
  closeExecution,
  correctExecution,
  getExecutionAthlete,
  listExecutions,
  recordExecutionDelivery,
  recordExecutionFacts,
  startExecution,
} from '@/src/server/pilot/interventionExecutions';
import { ConflictError, ForbiddenError, ValidationError } from '@/src/server/pilot/errors';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return {
    ...actual,
    assertActorCanAccessAthlete: jest.fn(),
    accessibleAthleteIds: jest.fn().mockResolvedValue(new Set()),
  };
});

jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn() }));

jest.mock('@/src/server/pilot/interventionExecutions', () => {
  const actual = jest.requireActual('@/src/server/pilot/interventionExecutions');
  return {
    ...actual,
    startExecution: jest.fn(),
    listExecutions: jest.fn().mockResolvedValue([]),
    getExecutionAthlete: jest.fn(),
    recordExecutionFacts: jest.fn(),
    recordExecutionDelivery: jest.fn(),
    closeExecution: jest.fn(),
    correctExecution: jest.fn(),
  };
});

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockAccess = assertActorCanAccessAthlete as jest.Mock;
const mockAccessible = accessibleAthleteIds as jest.Mock;
const mockList = listExecutions as jest.Mock;
const mockStart = startExecution as jest.Mock;
const mockRecord = recordExecutionFacts as jest.Mock;
const mockDeliver = recordExecutionDelivery as jest.Mock;
const mockClose = closeExecution as jest.Mock;
const mockCorrect = correctExecution as jest.Mock;
const mockGetExecution = getExecutionAthlete as jest.Mock;
const mockAudit = writePilotAuditEvent as jest.Mock;

// The athlete gate is permissive by default so each test states its own
// access decision rather than inheriting the previous test's --
// clearAllMocks clears calls, not implementations.
beforeEach(() => {
  mockAccess.mockResolvedValue(undefined);
  mockAccessible.mockResolvedValue(new Set());
  // PATCH resolves the execution's athlete before acting; default to an
  // existing, accessible one so the action tests below exercise the action,
  // not the gate. The gate has its own test.
  mockGetExecution.mockResolvedValue({ execution_id: 'ex-1', athlete_id: 'ath-1' });
});

afterEach(() => {
  jest.clearAllMocks();
});

function principal(overrides: Partial<PilotPrincipal>): PilotPrincipal {
  return {
    accountId: 'acct-1',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: undefined,
    sessionToken: 'token',
    authProvider: 'microsoft',
    ...overrides,
  } as PilotPrincipal;
}

const bodyRequest = (method: 'POST' | 'PATCH', body: Record<string, unknown>) =>
  new NextRequest('http://localhost/api/pilot/coach/intervention-executions', {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const getRequest = () => new NextRequest('http://localhost/api/pilot/coach/intervention-executions');

test('athletes and parents cannot touch the execution ledger -- staff surface only', async () => {
  for (const role of ['athlete', 'parent', 'platform_owner'] as const) {
    mockRequirePrincipal.mockResolvedValue(principal({ role }));
    expect((await GET(getRequest())).status).toBeGreaterThanOrEqual(400);
    expect((await POST(bodyRequest('POST', { athlete_id: 'ath-1', protocol_id: 'p-1' }))).status).toBeGreaterThanOrEqual(400);
  }
  expect(mockStart).not.toHaveBeenCalled();
});

test('starting an execution carries the links and audits; a hidden module refusal is a 404 with no audit', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  // The athlete gate is granted here so the rest of the flow is what is under
  // test. Its refusal path has its own test below.
  mockAccess.mockResolvedValue(undefined);
  mockStart.mockResolvedValue({
    execution_id: 'ex-1', protocol_id: 'p-1', protocol_version: 1,
    athlete_id: 'ath-1', decision_id: 'dec-1',
  });

  const response = await POST(bodyRequest('POST', {
    athlete_id: 'ath-1', protocol_id: 'p-1', decision_id: 'dec-1',
  }));
  expect(response.status).toBe(200);
  expect(mockStart).toHaveBeenCalledWith(expect.objectContaining({
    organizationId: 'org-1', athleteId: 'ath-1', protocolId: 'p-1', decisionId: 'dec-1',
  }));
  expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
    event_type: 'create',
    entity_type: 'intervention_execution',
    details: expect.objectContaining({ protocol_id: 'p-1', decision_id: 'dec-1' }),
  }));

  mockAudit.mockClear();
  mockStart.mockResolvedValue(null);
  // This 404 is the MODULE's hidden not-found (mockStart resolves null), not
  // an access decision -- the gate is granted above. The gate's own refusal
  // is the next test.
  expect((await POST(bodyRequest('POST', { athlete_id: 'ath-other', protocol_id: 'p-1' }))).status).toBe(404);
  expect(mockAudit).not.toHaveBeenCalled();
});

test('a coach with no relationship to the athlete is refused before the ledger is read or written', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockAccess.mockRejectedValue(new Error('Forbidden: coach not assigned to athlete'));

  const read = await GET(new NextRequest('http://localhost/api/pilot/coach/intervention-executions?athlete_id=ath-not-mine'));
  expect(read.status).toBe(403);

  const write = await POST(bodyRequest('POST', { athlete_id: 'ath-not-mine', protocol_id: 'p-1' }));
  expect(write.status).toBe(403);

  expect(mockList).not.toHaveBeenCalled();
  expect(mockStart).not.toHaveBeenCalled();
  expect(mockAudit).not.toHaveBeenCalled();
});

test('an unfiltered read returns only executions whose athlete the caller may reach', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockList.mockResolvedValueOnce([
    { execution_id: 'ex-mine', athlete_id: 'ath-mine' },
    { execution_id: 'ex-theirs', athlete_id: 'ath-theirs' },
  ]);
  mockAccessible.mockResolvedValueOnce(new Set(['ath-mine']));

  const response = await GET(getRequest());

  expect(response.status).toBe(200);
  expect(mockAccessible).toHaveBeenCalledWith(
    expect.objectContaining({ accountId: 'acct-1', role: 'coach' }),
    ['ath-mine', 'ath-theirs'],
  );
  const payload = (await response.json()) as { items: Array<{ execution_id: string }> };
  expect(payload.items.map((item) => item.execution_id)).toEqual(['ex-mine']);
});

test('an organization admin keeps organization-wide reach -- the route defers to the central contract', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'organization_admin' }));
  // What an org admin may reach is assertActorCanAccessAthlete's decision
  // (access.test.ts: 'allows organization_admin when athlete belongs to their
  // organization'), and the route must not add a narrower rule of its own.
  mockAccess.mockResolvedValue(undefined);
  mockStart.mockResolvedValue({ execution_id: 'ex-1', protocol_id: 'p-1', athlete_id: 'ath-nobody-coaches' });

  const response = await POST(bodyRequest('POST', { athlete_id: 'ath-nobody-coaches', protocol_id: 'p-1' }));

  expect(response.status).toBe(200);
  expect(mockAccess).toHaveBeenCalledWith(
    expect.objectContaining({ role: 'organization_admin', organizationId: 'org-1' }),
    'ath-nobody-coaches',
  );
});

test('an invented exposure dimension, a fake adherence percentage, or a difficulty context is a 400', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));

  expect((await PATCH(bodyRequest('PATCH', {
    action: 'record', execution_id: 'ex-1', actual_exposure: { difficulty: 8.2 },
  }))).status).toBe(400);
  expect((await PATCH(bodyRequest('PATCH', {
    action: 'record', execution_id: 'ex-1', adherence: '82%',
  }))).status).toBe(400);
  expect((await PATCH(bodyRequest('PATCH', {
    action: 'record', execution_id: 'ex-1', trained_context: 'brutal',
  }))).status).toBe(400);
  expect(mockRecord).not.toHaveBeenCalled();
});

test('claimed deviations must be named, and a stop must say why -- refused at the route with the reason', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));

  expect((await PATCH(bodyRequest('PATCH', {
    action: 'record', execution_id: 'ex-1', adherence: 'delivered_with_deviations',
  }))).status).toBe(400);
  expect((await PATCH(bodyRequest('PATCH', {
    action: 'close', execution_id: 'ex-1', outcome: 'stopped',
  }))).status).toBe(400);
  expect(mockRecord).not.toHaveBeenCalled();
  expect(mockClose).not.toHaveBeenCalled();

  mockClose.mockResolvedValue({ execution_id: 'ex-1', adherence: 'under_delivered', lineage_id: 'ex-1', version: 1 });
  const response = await PATCH(bodyRequest('PATCH', {
    action: 'close', execution_id: 'ex-1', outcome: 'stopped',
    stop_change_reason: 'shoulder pain -- stopped early',
  }));
  expect(response.status).toBe(200);
  expect(mockClose).toHaveBeenCalledWith(expect.objectContaining({
    outcome: 'stopped', stopChangeReason: 'shoulder pain -- stopped early',
  }));
});

test('a correction without a reason is refused; with one it audits the supersession', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockCorrect.mockResolvedValue({ execution_id: 'ex-2', lineage_id: 'ex-1', version: 2 });

  expect((await PATCH(bodyRequest('PATCH', { action: 'correct', execution_id: 'ex-1' }))).status).toBe(400);
  expect(mockCorrect).not.toHaveBeenCalled();

  const response = await PATCH(bodyRequest('PATCH', {
    action: 'correct', execution_id: 'ex-1', correction_reason: 'miscounted rounds',
  }));
  expect(response.status).toBe(200);
  expect(mockCorrect).toHaveBeenCalledWith(expect.objectContaining({
    correctionReason: 'miscounted rounds', correctedByAccountId: 'acct-1',
  }));
  expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
    details: expect.objectContaining({ action: 'correct', supersedes: 'ex-1', correction_reason: 'miscounted rounds' }),
  }));
});

test('a coach with no relationship to the execution\'s athlete cannot record, close, or correct it', async () => {
  // GET and POST gate on the athlete; PATCH did not, so a coach could mutate
  // any execution in the org by naming its id. The gate resolves the stored
  // execution's athlete and refuses before any action or audit.
  mockRequirePrincipal.mockResolvedValue({ accountId: 'acct-coach', role: 'coach', organizationId: 'org-a', athleteId: null } as PilotPrincipal);
  mockGetExecution.mockResolvedValue({ execution_id: 'ex-victim', athlete_id: 'ath-victim' });
  mockAccess.mockImplementation(async (_p: unknown, athleteId: string) => {
    if (athleteId === 'ath-victim') throw new Error('Forbidden: not your athlete');
  });

  for (const body of [
    { action: 'record', execution_id: 'ex-victim' },
    { action: 'close', execution_id: 'ex-victim', outcome: 'completed' },
    { action: 'correct', execution_id: 'ex-victim', correction_reason: 'x' },
  ]) {
    const response = await PATCH(bodyRequest('PATCH', body));
    expect(response.status).toBeGreaterThanOrEqual(400);
  }
  expect(mockAccess).toHaveBeenCalledWith(expect.anything(), 'ath-victim');
  expect(mockRecord).not.toHaveBeenCalled();
  expect(mockClose).not.toHaveBeenCalled();
  expect(mockCorrect).not.toHaveBeenCalled();
  expect(mockAudit).not.toHaveBeenCalled();
});

test('a PATCH naming an execution id that does not exist in the org is a hidden 404', async () => {
  mockGetExecution.mockResolvedValue(null);
  const response = await PATCH(bodyRequest('PATCH', { action: 'record', execution_id: 'ex-nope' }));
  expect(response.status).toBe(404);
  expect(mockRecord).not.toHaveBeenCalled();
});

test('an unknown action is a 400', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  expect((await PATCH(bodyRequest('PATCH', { action: 'delete', execution_id: 'ex-1' }))).status).toBe(400);
});

// Lane L2, item two: the version the screen was showing reaches the module on
// all three writes; a caller that sends none passes none.
test('the version the screen loaded is handed to record, close and correct; without one, none is passed', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  const item = { execution_id: 'ex-1', lineage_id: 'ex-1', version: 1, adherence: 'unknown' };
  mockRecord.mockResolvedValue(item);
  mockClose.mockResolvedValue(item);
  mockCorrect.mockResolvedValue(item);

  const bodies = {
    record: { action: 'record', execution_id: 'ex-1', notes: 'n' },
    close: { action: 'close', execution_id: 'ex-1', outcome: 'completed' },
    correct: { action: 'correct', execution_id: 'ex-1', correction_reason: 'miscounted rounds' },
  };
  const mocks = { record: mockRecord, close: mockClose, correct: mockCorrect };

  for (const action of ['record', 'close', 'correct'] as const) {
    expect((await PATCH(bodyRequest('PATCH', { ...bodies[action], expected_row_version: ' 7001 ' }))).status).toBe(200);
    expect(mocks[action]).toHaveBeenLastCalledWith(expect.objectContaining({ expectedRowVersion: '7001' }));

    expect((await PATCH(bodyRequest('PATCH', bodies[action]))).status).toBe(200);
    expect(mocks[action].mock.calls.at(-1)?.[0].expectedRowVersion).toBeUndefined();

    // null is "none named", the same as leaving it out.
    expect((await PATCH(bodyRequest('PATCH', { ...bodies[action], expected_row_version: null }))).status).toBe(200);
    expect(mocks[action].mock.calls.at(-1)?.[0].expectedRowVersion).toBeUndefined();

    // Sent, but not a version: refused, and the write is not attempted. Letting
    // it through as "none named" would save over the record unguarded.
    const callsBefore = mocks[action].mock.calls.length;
    for (const notAVersion of [7001, '  ', '', {}, true]) {
      const refused = await PATCH(bodyRequest('PATCH', { ...bodies[action], expected_row_version: notAVersion }));
      expect(refused.status).toBe(400);
      expect(((await refused.json()) as { error: string }).error).toMatch(/expected_row_version/);
    }
    expect(mocks[action].mock.calls.length).toBe(callsBefore);
  }
});

// F-135: a request key makes a repeated tap answer with the first execution.
describe('POST request_key (F-135)', () => {
  test('the key is passed to the module as sent; a start without one passes null', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockStart.mockResolvedValue({ execution_id: 'ex-1', protocol_id: 'p-1', protocol_version: 1, athlete_id: 'ath-1', decision_id: null });

    const key = ' tap-1 ';
    expect((await POST(bodyRequest('POST', { athlete_id: 'ath-1', protocol_id: 'p-1', request_key: key }))).status).toBe(200);
    expect(mockStart).toHaveBeenLastCalledWith(expect.objectContaining({ requestKey: key }));

    expect((await POST(bodyRequest('POST', { athlete_id: 'ath-1', protocol_id: 'p-1' }))).status).toBe(200);
    expect(mockStart).toHaveBeenLastCalledWith(expect.objectContaining({ requestKey: null }));
    expect(mockAudit).toHaveBeenCalledTimes(2);
  });

  test('a replay is answered with the first execution and replayed: true, and records no second audit event', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockStart.mockResolvedValue({
      execution_id: 'ex-first', protocol_id: 'p-1', protocol_version: 1, athlete_id: 'ath-1', decision_id: null, replayed: true, started_by_account_id: 'acct-1',
    });

    const response = await POST(bodyRequest('POST', { athlete_id: 'ath-1', protocol_id: 'p-1', request_key: 'tap-1' }));
    expect(response.status).toBe(200);
    const payload = (await response.json()) as { item: Record<string, unknown>; replayed?: boolean };
    expect(payload.replayed).toBe(true);
    expect(payload.item.execution_id).toBe('ex-first');
    expect(payload.item).not.toHaveProperty('replayed');
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test.each([['acct-1', true], ['acct-2', false]])('a replay of a record %s started says whether it is the caller\'s own: %s', async (started_by_account_id, own) => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    // Corrected by the caller since, which makes it no more theirs.
    mockStart.mockResolvedValue({ execution_id: 'ex-first', athlete_id: 'ath-1', replayed: true, recorded_by_account_id: 'acct-1', started_by_account_id });
    const response = await POST(bodyRequest('POST', { athlete_id: 'ath-1', protocol_id: 'p-1', request_key: 'tap-1' }));
    expect(await response.json()).toMatchObject({ replayed: true, replayed_own: own });
  });

  test('a first start says nothing about replay', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockStart.mockResolvedValue({ execution_id: 'ex-new', protocol_id: 'p-1', protocol_version: 1, athlete_id: 'ath-1', decision_id: null });

    const payload = (await (await POST(bodyRequest('POST', { athlete_id: 'ath-1', protocol_id: 'p-1', request_key: 'tap-2' }))).json()) as Record<string, unknown>;
    expect(payload).not.toHaveProperty('replayed');
    expect(mockAudit).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['blank', ''],
    ['all spaces', '   '],
    ['over 200 characters', 'k'.repeat(201)],
    ['holding a NUL', `tap${String.fromCharCode(0)}1`],
    ['not text', 12],
  ])('a key that is %s is refused before anything is written', async (_label, key) => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    const response = await POST(bodyRequest('POST', { athlete_id: 'ath-1', protocol_id: 'p-1', request_key: key }));
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toMatch(/request_key/);
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a key of exactly 200 characters is accepted', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockStart.mockResolvedValue({ execution_id: 'ex-1', protocol_id: 'p-1', protocol_version: 1, athlete_id: 'ath-1', decision_id: null });
    const key = 'k'.repeat(200);
    expect((await POST(bodyRequest('POST', { athlete_id: 'ath-1', protocol_id: 'p-1', request_key: key }))).status).toBe(200);
    expect(mockStart).toHaveBeenLastCalledWith(expect.objectContaining({ requestKey: key }));
  });
});

// W4 item 7, the offline save queue (OD-2026-11-21-006, OW27-34 A: a kept save is "tied to the
// account that made it"; Overwatch Q3 A on #2158). A log resent from the open page names the
// account that made it; another account signed in now is refused and nothing is written.
describe('POST made_by_account_id (W4 item 7)', () => {
  const STARTED = { execution_id: 'ex-1', protocol_id: 'p-1', protocol_version: 1, athlete_id: 'ath-1', decision_id: null };

  test('without it, a log starts exactly as before', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockStart.mockResolvedValue(STARTED);

    const response = await POST(bodyRequest('POST', { athlete_id: 'ath-1', protocol_id: 'p-1', request_key: 'tap-1' }));
    expect(response.status).toBe(200);
    expect(mockStart).toHaveBeenCalledTimes(1);
    expect(mockAudit).toHaveBeenCalledTimes(1);
  });

  test('made by the account signed in now, it starts as usual', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockStart.mockResolvedValue(STARTED);

    const response = await POST(bodyRequest('POST', { athlete_id: 'ath-1', protocol_id: 'p-1', request_key: 'tap-1', made_by_account_id: 'acct-1' }));
    expect(response.status).toBe(200);
    expect(mockStart).toHaveBeenCalledTimes(1);
  });

  test('made by another account, it is refused with 409 before anything is read or written', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ accountId: 'acct-next' }));

    const response = await POST(bodyRequest('POST', { athlete_id: 'ath-1', protocol_id: 'p-1', request_key: 'tap-1', made_by_account_id: 'acct-1' }));
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: 'SAVE_MADE_BY_ANOTHER_ACCOUNT' });
    expect(mockAccess).not.toHaveBeenCalled();
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test.each([
    ['blank', ''],
    ['a number', 1],
  ])('a made_by_account_id that is %s is refused with 400 and nothing is written', async (_label, madeBy) => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    const response = await POST(bodyRequest('POST', { athlete_id: 'ath-1', protocol_id: 'p-1', made_by_account_id: madeBy }));
    expect(response.status).toBe(400);
    expect(mockStart).not.toHaveBeenCalled();
  });
});

// LIVECLASS-1: the class screen reads what was logged in one session run. Same roles, same athlete gate.
describe('GET ?session_run_id= (LIVECLASS-1)', () => {
  const runRequest = (query: string) =>
    new NextRequest(`http://localhost/api/pilot/coach/intervention-executions?${query}`);

  test('reads one run and keeps only executions whose athlete the caller may reach', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockList.mockResolvedValueOnce([
      { execution_id: 'ex-mine', athlete_id: 'ath-mine', session_run_id: 'ssrun_1_ab12cd34' },
      { execution_id: 'ex-theirs', athlete_id: 'ath-theirs', session_run_id: 'ssrun_1_ab12cd34' },
    ]);
    mockAccessible.mockResolvedValueOnce(new Set(['ath-mine']));

    const response = await GET(runRequest('session_run_id=ssrun_1_ab12cd34'));

    expect(response.status).toBe(200);
    expect(mockList).toHaveBeenCalledWith('org-1', undefined, 'ssrun_1_ab12cd34');
    const payload = (await response.json()) as { items: Array<{ execution_id: string }> };
    expect(payload.items.map((item) => item.execution_id)).toEqual(['ex-mine']);
  });

  // Slice 9 (S9-03): a row the caller may not reach shows neither its option nor its session days.
  test('a row the caller may not reach shows neither its option nor its session days', async () => {
    const delivered = (lineage: string, day: string) => ({
      option: { kind: 'workout', lineage_id: lineage, version: 1, demand_level: null },
      option_recorded_on: day,
      delivered_session_days: [day],
    });
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockList.mockResolvedValueOnce([
      { execution_id: 'ex-mine', athlete_id: 'ath-mine', session_run_id: 'ssrun_1_ab12cd34', ...delivered('lin-mine', '2026-12-01') },
      { execution_id: 'ex-theirs', athlete_id: 'ath-theirs', session_run_id: 'ssrun_1_ab12cd34', ...delivered('lin-theirs', '2026-12-09') },
    ]);
    mockAccessible.mockResolvedValueOnce(new Set(['ath-mine']));

    const response = await GET(runRequest('session_run_id=ssrun_1_ab12cd34'));

    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain('lin-theirs');
    expect(text).not.toContain('2026-12-09');
    expect((JSON.parse(text) as { items: unknown[] }).items).toEqual([
      { execution_id: 'ex-mine', athlete_id: 'ath-mine', session_run_id: 'ssrun_1_ab12cd34', ...delivered('lin-mine', '2026-12-01') },
    ]);
  });

  test('with athlete_id as well, the athlete gate runs first and refuses before any read', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockAccess.mockRejectedValue(new Error('Forbidden: coach not assigned to athlete'));
    const response = await GET(runRequest('session_run_id=ssrun_1_ab12cd34&athlete_id=ath-not-mine'));
    expect(response.status).toBe(403);
    expect(mockList).not.toHaveBeenCalled();
  });

  test('athletes and parents are refused, run id or not', async () => {
    for (const role of ['athlete', 'parent', 'platform_owner'] as const) {
      mockRequirePrincipal.mockResolvedValue(principal({ role }));
      expect((await GET(runRequest('session_run_id=ssrun_1_ab12cd34'))).status).toBeGreaterThanOrEqual(400);
    }
    expect(mockList).not.toHaveBeenCalled();
  });

  test('a run id that is not one is refused with a 400 and nothing is read', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    const response = await GET(runRequest(`session_run_id=${encodeURIComponent("x' or 1=1 --")}`));
    expect(response.status).toBe(400);
    expect(mockList).not.toHaveBeenCalled();
  });
});

describe('when it started, and the setting it was trained in (SIA-05)', () => {
  const NOW = new Date('2026-03-10T20:00:00.000Z').getTime();
  const DAY_MS = 24 * 60 * 60 * 1000;
  const start = (body: Record<string, unknown>) => POST(bodyRequest('POST', { athlete_id: 'ath-1', protocol_id: 'p-1', ...body }));

  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    mockRequirePrincipal.mockResolvedValue(principal({}));
    for (const write of [mockStart, mockRecord, mockClose, mockCorrect]) write.mockResolvedValue({ execution_id: 'ex-1', lineage_id: 'ex-1', version: 1 });
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test.each([
    ['nothing', {}, null, false],
    ['a "now" with no time to vouch for', { started_ms_ago: null }, null, true],
    ['a typed time beside it', { started_ms_ago: null, actual_start: '2026-03-10T15:15' }, '2026-03-10T19:15:00.000Z', false],
    ['this moment', { started_ms_ago: 0 }, '2026-03-10T20:00:00.000Z', true],
    ['a tap 90 seconds old', { started_ms_ago: 90_000 }, '2026-03-10T19:58:30.000Z', true],
    ['a tap a whole day old', { started_ms_ago: DAY_MS }, '2026-03-09T20:00:00.000Z', true],
    // Daylight time began on March 8: 3:15 PM in the gym is four hours behind UTC.
    ["a typed time, which is the gym's", { actual_start: '2026-03-10T15:15' }, '2026-03-10T19:15:00.000Z', false],
    ['a typed time with its zone', { actual_start: '2026-03-10T19:15:00Z' }, '2026-03-10T19:15:00.000Z', false],
    ['a typed time with an offset', { actual_start: '2026-03-10T21:15+02:00' }, '2026-03-10T19:15:00.000Z', false],
  ])('a start that sends %s', async (_label, body, actualStart, startIsMeasured) => {
    expect((await start(body)).status).toBe(200);
    expect(mockStart).toHaveBeenCalledWith(expect.objectContaining({ actualStart, startIsMeasured }));
  });

  test.each([
    ['a negative age', { started_ms_ago: -1 }],
    ['an age over a day', { started_ms_ago: DAY_MS + 1 }],
    ['a part of a millisecond', { started_ms_ago: 1.5 }],
    ['an age as text', { started_ms_ago: '1000' }],
    ['both ways of saying when', { started_ms_ago: 0, actual_start: '2026-03-10T15:15' }],
  ])('a start that sends %s is a 400 and starts nothing', async (_label, body) => {
    expect((await start(body)).status).toBe(400);
    expect(mockStart).not.toHaveBeenCalled();
  });

  const writes: Array<[string, (body: Record<string, unknown>) => Promise<Response>, jest.Mock]> = [
    ['start', start, mockStart],
    ['record', (body) => PATCH(bodyRequest('PATCH', { action: 'record', execution_id: 'ex-1', ...body })), mockRecord],
    ['close', (body) => PATCH(bodyRequest('PATCH', { action: 'close', execution_id: 'ex-1', outcome: 'completed', ...body })), mockClose],
    ['correct', (body) => PATCH(bodyRequest('PATCH', { action: 'correct', execution_id: 'ex-1', correction_reason: 'x', ...body })), mockCorrect],
  ];

  test.each(writes)('%s refuses a typed start it cannot read, one in the future, and a setting that is not one of the nine words', async (_label, write, mock) => {
    for (const [body, reason] of [
      [{ actual_start: 'this morning' }, /must be a date and time/],
      [{ actual_start: '2026-03-10' }, /must be a date and time/],
      [{ actual_start: '2026-01-15 05:30 PM' }, /must be a date and time/],
      [{ actual_start: '2026-02-30T10:00Z' }, /must be a date and time/],
      [{ actual_start: '0000-01-01T00:00Z' }, /must be a date and time/],
      [{ actual_start: 1_773_172_800_000 }, /must be a date and time/],
      [{ actual_start: '2026-03-10T16:01' }, /in the future/],
      [{ trained_task_context_key: 'open_floor' }, /must be one of/],
      [{ trained_task_context_key: 'drill:D-1' }, /must be one of/],
      [{ trained_task_context_key: 'block:b-1' }, /must be one of/],
      [{ trained_task_context_key: 'context:brutal' }, /must be one of/],
      [{ trained_task_context_key: '' }, /must be one of/],
      [{ trained_task_context_key: 3 }, /must be one of/],
    ] as const) {
      const response = await write(body);
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: string }).error).toMatch(reason);
    }
    expect(mock).not.toHaveBeenCalled();
  });

  test.each(writes)('%s hands the module each of the nine setting words', async (_label, write, mock) => {
    for (const word of [
      'session', 'drill_assignment', 'assessment', 'film_study', 'open_floor',
      'technical_sparring', 'sparring_games', 'sparring_drills', 'open_sparring',
    ]) {
      expect((await write({ trained_task_context_key: `context:${word}` })).status).toBe(200);
      expect(mock).toHaveBeenLastCalledWith(expect.objectContaining({ trainedTaskContextKey: `context:${word}` }));
    }
  });

  test.each(writes.slice(1))('%s refuses started_ms_ago, which only a start can use', async (_label, write, mock) => {
    expect((await write({ started_ms_ago: 0 })).status).toBe(400);
    expect(mock).not.toHaveBeenCalled();
  });

  test.each(writes.slice(2))("%s reads a typed end as the gym's time, like the start, and refuses one it cannot read", async (_label, write, mock) => {
    expect((await write({ actual_end: 'garbage' })).status).toBe(400);
    expect(mock).not.toHaveBeenCalled();
    expect((await write({ actual_end: '2026-03-10T15:45' })).status).toBe(200);
    expect(mock.mock.lastCall[0].actualEnd).toBe('2026-03-10T19:45:00.000Z');
    await write({});
    expect(mock.mock.lastCall[0].actualEnd).toBeNull();
  });

  test.each(writes.slice(1))('%s tells "not answered" from "not mentioned", and an empty start box is not mentioned', async (_label, write, mock) => {
    await write({ trained_task_context_key: null, actual_start: '' });
    expect(mock.mock.lastCall[0]).toMatchObject({ trainedTaskContextKey: null });
    expect(mock.mock.lastCall[0].actualStart).toBeUndefined();
    await write({});
    expect(mock.mock.lastCall[0].trainedTaskContextKey).toBeUndefined();
  });
});

describe('PATCH record_delivery (slice 9): which option, and on which days', () => {
  const JAB_B = { kind: 'drill', lineage_id: 'lin-jab-ladder', version: 3, demand_level: 'B' };
  const deliver = (body: Record<string, unknown>) => PATCH(bodyRequest('PATCH', {
    action: 'record_delivery', execution_id: 'ex-1', athlete_id: 'ath-1', expected_row_version: '901', ...body,
  }));

  beforeEach(() => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockDeliver.mockResolvedValue({ item: { execution_id: 'ex-1' }, unchanged: false });
  });

  test("checks the request's athlete before any ledger row is read, and hands the writer the gym of the person", async () => {
    const response = await deliver({ option: JAB_B, delivered_session_days: ['2026-11-04', '2026-11-02', '2026-11-02'] });
    expect(response.status).toBe(200);
    expect(mockAccess).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1' }), 'ath-1');
    expect(mockAccess.mock.invocationCallOrder[0]).toBeLessThan(mockDeliver.mock.invocationCallOrder[0]);
    // The record is read only by the writer, with the athlete in its key: not by the PATCH's own lookup.
    expect(mockGetExecution).not.toHaveBeenCalled();
    expect(mockDeliver).toHaveBeenCalledWith({
      organizationId: 'org-1', athleteId: 'ath-1', executionId: 'ex-1', expectedRowVersion: '901',
      option: JAB_B, deliveredSessionDays: ['2026-11-04', '2026-11-02', '2026-11-02'],
    });
    expect(mockAudit).toHaveBeenCalledTimes(1);
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      event_type: 'update', entity_type: 'intervention_execution', entity_id: 'ex-1', details: { action: 'record_delivery' },
    }));
  });

  test('a workout is named at no level; left out, the days or the option stay undefined', async () => {
    await deliver({ option: { kind: 'workout', lineage_id: 'wtp-pads', version: 1 } });
    expect(mockDeliver.mock.lastCall[0]).toMatchObject({
      option: { kind: 'workout', lineage_id: 'wtp-pads', version: 1, demand_level: null },
    });
    expect(mockDeliver.mock.lastCall[0].deliveredSessionDays).toBeUndefined();
    await deliver({ delivered_session_days: [] });
    expect(mockDeliver.mock.lastCall[0].option).toBeUndefined();
  });

  test('a caller refused this athlete is refused before anything is read or written', async () => {
    mockAccess.mockRejectedValue(new ForbiddenError('Forbidden'));
    expect((await deliver({ option: JAB_B })).status).toBe(403);
    expect(mockGetExecution).not.toHaveBeenCalled();
    expect(mockDeliver).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('each refusal comes before the writer is called, with its reason', async () => {
    for (const [body, reason] of [
      [{ athlete_id: undefined, option: JAB_B }, /Missing athlete_id/],
      [{ expected_row_version: undefined, option: JAB_B }, /needs expected_row_version/],
      [{ expected_row_version: 7, option: JAB_B }, /expected_row_version must be/],
      [{}, /Send option or delivered_session_days/],
      [{ option: null }, /Clearing the option or the session days is a correction/],
      [{ delivered_session_days: null }, /Clearing the option or the session days is a correction/],
      [{ option: { ...JAB_B, colour: 'red' } }, /option does not take colour/],
      [{ option: { ...JAB_B, demand_level: undefined } }, /demand_level must be A, B or C/],
      [{ option: { kind: 'workout', lineage_id: 'wtp-pads', version: 1, demand_level: 'B' } }, /A workout has no option.demand_level/],
      [{ option: { ...JAB_B, kind: 'lesson' } }, /option.kind must be/],
      [{ option: { ...JAB_B, lineage_id: '  ' } }, /lineage_id must name/],
      [{ option: { ...JAB_B, version: 0 } }, /version must be a whole number/],
      [{ option: { ...JAB_B, version: 2147483648 } }, /version must be a whole number/],
      [{ option: [JAB_B] }, /option must be/],
      [{ delivered_session_days: ['2026-02-30'] }, /calendar days/],
      [{ delivered_session_days: '2026-11-02' }, /calendar days/],
      [{ delivered_session_days: ['2026-11-02T10:00:00Z'] }, /calendar days/],
      [{ delivered_session_days: Array(367).fill('2026-11-02') }, /holds at most 366 entries/],
      // Counted before any entry is read: a long list is refused without walking it.
      [{ delivered_session_days: Array(367).fill('not a day') }, /holds at most 366 entries/],
      [{ option: { ...JAB_B, lineage_id: `lin${String.fromCharCode(0)}jab` } }, /lineage_id must name/],
      [{ athlete_id: `ath${String.fromCharCode(0)}1`, option: JAB_B }, /athlete_id must not hold a NUL character/],
      [{ execution_id: `ex${String.fromCharCode(0)}1`, option: JAB_B }, /execution_id must not hold a NUL character/],
      [{ option: JAB_B, notes: 'ran long' }, /record_delivery does not take notes\. It records only the option and the session days/],
      [{ option: JAB_B, adherence: null }, /record_delivery does not take adherence/],
    ] as const) {
      const response = await deliver(body);
      expect({ body, status: response.status }).toEqual({ body, status: 400 });
      expect(((await response.json()) as { error: string }).error).toMatch(reason);
    }
    expect(mockDeliver).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('athletes, parents and the platform owner are refused before anything is read', async () => {
    for (const role of ['athlete', 'parent', 'platform_owner'] as const) {
      mockRequirePrincipal.mockResolvedValue(principal({ role }));
      expect((await deliver({ option: JAB_B })).status).toBe(403);
    }
    expect(mockAccess).not.toHaveBeenCalled();
    expect(mockDeliver).not.toHaveBeenCalled();
  });

  test("another athlete's record is not found; a save that changed nothing says so and audits nothing", async () => {
    mockDeliver.mockResolvedValueOnce(null);
    expect((await deliver({ option: JAB_B })).status).toBe(404);
    mockDeliver.mockResolvedValueOnce({ item: { execution_id: 'ex-1' }, unchanged: true });
    const same = await deliver({ option: JAB_B });
    expect({ status: same.status, body: await same.json() }).toEqual({ status: 200, body: { item: { execution_id: 'ex-1' }, unchanged: true } });
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test("the writer's refusals are answered in its words: another gym's option, a day after today, a moved record", async () => {
    for (const [error, status] of [
      [new ValidationError("That option is not in this gym's library.", 'INTERVENTION_OPTION_NOT_IN_LIBRARY'), 400],
      [new ValidationError('A session day is after today.', 'INTERVENTION_SESSION_DAY_IN_FUTURE'), 400],
      [new ConflictError('This work is closed. Record its option or session days with a correction.', 'INTERVENTION_EXECUTION_CLOSED'), 409],
    ] as const) {
      mockDeliver.mockRejectedValueOnce(error);
      const response = await deliver({ option: JAB_B });
      expect({ status: response.status, body: await response.json() })
        .toEqual({ status, body: expect.objectContaining({ error: error.message, code: error.code }) });
    }
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test("the facts of record, close and correct, and the start's started_ms_ago, are refused by name with record_delivery", async () => {
    for (const field of ['actual_exposure', 'trained_context', 'task_constraint', 'partner_context', 'adherence', 'deviations',
      'deviation_reason', 'notes', 'actual_start', 'trained_task_context_key', 'outcome', 'stop_change_reason', 'actual_end',
      'correction_reason', 'started_ms_ago']) {
      const response = await deliver({ option: JAB_B, [field]: '' });
      expect({ field, status: response.status, error: ((await response.json()) as { error: string }).error })
        .toEqual({ field, status: 400, error: `record_delivery does not take ${field}. It records only the option and the session days.` });
    }
    expect(mockAccess).not.toHaveBeenCalled();
    expect(mockDeliver).not.toHaveBeenCalled();
    // 366 entries is the most a list holds; that many is taken.
    expect((await deliver({ delivered_session_days: Array(366).fill('2026-11-02') })).status).toBe(200);
  });

  test('record and close refuse the option and the session days by name, before the record is read', async () => {
    const send = (body: Record<string, unknown>) => PATCH(bodyRequest('PATCH', { execution_id: 'ex-1', ...body }));
    for (const action of ['record', 'close'] as const) {
      for (const field of ['option', 'delivered_session_days']) {
        for (const value of [null, field === 'option' ? JAB_B : ['2026-11-02']]) {
          const response = await send({ action, outcome: 'completed', notes: 'x', [field]: value });
          expect({ action, field, value, status: response.status, error: ((await response.json()) as { error: string }).error }).toEqual({
            action, field, value, status: 400,
            error: `${action} does not take ${field}. Send the option and the session days with record_delivery; clear them with a correction.`,
          });
        }
      }
    }
    expect(mockGetExecution).not.toHaveBeenCalled();
    expect(mockRecord).not.toHaveBeenCalled();
    expect(mockClose).not.toHaveBeenCalled();
  });

  test('a NUL in either id is refused on every action before the database; the screens\' bodies still pass', async () => {
    mockGetExecution.mockResolvedValue({ athlete_id: 'ath-1' });
    mockRecord.mockResolvedValue({ execution_id: 'ex-1' });
    mockClose.mockResolvedValue({ execution_id: 'ex-1', adherence: 'delivered_as_planned' });
    mockCorrect.mockResolvedValue({ execution_id: 'ex-2', lineage_id: 'ex-1', version: 2 });
    const bodies = {
      record: { action: 'record', notes: 'x' },
      // The executions page's close and correct, as it sends them (page.tsx).
      close: {
        action: 'close', expected_row_version: '901', outcome: 'completed', adherence: 'delivered_as_planned', trained_context: 'controlled',
        deviations: '', deviation_reason: '', stop_change_reason: '', notes: '', actual_exposure: { rounds: 3 },
      },
      correct: {
        action: 'correct', expected_row_version: '901', correction_reason: 'typo', outcome: 'completed', adherence: 'delivered_as_planned',
        trained_context: 'controlled', deviations: '', stop_change_reason: '', notes: '', actual_exposure: { rounds: 3 },
      },
    };
    const delivery = { action: 'record_delivery', athlete_id: 'ath-1', expected_row_version: '901', option: JAB_B };
    for (const [action, body] of Object.entries({ ...bodies, record_delivery: delivery })) {
      for (const [field, value] of [['execution_id', `ex${String.fromCharCode(0)}1`], ['athlete_id', `ath${String.fromCharCode(0)}1`]]) {
        const response = await PATCH(bodyRequest('PATCH', { execution_id: 'ex-1', ...body, [field]: value }));
        expect({ action, field, status: response.status }).toEqual({ action, field, status: 400 });
        expect(((await response.json()) as { error: string }).error).toBe(`${field} must not hold a NUL character.`);
      }
      // Neither the record nor the athlete was read.
      expect({ action, record: mockGetExecution.mock.calls.length, athlete: mockAccess.mock.calls.length })
        .toEqual({ action, record: 0, athlete: 0 });
      const passed = await PATCH(bodyRequest('PATCH', { execution_id: 'ex-1', ...body }));
      expect({ action, status: passed.status, body: await passed.json() }).toEqual({ action, status: 200, body: expect.anything() });
      mockGetExecution.mockClear();
      mockAccess.mockClear();
    }
  });

  test('a correction passes the option and the days as sent: left out keeps, null clears', async () => {
    mockCorrect.mockResolvedValue({ execution_id: 'ex-2', lineage_id: 'ex-1', version: 2 });
    const correct = (body: Record<string, unknown>) => PATCH(bodyRequest('PATCH', {
      action: 'correct', execution_id: 'ex-1', correction_reason: 'wrong drill', expected_row_version: '901', ...body,
    }));
    expect((await correct({})).status).toBe(200);
    expect(mockCorrect.mock.lastCall[0]).toMatchObject({ expectedRowVersion: '901' });
    expect(mockCorrect.mock.lastCall[0].option).toBeUndefined();
    expect(mockCorrect.mock.lastCall[0].deliveredSessionDays).toBeUndefined();
    await correct({ option: null, delivered_session_days: null });
    expect(mockCorrect.mock.lastCall[0]).toMatchObject({ option: null, deliveredSessionDays: null });
    await correct({ option: JAB_B, delivered_session_days: ['2026-11-02'] });
    expect(mockCorrect.mock.lastCall[0]).toMatchObject({ option: JAB_B, deliveredSessionDays: ['2026-11-02'] });
    mockCorrect.mockClear();
    expect((await correct({ option: { ...JAB_B, colour: 'red' } })).status).toBe(400);
    expect((await correct({ delivered_session_days: ['2026-13-01'] })).status).toBe(400);
    expect((await correct({ delivered_session_days: Array(367).fill('2026-11-02') })).status).toBe(400);
    expect(mockCorrect).not.toHaveBeenCalled();
  });
});
