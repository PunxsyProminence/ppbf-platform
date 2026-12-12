import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import { requirePrincipal } from '@/src/server/pilot/http';
import {
  SessionScriptRunError,
  getLiveRunForCoach,
  listSettledRunsForScript,
  startClassPlanRun,
  startSessionScriptRun,
} from '@/src/server/pilot/sessionScriptRuns';
import { SessionRunClassError, describeRunClass, listTieableClasses } from '@/src/server/pilot/sessionRunClass';
import { latestFinishAnswer, staffPermittedAthletes } from '@/src/server/pilot/sessionRunAthletes';
import { getNoteEvent, sessionRunNotes } from '@/src/server/pilot/appNotes';

// requireRole and jsonError are deliberately NOT mocked -- role gating and error mapping are two of
// the three things this suite exists to prove, and mocking them would leave both unexercised.
jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));
jest.mock('@/src/server/pilot/sessionRunClass', () => ({
  ...jest.requireActual('@/src/server/pilot/sessionRunClass'),
  describeRunClass: jest.fn(),
  listTieableClasses: jest.fn(),
}));
jest.mock('@/src/server/pilot/sessionScriptRuns', () => ({
  ...jest.requireActual('@/src/server/pilot/sessionScriptRuns'),
  getLiveRunForCoach: jest.fn(),
  listSettledRunsForScript: jest.fn(),
  startClassPlanRun: jest.fn(),
  startSessionScriptRun: jest.fn(),
}));

// FLOOR-1 (27D-F5): the stored finish answer is sessionRunContactLevels.pg.test.ts's; here only what
// the route adds to it and who may ask.
jest.mock('@/src/server/pilot/sessionRunAthletes', () => ({
  ...jest.requireActual('@/src/server/pilot/sessionRunAthletes'),
  latestFinishAnswer: jest.fn(),
  staffPermittedAthletes: jest.fn(),
}));
jest.mock('@/src/server/pilot/appNotes', () => ({
  ...jest.requireActual('@/src/server/pilot/appNotes'),
  sessionRunNotes: jest.fn(),
  getNoteEvent: jest.fn(),
}));

const mockPrincipal = jest.mocked(requirePrincipal);
const mockGetLive = jest.mocked(getLiveRunForCoach);
const mockListSettled = jest.mocked(listSettledRunsForScript);
const mockStart = jest.mocked(startSessionScriptRun);
const mockStartClassPlan = jest.mocked(startClassPlanRun);

const liveRun = {
  organization_id: 'org-1',
  run_id: 'ssrun_1',
  script_id: 'scr-1',
  script_version: 2,
  activity_id: null,
  delivered_by_account_id: 'acct-coach',
  delivered_on: '2026-08-09',
  athletes_present: 11,
  blocks_completed: null,
  reset_protocol_used: false,
  deviation_note: '',
  what_worked: '',
  what_did_not: '',
  created_at: '2026-08-09T16:00:00.000Z',
  run_state: 'in_progress' as const,
  started_at: '2026-08-09T16:00:00.000Z',
  ended_at: null,
  current_block_id: 'blk-1',
  paused_at: null,
  paused_seconds: 0,
  show_on_wall: false,
  class_id: null,
  elapsed_seconds: 600,
  is_paused: false,
};

function asCoach(role = 'coach') {
  mockPrincipal.mockResolvedValue({
    accountId: 'acct-coach',
    organizationId: 'org-1',
    role,
  } as Awaited<ReturnType<typeof requirePrincipal>>);
}

