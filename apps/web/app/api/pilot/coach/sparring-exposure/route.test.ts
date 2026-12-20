import { NextRequest } from 'next/server';

import { GET, PATCH, POST } from './route';
import { sparringExposureNotes } from '@/src/server/pilot/appNotes';
import { readCapForEntry } from '@/src/server/pilot/athleteContactCaps';
import { queryOne } from '@/src/server/pilot/db';
import { ConflictError } from '@/src/server/pilot/errors';
import { requirePrincipal } from '@/src/server/pilot/http';
import { listLinkedClipsForExposures } from '@/src/server/pilot/videoClipTags';
import {
  countHardOrOpenSparringDays,
  getSparringExposureCounts,
  listActiveUniversalStopRules,
  listSparringExposure,
  recordSparringExposure,
  sparringExposureAthlete,
  voidSparringExposure,
  worstHardOrOpenWeekThrough,
} from '@/src/server/pilot/sparringExposure';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

/**
 * Coach floor entry for sparring exposure.
 *
 * WHAT IS REAL AND WHAT IS FAKED. requirePrincipal is faked (no session store)
 * and so is the driver. The route, the real access.ts (requireRole,
 * assertActorCanAccessAthlete, assertAthleteBelongsToOrganization) and the
 * real jsonError run as shipped, so a 403 here is the one a caller gets. The
 * sparringExposure module is mocked: its SQL is proven against real Postgres
 * in sparringExposure.pg.test.ts and sparringExposureSessionDate.pg.test.ts.
 *
 * THE FAKE HONOURS A PREDICATE ONLY WHEN THE SQL CARRIES IT. A deleted athlete
 * is filtered only because the statement says `deleted_at is null`, a coverage
 * grant only counts inside its window because the statement asks for it, and
 * a cross-organization athlete fails only because organization_id is matched.
 */

// USA Boxing medical restriction gate (lane P22b): stubbed to "nothing on
// file" so this suite keeps testing its own path; medicalRestrictions.pg.test.ts
// holds every save path to the real gate against real rows.
jest.mock('@/src/server/pilot/medicalRestrictions', () => ({
  ...jest.requireActual('@/src/server/pilot/medicalRestrictions'),
  medicalRestrictionNote: async () => null,
  assertNoMedicalRestriction: async () => undefined,
  assertSparringExposureClearOfMedicalRestriction: async () => undefined,
  drillIsAtSparringLevel: async () => false,
  assertDrillClearOfMedicalRestriction: async () => undefined,
  membersBlockedToday: async () => new Set<string>(),
  assertSessionClearOfMedicalRestriction: async () => undefined,
  sessionMedicalRestrictionNote: async () => null,
  assertCompetitionClearOfMedicalRestriction: async () => undefined,
}));

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
}));

jest.mock('@/src/server/pilot/sparringExposure', () => ({
  countHardOrOpenSparringDays: jest.fn(),
  // 18D-F6: its SQL is proven in sparringExposureContactStage.pg.test.ts.
  worstHardOrOpenWeekThrough: jest.fn(),
  recordSparringExposure: jest.fn(),
  listSparringExposure: jest.fn(),
  getSparringExposureCounts: jest.fn(),
  listActiveUniversalStopRules: jest.fn(),
  // SPAR-3 (22F-F5): the void's lookup and write; their SQL is proven in sparringExposureVoid.pg.test.ts.
  sparringExposureAthlete: jest.fn(),
  voidSparringExposure: jest.fn(),
  // The day the medical restriction note and the P14 notes are read for
  // (lane P22b, BB2-12); a plain function so a mock reset never turns it
  // into undefined. mockEntryDay stands in for an activity-linked entry.
  sparringExposureDay: async (input: { sessionDate?: string | null }) => {
    mockEntryDayCalls += 1;
    return mockEntryDay === undefined ? input.sessionDate ?? null : mockEntryDay;
  },
}));

// The linked-clip read is mocked; its SQL and consent filter are proven in
// videoClipTagsSparringLink.pg.test.ts.
jest.mock('@/src/server/pilot/videoClipTags', () => ({ listLinkedClipsForExposures: jest.fn() }));

// The cap read is mocked (proven against real Postgres in
// sparringExposureContactStage.pg.test.ts and athleteContactCaps.pg.test.ts);
// the warning functions run as shipped.
jest.mock('@/src/server/pilot/athleteContactCaps', () => {
  const actual = jest.requireActual('@/src/server/pilot/athleteContactCaps');
  return { ...actual, readCapForEntry: jest.fn() };
});

// The P14 notes engine (BB2-12) is mocked: its rules are proven in
// appNotes.test.ts, its SQL and the routes in appNotes.pg.test.ts and
// appNotesRoutes.pg.test.ts. Here: when the route asks, and what it returns.
jest.mock('@/src/server/pilot/appNotes', () => ({ sparringExposureNotes: jest.fn() }));
let mockEntryDay: string | null | undefined;
let mockEntryDayCalls = 0;

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockNotes = sparringExposureNotes as jest.Mock;
const APP_NOTES = {
  notes: [{ key: 'under_8_contact', athlete_id: 'ath-kid', text: 't', sources: [], lines: [], display: 'full', event_id: 'ev-1' }],
  unchecked: [],
};
const mockReadCap = readCapForEntry as jest.Mock;
const mockCountDays = countHardOrOpenSparringDays as jest.Mock;
const mockWorstWeek = worstHardOrOpenWeekThrough as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;
const mockRecord = recordSparringExposure as jest.Mock;
const mockList = listSparringExposure as jest.Mock;
const mockCounts = getSparringExposureCounts as jest.Mock;
const mockStopRules = listActiveUniversalStopRules as jest.Mock;
const mockLinkedClips = listLinkedClipsForExposures as jest.Mock;

const ORG = 'org-gym';
const OTHER_ORG = 'org-elsewhere';

/* 20:30 in Punxsutawney is 00:30 the next day in UTC: the gym day and the UTC
   day differ at this instant, so a route that used the UTC day is caught. */
const EVENING_AT_THE_GYM = new Date('2026-10-04T00:30:00Z');
const GYM_DAY = '2026-10-03';

interface FakeAthlete { organization_id: string; athlete_id: string; coach_id: string; deleted_at: string | null }
interface FakeCoverage { organization_id: string; athlete_id: string; covering_coach_id: string; live: boolean }

let athletes: FakeAthlete[];
let coverage: FakeCoverage[];

const normalize = (sql: string) => sql.replace(/\s+/g, ' ').trim();

