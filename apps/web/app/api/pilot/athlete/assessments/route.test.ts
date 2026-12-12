import { NextRequest } from 'next/server';

import { GET } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { listAthleteAssessmentHistory, type AssessmentHistoryEntry } from '@/src/server/pilot/assessmentResults';
import { queryOne } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import { listMobilityReadings, type MobilityReading } from '@/src/server/pilot/mobilityTests';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

/*
  ADULTTESTS-1 (20D-F1 A): an adult athlete reads their own assessment
  results, read only; a minor, an unknown age, another athlete's id and
  another gym are refused with one answer that says nothing about which.

  The cases are the ways this can go wrong: a minor or an unknown age let
  through; a refusal that differs by cause (a minor answered differently from
  "no such athlete" tells the caller the record exists and its age); another
  subject reached through a parameter; a staff note, a date of birth or an
  account id in the body; and a read run for a request that is refused.
*/

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, assertActorCanAccessAthlete: jest.fn() };
});

jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn(), queryOne: jest.fn() }));

jest.mock('@/src/server/pilot/assessmentResults', () => {
  const actual = jest.requireActual('@/src/server/pilot/assessmentResults');
  return { ...actual, listAthleteAssessmentHistory: jest.fn() };
});

jest.mock('@/src/server/pilot/mobilityTests', () => {
  const actual = jest.requireActual('@/src/server/pilot/mobilityTests');
  return { ...actual, listMobilityReadings: jest.fn() };
});

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockAssertAccess = assertActorCanAccessAthlete as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;
const mockHistory = listAthleteAssessmentHistory as jest.Mock;
const mockMobility = listMobilityReadings as jest.Mock;

// Noon in the gym's zone (America/New_York) on 2026-12-10.
const NOW = new Date('2026-12-10T17:00:00.000Z');
const ADULT_DOB = '2008-12-10'; // 18 today, on the gym's day
const MINOR_DOB = '2008-12-11'; // 18 tomorrow

const STAFF_NOTE = 'Knee strapped; tired after sparring';

const HISTORY: AssessmentHistoryEntry[] = [
  {
    assessment_id: 'asmt-jump-1',
    protocol_id: 'ppbf-jump-cmj-height',
    kind: 'jump',
    administered_on: '2026-12-01',
    value: 41.5,
    shuttle: null,
    skill_family_id: null,
    assessor_role: 'coach',
    note: STAFF_NOTE,
    recorded_at: '2026-12-01T15:00:00.000Z',
  },
  {
    assessment_id: 'asmt-505-1',
    protocol_id: 'ppbf-cod-505-5m',
    kind: 'timed',
    administered_on: '2026-11-20',
    value: 2.41,
    shuttle: null,
    skill_family_id: null,
    assessor_role: 'coach',
    note: STAFF_NOTE,
    recorded_at: '2026-11-20T15:00:00.000Z',
    timing: { method: 'stopwatch', side: 'left', best_of: 3 },
  },
  {
    assessment_id: 'asmt-shuttle-1',
    protocol_id: 'ppbf-shuttle-20m',
    kind: 'shuttle',
    administered_on: '2026-11-10',
    value: 7,
    shuttle: 4,
    skill_family_id: null,
    assessor_role: 'coach',
    note: '',
    recorded_at: '2026-11-10T15:00:00.000Z',
  },
  {
    assessment_id: 'asmt-skill-1',
    protocol_id: 'ppbf-skill-rating-skill-01',
    kind: 'skill_rating',
    administered_on: '2026-11-01',
    value: 3,
    shuttle: null,
    skill_family_id: 'SKILL-01',
    assessor_role: 'coach',
    note: STAFF_NOTE,
    recorded_at: '2026-11-01T15:00:00.000Z',
  },
];

const MOBILITY: MobilityReading[] = [
  {
    assessment_id: 'asmt-mob-1',
    protocol_id: 'ppbf-mobility-ankle',
    test_name: 'Ankle knee-to-wall',
    test_active: true,
    administered_on: '2026-11-15',
    side: 'right',
    value: 9,
    unit: 'cm',
    method: 'tape_measure',
    assessor_role: 'coach',
    note: STAFF_NOTE,
    recorded_at: '2026-11-15T15:00:00.000Z',
  },
];

