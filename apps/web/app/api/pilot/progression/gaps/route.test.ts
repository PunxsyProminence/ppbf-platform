import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import { GET as GET_GAP_JUSTIFICATION } from '../gap-justification/route';
import { query, queryOne } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import { ConflictError } from '@/src/server/pilot/errors';
import * as progression from '@/src/server/pilot/progression';
import { assertSuggestionStillConfirmable } from '@/src/server/pilot/suggestionBoard';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
  // The suggestion confirm runs in a transaction; the client only takes the lock here.
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn({ query: jest.fn() })),
}));

jest.mock('@/src/server/pilot/progressionSuggestions', () => {
  const actual = jest.requireActual('@/src/server/pilot/progressionSuggestions');
  return { ...actual, readSuggestionInputs: jest.fn(async () => ({})) };
});
jest.mock('@/src/server/pilot/suggestionBoard', () => ({ assertSuggestionStillConfirmable: jest.fn() }));

const mockRecheck = assertSuggestionStillConfirmable as jest.Mock;
const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
});

function principal(overrides: Partial<PilotPrincipal>): PilotPrincipal {
  return {
    accountId: 'acct-1',
    role: 'athlete',
    organizationId: 'org-1',
    athleteId: 'ath-1',
    sessionToken: 'token',
    authProvider: 'ppbf_local',
    ...overrides,
  };
}

function getRequest(query_: string) {
  return new NextRequest(`http://localhost/api/pilot/progression/gaps?${query_}`);
}

function postRequest(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/pilot/progression/gaps', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('GET /api/pilot/progression/gaps', () => {
  test('401 when unauthenticated', async () => {
    mockRequirePrincipal.mockRejectedValueOnce(new Error('Unauthorized'));
    const res = await GET(getRequest('athlete_id=ath-1'));
    expect(res.status).toBe(401);
  });

  test('403 when athlete requests another athlete_id (cross-athlete)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    const res = await GET(getRequest('athlete_id=ath-other'));
    expect(res.status).toBe(403);
  });

  test('athlete can read their own gaps', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }); // live athlete row (assertActorCanAccessAthlete)
    mockQuery.mockResolvedValueOnce([]);
    const res = await GET(getRequest('athlete_id=ath-1'));
    expect(res.status).toBe(200);
  });

  test('403 when organization_admin requests an athlete from another organization (cross-organization)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'organization_admin' }));
    mockQueryOne.mockResolvedValueOnce(null);
    const res = await GET(getRequest('athlete_id=ath-other-org'));
    expect(res.status).toBe(403);
  });

  test('linked parent can read gaps for their athlete', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'parent', athleteId: null }));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' }); // guardian link found
    mockQuery.mockResolvedValueOnce([]);
    const res = await GET(getRequest('athlete_id=ath-1'));
    expect(res.status).toBe(200);
  });

  test('unlinked parent is denied', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'parent', athleteId: null }));
    mockQueryOne.mockResolvedValueOnce(null); // no guardian link
    const res = await GET(getRequest('athlete_id=ath-other'));
    expect(res.status).toBe(403);
  });
});