function post(body: unknown) {
  return new NextRequest('http://localhost/api/pilot/session-scripts/runs', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

function get() {
  return new NextRequest('http://localhost/api/pilot/session-scripts/runs');
}

beforeEach(() => {
  jest.clearAllMocks();
  asCoach();
});

describe('GET runs — resume', () => {
  // "You have nothing running" is a successful answer to "do I have a session in progress", not a
  // missing resource. A 404 here would make the floor UI treat the normal case as an error.
  it('answers 200 with run:null when the coach has no live session', async () => {
    mockGetLive.mockResolvedValue(null);
    const response = await GET(get());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ run: null });
  });

  it('returns the live run including the server-computed clock', async () => {
    mockGetLive.mockResolvedValue(liveRun);
    const response = await GET(get());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.run.run_id).toBe('ssrun_1');
    expect(body.run.elapsed_seconds).toBe(600);
    expect(body.run.is_paused).toBe(false);
  });

  it('scopes the lookup to the calling coach and organization, not to anything in the request', async () => {
    mockGetLive.mockResolvedValue(null);
    await GET(get());
    expect(mockGetLive).toHaveBeenCalledWith('org-1', 'acct-coach');
  });

  // A run records who was on the floor, so browsing the plan and delivering it are different
  // permissions even though they read the same script.
  it.each(['athlete', 'parent', 'board', 'volunteer'])('refuses role %s', async (role) => {
    asCoach(role);
    mockGetLive.mockResolvedValue(liveRun);
    const response = await GET(get());
    expect(response.status).toBe(403);
    expect(mockGetLive).not.toHaveBeenCalled();
  });

  it.each(['coach', 'admin', 'organization_admin'])(
    'allows role %s',
    async (role) => {
      asCoach(role);
      mockGetLive.mockResolvedValue(null);
      expect((await GET(get())).status).toBe(200);
    },
  );
});

// Running a session is gym work, done from the gym's own accounts: the platform owner is refused
// on every verb of this file (OD-2026-10-08-003 R2 and PLAN-3), and the gym's own admin is not.
describe('platform owner is kept off session runs', () => {
  it('refuses platform_owner the live-run read before touching the module', async () => {
    asCoach('platform_owner');
    mockGetLive.mockResolvedValue(liveRun);
    const response = await GET(get());
    expect(response.status).toBe(403);
    expect(mockGetLive).not.toHaveBeenCalled();
  });

  it('refuses platform_owner the delivery history', async () => {
    asCoach('platform_owner');
    mockListSettled.mockResolvedValue([liveRun] as never);
    const response = await GET(
      new NextRequest('http://localhost/api/pilot/session-scripts/runs?script_id=scr-1'),
    );
    expect(response.status).toBe(403);
    expect(mockListSettled).not.toHaveBeenCalled();
  });

  it('refuses platform_owner starting a run', async () => {
    asCoach('platform_owner');
    mockStart.mockResolvedValue(liveRun);
    const response = await POST(post({ script_id: 'scr-1' }));
    expect(response.status).toBe(403);
    expect(mockStart).not.toHaveBeenCalled();
  });

  it.each(['organization_admin', 'admin', 'coach'])('lets %s read the history and start a run', async (role) => {
    asCoach(role);
    mockListSettled.mockResolvedValue([] as never);
    mockStart.mockResolvedValue(liveRun);
    const history = await GET(
      new NextRequest('http://localhost/api/pilot/session-scripts/runs?script_id=scr-1'),
    );
    expect(history.status).toBe(200);
    const started = await POST(post({ script_id: 'scr-1' }));
    expect(started.status).toBe(201);
    expect(mockStart).toHaveBeenCalledTimes(1);
  });
});

describe('GET runs?script_id — delivery history', () => {
  const settledRun = {
    ...liveRun,
    run_id: 'ssrun_done',
    run_state: 'completed' as const,
    ended_at: '2026-08-09T17:00:00.000Z',
    current_block_id: null,
  };
  // A row written before live-run tracking existed: run_state is honestly
  // null and must pass through as null, not be dressed as an outcome.
  const legacyRun = {
    ...liveRun,
    run_id: 'ssrun_legacy',
    run_state: null,
    started_at: null,
    ended_at: null,
    current_block_id: null,
    paused_at: null,
    paused_seconds: null,
  };

  it('returns the settled runs for the script, scoped to the caller\'s organization', async () => {
    mockListSettled.mockResolvedValue([settledRun, legacyRun]);
    const response = await GET(new NextRequest('http://localhost/api/pilot/session-scripts/runs?script_id=scr-1'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.runs.map((r: { run_id: string }) => r.run_id)).toEqual(['ssrun_done', 'ssrun_legacy']);
    expect(body.runs[1].run_state).toBeNull();
    // Organization comes from the principal, never from the request.
    expect(mockListSettled).toHaveBeenCalledWith('org-1', 'scr-1');
    // The history branch does not touch the live-run lookup.
    expect(mockGetLive).not.toHaveBeenCalled();
  });

  it('an empty script_id is the live-run lookup, not a history read of nothing', async () => {
    mockGetLive.mockResolvedValue(null);
    const response = await GET(new NextRequest('http://localhost/api/pilot/session-scripts/runs?script_id='));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ run: null });
    expect(mockListSettled).not.toHaveBeenCalled();
  });

  it('a script with no settled runs answers an empty list, not an error', async () => {
    mockListSettled.mockResolvedValue([]);
    const response = await GET(new NextRequest('http://localhost/api/pilot/session-scripts/runs?script_id=scr-unrun'));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ runs: [] });
  });

  // Same gate as the live lookup: both shapes are delivery records and carry
  // who was on the floor -- browsing the plan and reading its deliveries are
  // different permissions even though they concern the same script.
  it.each(['athlete', 'parent', 'board', 'volunteer'])('refuses role %s', async (role) => {
    asCoach(role);
    const response = await GET(new NextRequest('http://localhost/api/pilot/session-scripts/runs?script_id=scr-1'));
    expect(response.status).toBe(403);
    expect(mockListSettled).not.toHaveBeenCalled();
  });
});