function fakeQueryOne(sql: string, params: unknown[]) {
  const text = normalize(sql);
  const live = (athlete: FakeAthlete) => !text.includes('deleted_at is null') || athlete.deleted_at === null;

  if (text.startsWith('select athlete_id from pilot.athletes where athlete_id = $1 and coach_id = $2 and organization_id = $3')) {
    const [athleteId, coachId, orgId] = params as string[];
    const hit = athletes.find((a) => a.athlete_id === athleteId && a.coach_id === coachId && a.organization_id === orgId && live(a));
    return hit ? { athlete_id: hit.athlete_id } : null;
  }
  if (text.startsWith('select athlete_id from pilot.athletes where athlete_id = $1 and organization_id = $2')) {
    const [athleteId, orgId] = params as string[];
    const hit = athletes.find((a) => a.athlete_id === athleteId && a.organization_id === orgId && live(a));
    return hit ? { athlete_id: hit.athlete_id } : null;
  }
  if (text.startsWith('select cc.athlete_id from pilot.coach_coverage cc')) {
    const [orgId, athleteId, coachId] = params as string[];
    const windowed = text.includes('cc.starts_at <= now()') && text.includes('cc.expires_at > now()');
    const hit = coverage.find((grant) => {
      const athlete = athletes.find((a) => a.organization_id === grant.organization_id && a.athlete_id === grant.athlete_id);
      return grant.organization_id === orgId && grant.athlete_id === athleteId && grant.covering_coach_id === coachId
        && (!windowed || grant.live) && athlete !== undefined && live(athlete);
    });
    return hit ? { athlete_id: hit.athlete_id } : null;
  }
  throw new Error(`fake db: unmodelled statement: ${text}`);
}

function principal(role: PilotPrincipal['role'], accountId: string, organizationId = ORG): PilotPrincipal {
  return { accountId, role, organizationId, athleteId: role === 'athlete' ? 'ath-kid' : null, sessionToken: 't', authProvider: 'ppbf_local' };
}

const COACH_OF_RECORD = principal('coach', 'coach-record');
const COVERING_COACH = principal('coach', 'coach-cover');
const LAPSED_COACH = principal('coach', 'coach-lapsed');
const UNRELATED_COACH = principal('coach', 'coach-unrelated');
const ORG_ADMIN = principal('organization_admin', 'admin-org');
const LEGACY_ADMIN = principal('admin', 'admin-legacy');
const OTHER_GYM_ADMIN = principal('organization_admin', 'admin-other', OTHER_ORG);
const OTHER_GYM_COACH = principal('coach', 'coach-away', OTHER_ORG);

function getRequest(query: string) {
  return new NextRequest(`http://localhost/api/pilot/coach/sparring-exposure?${query}`);
}