describe('GET /api/pilot/progression/gaps: who reads which words for a load jump', () => {
  const COACH_TEXT = 'Training load jumped: 2400 over the last 7 days against a usual week of 1000 (2.4x, averaged over 4 of the 4 weeks before; session RPE x minutes, unvalidated). Worth a look.';
  const FAMILY_TEXT = 'Your training this week was about 2.4 times your usual week. Your coach is keeping an eye on it.';
  const rows = () => [
    {
      gap_id: 'gap-load', athlete_id: 'ath-1', gap_type: 'endurance', gap_description: COACH_TEXT,
      severity: 'medium', status: 'identified', created_at: '2026-10-05T12:00:00.000Z',
      detected_from: 'deterministic_rule:load_jumped',
      detection_data: { acute_load: 2400, usual_weekly_load: 1000, ratio: 2.4, ratio_shown: '2.4', prior_weeks_with_load: 4 },
    },
    {
      gap_id: 'gap-manual', athlete_id: 'ath-1', gap_type: 'technique', gap_description: 'Drops lead hand',
      severity: 'medium', status: 'identified', created_at: '2026-10-05T11:00:00.000Z',
      detected_from: 'coach_observation', detection_data: {},
    },
  ];

  // An adult unless a dob says otherwise (OD-2026-11-17-004: adults unchanged).
  async function read(p: PilotPrincipal, dob: string | null = '1990-01-01', weekly?: Record<string, unknown>[]) {
    mockRequirePrincipal.mockResolvedValueOnce(p);
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce(rows());
    // getWeeklySessionLoads runs only for an under-18; queue it only then, or
    // the unused value would leak into the next test.
    if (weekly) mockQuery.mockResolvedValueOnce(weekly);
    if (p.role === 'athlete' || p.role === 'parent') {
      mockQueryOne.mockResolvedValueOnce({ dob }); // readAthleteDobForFamilyWording
    }
    const res = await GET(getRequest('athlete_id=ath-1'));
    expect(res.status).toBe(200);
    return (await res.json()).items as Record<string, unknown>[];
  }

  test.each([
    ['athlete', principal({ role: 'athlete', athleteId: 'ath-1' })],
    ['parent', principal({ role: 'parent', athleteId: null })],
  ])('the %s reads the plain sentence; other gaps are unchanged', async (_role, p) => {
    const items = await read(p);
    expect(items.map((i) => i.gap_description)).toEqual([FAMILY_TEXT, 'Drops lead hand']);
  });

  test.each([
    ['coach', principal({ role: 'coach', athleteId: null })],
    ['organization_admin', principal({ role: 'organization_admin', athleteId: null })],
  ])('the %s keeps the stored coach text', async (_role, p) => {
    const items = await read(p);
    expect(items.map((i) => i.gap_description)).toEqual([COACH_TEXT, 'Drops lead hand']);
  });

  // OD-2026-11-17-004 (OW25-31 A): an under-18 and their parents read plain
  // numbers for the confirmed week, never the ratio.
  test.each([
    ['athlete', principal({ role: 'athlete', athleteId: 'ath-1' }), '2012-03-01'],
    ['parent', principal({ role: 'parent', athleteId: null }), '2012-03-01'],
    ['athlete with no date of birth', principal({ role: 'athlete', athleteId: 'ath-1' }), null],
  ])('an under-18 %s reads plain numbers for the confirmed week', async (_role, p, dob) => {
    const items = await read(p, dob, [
      { athlete_id: 'ath-1', week_index: 0, week_load: 2400, session_count: 6, week_minutes: 410 },
      { athlete_id: 'ath-1', week_index: 1, week_load: 1000, session_count: 3, week_minutes: 180 },
      { athlete_id: 'ath-1', week_index: 2, week_load: 1000, session_count: 4, week_minutes: 240 },
      { athlete_id: 'ath-1', week_index: 3, week_load: 1000, session_count: 3, week_minutes: 200 },
    ]);
    expect(items.map((i) => i.gap_description)).toEqual([
      'In the 7 days to Oct 5: 6 logged sessions, 410 minutes. '
        + 'A usual week before that: 3 to 4 logged sessions, 180 to 240 minutes. Your coach is looking at it.',
      'Drops lead hand',
    ]);
    // The age read is the requested athlete in the reader's organization.
    const dobRead = mockQueryOne.mock.calls[1] as [string, unknown[]];
    expect(dobRead[0]).toContain('from pilot.athletes');
    expect(dobRead[1]).toEqual(['org-1', 'ath-1']);
    const weekly = mockQuery.mock.calls[1] as [string, unknown[]];
    expect(weekly[0]).toContain('from pilot.sessions');
    expect(weekly[1]).toEqual(['org-1', ['ath-1'], 5, '2026-10-05T12:00:00.000Z']);
  });

  test('an under-18 with no usable numbers reads the no-number line, never the coach text', async () => {
    const items = await read(principal({ role: 'parent', athleteId: null }), '2012-03-01', []);
    expect(items[0].gap_description).toBe('Your coach is looking at your recent training.');
  });

  // SHADOW build item 19 (D6): no check-in item or value reaches a family
  // reader through this route; staff read the stored text as before.
  describe('Rule 1 and Rule 7 gaps', () => {
    const RULE1_TEXT = 'Readiness scores gym staff entered fell from an average of 7.3 to 5.1 across the recent window. Worth a recovery/conditioning look.';
    const RULE7_TEXT = 'Load up, wellness down: 2400 this week vs a usual 1000 (2.4x); energy 4.4 → 2.7; soreness 1.6 → 3.9. Session RPE x minutes, unvalidated. Consider whether a lighter week fits.';
    const signalRows = () => [
      { ...rows()[0], gap_id: 'gap-r1', gap_description: RULE1_TEXT, detected_from: 'deterministic_rule:readiness_falling',
        detection_data: { readiness_early_avg: 7.3, readiness_late_avg: 5.1 } },
      { ...rows()[0], gap_id: 'gap-r7', gap_type: 'recovery', gap_description: RULE7_TEXT, detected_from: 'deterministic_rule:load_up_wellness_down',
        detection_data: { ratio: 2.4, energy_prior_avg: 4.4, energy_recent_avg: 2.7, soreness_prior_avg: 1.6, soreness_recent_avg: 3.9 } },
    ];
    async function readSignals(p: PilotPrincipal, dob?: string) {
      mockRequirePrincipal.mockResolvedValueOnce(p);
      mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
      mockQuery.mockResolvedValueOnce(signalRows());
      if (dob) mockQueryOne.mockResolvedValueOnce({ dob });
      if (dob === '2012-03-01') mockQuery.mockResolvedValueOnce([]);
      const res = await GET(getRequest('athlete_id=ath-1'));
      expect(res.status).toBe(200);
      return res.json();
    }
    // The same gaps through GET /gap-justification ("Why this gap"). That
    // route reads no date of birth, so an under-18's family and an adult's
    // get the same answer from it.
    async function readWhy(p: PilotPrincipal) {
      const queryOneBefore = mockQueryOne.mock.calls.length;
      const queryBefore = mockQuery.mock.calls.length;
      mockRequirePrincipal.mockResolvedValueOnce(p);
      mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
      mockQuery
        .mockResolvedValueOnce(signalRows())
        // The performance rollup's five reads, in order.
        .mockResolvedValueOnce([{ athlete_id: 'ath-1', sessions_total: 6, sessions_completed: 5, avg_rpe: 6 }])
        .mockResolvedValueOnce([{
          athlete_id: 'ath-1', readiness_count: 8, avg_readiness: 6.2, readiness_early_avg: 7.3, readiness_late_avg: 5.1,
          readiness_early_count: 4, readiness_late_count: 4,
        }])
        .mockResolvedValueOnce([{ athlete_id: 'ath-1', training_days: 10, training_days_early: 5, training_days_late: 5 }])
        .mockResolvedValueOnce([{ athlete_id: 'ath-1', open_gaps: 2 }])
        .mockResolvedValueOnce([{ athlete_id: 'ath-1', active_assignments: 1, avg_assignment_completion: 40 }]);
      const res = await GET_GAP_JUSTIFICATION(
        new NextRequest('http://localhost/api/pilot/progression/gap-justification?athlete_id=ath-1'),
      );
      expect(res.status).toBe(200);
      // The access check only (no age read), then the gaps and the rollup.
      expect(mockQueryOne.mock.calls.length - queryOneBefore).toBe(1);
      expect(mockQuery.mock.calls.length - queryBefore).toBe(6);
      return res.json();
    }
    const NO_CHECK_IN = /check-?in|energy|soreness|readiness|wellness|4\.4|2\.7|1\.6|3\.9|7\.3|5\.1/i;
    const athlete = principal({ role: 'athlete', athleteId: 'ath-1' });
    const parent = principal({ role: 'parent', athleteId: null });

    test.each([
      ['adult athlete', athlete, '1990-01-01'],
      ['parent of an adult', parent, '1990-01-01'],
      ['under-18 athlete', athlete, '2012-03-01'],
      ['parent of an under-18', parent, '2012-03-01'],
    ])('%s: nothing in the gaps or their "Why" names a check-in item or value', async (_who, p, dob) => {
      const payload = await readSignals(p, dob);
      expect(payload.items).toHaveLength(2);
      expect(JSON.stringify(payload)).not.toMatch(NO_CHECK_IN);
      // No "Why" for Rule 1 or Rule 7 (Rule 1's would name the readiness signal).
      const why = await readWhy(p);
      expect(why.items).toEqual([]);
      expect(JSON.stringify(why)).not.toMatch(NO_CHECK_IN);
    });

    test.each([
      ['coach', principal({ role: 'coach', athleteId: null })],
      ['organization_admin', principal({ role: 'organization_admin', athleteId: null })],
    ])('the %s keeps both stored texts and Rule 1\'s rule and fields', async (_role, p) => {
      const { items } = await readSignals(p);
      expect(items.map((i: Record<string, unknown>) => i.gap_description)).toEqual([RULE1_TEXT, RULE7_TEXT]);
      const why = await readWhy(p);
      expect(why.items.map((i: Record<string, unknown>) => [i.gap_id, i.rule])).toEqual([['gap-r1', 'readiness_falling']]);
      expect(why.items[0].fields).toMatchObject({ readiness_early_avg: 7.3, readiness_late_avg: 5.1 });
    });
  });

  // Overwatch 2026-11-19: a failed load read costs only that gap its numbers.
  test('an under-18 whose load read fails still gets every gap; the load gap reads the no-number line', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'athlete', athleteId: 'ath-1' }));
      mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
      mockQuery.mockResolvedValueOnce(rows());
      mockQueryOne.mockResolvedValueOnce({ dob: '2012-03-01' });
      mockQuery.mockRejectedValueOnce(new Error('connection lost'));
      const res = await GET(getRequest('athlete_id=ath-1'));
      expect(res.status).toBe(200);
      const items = (await res.json()).items as Record<string, unknown>[];
      expect(items.map((i) => i.gap_description)).toEqual([
        'Your coach is looking at your recent training.',
        'Drops lead hand',
      ]);
      // The queued failure was the read that failed, not an unused mock.
      expect(warn).toHaveBeenCalledWith('family load numbers unread', expect.anything());
    } finally {
      warn.mockRestore();
    }
  });

  // Only the weekly load read falls back; a failed age read still fails the
  // request, so an outage never reads as an adult (or as anything).
  test('a failed date-of-birth read still fails the request', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'parent', athleteId: null }));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce(rows());
    mockQueryOne.mockRejectedValueOnce(new Error('connection lost'));
    const res = await GET(getRequest('athlete_id=ath-1'));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('times');
  });

  test('the read selects detected_from and detection_data, which the wording needs', async () => {
    await read(principal({ role: 'athlete', athleteId: 'ath-1' }));
    const sql = mockQuery.mock.calls[0][0] as string;
    expect(sql).toContain('from pilot.progression_gaps');
    expect(sql).toMatch(/\bdetected_from\b/);
    expect(sql).toMatch(/\bdetection_data\b/);
  });

  test.each([
    ['athlete', principal({ role: 'athlete', athleteId: 'ath-1' })],
    ['coach', principal({ role: 'coach', athleteId: null })],
  ])('detection fields are never sent (%s)', async (_role, p) => {
    const items = await read(p);
    for (const item of items) {
      expect(Object.keys(item).sort()).toEqual(
        ['athlete_id', 'created_at', 'gap_description', 'gap_id', 'gap_type', 'severity', 'status'],
      );
    }
  });
});