describe('POST runs — start', () => {
  it('starts a run and answers 201', async () => {
    mockStart.mockResolvedValue(liveRun);
    const response = await POST(post({ script_id: 'scr-1', athletes_present: 11 }));
    expect(response.status).toBe(201);
    expect(mockStart).toHaveBeenCalledWith('org-1', 'acct-coach', {
      scriptId: 'scr-1',
      activityId: null,
      athletesPresent: 11,
      deliveredOn: undefined,
      classId: null,
      actorRole: 'coach',
    });
  });

  // D4 (OD-2026-10-21-002): a start may name the scheduled class it is running.
  it("passes class_id, trimmed, with the caller's role; absent or null ties nothing", async () => {
    mockStart.mockResolvedValue({ ...liveRun, class_id: 'class-1' });
    const response = await POST(post({ class_id: ' class-1 ' }));
    expect(response.status).toBe(201);
    expect(mockStart).toHaveBeenLastCalledWith('org-1', 'acct-coach', expect.objectContaining({ classId: 'class-1', actorRole: 'coach' }));
    for (const body of [{}, { class_id: null }]) {
      await POST(post(body));
      expect(mockStart).toHaveBeenLastCalledWith('org-1', 'acct-coach', expect.objectContaining({ classId: null }));
    }
  });

  // Codex P1 on #2241: the class's own plan is resolved by the server when Start is committed.
  it('class_plan: true starts the class\'s own plan through startClassPlanRun, and answers the plan it resolved', async () => {
    const resolved = { script_id: 'scr-2', name: 'Footwork night', retired: false, has_blocks: true };
    mockStartClassPlan.mockResolvedValue({ run: { ...liveRun, class_id: 'class-1' }, classPlan: resolved });
    const response = await POST(post({ class_id: ' class-1 ', class_plan: true, athletes_present: 9 }));
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({ run: expect.objectContaining({ class_id: 'class-1' }), class_plan: resolved });
    expect(mockStartClassPlan).toHaveBeenCalledWith('org-1', 'acct-coach', {
      activityId: null,
      athletesPresent: 9,
      deliveredOn: undefined,
      actorRole: 'coach',
      classId: 'class-1',
    });
    expect(mockStart).not.toHaveBeenCalled();
  });

  it('a class with no plan answers class_plan null', async () => {
    mockStartClassPlan.mockResolvedValue({ run: { ...liveRun, class_id: 'class-1' }, classPlan: null });
    const response = await POST(post({ class_id: 'class-1', class_plan: true }));
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual(expect.objectContaining({ class_plan: null }));
  });

  it.each([
    ['without a class', { class_plan: true }],
    ['with a null class', { class_plan: true, class_id: null }],
    ['beside a script', { class_plan: true, class_id: 'class-1', script_id: 'scr-1' }],
    ['as false', { class_plan: false, class_id: 'class-1' }],
    ['as a string', { class_plan: 'true', class_id: 'class-1' }],
    ['as null', { class_plan: null, class_id: 'class-1' }],
  ])('class_plan %s is 400 class_plan, and nothing starts', async (_label, body) => {
    const response = await POST(post(body));
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'class_plan' });
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockStartClassPlan).not.toHaveBeenCalled();
  });

  it('a class refusal from a class-plan start keeps its code and words', async () => {
    mockStartClassPlan.mockRejectedValueOnce(new SessionRunClassError('SESSION_CLASS_NOT_YOURS', 403));
    const response = await POST(post({ class_id: 'class-1', class_plan: true }));
    expect(response.status).toBe(403);
    const body = (await response.json()) as { error: string; message?: string };
    expect(body.error).toBe('SESSION_CLASS_NOT_YOURS');
    expect(body.message).toEqual(expect.any(String));
  });

  it('a class_id that is sent must name a class', async () => {
    for (const classId of ['', '   ', 7, true]) {
      const response = await POST(post({ class_id: classId }));
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: 'class_id' });
    }
    expect(mockStart).not.toHaveBeenCalled();
  });

  it.each([
    ['SESSION_CLASS_NOT_FOUND', 404],
    ['SESSION_CLASS_NOT_YOURS', 403],
    ['SESSION_CLASS_CANCELLED', 409],
    ['SESSION_CLASS_NOT_TODAY', 409],
  ])('maps the class refusal %s to %i with a plain message beside the code', async (code, status) => {
    mockStart.mockRejectedValueOnce(new SessionRunClassError(code, status));
    const response = await POST(post({ class_id: 'class-1' }));
    expect(response.status).toBe(status);
    const body = (await response.json()) as { error: string; message?: string };
    expect(body.error).toBe(code);
    expect(body.message).toEqual(expect.any(String));
  });

  it('maps another live session on the class to 409 SESSION_CLASS_ALREADY_LIVE, worded', async () => {
    mockStart.mockRejectedValueOnce(new SessionScriptRunError('SESSION_CLASS_ALREADY_LIVE', 409));
    const response = await POST(post({ class_id: 'class-1' }));
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string; message?: string };
    expect(body.error).toBe('SESSION_CLASS_ALREADY_LIVE');
    expect(body.message).toMatch(/already running this class/);
  });

  // Issue #1523 (Jason 2026-10-12, "allow a plain session"): no script_id is a plain session.
  it('starts a plain session when no script_id is sent, or it is null', async () => {
    for (const body of [{ athletes_present: 3 }, { script_id: null, athletes_present: 3 }]) {
      mockStart.mockClear();
      const response = await POST(post(body));
      expect(response.status).toBe(201);
      expect(mockStart).toHaveBeenCalledWith(expect.any(String), expect.any(String), expect.objectContaining({ scriptId: null, athletesPresent: 3 }));
    }
  });

  it('a script_id that is sent must name a script', async () => {
    for (const scriptId of ['', '   ', 7]) {
      const response = await POST(post({ script_id: scriptId }));
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: 'script_id' });
    }
    expect(mockStart).not.toHaveBeenCalled();
  });

  // The whole point of the narrow body: these are the server's to set. Accepting either is how a
  // coach's clock becomes whatever their device believed, so they must be refused BY NAME rather
  // than quietly ignored -- a silently dropped field looks like it worked.
  it.each(['run_state', 'started_at', 'ended_at', 'paused_seconds', 'elapsed_seconds', 'show_on_wall'])(
    'refuses %s rather than ignoring it',
    async (field) => {
      const response = await POST(post({ script_id: 'scr-1', [field]: 'anything' }));
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: `UNEXPECTED_FIELD:${field}` });
      expect(mockStart).not.toHaveBeenCalled();
    },
  );

  it('names every unexpected field, sorted, when more than one is sent', async () => {
    const response = await POST(post({ script_id: 'scr-1', zeta: 1, alpha: 2 }));
    await expect(response.json()).resolves.toEqual({ error: 'UNEXPECTED_FIELD:alpha,zeta' });
  });

  it.each([
    ['a negative count', -1],
    ['a fractional count', 2.5],
    ['a string count', '11'],
  ])('rejects athletes_present given %s', async (_label, value) => {
    const response = await POST(post({ script_id: 'scr-1', athletes_present: value }));
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'athletes_present' });
  });

  // Zero present is a real observation, not a missing one, and must not be coerced away.
  it('accepts zero athletes present', async () => {
    mockStart.mockResolvedValue(liveRun);
    await POST(post({ script_id: 'scr-1', athletes_present: 0 }));
    expect(mockStart).toHaveBeenCalledWith(
      'org-1',
      'acct-coach',
      expect.objectContaining({ athletesPresent: 0 }),
    );
  });

  it('passes null athletes_present through as unknown rather than as zero', async () => {
    mockStart.mockResolvedValue(liveRun);
    await POST(post({ script_id: 'scr-1', athletes_present: null }));
    expect(mockStart).toHaveBeenCalledWith(
      'org-1',
      'acct-coach',
      expect.objectContaining({ athletesPresent: null }),
    );
  });

  // delivered_on is which night this was, not when the session started. A timestamp here would
  // invite it to be confused with the start time the server owns.
  // '2026-02-31' and friends satisfy the shape and then fail Postgres's ::date cast, which used to
  // surface as a 500 -- an ordinary bad client date reading as an internal outage.
  it.each(['2026-02-31', '2026-02-30', '2026-04-31', '2026-13-01', '2026-00-10', '2026-01-32'])(
    'rejects the non-existent calendar date %s with a 400 naming the field',
    async (value) => {
      const response = await POST(post({ script_id: 'scr-1', delivered_on: value }));
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: 'delivered_on' });
      expect(mockStart).not.toHaveBeenCalled();
    },
  );

  it.each(['2024-02-29', '2026-02-28', '2026-12-31'])(
    'accepts the real date %s (leap day included)',
    async (value) => {
      mockStart.mockResolvedValue(liveRun);
      const response = await POST(post({ script_id: 'scr-1', delivered_on: value }));
      expect(response.status).toBe(201);
    },
  );

  it.each(['2026-8-9', '09-08-2026', '2026-08-09T16:00:00Z', 'today'])(
    'rejects delivered_on %s',
    async (value) => {
      const response = await POST(post({ script_id: 'scr-1', delivered_on: value }));
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: 'delivered_on' });
    },
  );

  it('accepts a plain calendar date for delivered_on', async () => {
    mockStart.mockResolvedValue(liveRun);
    await POST(post({ script_id: 'scr-1', delivered_on: '2026-08-09' }));
    expect(mockStart).toHaveBeenCalledWith(
      'org-1',
      'acct-coach',
      expect.objectContaining({ deliveredOn: '2026-08-09' }),
    );
  });

  it('rejects a non-object body', async () => {
    const response = await POST(post(['script_id']));
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'INVALID_BODY' });
  });

  it('rejects a malformed JSON body without throwing', async () => {
    const request = new NextRequest('http://localhost/api/pilot/session-scripts/runs', {
      method: 'POST',
      body: '{not json',
      headers: { 'content-type': 'application/json' },
    });
    const response = await POST(request);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'INVALID_BODY' });
  });

  // The module's own error codes must reach the client with their own status, so the UI can tell
  // "you already have one, go resume it" from "this plan has no blocks".
  it.each([
    ['SESSION_RUN_ALREADY_LIVE', 409],
    ['SESSION_SCRIPT_HAS_NO_BLOCKS', 422],
    ['SESSION_SCRIPT_NOT_FOUND', 404],
  ])('maps %s to %i', async (code, status) => {
    mockStart.mockRejectedValue(new SessionScriptRunError(code, status));
    const response = await POST(post({ script_id: 'scr-1' }));
    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toEqual({ error: code });
  });

  // A superseded plan is the one refusal whose remedy the code does not say, so the route words it.
  // The code stays in `error` for anything that switches on it.
  it('maps SESSION_SCRIPT_SUPERSEDED to 409 with a plain message beside the code', async () => {
    mockStart.mockRejectedValue(new SessionScriptRunError('SESSION_SCRIPT_SUPERSEDED', 409));
    const response = await POST(post({ script_id: 'scr-1' }));
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string; message?: string };
    expect(body.error).toBe('SESSION_SCRIPT_SUPERSEDED');
    expect(body.message).toMatch(/replaced by a newer version/);
    expect(body.message).toMatch(/no session was started/);
  });

  it('does not leak an unexpected server error as a run-state code', async () => {
    mockStart.mockRejectedValue(new Error('connection terminated unexpectedly'));
    const response = await POST(post({ script_id: 'scr-1' }));
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(JSON.stringify(body)).not.toContain('connection terminated');
  });

  it.each(['athlete', 'parent'])('refuses role %s before touching the module', async (role) => {
    asCoach(role);
    const response = await POST(post({ script_id: 'scr-1' }));
    expect(response.status).toBe(403);
    expect(mockStart).not.toHaveBeenCalled();
  });
});