function principal(overrides: Partial<PilotPrincipal> = {}): PilotPrincipal {
  return {
    accountId: 'acct-athlete-a',
    role: 'athlete',
    organizationId: 'org-1',
    athleteId: 'ath-1',
    sessionToken: 'token',
    authProvider: 'microsoft',
    ...overrides,
  } as PilotPrincipal;
}

const getRequest = (query = '') => new NextRequest(`http://localhost/api/pilot/athlete/assessments${query}`);

async function answer(query = '') {
  const response = await GET(getRequest(query));
  return { status: response.status, text: await response.text(), cache: response.headers.get('cache-control') };
}

beforeEach(() => {
  jest.useFakeTimers().setSystemTime(NOW);
  mockRequirePrincipal.mockResolvedValue(principal());
  mockAssertAccess.mockResolvedValue(undefined);
  mockQueryOne.mockResolvedValue({ dob: ADULT_DOB });
  mockHistory.mockResolvedValue({ entries: HISTORY, truncated: false });
  mockMobility.mockResolvedValue({ readings: MOBILITY, truncated: false });
});

afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

function expectNothingRead() {
  expect(mockHistory).not.toHaveBeenCalled();
  expect(mockMobility).not.toHaveBeenCalled();
}

describe('an adult reads their own results', () => {
  test('the results come back, for the session\'s own athlete in the session\'s own gym', async () => {
    const { status, text, cache } = await answer();
    expect(status).toBe(200);
    expect(cache).toBe('private, no-store');
    expect(mockAssertAccess).toHaveBeenCalledWith(expect.objectContaining({ athleteId: 'ath-1' }), 'ath-1');
    expect(mockQueryOne).toHaveBeenCalledWith(expect.stringContaining('deleted_at is null'), ['org-1', 'ath-1']);
    expect(mockHistory).toHaveBeenCalledWith('org-1', 'ath-1');
    expect(mockMobility).toHaveBeenCalledWith('org-1', 'ath-1');

    const body = JSON.parse(text);
    expect(body).toEqual({
      ok: true,
      results: [
        { kind: 'jump', test: 'Countermovement jump height', administered_on: '2026-12-01', value: 41.5, unit: 'cm' },
        {
          kind: 'timed', test: '505 out-and-back (5 m)', administered_on: '2026-11-20', value: 2.41, unit: 's',
          side: 'left', method: 'stopwatch', best_of: 3,
        },
        { kind: 'shuttle', test: '20-m shuttle run', administered_on: '2026-11-10', level: 7, shuttle: 4 },
        { kind: 'skill_rating', test: expect.any(String), administered_on: '2026-11-01', level: 3, level_label: 'Solid' },
      ],
      results_truncated: false,
      mobility: [
        { kind: 'mobility', test: 'Ankle knee-to-wall', administered_on: '2026-11-15', value: 9, unit: 'cm', side: 'right' },
      ],
      mobility_truncated: false,
      mobility_unavailable: false,
    });
  });

  test('the body carries no staff note, date of birth, account id, assessor or record id', async () => {
    const { text } = await answer();
    expect(text).not.toContain(STAFF_NOTE);
    expect(text).not.toContain(ADULT_DOB);
    expect(text).not.toContain('acct-'); // the caller's own account id (principal) is never echoed
    expect(text).not.toContain('asmt-');
    expect(text).not.toMatch(/"note"|"conditions_note"|"assessor_role"|"assessment_id"|"recorded_at"|"dob"|went_back|reviews/);
  });

  test('the athlete\'s own id as a parameter is allowed', async () => {
    const { status } = await answer('?athlete_id=ath-1');
    expect(status).toBe(200);
  });

  test('just after midnight in the gym on the 18th birthday the athlete reads as an adult; just before, not', async () => {
    mockQueryOne.mockResolvedValue({ dob: ADULT_DOB });
    // 00:30 in New York on 2026-12-10.
    jest.setSystemTime(new Date('2026-12-10T05:30:00.000Z'));
    expect((await answer()).status).toBe(200);
    // 23:30 in New York on 2026-12-09 (already 2026-12-10 in UTC).
    jest.setSystemTime(new Date('2026-12-10T04:30:00.000Z'));
    expect((await answer()).status).toBe(403);
  });

  test('a result whose stored number is missing is left out, not sent as null', async () => {
    mockHistory.mockResolvedValue({ entries: [{ ...HISTORY[0], value: Number.NaN }, HISTORY[1]], truncated: false });
    mockMobility.mockResolvedValue({ readings: [{ ...MOBILITY[0], value: Number.NaN }], truncated: false });
    const body = JSON.parse((await answer()).text);
    expect(body.results.map((r: { kind: string }) => r.kind)).toEqual(['timed']);
    expect(body.mobility).toEqual([]);
    expect(JSON.stringify(body)).not.toContain('null');
  });

  test('an empty shuttle number is sent as null and a real 0 value stays 0', async () => {
    const shuttle = HISTORY.find((e) => e.kind === 'shuttle');
    const jump = HISTORY.find((e) => e.kind === 'jump');
    mockHistory.mockResolvedValue({
      entries: [{ ...shuttle!, shuttle: Number.NaN }, { ...jump!, value: 0 }],
      truncated: false,
    });
    const body = JSON.parse((await answer()).text);
    expect(body.results[0].shuttle).toBeNull();
    expect(body.results[1].value).toBe(0);
  });

  test('a cut list says so', async () => {
    mockHistory.mockResolvedValue({ entries: HISTORY, truncated: true });
    expect(JSON.parse((await answer()).text).results_truncated).toBe(true);
  });

  test('a failed mobility read leaves the other results standing and says so', async () => {
    mockMobility.mockRejectedValue(new Error('boom'));
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { status, text } = await answer();
    errorSpy.mockRestore();
    expect(status).toBe(200);
    const body = JSON.parse(text);
    expect(body.results).toHaveLength(4);
    expect(body.mobility).toEqual([]);
    expect(body.mobility_unavailable).toBe(true);
  });
});