describe('POST /api/pilot/progression/gaps', () => {
  test('parent cannot create a gap (writes remain denied)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'parent', athleteId: null }));
    const res = await POST(
      postRequest({ athlete_id: 'ath-1', gap_type: 'technique', gap_description: 'x' }),
    );
    expect(res.status).toBe(403);
  });

  test('403 when coach creates a gap for an unassigned athlete', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: null }));
    mockQueryOne.mockResolvedValueOnce(null);
    const res = await POST(
      postRequest({ athlete_id: 'ath-other', gap_type: 'technique', gap_description: 'x' }),
    );
    expect(res.status).toBe(403);
  });

  test('201 when coach creates a gap for an assigned athlete', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: null }));
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ath-1' });
    mockQuery.mockResolvedValueOnce([{ gap_id: 'gap-1' }]);
    const res = await POST(
      postRequest({ athlete_id: 'ath-1', gap_type: 'technique', gap_description: 'x' }),
    );
    expect(res.status).toBe(201);
  });
});

// D7 (build item 18): the server re-checks a suggestion at confirm; a gap the
// coach files by hand is never checked.
describe('POST /api/pilot/progression/gaps suggestion re-check', () => {
  let mockCreate: jest.SpyInstance;
  beforeEach(() => {
    mockCreate = jest.spyOn(progression, 'createProgressionGap').mockResolvedValue({ gap_id: 'g' } as never);
  });
  afterEach(() => mockCreate.mockRestore());

  const post = async (detected_from?: string) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: undefined }));
    mockQueryOne.mockResolvedValue({ athlete_id: 'ath-1' });
    return POST(new NextRequest('http://localhost/api/pilot/progression/gaps', {
      method: 'POST',
      body: JSON.stringify({ athlete_id: 'ath-1', gap_type: 'mental', gap_description: 'x', detected_from }),
    }));
  };

  it('refuses a stale suggestion with 409 and files nothing', async () => {
    const refusal = new ConflictError('Not filed.', 'SUGGESTION_NOT_CURRENT');
    mockRecheck.mockRejectedValueOnce(refusal);
    const res = await post('deterministic_rule:assignments_stalled');
    expect(res.status).toBe(409);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('files a suggestion that still holds', async () => {
    mockRecheck.mockResolvedValueOnce(undefined);
    expect((await post('deterministic_rule:assignments_stalled')).status).toBe(201);
    expect(mockRecheck).toHaveBeenCalledWith(
      expect.objectContaining({ athleteId: 'ath-1', gapType: 'mental' }),
      expect.anything(),
    );
  });

  it('never re-checks a gap the coach files by hand', async () => {
    expect((await post('coach_observation')).status).toBe(201);
    expect(mockRecheck).not.toHaveBeenCalled();
  });
});