// D4 (OD-2026-10-21-002): the start picker's classes, and the live run's class.
describe('GET runs?finish_answer=latest -- the finish answer after a reload (FLOOR-1)', () => {
  const mockLatest = jest.mocked(latestFinishAnswer);
  const mockGym = jest.mocked(staffPermittedAthletes);
  const mockNotes = jest.mocked(sessionRunNotes);
  const latestGet = () => new NextRequest('http://localhost/api/pilot/session-scripts/runs?finish_answer=latest');
  const LATEST = {
    run_id: 'ssrun_9',
    run_state: 'completed' as const,
    started_at: '2026-08-09T16:00:00.000Z',
    ended_at: '2026-08-09T17:00:00.000Z',
    answer: {
      contact_levels: {
        state: 'saved' as const,
        saved: [{ athlete_id: 'ath-2', contact_level: 'open_sparring' }],
        not_saved: [{ athlete_id: 'ath-1', reason: 'MEDICAL_RESTRICTION' as const, message: 'Not saved: held back.' }],
      },
      medical_restriction_notes: [],
    },
  };
  const NOTE = { key: 'no_current_physical' as const, athlete_id: 'ath-2', text: 'No physical on file.', sources: [], lines: [], display: 'full' as const, event_id: 'ev-1' };

  const mockEvent = jest.mocked(getNoteEvent);
  const event = (overrides: Record<string, unknown> = {}) => ({
    event_id: 'ev-1', note_key: 'no_current_physical', athlete_id: 'ath-2', source_kind: 'session_run', source_id: 'ssrun_9',
    display: 'full', shown_at: '2026-08-09T17:00:00.000000Z', shown_to_account_id: 'acct-coach',
    seen_by_account_id: null, seen_at: null, ...overrides,
  }) as Awaited<ReturnType<typeof getNoteEvent>>;

  beforeEach(() => {
    mockEvent.mockResolvedValue(event());
    mockGym.mockResolvedValue([
      { athlete_id: 'ath-1', full_name: 'Ada Reyes' },
      { athlete_id: 'ath-2', full_name: 'Ben Ortiz' },
      { athlete_id: 'ath-3', full_name: 'Cy Marsh' },
    ]);
  });

  it('answers the caller\'s stored answer, the notes replayed (never recorded), and names only of the members it names', async () => {
    mockLatest.mockResolvedValue(LATEST);
    mockNotes.mockResolvedValue({ notes: [NOTE] as never, unchecked: [] });
    const response = await GET(latestGet());
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual({
      finish: {
        run_id: 'ssrun_9',
        run_state: 'completed',
        ended_at: '2026-08-09T17:00:00.000Z',
        ...LATEST.answer,
        app_notes: { notes: [{ ...NOTE, seen_at: null }], unchecked: [] },
        names: { 'ath-1': 'Ada Reyes', 'ath-2': 'Ben Ortiz' },
      },
    });
    expect(mockLatest).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1', accountId: 'acct-coach' }));
    expect(mockNotes).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: 'org-1', shownToAccountId: 'acct-coach', runId: 'ssrun_9', replay: true, saved: LATEST.answer.contact_levels.saved,
    }));
    expect(mockGetLive).not.toHaveBeenCalled();
  });

  it('only showings recorded at the finish go: a note with no showing, and "could not check" lines of this read, are left out', async () => {
    mockLatest.mockResolvedValue(LATEST);
    const unrecorded = { ...NOTE, key: 'usab_pairing', event_id: null };
    const unchecked = { key: 'masters_check', athlete_id: 'ath-2', reason: 'could_not_read', detail: 'x' };
    mockNotes.mockResolvedValue({ notes: [NOTE, unrecorded] as never, unchecked: [unchecked] as never });
    expect((await (await GET(latestGet())).json()).finish.app_notes).toEqual({ notes: [{ ...NOTE, seen_at: null }], unchecked: [] });
  });

  it('a showing already marked seen carries when; one shown to another account, or gone, carries none', async () => {
    mockLatest.mockResolvedValue(LATEST);
    mockNotes.mockResolvedValue({ notes: [NOTE] as never, unchecked: [] });
    mockEvent.mockResolvedValueOnce(event({ seen_by_account_id: 'acct-coach', seen_at: '2026-08-09T17:05:00.000000Z' }));
    expect((await (await GET(latestGet())).json()).finish.app_notes.notes[0].seen_at).toBe('2026-08-09T17:05:00.000000Z');
    expect(mockEvent).toHaveBeenLastCalledWith('org-1', 'ev-1');
    mockEvent.mockResolvedValueOnce(event({ shown_to_account_id: 'acct-other', seen_at: '2026-08-09T17:05:00.000000Z' }));
    expect((await (await GET(latestGet())).json()).finish.app_notes.notes[0].seen_at).toBeNull();
    mockEvent.mockResolvedValueOnce(null);
    expect((await (await GET(latestGet())).json()).finish.app_notes.notes[0].seen_at).toBeNull();
  });

  it('no sparring level saved: no app_notes field; notes that cannot be read: null', async () => {
    mockLatest.mockResolvedValue(LATEST);
    mockNotes.mockResolvedValueOnce(undefined);
    expect((await (await GET(latestGet())).json()).finish).not.toHaveProperty('app_notes');
    mockNotes.mockRejectedValueOnce(new Error('boom'));
    expect((await (await GET(latestGet())).json()).finish.app_notes).toBeNull();
    mockNotes.mockResolvedValueOnce(null);
    expect((await (await GET(latestGet())).json()).finish.app_notes).toBeNull();
  });

  it('nothing to show is { finish: null }, with no notes or names read', async () => {
    mockLatest.mockResolvedValue(null);
    await expect((await GET(latestGet())).json()).resolves.toEqual({ finish: null });
    expect(mockNotes).not.toHaveBeenCalled();
    expect(mockGym).not.toHaveBeenCalled();
  });

  it.each(['athlete', 'parent', 'board', 'volunteer', 'platform_owner'])('refuses role %s before reading anything', async (role) => {
    asCoach(role);
    expect((await GET(latestGet())).status).toBe(403);
    expect(mockLatest).not.toHaveBeenCalled();
  });
});