describe('one refusal, the same for every cause', () => {
  const REFUSED = JSON.stringify({ error: 'Not available.', code: 'ASSESSMENTS_NOT_AVAILABLE' });

  const cases: Array<[string, () => void, string]> = [
    ['no such athlete (the gate finds no live row in this gym)', () => mockAssertAccess.mockRejectedValue(new Error('Forbidden: athlete does not belong to organization')), ''],
    ['a record deleted between the gate and the date read', () => mockQueryOne.mockResolvedValue(null), ''],
    ['a minor (18 tomorrow, on the gym\'s day)', () => mockQueryOne.mockResolvedValue({ dob: MINOR_DOB }), ''],
    ['a young child', () => mockQueryOne.mockResolvedValue({ dob: '2016-03-04' }), ''],
    ['an unknown age (no date of birth)', () => mockQueryOne.mockResolvedValue({ dob: null }), ''],
    ['an unreadable date of birth', () => mockQueryOne.mockResolvedValue({ dob: 'not-a-date' }), ''],
    ['an athlete account linked to no athlete record', () => mockRequirePrincipal.mockResolvedValue(principal({ athleteId: null })), ''],
    ['another athlete\'s id', () => undefined, '?athlete_id=ath-2'],
    ['another athlete\'s id, for an adult caller in another gym', () => mockRequirePrincipal.mockResolvedValue(principal({ organizationId: 'org-2' })), '?athlete_id=ath-1-other'],
    ['a caller whose own record is in another gym (gate refuses)', () => {
      mockRequirePrincipal.mockResolvedValue(principal({ organizationId: 'org-2' }));
      mockAssertAccess.mockRejectedValue(new Error('Forbidden: athlete does not belong to organization'));
    }, ''],
  ];

  test.each(cases)('%s: 403, the same body, nothing read', async (_label, arrange, query) => {
    arrange();
    const { status, text, cache } = await answer(query);
    expect(status).toBe(403);
    expect(text).toBe(REFUSED);
    expect(cache).toBe('private, no-store');
    expectNothingRead();
  });

  test('a minor and an unknown age are answered exactly as "no such athlete"', async () => {
    mockAssertAccess.mockRejectedValue(new Error('Forbidden: athlete does not belong to organization'));
    const noSuchAthlete = await answer();

    mockAssertAccess.mockResolvedValue(undefined);
    mockQueryOne.mockResolvedValue({ dob: MINOR_DOB });
    const minor = await answer();

    mockQueryOne.mockResolvedValue({ dob: null });
    const unknownAge = await answer();

    expect(minor).toEqual(noSuchAthlete);
    expect(unknownAge).toEqual(noSuchAthlete);
    expectNothingRead();
  });

  test('the evening before an 18th birthday (already the birthday in UTC) is still a minor', async () => {
    // 22:00 in the gym on 2026-12-10 is 03:00 UTC on 2026-12-11.
    jest.setSystemTime(new Date('2026-12-11T03:00:00.000Z'));
    mockQueryOne.mockResolvedValue({ dob: MINOR_DOB });
    const { status, text } = await answer();
    expect(status).toBe(403);
    expect(text).toBe(REFUSED);
    expectNothingRead();
  });

  test('an empty athlete_id is refused too (the page never sends one)', async () => {
    const { status, text } = await answer('?athlete_id=');
    expect(status).toBe(403);
    expect(text).toBe(REFUSED);
    expectNothingRead();
  });

  test('another athlete\'s id is refused before any record is touched', async () => {
    await answer('?athlete_id=ath-2');
    expect(mockAssertAccess).not.toHaveBeenCalled();
    expect(mockQueryOne).not.toHaveBeenCalled();
  });
});