function postRequest(body: unknown) {
  return new NextRequest('http://localhost/api/pilot/coach/sparring-exposure', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

const VALID_BODY = {
  athlete_id: 'ath-kid',
  sparring_type: 'technical',
  time_under_impact_sec: 75,
  round_equivalent: 2,
  headgear_worn: true,
  glove_oz: 16,
  coach_observed_intensity: 'light',
  coach_observed_head_contact: 'incidental',
  athlete_presentation: 'normal',
  coach_note: '  Kept his hands up.  ',
};

beforeEach(() => {
  jest.useFakeTimers({ now: EVENING_AT_THE_GYM, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.clearAllMocks();
  athletes = [
    { organization_id: ORG, athlete_id: 'ath-kid', coach_id: 'coach-record', deleted_at: null },
    { organization_id: ORG, athlete_id: 'ath-partner', coach_id: 'coach-unrelated', deleted_at: null },
    { organization_id: ORG, athlete_id: 'ath-gone', coach_id: 'coach-record', deleted_at: '2026-09-30T00:00:00Z' },
    { organization_id: OTHER_ORG, athlete_id: 'ath-away', coach_id: 'coach-record', deleted_at: null },
  ];
  coverage = [
    { organization_id: ORG, athlete_id: 'ath-kid', covering_coach_id: 'coach-cover', live: true },
    { organization_id: ORG, athlete_id: 'ath-kid', covering_coach_id: 'coach-lapsed', live: false },
    { organization_id: ORG, athlete_id: 'ath-gone', covering_coach_id: 'coach-cover', live: true },
  ];
  mockQueryOne.mockImplementation(async (sql: string, params: unknown[]) => fakeQueryOne(sql, params));
  mockList.mockResolvedValue([{ exposure_id: 'e1' }]);
  mockCounts.mockResolvedValue({
    total_segments: 1,
    total_time_under_impact_sec: 75,
    segments_by_type: { hard: 0, play: 0, technical: 1, game: 0, conditioned: 0 },
  });
  mockStopRules.mockResolvedValue([
    { universal_rule_id: 'ust_bleeding', ordinal: 1, condition_text: 'Bleeding', rule_kind: 'safety' },
  ]);
  mockRecord.mockImplementation(async (input: Record<string, unknown>) => ({ exposure_id: 'new', ...input }));
  mockReadCap.mockResolvedValue({ state: 'none', cap: null });
  mockCountDays.mockResolvedValue(0);
  mockWorstWeek.mockImplementation(async (_org: string, _athlete: string, fromDay: string) => ({ days: 0, endDay: fromDay }));
  mockLinkedClips.mockResolvedValue(new Map());
  mockNotes.mockResolvedValue(APP_NOTES);
});

afterEach(() => {
  jest.useRealTimers();
});

describe('GET /api/pilot/coach/sparring-exposure', () => {
  // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym.
  // Assigned, covering, lapsed or unrelated: a coach of this gym reads.
  test.each([
    ['coach of record', COACH_OF_RECORD],
    ['coach with a live coverage grant', COVERING_COACH],
    ['a same-gym coach whose grant lapsed', LAPSED_COACH],
    ['a same-gym coach with no relationship', UNRELATED_COACH],
    ['organization admin', ORG_ADMIN],
    ['legacy admin', LEGACY_ADMIN],
  ])('%s reads entries, raw counts and the gym\'s stop rules', async (_label, who) => {
    mockRequirePrincipal.mockResolvedValue(who);
    const response = await GET(getRequest('athlete_id=ath-kid'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(Object.keys(body).sort()).toEqual([
      'cap_check', 'counts', 'entries', 'entries_truncated', 'since_day', 'stop_rules', 'window_days',
    ]);
    expect(body.window_days).toBe(28);
    // 28 gym days ending on the GYM day (not the UTC day, already tomorrow).
    expect(body.since_day).toBe('2026-09-06');
    expect(body.entries_truncated).toBe(false);
    expect(mockList).toHaveBeenCalledWith(ORG, { athleteId: 'ath-kid', sinceDay: '2026-09-06', limit: 101 });
    expect(mockCounts).toHaveBeenCalledWith(ORG, 'ath-kid', '2026-09-06');
    expect(mockStopRules).toHaveBeenCalledWith(ORG);
  });

  // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym.
  // The gym is the boundary: a coach of another gym, or any coach naming another
  // gym's or a deleted athlete, is refused as an org admin would be.
  test.each([
    ['a coach of another gym', OTHER_GYM_COACH, 'ath-kid'],
    ['a coach naming another gym\'s athlete (coach_id matches there)', COACH_OF_RECORD, 'ath-away'],
    ['an unrelated coach, deleted athlete', UNRELATED_COACH, 'ath-gone'],
    ['coach of record, deleted athlete', COACH_OF_RECORD, 'ath-gone'],
    ['covering coach, deleted athlete', COVERING_COACH, 'ath-gone'],
    ['org admin, deleted athlete', ORG_ADMIN, 'ath-gone'],
    ['org admin, another gym\'s athlete', ORG_ADMIN, 'ath-away'],
    ['another gym\'s admin', OTHER_GYM_ADMIN, 'ath-kid'],
  ])('%s is refused before anything is read', async (_label, who, athleteId) => {
    mockRequirePrincipal.mockResolvedValue(who);
    const response = await GET(getRequest(`athlete_id=${athleteId}`));
    expect(response.status).toBe(403);
    expect(mockList).not.toHaveBeenCalled();
    expect(mockCounts).not.toHaveBeenCalled();
    expect(mockReadCap).not.toHaveBeenCalled();
    expect(mockCountDays).not.toHaveBeenCalled();
  });

  test.each(['athlete', 'parent', 'platform_owner', 'board', 'volunteer'] as const)('role %s is refused', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal(role, `acct-${role}`));
    const response = await GET(getRequest('athlete_id=ath-kid'));
    expect(response.status).toBe(403);
    expect(mockList).not.toHaveBeenCalled();
  });

  test('missing athlete_id is a 400', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    expect((await GET(getRequest(''))).status).toBe(400);
  });

  test.each(['0', '366', '2.5', 'abc'])('days=%s is a 400', async (days) => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    expect((await GET(getRequest(`athlete_id=ath-kid&days=${days}`))).status).toBe(400);
  });

  test('days narrows the window for both entries and counts', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    const response = await GET(getRequest('athlete_id=ath-kid&days=7'));
    const body = await response.json();
    expect(body.window_days).toBe(7);
    expect(body.since_day).toBe('2026-09-27');
    expect(mockCounts).toHaveBeenCalledWith(ORG, 'ath-kid', '2026-09-27');
  });

  test('days=1 is the gym day alone', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    const body = await (await GET(getRequest('athlete_id=ath-kid&days=1'))).json();
    expect(body.since_day).toBe(GYM_DAY);
  });

  describe('5B-F2: one day\'s segments (day=), for a segment the windowed list no longer reaches', () => {
    test.each([
      ['coach of record', COACH_OF_RECORD],
      ['a same-gym coach with no relationship', UNRELATED_COACH],
      ['organization admin', ORG_ADMIN],
      ['legacy admin', LEGACY_ADMIN],
    ])('%s reads that day\'s entries only: no counts, cap or stop rules', async (_label, who) => {
      mockRequirePrincipal.mockResolvedValue(who);
      mockList.mockResolvedValue([{ exposure_id: 'old-1', sparring_day: '2026-03-02', segment_number: 1 }]);
      const response = await GET(getRequest('athlete_id=ath-kid&day=2026-03-02'));
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(Object.keys(body).sort()).toEqual(['day', 'entries', 'entries_truncated']);
      expect(body).toEqual({ day: '2026-03-02', entries: [{ exposure_id: 'old-1', sparring_day: '2026-03-02', segment_number: 1 }], entries_truncated: false });
      expect(mockList).toHaveBeenCalledWith(ORG, { athleteId: 'ath-kid', sinceDay: '2026-03-02', untilDay: '2026-03-02', limit: 101 });
      expect(mockCounts).not.toHaveBeenCalled();
      expect(mockReadCap).not.toHaveBeenCalled();
      expect(mockStopRules).not.toHaveBeenCalled();
    });

    test.each([
      ['a coach of another gym', OTHER_GYM_COACH, 'ath-kid'],
      ['a coach naming another gym\'s athlete', COACH_OF_RECORD, 'ath-away'],
      ['org admin, deleted athlete', ORG_ADMIN, 'ath-gone'],
      ['another gym\'s admin', OTHER_GYM_ADMIN, 'ath-kid'],
    ])('%s is refused before anything is read', async (_label, who, athleteId) => {
      mockRequirePrincipal.mockResolvedValue(who);
      expect((await GET(getRequest(`athlete_id=${athleteId}&day=2026-09-01`))).status).toBe(403);
      expect(mockList).not.toHaveBeenCalled();
    });

    test.each(['athlete', 'parent', 'board', 'volunteer'] as const)('role %s is refused', async (role) => {
      mockRequirePrincipal.mockResolvedValue(principal(role, `acct-${role}`));
      expect((await GET(getRequest('athlete_id=ath-kid&day=2026-09-01'))).status).toBe(403);
      expect(mockList).not.toHaveBeenCalled();
    });

    test.each([
      ['not a date', 'day=2026-02-30'],
      ['after the gym day', 'day=2026-10-04'],
      ['older than a save accepts (365 gym days)', 'day=2025-10-03'],
      ['sent with days', 'day=2026-09-01&days=7'],
    ])('a day %s is a 400', async (_label, query) => {
      mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
      expect((await GET(getRequest(`athlete_id=ath-kid&${query}`))).status).toBe(400);
      expect(mockList).not.toHaveBeenCalled();
    });

    test('the oldest day a save accepts can be read', async () => {
      mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
      expect((await GET(getRequest('athlete_id=ath-kid&day=2025-10-04'))).status).toBe(200);
    });

    test('no entry carries who voided it or who supervised it: the window and the day read send neither account id, and keep the role and the reason', async () => {
      mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
      const entry = {
        exposure_id: 'e1', sparring_day: '2026-10-01', segment_number: 1, supervising_coach_account_id: 'acct-sup',
        voided_at: '2026-10-02T10:00:00.000Z', voided_by_account_id: 'acct-admin', voided_by_role: 'organization_admin', void_reason: 'Wrong member',
      };
      mockList.mockResolvedValue([entry]);
      const windowed = await (await GET(getRequest('athlete_id=ath-kid'))).json();
      const day = await (await GET(getRequest('athlete_id=ath-kid&day=2026-10-01'))).json();
      for (const body of [windowed, day]) {
        expect(body.entries[0]).toMatchObject({ exposure_id: 'e1', voided_by_role: 'organization_admin', void_reason: 'Wrong member' });
        expect(JSON.stringify(body)).not.toMatch(/_by_account_id|supervising_coach_account_id/);
      }
    });

    test('an athlete with more than 100 entries: the window stops at 100, the day read still reaches an older segment', async () => {
      mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
      mockList.mockImplementation(async (_org: string, filter: { sinceDay: string; untilDay?: string }) => (filter.untilDay
        ? [{ exposure_id: 'old-1', sparring_day: filter.untilDay, segment_number: 2 }]
        : Array.from({ length: 101 }, (_, i) => ({ exposure_id: `e${i}`, sparring_day: '2026-10-01', segment_number: i + 1 }))));
      const windowed = await (await GET(getRequest('athlete_id=ath-kid&days=365'))).json();
      expect(windowed.entries_truncated).toBe(true);
      expect(windowed.entries.some((entry: { exposure_id: string }) => entry.exposure_id === 'old-1')).toBe(false);
      const day = await (await GET(getRequest('athlete_id=ath-kid&day=2026-01-15'))).json();
      expect(day.entries.map((entry: { exposure_id: string }) => entry.exposure_id)).toEqual(['old-1']);
    });
  });

  test('entries stop at 100 and say so; counts are not cut', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    mockList.mockResolvedValue(Array.from({ length: 101 }, (_, i) => ({ exposure_id: `e${i}` })));
    const body = await (await GET(getRequest('athlete_id=ath-kid'))).json();
    expect(body.entries).toHaveLength(100);
    expect(body.entries_truncated).toBe(true);
    expect(body.counts.total_segments).toBe(1);
  });
});

