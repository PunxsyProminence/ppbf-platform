import { NextRequest } from 'next/server';

import { GET, POST } from './route';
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
      expect.objectContaining({ athleteId: 'ath-1', gapType: 'mental', inputs: {} }),
      expect.anything(),
    );
  });

  it('never re-checks a gap the coach files by hand', async () => {
    expect((await post('coach_observation')).status).toBe(201);
    expect(mockRecheck).not.toHaveBeenCalled();
  });
});