describe('with the real access gate (only the database mocked)', () => {
  const realGate = jest.requireActual('@/src/server/pilot/access').assertActorCanAccessAthlete;

  beforeEach(() => {
    mockAssertAccess.mockImplementation(realGate);
  });

  test('the caller\'s own live row in their own gym, an adult: 200; the gate looked in the caller\'s gym', async () => {
    mockQueryOne.mockImplementation(async (sql: string) =>
      (sql.includes('to_char(dob') ? { dob: ADULT_DOB } : { athlete_id: 'ath-1' }));
    expect((await answer()).status).toBe(200);
    expect(mockQueryOne).toHaveBeenCalledWith(expect.stringContaining('from pilot.athletes'), ['ath-1', 'org-1']);
  });

  test('no live row in the caller\'s gym: the one refusal, nothing read', async () => {
    mockQueryOne.mockResolvedValue(null);
    const { status, text } = await answer();
    expect(status).toBe(403);
    expect(text).toBe(JSON.stringify({ error: 'Not available.', code: 'ASSESSMENTS_NOT_AVAILABLE' }));
    expectNothingRead();
  });
});

describe('a database fault is not a refusal', () => {
  test('a fault inside the gate is a 500 with no detail, not the 403 a minor gets', async () => {
    mockAssertAccess.mockRejectedValue(new Error('connection terminated: secret detail'));
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { status, text, cache } = await answer();
    errorSpy.mockRestore();
    expect(status).toBe(500);
    expect(text).not.toContain('secret detail');
    expect(text).not.toContain('ASSESSMENTS_NOT_AVAILABLE');
    expect(cache).toBe('private, no-store');
    expectNothingRead();
  });
});

describe('who may reach this route', () => {
  test.each(['coach', 'organization_admin', 'admin', 'parent', 'platform_owner', 'board'])(
    'the %s role is refused by role, and nothing is read',
    async (role) => {
      mockRequirePrincipal.mockResolvedValue(principal({ role: role as PilotPrincipal['role'] }));
      const { status } = await answer('?athlete_id=ath-1');
      expect(status).toBe(403);
      expect(mockQueryOne).not.toHaveBeenCalled();
      expectNothingRead();
    },
  );

  test('no session is a 401, and nothing is read', async () => {
    mockRequirePrincipal.mockRejectedValue(new Error('Unauthorized: no session'));
    const { status } = await answer();
    expect(status).toBe(401);
    expectNothingRead();
  });
});

describe('read only', () => {
  test('the route exports GET and no writing verb', async () => {
    const mod = await import('./route');
    for (const verb of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect((mod as Record<string, unknown>)[verb]).toBeUndefined();
    }
  });

  test('a database fault is a 500 that carries no detail', async () => {
    mockHistory.mockRejectedValue(new Error('relation pilot.assessments: secret detail'));
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { status, text, cache } = await answer();
    errorSpy.mockRestore();
    expect(status).toBe(500);
    expect(text).not.toContain('secret detail');
    expect(cache).toBe('private, no-store');
  });
});