describe('POST /api/pilot/coach/sparring-exposure', () => {
  test('a coach of record records an entry: org and supervising account come from the principal, the day is the gym day', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    const response = await POST(postRequest(VALID_BODY));
    expect(response.status).toBe(201);
    expect(mockRecord).toHaveBeenCalledTimes(1);
    const input = mockRecord.mock.calls[0][0];
    expect(input).toEqual({
      organizationId: ORG,
      supervisingCoachAccountId: 'coach-record',
      // OBS-1 PR b (18D-F5): the role reaches the contact flags.
      actorRole: 'coach',
      athleteId: 'ath-kid',
      sessionDate: GYM_DAY,
      sparringType: 'technical',
      contactStage: null,
      timeUnderImpactSec: 75,
      roundEquivalent: 2,
      partnerAthleteId: null,
      headgearWorn: true,
      // Not sent: not recorded, never yes (P20).
      mouthpieceWorn: 'unknown',
      gloveOz: 16,
      coachObservedIntensity: 'light',
      coachObservedHeadContact: 'incidental',
      athletePresentation: 'normal',
      coachNote: 'Kept his hands up.',
      stoppedEarly: false,
      stopRuleId: null,
      stopReason: null,
      requestKey: null,
    });
    // Unlinked and auto-numbered: no activity row, no caller-chosen segment.
    expect('activityId' in input).toBe(false);
    expect('segmentNumber' in input).toBe(false);
  });

  test('mouthpiece_worn: yes, no and unknown are stored as sent; anything else is refused before the save (P20)', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    for (const value of ['yes', 'no', 'unknown']) {
      mockRecord.mockClear();
      const response = await POST(postRequest({ ...VALID_BODY, mouthpiece_worn: value }));
      expect(response.status).toBe(201);
      expect(mockRecord.mock.calls[0][0].mouthpieceWorn).toBe(value);
    }
    // Sent as null: not recorded.
    mockRecord.mockClear();
    expect((await POST(postRequest({ ...VALID_BODY, mouthpiece_worn: null }))).status).toBe(201);
    expect(mockRecord.mock.calls[0][0].mouthpieceWorn).toBe('unknown');
    for (const value of [true, 'maybe', '']) {
      mockRecord.mockClear();
      const response = await POST(postRequest({ ...VALID_BODY, mouthpiece_worn: value }));
      expect(response.status).toBe(400);
      expect(mockRecord).not.toHaveBeenCalled();
    }
  });

  // OBS-1 PR b (18D-F5; Overwatch Q1 A on #2574): the recorder's own role
  // reaches the clearance and hold flags in recordSparringExposure, and the
  // answer carries nothing new: flags, not a warning.
  test.each([
    ['coach', COACH_OF_RECORD],
    ['organization_admin', ORG_ADMIN],
    ['admin', LEGACY_ADMIN],
  ])('the %s recording the entry is passed as the actor role; the answer is unchanged', async (role, who) => {
    mockRequirePrincipal.mockResolvedValue(who);
    const response = await POST(postRequest(VALID_BODY));
    expect(response.status).toBe(201);
    expect(mockRecord.mock.calls[0][0]).toMatchObject({ actorRole: role, supervisingCoachAccountId: who.accountId });
    expect(Object.keys(await response.json()).sort()).toEqual(['app_notes', 'cap_check', 'entry']);
  });

  test.each([
    ['covering coach', COVERING_COACH],
    // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym.
    ['a same-gym coach whose grant lapsed', LAPSED_COACH],
    ['a same-gym coach with no relationship', UNRELATED_COACH],
    ['organization admin', ORG_ADMIN],
  ])('%s may record', async (_label, who) => {
    mockRequirePrincipal.mockResolvedValue(who);
    expect((await POST(postRequest(VALID_BODY))).status).toBe(201);
    expect(mockRecord.mock.calls[0][0].supervisingCoachAccountId).toBe(who.accountId);
  });

  // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym.
  test.each([
    ['a coach of another gym', OTHER_GYM_COACH, 'ath-kid'],
    ['a coach naming another gym\'s athlete (coach_id matches there)', COACH_OF_RECORD, 'ath-away'],
    ['an unrelated coach, deleted athlete', UNRELATED_COACH, 'ath-gone'],
    ['coach of record, deleted athlete', COACH_OF_RECORD, 'ath-gone'],
    ['org admin, deleted athlete', ORG_ADMIN, 'ath-gone'],
    ['org admin, another gym\'s athlete', ORG_ADMIN, 'ath-away'],
  ])('%s is refused and nothing is written', async (_label, who, athleteId) => {
    mockRequirePrincipal.mockResolvedValue(who);
    const response = await POST(postRequest({ ...VALID_BODY, athlete_id: athleteId }));
    expect(response.status).toBe(403);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  test.each(['athlete', 'parent', 'platform_owner', 'board'] as const)('role %s is refused', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal(role, `acct-${role}`));
    expect((await POST(postRequest(VALID_BODY))).status).toBe(403);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  test.each([
    'organization_id',
    'supervising_coach_account_id',
    'activity_id',
    'segment_number',
    'device_type',
    'device_event_count',
    'risk_score',
  ])('a body carrying %s is refused, not silently dropped', async (field) => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    const response = await POST(postRequest({ ...VALID_BODY, [field]: 'x' }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe(`Unsupported field: ${field}`);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  test.each([
    ['sparring_type', 'brawl'],
    ['coach_observed_intensity', 'savage'],
    ['coach_observed_head_contact', 'lots'],
    ['athlete_presentation', 'fine'],
    ['athlete_presentation', undefined],
    ['time_under_impact_sec', 0],
    ['time_under_impact_sec', 1801],
    ['time_under_impact_sec', 30.5],
    ['time_under_impact_sec', '60'],
    ['round_equivalent', 0],
    ['round_equivalent', 100],
    ['round_equivalent', 0.004],
    ['round_equivalent', 1.555],
    ['glove_oz', 7],
    ['glove_oz', 21],
    ['headgear_worn', 'true'],
    ['stopped_early', 'yes'],
    ['coach_note', 'x'.repeat(2001)],
    ['session_date', '2026-10-04'],
    ['session_date', '2026-02-30'],
    ['session_date', '10/01/2026'],
    ['session_date', '2025-10-02'],
    // 365 days back: one day outside GET's longest window (365 gym days, today inclusive).
    ['session_date', '2025-10-03'],
  ])('%s = %p is a 400', async (field, value) => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    const response = await POST(postRequest({ ...VALID_BODY, [field]: value }));
    expect(response.status).toBe(400);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  test.each(['2026-09-30', '2025-10-04'])('a past gym day inside the longest read window (%s) is accepted as given', async (day) => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    expect((await POST(postRequest({ ...VALID_BODY, session_date: day }))).status).toBe(201);
    expect(mockRecord.mock.calls[0][0].sessionDate).toBe(day);
  });

  test('round_equivalent in hundredths is accepted', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    expect((await POST(postRequest({ ...VALID_BODY, round_equivalent: 0.01 }))).status).toBe(201);
    expect((await POST(postRequest({ ...VALID_BODY, round_equivalent: 2.5 }))).status).toBe(201);
  });

  // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym.
  test('a coach of another gym naming a partner is refused on the athlete, before the partner is looked at', async () => {
    mockRequirePrincipal.mockResolvedValue(OTHER_GYM_COACH);
    const response = await POST(postRequest({ ...VALID_BODY, partner_athlete_id: 'ath-away' }));
    // 403, not the partner check's 400: the athlete gate ran first and stopped it.
    expect(response.status).toBe(403);
    expect(mockQueryOne.mock.calls.some(([, params]) => (params as string[])[0] === 'ath-away')).toBe(false);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym.
  test('a same-gym unrelated coach reaches the athlete, so a bad partner is then the partner check\'s 400', async () => {
    mockRequirePrincipal.mockResolvedValue(UNRELATED_COACH);
    const response = await POST(postRequest({ ...VALID_BODY, partner_athlete_id: 'ath-away' }));
    expect(response.status).toBe(400);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  test('an early stop needs a reason', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    const response = await POST(postRequest({ ...VALID_BODY, stopped_early: true, stop_reason: '   ' }));
    expect(response.status).toBe(400);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  test('stop fields without stopped_early are refused', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    expect((await POST(postRequest({ ...VALID_BODY, stop_reason: 'Nose bleed' }))).status).toBe(400);
    expect((await POST(postRequest({ ...VALID_BODY, stop_rule_id: 'ust_bleeding' }))).status).toBe(400);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  test('a stop rule must be one of the gym\'s current rules', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    const response = await POST(postRequest({
      ...VALID_BODY, stopped_early: true, stop_reason: 'Nose bleed', stop_rule_id: 'ust_made_up',
    }));
    expect(response.status).toBe(400);
    expect(mockStopRules).toHaveBeenCalledWith(ORG);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  test('an early stop with a current rule and a reason is recorded', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    const response = await POST(postRequest({
      ...VALID_BODY, stopped_early: true, stop_reason: 'Nose bleed', stop_rule_id: 'ust_bleeding',
    }));
    expect(response.status).toBe(201);
    expect(mockRecord.mock.calls[0][0]).toMatchObject({ stoppedEarly: true, stopReason: 'Nose bleed', stopRuleId: 'ust_bleeding' });
  });

  test('a partner must be another live athlete in the same gym', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    expect((await POST(postRequest({ ...VALID_BODY, partner_athlete_id: 'ath-away' }))).status).toBe(400);
    expect((await POST(postRequest({ ...VALID_BODY, partner_athlete_id: 'ath-gone' }))).status).toBe(400);
    expect((await POST(postRequest({ ...VALID_BODY, partner_athlete_id: 'ath-kid' }))).status).toBe(400);
    expect(mockRecord).not.toHaveBeenCalled();
    // A partner the coach does not coach is fine: naming a sparring partner is
    // not access to that athlete's record.
    expect((await POST(postRequest({ ...VALID_BODY, partner_athlete_id: 'ath-partner' }))).status).toBe(201);
    expect(mockRecord.mock.calls[0][0].partnerAthleteId).toBe('ath-partner');
  });

  test('the oldest accepted day is inside GET\'s longest window', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    const body = await (await GET(getRequest('athlete_id=ath-kid&days=365'))).json();
    expect(body.since_day).toBe('2025-10-04');
  });

  test('a database failure during the partner lookup is a 500, not a 400', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    mockQueryOne.mockImplementation(async (sql: string, params: unknown[]) => {
      if ((params as string[])[0] === 'ath-partner') throw new Error('connection terminated unexpectedly');
      return fakeQueryOne(sql, params);
    });
    const response = await POST(postRequest({ ...VALID_BODY, partner_athlete_id: 'ath-partner' }));
    expect(response.status).toBe(500);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  test('non-object and non-JSON bodies are 400s', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    expect((await POST(postRequest('not json'))).status).toBe(400);
    expect((await POST(postRequest([VALID_BODY]))).status).toBe(400);
    expect((await POST(postRequest(null))).status).toBe(400);
  });

  test('a segment-number race that outlasts the module\'s retries is a 409', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    mockRecord.mockRejectedValue(new Error('SPARRING_EXPOSURE_SEGMENT_DUPLICATE'));
    expect((await POST(postRequest(VALID_BODY))).status).toBe(409);
  });
});

describe('P14 notes (BB2-12): after the save, never holding it', () => {
  test('evaluated on the saved row, for the person saving, after the save; returned beside the entry and the cap check', async () => {
    mockRequirePrincipal.mockResolvedValue(COVERING_COACH);
    mockRecord.mockResolvedValueOnce({ exposure_id: 'new', athlete_id: 'ath-kid', session_date: GYM_DAY, partner_athlete_id: null });
    const response = await POST(postRequest(VALID_BODY));
    expect(response.status).toBe(201);
    expect(mockNotes).toHaveBeenCalledTimes(1);
    expect(mockNotes).toHaveBeenCalledWith({
      organizationId: ORG,
      shownToAccountId: 'coach-cover',
      exposure: { exposure_id: 'new', athlete_id: 'ath-kid', session_date: GYM_DAY, partner_athlete_id: null },
      day: GYM_DAY,
      record: true,
    });
    expect(mockNotes.mock.invocationCallOrder[0]).toBeGreaterThan(mockRecord.mock.invocationCallOrder[0]);
    const body = await response.json();
    expect(Object.keys(body).sort()).toEqual(['app_notes', 'cap_check', 'entry']);
    expect(body.app_notes).toEqual(APP_NOTES);
  });

  test('a notes failure never fails the save: app_notes is null ("could not check"), the entry is returned', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    mockNotes.mockRejectedValue(new Error('connection terminated'));
    const response = await POST(postRequest(VALID_BODY));
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.app_notes).toBeNull();
    expect(body.entry.exposure_id).toBe('new');
  });

  test('judged on the entry day (an activity-linked entry: the activity day), read once; today only when it has none', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    try {
      for (const [entryDay, judged] of [['2026-09-20', '2026-09-20'], [null, GYM_DAY]] as const) {
        mockEntryDay = entryDay;
        mockEntryDayCalls = 0;
        mockNotes.mockClear();
        expect((await POST(postRequest(VALID_BODY))).status).toBe(201);
        expect(mockNotes).toHaveBeenCalledWith(expect.objectContaining({ day: judged }));
        expect(mockEntryDayCalls).toBe(1);
      }
    } finally {
      mockEntryDay = undefined;
    }
  });

  test('a refused or failed save evaluates no notes', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    expect((await POST(postRequest({ ...VALID_BODY, stopped_early: true }))).status).toBe(400);
    mockRecord.mockRejectedValueOnce(new Error('SPARRING_EXPOSURE_SEGMENT_DUPLICATE'));
    expect((await POST(postRequest(VALID_BODY))).status).toBe(409);
    expect(mockNotes).not.toHaveBeenCalled();
  });
});

describe('cap check (map item 15): warn only, after the save', () => {
  const CAP = {
    cap_id: 'cap-1',
    athlete_id: 'ath-kid',
    highest_allowed_stage: 'controlled_sparring',
    max_hard_open_sessions_per_7_days: 1,
    note: '',
    set_by_account_id: 'coach-record',
    set_by_role: 'coach',
    set_at: '2026-10-01T12:00:00.000Z',
  };
  const OPEN_ENTRY = { ...VALID_BODY, sparring_type: 'hard', contact_stage: 'open_sparring' };

  function savedAs(row: Record<string, unknown>) {
    mockRecord.mockResolvedValueOnce({ exposure_id: 'new', session_date: GYM_DAY, ...row });
  }

  test('GET reports the cap and the raw gym-day count through today, for the session\'s actor', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    mockReadCap.mockResolvedValue({ state: 'set', cap: CAP });
    mockCountDays.mockResolvedValue(2);
    const body = await (await GET(getRequest('athlete_id=ath-kid'))).json();
    const capOnTheWire = Object.fromEntries(Object.entries(CAP).filter(([key]) => key !== 'set_by_account_id'));
    expect(body.cap_check).toEqual({ cap_state: 'set', cap: capOnTheWire, hard_open_days_in_7: 2, through_day: GYM_DAY });
    // The cap's writer account id never leaves the server (the rest of the response is other records' own columns, decided apart).
    expect(JSON.stringify(body.cap_check)).not.toMatch(/_by_account_id/);
    expect(mockReadCap).toHaveBeenCalledWith(
      { accountId: 'coach-record', role: 'coach', organizationId: ORG, athleteId: null },
      'ath-kid',
    );
    expect(mockCountDays).toHaveBeenCalledWith(ORG, 'ath-kid', GYM_DAY);
  });

  test('the stage is stored as sent; an entry above the cap SAVES and warns on both limits', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    mockReadCap.mockResolvedValue({ state: 'set', cap: CAP });
    mockCountDays.mockResolvedValue(2);
    savedAs({ contact_stage: 'open_sparring', sparring_type: 'hard', supervising_coach_account_id: 'acct-sup', voided_by_account_id: null, voided_by_role: null });
    const response = await POST(postRequest(OPEN_ENTRY));
    expect(response.status).toBe(201);
    expect(mockRecord.mock.calls[0][0].contactStage).toBe('open_sparring');
    const posted = await response.json();
    expect(JSON.stringify(posted)).not.toMatch(/_by_account_id|supervising_coach_account_id/);
    const { cap_check: check } = posted;
    expect(check.cap_state).toBe('set');
    expect(JSON.stringify(check)).not.toMatch(/_by_account_id/);
    expect(check.warnings.map((w: { kind: string }) => w.kind)).toEqual(['stage_above_cap', 'hard_open_days_over_cap']);
    expect(check.warnings[1].message).toContain('sessions = gym days');
    expect(check.warnings[1].message).toContain('the coach-set most is 1');
  });

  test('within the cap: saved, no warnings', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    mockReadCap.mockResolvedValue({ state: 'set', cap: CAP });
    mockCountDays.mockResolvedValue(1);
    savedAs({ contact_stage: 'controlled_sparring', sparring_type: 'hard' });
    const response = await POST(postRequest({ ...OPEN_ENTRY, contact_stage: 'controlled_sparring' }));
    expect(response.status).toBe(201);
    expect((await response.json()).cap_check.warnings).toEqual([]);
  });

  test('the count is taken through the entry\'s own day, not today', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    savedAs({ contact_stage: null, sparring_type: 'technical', session_date: '2026-09-30' });
    await POST(postRequest({ ...VALID_BODY, session_date: '2026-09-30' }));
    expect(mockCountDays).toHaveBeenCalledWith(ORG, 'ath-kid', '2026-09-30');
  });

  describe('18D-F6: a backdated hard or open entry is checked against the later windows it falls in', () => {
    const backdated = (day: string) => {
      savedAs({ contact_stage: 'open_sparring', sparring_type: 'hard', session_date: day });
      return POST(postRequest({ ...OPEN_ENTRY, contact_stage: 'controlled_sparring', session_date: day }));
    };

    test('a later window over the cap: the entry SAVES, the existing warning names that window', async () => {
      mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
      mockReadCap.mockResolvedValue({ state: 'set', cap: { ...CAP, highest_allowed_stage: null } });
      mockCountDays.mockResolvedValue(1);
      mockWorstWeek.mockResolvedValue({ days: 2, endDay: '2026-10-02' });
      const response = await backdated('2026-09-30');
      expect(response.status).toBe(201);
      expect(mockRecord).toHaveBeenCalledTimes(1);
      // Through today at most: the windows ending 09-30 to 10-03.
      expect(mockWorstWeek).toHaveBeenCalledWith(ORG, 'ath-kid', '2026-09-30', GYM_DAY);
      const { cap_check: check } = await response.json();
      expect(check.warnings.map((w: { kind: string }) => w.kind)).toEqual(['hard_open_days_over_cap']);
      expect(check.warnings[0].message).toBe('Over this athlete\'s cap: 2 hard or open sparring sessions in the 7 gym days '
        + 'ending 2026-10-02 (sessions = gym days); the coach-set most is 1. Saved. The coach decides.');
      // The saved day's own count is still what hard_open_days_in_7 reports.
      expect(check.hard_open_days_in_7).toBe(1);
      expect(check.through_day).toBe('2026-09-30');
    });

    test('an older entry reads the 7 windows it falls in, ending 6 gym days after it', async () => {
      mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
      await backdated('2026-08-01');
      expect(mockWorstWeek).toHaveBeenCalledWith(ORG, 'ath-kid', '2026-08-01', '2026-08-07');
    });

    test('every window within the cap: no warning', async () => {
      mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
      mockReadCap.mockResolvedValue({ state: 'set', cap: { ...CAP, highest_allowed_stage: null } });
      mockWorstWeek.mockResolvedValue({ days: 1, endDay: '2026-09-30' });
      const { cap_check: check } = await (await backdated('2026-09-30')).json();
      expect(check.warnings).toEqual([]);
    });

    test('that count failing says the 7-day limit was not checked, never that it was within', async () => {
      mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
      mockReadCap.mockResolvedValue({ state: 'set', cap: { ...CAP, highest_allowed_stage: null } });
      mockWorstWeek.mockRejectedValue(new Error('connection terminated'));
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const response = await backdated('2026-09-30');
        expect(response.status).toBe(201);
        expect((await response.json()).cap_check.warnings.map((w: { kind: string }) => w.kind)).toEqual(['days_not_counted']);

        // The entry's own window already over the cap still warns, naming its own day.
        mockCountDays.mockResolvedValue(2);
        const over = await (await backdated('2026-09-30')).json();
        expect(over.cap_check.warnings.map((w: { kind: string }) => w.kind)).toEqual(['hard_open_days_over_cap']);
        expect(over.cap_check.warnings[0].message).toContain('ending 2026-09-30');
      } finally {
        errorSpy.mockRestore();
      }
    });

    test('a today entry, or one that is not hard or open, reads no later window', async () => {
      mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
      savedAs({ contact_stage: 'open_sparring', sparring_type: 'hard' });
      await POST(postRequest(OPEN_ENTRY));
      savedAs({ contact_stage: 'controlled_sparring', sparring_type: 'technical', session_date: '2026-09-30' });
      await POST(postRequest({ ...VALID_BODY, contact_stage: 'controlled_sparring', session_date: '2026-09-30' }));
      expect(mockWorstWeek).not.toHaveBeenCalled();
    });
  });

  test('an unreadable cap is "unknown", never "no cap": the entry saves and says it was not checked', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    mockReadCap.mockResolvedValue({ state: 'unknown', cap: null });
    savedAs({ contact_stage: 'open_sparring', sparring_type: 'hard' });
    const response = await POST(postRequest(OPEN_ENTRY));
    expect(response.status).toBe(201);
    const { cap_check: check } = await response.json();
    expect(check.cap_state).toBe('unknown');
    expect(check.warnings.map((w: { kind: string }) => w.kind)).toEqual(['cap_unknown']);
  });

  test('even a cap read that throws cannot turn a saved entry into an error', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    mockReadCap.mockRejectedValue(new Error('connection terminated'));
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      savedAs({ contact_stage: 'open_sparring', sparring_type: 'hard' });
      const response = await POST(postRequest(OPEN_ENTRY));
      expect(response.status).toBe(201);
      expect(mockRecord).toHaveBeenCalledTimes(1);
      const { cap_check: check } = await response.json();
      expect(check.cap_state).toBe('unknown');
      expect(check.warnings.map((w: { kind: string }) => w.kind)).toEqual(['cap_unknown']);

      // And GET still returns the entries.
      const get = await GET(getRequest('athlete_id=ath-kid'));
      expect(get.status).toBe(200);
      expect((await get.json()).cap_check.cap_state).toBe('unknown');
    } finally {
      errorSpy.mockRestore();
    }
  });

  test('no cap set: no warnings, and the state says so', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    savedAs({ contact_stage: 'open_sparring', sparring_type: 'hard' });
    const { cap_check: check } = await (await POST(postRequest(OPEN_ENTRY))).json();
    expect(check.cap_state).toBe('none');
    expect(check.warnings).toEqual([]);
  });

  test('a count that fails is null, never 0; the stage is still checked, the day limit says it was not', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    mockReadCap.mockResolvedValue({ state: 'set', cap: CAP });
    mockCountDays.mockRejectedValue(new Error('connection terminated'));
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      savedAs({ contact_stage: 'open_sparring', sparring_type: 'hard' });
      const response = await POST(postRequest(OPEN_ENTRY));
      expect(response.status).toBe(201);
      const { cap_check: check } = await response.json();
      expect(check.hard_open_days_in_7).toBeNull();
      expect(check.warnings.map((w: { kind: string }) => w.kind)).toEqual(['stage_above_cap', 'days_not_counted']);
    } finally {
      errorSpy.mockRestore();
    }
  });

  test.each([['an invented stage', 'hard_sparring'], ['a stage sent as a number', 3]])(
    '%s is a 400 and nothing is written',
    async (_label, stage) => {
      mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
      const response = await POST(postRequest({ ...VALID_BODY, contact_stage: stage }));
      expect(response.status).toBe(400);
      expect(mockRecord).not.toHaveBeenCalled();
    },
  );
});