// SHADOW U5 step 2 (design 7.2): the server stamps the gym day a confirmed
// suggestion was checked on; nobody else can.
describe('POST /api/pilot/progression/gaps evaluation-day stamp', () => {
  let mockCreate: jest.SpyInstance;
  beforeEach(() => {
    mockCreate = jest.spyOn(progression, 'createProgressionGap').mockResolvedValue({ gap_id: 'g' } as never);
    // 9pm on Dec 23 at the gym, already Dec 24 in UTC.
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'], now: new Date('2026-12-24T02:00:00Z') });
  });
  afterEach(() => {
    jest.useRealTimers();
    mockCreate.mockRestore();
    mockRecheck.mockReset();
  });

  const SUGGESTED = 'deterministic_rule:load_up_wellness_down';
  const post = async (detected_from: string | undefined, detection_data?: Record<string, unknown>) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal({ role: 'coach', athleteId: undefined }));
    mockQueryOne.mockResolvedValue({ athlete_id: 'ath-1' });
    return POST(postRequest({ athlete_id: 'ath-1', gap_type: 'recovery', gap_description: 'x', detected_from, detection_data }));
  };
  const filed = () => mockCreate.mock.calls[0][0].detectionData;

  it('stamps a confirmed suggestion with the gym day, not the UTC day', async () => {
    expect((await post(SUGGESTED, { energy_recent_avg: 2 })).status).toBe(201);
    expect(filed()).toEqual({ energy_recent_avg: 2, evaluated_on: '2026-12-23' });
    expect(mockRecheck).toHaveBeenCalledTimes(1);
  });

  it('replaces a sent value on a confirmed suggestion, and the re-check never sees it', async () => {
    expect((await post(SUGGESTED, { energy_recent_avg: 2, evaluated_on: '2020-01-01' })).status).toBe(201);
    expect(mockRecheck.mock.calls[0][0].detectionData).toEqual({ energy_recent_avg: 2 });
    expect(filed()).toEqual({ energy_recent_avg: 2, evaluated_on: '2026-12-23' });
  });

  it.each([['coach_observation'], ['manual_observation'], [undefined]])(
    'drops a sent value on a gap filed by hand (%s) and writes no stamp',
    async (detectedFrom) => {
      expect((await post(detectedFrom, { note: 'seen', evaluated_on: '2020-01-01' })).status).toBe(201);
      expect(filed()).toEqual({ note: 'seen' });
    },
  );

  it('re-checks again when midnight passes during the re-check, and stamps the day of that pass', async () => {
    jest.setSystemTime(new Date('2026-12-24T04:59:59Z'));
    mockRecheck.mockImplementationOnce(async () => { jest.setSystemTime(new Date('2026-12-24T05:00:01Z')); });
    expect((await post(SUGGESTED, { energy_recent_avg: 2 })).status).toBe(201);
    expect(mockRecheck).toHaveBeenCalledTimes(2);
    expect(filed()).toEqual({ energy_recent_avg: 2, evaluated_on: '2026-12-24' });
  });

  it('files nothing when the suggestion no longer holds on the new day', async () => {
    jest.setSystemTime(new Date('2026-12-24T04:59:59Z'));
    mockRecheck
      .mockImplementationOnce(async () => { jest.setSystemTime(new Date('2026-12-24T05:00:01Z')); })
      .mockRejectedValueOnce(new ConflictError('Not filed.', 'SUGGESTION_NOT_CURRENT'));
    expect((await post(SUGGESTED, { energy_recent_avg: 2 })).status).toBe(409);
    expect(mockCreate).not.toHaveBeenCalled();
  });
});