describe('GET runs -- classes', () => {
  const mockList = jest.mocked(listTieableClasses);
  const mockDescribe = jest.mocked(describeRunClass);

  it('?classes=today answers the caller\'s tieable classes, uncached, for the session\'s identity', async () => {
    const classes = [{ class_id: 'class-1', title: 'Youth', start_at: 's', end_at: 'e', held_by_other_session: false }];
    mockList.mockResolvedValue(classes);
    const response = await GET(new NextRequest('http://localhost/api/pilot/session-scripts/runs?classes=today'));
    await expect(response.json()).resolves.toEqual({ classes });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(mockList).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'acct-coach', organizationId: 'org-1' }));
    expect(mockGetLive).not.toHaveBeenCalled();
  });

  it('a live run tied to a class carries the class; an untied one does not', async () => {
    const tiedClass = { class_id: 'class-1', title: 'Youth', start_at: 's', end_at: 'e', status: 'open', no_shows: 2, no_show_ids: ['ath-1', 'ath-2'] };
    mockGetLive.mockResolvedValue({ ...liveRun, class_id: 'class-1' });
    mockDescribe.mockResolvedValue(tiedClass as never);
    await expect((await GET(get())).json()).resolves.toEqual({ run: { ...liveRun, class_id: 'class-1' }, class: tiedClass });
    expect(mockDescribe).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'acct-coach', organizationId: 'org-1' }), 'class-1');
    mockDescribe.mockClear();
    mockGetLive.mockResolvedValue(liveRun);
    await expect((await GET(get())).json()).resolves.toEqual({ run: liveRun });
    expect(mockDescribe).not.toHaveBeenCalled();
  });
});