describe('GET: clips linked to each entry (Jason 2026-10-05: behind the scenes now)', () => {
  test.each([
    ['coach of record', COACH_OF_RECORD],
    // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym.
    ['a same-gym coach with no tie to the athlete', UNRELATED_COACH],
    ['a same-gym lapsed covering coach', LAPSED_COACH],
    ['organization admin', ORG_ADMIN],
    ['legacy admin', LEGACY_ADMIN],
  ])('%s sees each entry\'s linked clips; an entry with none says []', async (_label, who) => {
    mockRequirePrincipal.mockResolvedValue(who);
    mockList.mockResolvedValue([{ exposure_id: 'e1' }, { exposure_id: 'e2' }]);
    mockLinkedClips.mockResolvedValue(new Map([['e1', [{ tag_id: 'vct-1', video_session_id: 'vid-1' }]]]));

    const body = await (await GET(getRequest('athlete_id=ath-kid'))).json();

    expect(mockLinkedClips).toHaveBeenCalledWith(ORG, 'ath-kid', ['e1', 'e2']);
    expect(body.entries).toEqual([
      { exposure_id: 'e1', linked_clips: [{ tag_id: 'vct-1', video_session_id: 'vid-1' }] },
      { exposure_id: 'e2', linked_clips: [] },
    ]);
  });

  test('only the entries shown are looked up', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    mockList.mockResolvedValue(Array.from({ length: 101 }, (_, i) => ({ exposure_id: `e${i}` })));
    await GET(getRequest('athlete_id=ath-kid'));
    expect(mockLinkedClips.mock.calls[0][2]).toHaveLength(100);
    expect(mockLinkedClips.mock.calls[0][2]).not.toContain('e100');
  });

  test('a failed clip read is null ("could not check"), never [], and the sparring record still loads', async () => {
    mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD);
    mockLinkedClips.mockRejectedValue(new Error('connection reset'));
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const response = await GET(getRequest('athlete_id=ath-kid'));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.entries).toEqual([{ exposure_id: 'e1', linked_clips: null }]);
    expect(body.counts.total_segments).toBe(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.objectContaining({ event: 'sparring-linked-clips-read-failed' }));
    errorSpy.mockRestore();
  });

  // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym.
  test.each([
    ['a coach of another gym', OTHER_GYM_COACH, 'ath-kid'],
    ['a coach naming another gym\'s athlete', UNRELATED_COACH, 'ath-away'],
    ['a coach naming a deleted athlete', UNRELATED_COACH, 'ath-gone'],
    ['another gym\'s admin', OTHER_GYM_ADMIN, 'ath-kid'],
  ])('%s is refused before any clip is read', async (_label, who, athleteId) => {
    mockRequirePrincipal.mockResolvedValue(who);
    const response = await GET(getRequest(`athlete_id=${athleteId}`));
    expect(response.status).toBe(403);
    expect(mockLinkedClips).not.toHaveBeenCalled();
  });
});

describe('an entry sent with a request key (P3, lane SAVEFAIL-P3)', () => {
  beforeEach(() => mockRequirePrincipal.mockResolvedValue(COACH_OF_RECORD));

  test('passes the key to the module as sent; an entry without one passes none', async () => {
    expect((await POST(postRequest({ ...VALID_BODY, request_key: ' k-1 ' }))).status).toBe(201);
    expect(mockRecord).toHaveBeenLastCalledWith(expect.objectContaining({ requestKey: ' k-1 ' }));
    expect((await POST(postRequest(VALID_BODY))).status).toBe(201);
    expect(mockRecord).toHaveBeenLastCalledWith(expect.objectContaining({ requestKey: null }));
  });

  test("the module's refusal of a reused key reaches the screen as a 409 with its code", async () => {
    mockRecord.mockRejectedValue(new ConflictError(
      'This request was already used to record a different sparring segment.',
      'SPARRING_EXPOSURE_REQUEST_KEY_REUSED',
    ));
    const response = await POST(postRequest({ ...VALID_BODY, request_key: 'k-1' }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual(expect.objectContaining({ code: 'SPARRING_EXPOSURE_REQUEST_KEY_REUSED' }));
    expect(mockNotes).not.toHaveBeenCalled();
  });

  test('a replay from the module is answered as a first save, with replayed: true; its notes are shown again, not recorded again (Q2 A)', async () => {
    mockRecord.mockResolvedValueOnce({
      exposure_id: 'first', athlete_id: 'ath-kid', session_date: GYM_DAY, partner_athlete_id: null, replayed: true,
    });
    const response = await POST(postRequest({ ...VALID_BODY, request_key: 'k-1' }));
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(Object.keys(body).sort()).toEqual(['app_notes', 'cap_check', 'entry', 'replayed']);
    expect(body.replayed).toBe(true);
    expect(body.entry).toEqual({ exposure_id: 'first', athlete_id: 'ath-kid', session_date: GYM_DAY, partner_athlete_id: null });
    expect(body.app_notes).toEqual(APP_NOTES);
    expect(mockNotes).toHaveBeenCalledTimes(1);
    expect(mockNotes).toHaveBeenCalledWith(expect.objectContaining({
      exposure: { exposure_id: 'first', athlete_id: 'ath-kid', session_date: GYM_DAY, partner_athlete_id: null },
      record: false,
    }));
  });

  test('a first save carries no replayed flag, and its notes are recorded', async () => {
    const body = await (await POST(postRequest({ ...VALID_BODY, request_key: 'k-1' }))).json();
    expect(body).not.toHaveProperty('replayed');
    expect(body.entry).not.toHaveProperty('replayed');
    expect(mockNotes).toHaveBeenCalledWith(expect.objectContaining({ record: true }));
  });

  test.each([
    ['blank', ''],
    ['all spaces', '   '],
    ['over 200 characters', 'k'.repeat(201)],
    ['not text', 42],
    ['holding a NUL', `k${String.fromCharCode(0)}1`],
  ])('a key %s is refused and nothing is recorded', async (_label, key) => {
    expect((await POST(postRequest({ ...VALID_BODY, request_key: key }))).status).toBe(400);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  test('200 characters is kept', async () => {
    expect((await POST(postRequest({ ...VALID_BODY, request_key: 'k'.repeat(200) }))).status).toBe(201);
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({ requestKey: 'k'.repeat(200) }));
  });
});

// SPAR-3 PR a (22F-F5): marking a segment entered in error. Every role but a
// gym admin is refused by the session's role before anything is read; the
// lookup is the caller's own gym; no standing on the segment's athlete is the
// same 404 as no segment.
describe('PATCH /api/pilot/coach/sparring-exposure (void)', () => {
  const mockAthleteOf = sparringExposureAthlete as jest.Mock;
  const mockVoid = voidSparringExposure as jest.Mock;
  const patchRequest = (body: unknown) => new NextRequest('http://localhost/api/pilot/coach/sparring-exposure', {
    method: 'PATCH', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
  });

  beforeEach(() => {
    mockAthleteOf.mockImplementation(async (org: string, id: string) => (org === ORG && id === 'e1' ? 'ath-kid'
      : org === ORG && id === 'e-gone' ? 'ath-gone' : null));
    mockVoid.mockImplementation(async (input: Record<string, unknown>) => ({ exposure_id: input.exposureId, voided_at: 'now' }));
  });

  test.each(['coach', 'athlete', 'parent', 'platform_owner', 'board', 'volunteer'] as const)(
    'role %s is refused before anything is read', async (role) => {
      mockRequirePrincipal.mockResolvedValue(principal(role, `acct-${role}`));
      expect((await PATCH(patchRequest({ exposure_id: 'e1', reason: 'wrong' }))).status).toBe(403);
      expect(mockAthleteOf).not.toHaveBeenCalled();
      expect(mockVoid).not.toHaveBeenCalled();
    },
  );

  test.each([['organization_admin', ORG_ADMIN], ['admin', LEGACY_ADMIN]] as const)(
    'a gym admin (%s) voids in their own gym, as themselves, with the reason trimmed', async (role, who) => {
      mockRequirePrincipal.mockResolvedValue(who);
      const response = await PATCH(patchRequest({ exposure_id: 'e1', reason: '  Wrong member  ' }));
      expect(response.status).toBe(200);
      mockVoid.mockResolvedValueOnce({ exposure_id: 'e1', voided_at: 'now', voided_by_account_id: who.accountId, voided_by_role: role });
      const answered = await (await PATCH(patchRequest({ exposure_id: 'e1', reason: 'again' }))).json();
      expect(answered.entry).toEqual({ exposure_id: 'e1', voided_at: 'now', voided_by_role: role });
      expect(mockAthleteOf).toHaveBeenCalledWith(ORG, 'e1');
      expect(mockVoid).toHaveBeenCalledWith({
        organizationId: ORG, exposureId: 'e1', reason: 'Wrong member', actorAccountId: who.accountId, actorRole: role,
      });
    },
  );

  test("another gym's admin, no segment, and a deleted athlete's segment are one 404 and write nothing", async () => {
    mockRequirePrincipal.mockResolvedValue(OTHER_GYM_ADMIN);
    expect((await PATCH(patchRequest({ exposure_id: 'e1', reason: 'wrong' }))).status).toBe(404);
    expect(mockAthleteOf).toHaveBeenCalledWith(OTHER_ORG, 'e1');
    mockRequirePrincipal.mockResolvedValue(ORG_ADMIN);
    expect((await PATCH(patchRequest({ exposure_id: 'nope', reason: 'wrong' }))).status).toBe(404);
    expect((await PATCH(patchRequest({ exposure_id: 'e-gone', reason: 'wrong' }))).status).toBe(404);
    expect(mockVoid).not.toHaveBeenCalled();
  });

  test('a missing or blank reason, a missing id and any other field are 400 and write nothing', async () => {
    mockRequirePrincipal.mockResolvedValue(ORG_ADMIN);
    for (const body of [{ exposure_id: 'e1' }, { exposure_id: 'e1', reason: '   ' }, { reason: 'wrong' },
      { exposure_id: 'e1', reason: 'wrong', organization_id: OTHER_ORG }]) {
      expect((await PATCH(patchRequest(body))).status).toBe(400);
    }
    expect(mockVoid).not.toHaveBeenCalled();
  });
});
