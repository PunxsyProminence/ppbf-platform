import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import {
  ensurePpbfAssessmentProtocols,
  listAthleteAssessmentHistory,
  recordJumpResult,
  recordSkillRatings,
  recordTimedTestResult,
} from '@/src/server/pilot/assessmentResults';
import { requirePrincipal } from '@/src/server/pilot/http';
import {
  addMobilityTest,
  ensureMobilityStarterTests,
  listMobilityReadings,
  listMobilityTests,
  recordMobilityReadings,
  setMobilityTestActive,
} from '@/src/server/pilot/mobilityTests';
import {
  listImportedTestResults,
  listImportedTests,
  recordImportedTestResult,
} from '@/src/server/pilot/importedTestResults';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { ConflictError } from '@/src/server/pilot/errors';
import { listSkillRatingPairReviews, recordSkillRatingPairReview } from '@/src/server/pilot/skillRatingPairReviews';
import { listSkillRatingsWentBack } from '@/src/server/pilot/skillRatingWentBack';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, assertActorCanAccessAthlete: jest.fn() };
});

jest.mock('@/src/server/pilot/assessmentResults', () => {
  const actual = jest.requireActual('@/src/server/pilot/assessmentResults');
  return {
    ...actual,
    ensurePpbfAssessmentProtocols: jest.fn(),
    listAthleteAssessmentHistory: jest.fn(),
    recordJumpResult: jest.fn(),
    recordSkillRatings: jest.fn(),
    recordTimedTestResult: jest.fn(),
  };
});
const actualRecordTimed = (jest.requireActual('@/src/server/pilot/assessmentResults') as {
  recordTimedTestResult: typeof recordTimedTestResult;
}).recordTimedTestResult;

jest.mock('@/src/server/pilot/mobilityTests', () => {
  const actual = jest.requireActual('@/src/server/pilot/mobilityTests');
  return {
    ...actual,
    addMobilityTest: jest.fn(),
    ensureMobilityStarterTests: jest.fn(),
    listMobilityReadings: jest.fn(),
    listMobilityTests: jest.fn(),
    recordMobilityReadings: jest.fn(),
    setMobilityTestActive: jest.fn(),
  };
});

jest.mock('@/src/server/pilot/importedTestResults', () => {
  const actual = jest.requireActual('@/src/server/pilot/importedTestResults');
  return { ...actual, listImportedTests: jest.fn(), listImportedTestResults: jest.fn(), recordImportedTestResult: jest.fn() };
});
const importedTestsMock = listImportedTests as jest.MockedFunction<typeof listImportedTests>;
const importedResultsMock = listImportedTestResults as jest.MockedFunction<typeof listImportedTestResults>;
const importedRecordMock = recordImportedTestResult as jest.MockedFunction<typeof recordImportedTestResult>;

jest.mock('@/src/server/pilot/skillRatingWentBack', () => {
  const actual = jest.requireActual('@/src/server/pilot/skillRatingWentBack');
  return { ...actual, listSkillRatingsWentBack: jest.fn() };
});

jest.mock('@/src/server/pilot/skillRatingPairReviews', () => {
  const actual = jest.requireActual('@/src/server/pilot/skillRatingPairReviews');
  return { ...actual, listSkillRatingPairReviews: jest.fn(), recordSkillRatingPairReview: jest.fn() };
});

const reviewsMock = listSkillRatingPairReviews as jest.MockedFunction<typeof listSkillRatingPairReviews>;
const recordReviewMock = recordSkillRatingPairReview as jest.MockedFunction<typeof recordSkillRatingPairReview>;
const wentBackMock = listSkillRatingsWentBack as jest.MockedFunction<typeof listSkillRatingsWentBack>;
const mobilityAddMock = addMobilityTest as jest.MockedFunction<typeof addMobilityTest>;
const mobilityEnsureMock = ensureMobilityStarterTests as jest.MockedFunction<typeof ensureMobilityStarterTests>;
const mobilityReadingsMock = listMobilityReadings as jest.MockedFunction<typeof listMobilityReadings>;
const mobilityTestsMock = listMobilityTests as jest.MockedFunction<typeof listMobilityTests>;
const mobilityRecordMock = recordMobilityReadings as jest.MockedFunction<typeof recordMobilityReadings>;
const mobilityActiveMock = setMobilityTestActive as jest.MockedFunction<typeof setMobilityTestActive>;
const mobilityWrites = () => [mobilityEnsureMock, mobilityRecordMock, mobilityAddMock, mobilityActiveMock];

const principalMock = requirePrincipal as jest.MockedFunction<typeof requirePrincipal>;
const accessMock = assertActorCanAccessAthlete as jest.MockedFunction<typeof assertActorCanAccessAthlete>;
const ensureMock = ensurePpbfAssessmentProtocols as jest.MockedFunction<typeof ensurePpbfAssessmentProtocols>;
const historyMock = listAthleteAssessmentHistory as jest.MockedFunction<typeof listAthleteAssessmentHistory>;
const jumpMock = recordJumpResult as jest.MockedFunction<typeof recordJumpResult>;
const ratingsMock = recordSkillRatings as jest.MockedFunction<typeof recordSkillRatings>;
const timedMock = recordTimedTestResult as jest.MockedFunction<typeof recordTimedTestResult>;

function principal(role: PilotPrincipal['role']): PilotPrincipal {
  return {
    accountId: 'acct-coach',
    role,
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
  } as PilotPrincipal;
}

function getRequest(query: string): NextRequest {
  return new NextRequest(`http://localhost/api/pilot/coach/assessments${query}`);
}

function postRequest(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/pilot/coach/assessments', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  jest.resetAllMocks();
  principalMock.mockResolvedValue(principal('coach'));
  accessMock.mockResolvedValue(undefined);
  ensureMock.mockResolvedValue(undefined);
  historyMock.mockResolvedValue({ entries: [], truncated: false });
  mobilityTestsMock.mockResolvedValue([]);
  mobilityReadingsMock.mockResolvedValue({ readings: [], truncated: false });
  mobilityEnsureMock.mockResolvedValue(undefined);
  wentBackMock.mockResolvedValue([]);
  importedTestsMock.mockResolvedValue([]);
  importedResultsMock.mockResolvedValue({ results: [], truncated: false });
  reviewsMock.mockImplementation(async (_org, _athlete, pairs) => pairs.map((pair) => ({ ...pair, reviews: [] })));
});

describe('GET /api/pilot/coach/assessments', () => {
  test('returns the catalog and the one athlete\'s history after the access gate', async () => {
    const response = await GET(getRequest('?athlete_id=ath-1'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(accessMock).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1' }), 'ath-1');
    expect(historyMock).toHaveBeenCalledWith('org-1', 'ath-1');
    expect(ensureMock).not.toHaveBeenCalled();
    expect(body.jump_protocols.map((p: { protocol_id: string }) => p.protocol_id)).toEqual([
      'ppbf-jump-cmj-height',
      'ppbf-jump-broad-distance',
    ]);
    expect(body.skill_families).toHaveLength(12);
    expect(body.history_truncated).toBe(false);
    expect(body.rating_levels.map((l: { label: string }) => l.label)).toEqual([
      'Learning', 'Developing', 'Solid', 'Applies', 'Sharp',
    ]);
  });

  test('an athlete the coach may not reach is refused before any read', async () => {
    accessMock.mockRejectedValue(new Error('Forbidden: coach is not assigned to athlete'));
    const response = await GET(getRequest('?athlete_id=ath-other'));
    expect(response.status).toBe(403);
    expect(historyMock).not.toHaveBeenCalled();
    expect(wentBackMock).not.toHaveBeenCalled();
    expect(ensureMock).not.toHaveBeenCalled();
  });

  test('missing athlete_id is a 400', async () => {
    const response = await GET(getRequest(''));
    expect(response.status).toBe(400);
  });

  test('an athlete or parent role is refused', async () => {
    principalMock.mockResolvedValue(principal('athlete'));
    const response = await GET(getRequest('?athlete_id=ath-1'));
    expect(response.status).toBe(403);
    expect(accessMock).not.toHaveBeenCalled();
    expect(wentBackMock).not.toHaveBeenCalled();
  });

  // SKREG-1: skill ratings lower than an earlier one.
  test('adds the went-back pairs for the same athlete, read in the principal\'s organization', async () => {
    const pair = {
      skill_family_id: 'SKILL-02' as const,
      skill_family_name: 'Jab System',
      compared_with: 'rating_before' as const,
      earlier: { assessment_id: 'r-early', level: 4, label: 'Applies', administered_on: '2026-11-03', rated_by: 'a coach', rated_by_you: false },
      newer: { assessment_id: 'r-late', level: 2, label: 'Developing', administered_on: '2026-12-01', rated_by: 'you', rated_by_you: true },
    };
    wentBackMock.mockResolvedValue([pair]);
    const response = await GET(getRequest('?athlete_id=ath-1'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(wentBackMock).toHaveBeenCalledWith('org-1', 'ath-1', 'acct-coach');
    expect(body.skill_ratings_went_back).toEqual([{ ...pair, reviews: [] }]);
    expect(body.skill_ratings_went_back_unavailable).toBeUndefined();
    // No account id anywhere in the response, the viewer's included.
    expect(JSON.stringify(body)).not.toContain('acct-coach');
  });

  test('a failed went-back read leaves the history standing and says it could not check', async () => {
    const entry = {
      assessment_id: 'a1', protocol_id: 'ppbf-skill-rating-skill-02', kind: 'skill_rating' as const,
      administered_on: '2026-12-01', value: 2, shuttle: null, skill_family_id: 'SKILL-02' as const,
      assessor_role: 'coach', note: '', recorded_at: '2026-12-01T10:00:00.000Z',
    };
    historyMock.mockResolvedValue({ entries: [entry], truncated: false });
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    wentBackMock.mockRejectedValue(new Error('relation does not exist'));
    const response = await GET(getRequest('?athlete_id=ath-1'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.history).toEqual([entry]);
    expect(body.skill_ratings_went_back).toBeUndefined();
    expect(body.skill_ratings_went_back_unavailable).toBe(true);
    expect(errorSpy).toHaveBeenCalledWith('coach assessments: went-back read failed', 'Error');
    expect(reviewsMock).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

// SKREG-2b: a coach marks a shown pair reviewed.
describe('marked reviewed (SKREG-2b)', () => {
  const pair = {
    skill_family_id: 'SKILL-02' as const,
    skill_family_name: 'Jab System',
    compared_with: 'rating_before' as const,
    earlier: { assessment_id: 'r-early', level: 4, label: 'Applies', administered_on: '2026-11-03', rated_by: 'a coach', rated_by_you: false },
    newer: { assessment_id: 'r-late', level: 2, label: 'Developing', administered_on: '2026-12-01', rated_by: 'you', rated_by_you: true },
  };
  const review = { reviewed_by: 'you', reviewed_by_you: true, reviewed_at: '2026-12-09T10:00:00.000Z', note: 'A hard day.' };
  const markBody = { athlete_id: 'ath-1', kind: 'skill_rating_pair_review', earlier_assessment_id: 'r-early', newer_assessment_id: 'r-late', note: 'A hard day.' };

  test('GET reads the marks for exactly the pairs shown, in the principal\'s organization', async () => {
    wentBackMock.mockResolvedValue([pair]);
    reviewsMock.mockResolvedValue([{ ...pair, reviews: [review] }]);
    const response = await GET(getRequest('?athlete_id=ath-1&organization_id=org-other'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(reviewsMock).toHaveBeenCalledWith('org-1', 'ath-1', [pair], 'acct-coach');
    expect(body.skill_ratings_went_back).toEqual([{ ...pair, reviews: [review] }]);
    expect(body.skill_rating_reviews_unavailable).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('acct-coach');
  });

  test('GET with a failed marks read keeps the pairs, without marks, and says so', async () => {
    wentBackMock.mockResolvedValue([pair]);
    reviewsMock.mockRejectedValue(new Error('relation does not exist'));
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const response = await GET(getRequest('?athlete_id=ath-1'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.skill_ratings_went_back).toEqual([pair]);
    expect(body.skill_rating_reviews_unavailable).toBe(true);
    expect(body.skill_ratings_went_back_unavailable).toBeUndefined();
    expect(errorSpy).toHaveBeenCalledWith('coach assessments: reviews read failed', 'Error');
    errorSpy.mockRestore();
  });

  test.each(['coach', 'organization_admin', 'admin'] as const)(
    'POST records one mark as a %s, in the session\'s gym and membership role, and writes no rating',
    async (role) => {
      principalMock.mockResolvedValue(principal(role));
      recordReviewMock.mockResolvedValue(undefined);
      const response = await POST(postRequest({ ...markBody, organization_id: 'org-other' }));
      expect(response.status).toBe(201);
      expect(accessMock).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1' }), 'ath-1');
      expect(recordReviewMock).toHaveBeenCalledWith(
        { organizationId: 'org-1', accountId: 'acct-coach', role },
        { athleteId: 'ath-1', earlierAssessmentId: 'r-early', newerAssessmentId: 'r-late', note: 'A hard day.' },
      );
      expect(ensureMock).not.toHaveBeenCalled();
      expect(ratingsMock).not.toHaveBeenCalled();
      expect(jumpMock).not.toHaveBeenCalled();
    },
  );

  test.each(['athlete', 'parent', 'board', 'platform_owner', 'staff', 'volunteer'] as const)(
    'a %s can neither mark nor read marks, refused before the gate',
    async (role) => {
      principalMock.mockResolvedValue(principal(role));
      expect((await POST(postRequest(markBody))).status).toBe(403);
      expect((await GET(getRequest('?athlete_id=ath-1'))).status).toBe(403);
      expect(accessMock).not.toHaveBeenCalled();
      expect(recordReviewMock).not.toHaveBeenCalled();
      expect(reviewsMock).not.toHaveBeenCalled();
    },
  );

  test('an athlete the coach may not reach is refused before any mark is read or written', async () => {
    accessMock.mockRejectedValue(new Error('Forbidden: coach is not assigned to athlete'));
    expect((await POST(postRequest({ ...markBody, athlete_id: 'ath-other' }))).status).toBe(403);
    expect((await GET(getRequest('?athlete_id=ath-other'))).status).toBe(403);
    expect(recordReviewMock).not.toHaveBeenCalled();
    expect(reviewsMock).not.toHaveBeenCalled();
  });

  test('a pair no longer shown answers 409 with the module\'s own words', async () => {
    recordReviewMock.mockRejectedValue(new ConflictError('This pair is no longer shown.', 'SKILL_RATING_REVIEW_PAIR_NOT_SHOWN'));
    const response = await POST(postRequest(markBody));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'This pair is no longer shown.', code: 'SKILL_RATING_REVIEW_PAIR_NOT_SHOWN' });
  });
});

describe('POST /api/pilot/coach/assessments', () => {
  test('records a jump for an authorized athlete', async () => {
    jumpMock.mockResolvedValue({} as never);
    const response = await POST(postRequest({
      athlete_id: 'ath-1', kind: 'jump', protocol_id: 'ppbf-jump-cmj-height', value_cm: 40,
    }));
    expect(response.status).toBe(201);
    expect(jumpMock).toHaveBeenCalledWith(
      { organizationId: 'org-1', accountId: 'acct-coach', role: 'coach' },
      expect.objectContaining({ athleteId: 'ath-1', protocolId: 'ppbf-jump-cmj-height', valueCm: 40 }),
    );
  });

  test('records a rating sheet', async () => {
    ratingsMock.mockResolvedValue([]);
    const ratings = [{ skill_family_id: 'SKILL-01', level: 3 }];
    const response = await POST(postRequest({ athlete_id: 'ath-1', kind: 'skill_ratings', ratings }));
    expect(response.status).toBe(201);
    expect(ratingsMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ ratings }));
  });

  test('an unreachable athlete is refused before any write', async () => {
    accessMock.mockRejectedValue(new Error('Forbidden: coach is not assigned to athlete'));
    const response = await POST(postRequest({
      athlete_id: 'ath-other', kind: 'jump', protocol_id: 'ppbf-jump-cmj-height', value_cm: 40,
    }));
    expect(response.status).toBe(403);
    expect(jumpMock).not.toHaveBeenCalled();
    expect(ensureMock).not.toHaveBeenCalled();
  });

  test('an unknown kind is a 400 and writes nothing', async () => {
    const response = await POST(postRequest({ athlete_id: 'ath-1', kind: 'ranking' }));
    expect(response.status).toBe(400);
    expect(jumpMock).not.toHaveBeenCalled();
    expect(ratingsMock).not.toHaveBeenCalled();
  });
});

describe('mobility tests (PHYS-1a)', () => {
  test('GET returns the gym\'s mobility tests and the one athlete\'s readings, for the session\'s gym', async () => {
    const response = await GET(getRequest('?athlete_id=ath-1&organization_id=org-other'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(mobilityTestsMock).toHaveBeenCalledWith('org-1');
    expect(mobilityReadingsMock).toHaveBeenCalledWith('org-1', 'ath-1');
    expect(mobilityEnsureMock).not.toHaveBeenCalled();
    expect(body.mobility_readings).toEqual([]);
    expect(body.mobility_methods.map((m: { id: string }) => m.id)).toEqual([
      'goniometer', 'phone_angle_app', 'tape_measure', 'by_eye', 'other',
    ]);
    expect(body.mobility_units).toEqual([{ id: 'deg', label: 'degrees' }, { id: 'cm', label: 'cm' }]);
  });

  test('a failed mobility read leaves the jump and rating history standing, marked unavailable', async () => {
    mobilityReadingsMock.mockRejectedValue(new Error('db down'));
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const response = await GET(getRequest('?athlete_id=ath-1'));
    errorSpy.mockRestore();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.history).toEqual([]);
    expect(body.jump_protocols).toHaveLength(2);
    expect(body.mobility_unavailable).toBe(true);
    expect(body.mobility_readings).toBeUndefined();
    expect(body.mobility_tests).toBeUndefined();
  });

  test('GET refuses an unreachable athlete before reading any mobility data', async () => {
    accessMock.mockRejectedValue(new Error('Forbidden: coach is not assigned to athlete'));
    const response = await GET(getRequest('?athlete_id=ath-other'));
    expect(response.status).toBe(403);
    expect(mobilityTestsMock).not.toHaveBeenCalled();
    expect(mobilityReadingsMock).not.toHaveBeenCalled();
  });

  test('POST mobility_readings writes through the module after the gate, with the session\'s gym and role', async () => {
    mobilityRecordMock.mockResolvedValue([]);
    const readings = [{ side: 'left', value: 38 }, { side: 'right', value: 32 }];
    const response = await POST(postRequest({
      athlete_id: 'ath-1', organization_id: 'org-other', kind: 'mobility_readings',
      protocol_id: 'ppbf-mobility-hip-ir', method: 'goniometer', unit: 'deg', readings, note: 'after warm-up',
    }));
    expect(response.status).toBe(201);
    expect(accessMock).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1' }), 'ath-1');
    expect(mobilityEnsureMock).toHaveBeenCalledWith('org-1');
    expect(ensureMock).not.toHaveBeenCalled();
    expect(mobilityRecordMock).toHaveBeenCalledWith(
      { organizationId: 'org-1', accountId: 'acct-coach', role: 'coach' },
      expect.objectContaining({ athleteId: 'ath-1', protocolId: 'ppbf-mobility-hip-ir', method: 'goniometer', unit: 'deg', readings }),
    );
  });

  test('POST mobility_test_add and mobility_test_active change only the session\'s gym', async () => {
    mobilityAddMock.mockResolvedValue({} as never);
    mobilityActiveMock.mockResolvedValue({} as never);
    const added = await POST(postRequest({
      athlete_id: 'ath-1', organization_id: 'org-other', kind: 'mobility_test_add', name: 'Wrist extension', how: 'Palm flat',
    }));
    expect(added.status).toBe(201);
    expect(mobilityAddMock).toHaveBeenCalledWith('org-1', { name: 'Wrist extension', how: 'Palm flat', equipment: undefined });
    const off = await POST(postRequest({
      athlete_id: 'ath-1', organization_id: 'org-other', kind: 'mobility_test_active', protocol_id: 'ppbf-mobility-hip-ir', active: false,
    }));
    expect(off.status).toBe(200);
    expect(mobilityActiveMock).toHaveBeenCalledWith('org-1', 'ppbf-mobility-hip-ir', false);
  });

  test.each(['athlete', 'parent', 'board', 'platform_owner'] as const)(
    'a %s is refused every mobility kind before the gate and before any write',
    async (role) => {
      principalMock.mockResolvedValue(principal(role));
      for (const body of [
        { kind: 'mobility_readings', protocol_id: 'ppbf-mobility-hip-ir', method: 'goniometer', unit: 'deg', readings: [] },
        { kind: 'mobility_test_add', name: 'X', how: 'Y' },
        { kind: 'mobility_test_active', protocol_id: 'ppbf-mobility-hip-ir', active: false },
      ]) {
        const response = await POST(postRequest({ athlete_id: 'ath-1', ...body }));
        expect(response.status).toBe(403);
      }
      const read = await GET(getRequest('?athlete_id=ath-1'));
      expect(read.status).toBe(403);
      expect(accessMock).not.toHaveBeenCalled();
      for (const write of mobilityWrites()) expect(write).not.toHaveBeenCalled();
      expect(mobilityTestsMock).not.toHaveBeenCalled();
      expect(mobilityReadingsMock).not.toHaveBeenCalled();
    },
  );

  test('an unreachable athlete is refused before any mobility write', async () => {
    accessMock.mockRejectedValue(new Error('Forbidden: coach is not assigned to athlete'));
    const response = await POST(postRequest({
      athlete_id: 'ath-other', kind: 'mobility_test_active', protocol_id: 'ppbf-mobility-hip-ir', active: false,
    }));
    expect(response.status).toBe(403);
    for (const write of mobilityWrites()) expect(write).not.toHaveBeenCalled();
  });
});

describe('timed tests (ATHL-1)', () => {
  const sprint = { athlete_id: 'ath-1', kind: 'timed_test', protocol_id: 'ppbf-sprint-10m', method: 'phone_app', times: [{ seconds: 2.14 }] };

  test('GET offers the three timed tests and the timing methods, behind the same gate', async () => {
    const response = await GET(getRequest('?athlete_id=ath-1'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(accessMock).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1' }), 'ath-1');
    expect(body.timed_protocols.map((p: { protocol_id: string; sided: boolean; best_of: number }) => [p.protocol_id, p.sided, p.best_of]))
      .toEqual([['ppbf-sprint-10m', false, 3], ['ppbf-cod-505-5m', true, 3], ['ppbf-shuttle-4x10m', false, 1]]);
    expect(body.timing_methods.map((m: { id: string }) => m.id)).toEqual(['phone_app', 'stopwatch', 'timing_gates', 'other']);
    // The jump picker still offers the jumps only.
    expect(body.jump_protocols.map((p: { protocol_id: string }) => p.protocol_id)).toEqual(['ppbf-jump-cmj-height', 'ppbf-jump-broad-distance']);
    expect(ensureMock).not.toHaveBeenCalled();
  });

  test('POST timed_test writes through the module after the gate and the protocol ensure, with the session\'s gym and role', async () => {
    timedMock.mockResolvedValue([]);
    const response = await POST(postRequest({ ...sprint, administered_on: '2026-12-01', note: 'indoor floor' }));
    expect(response.status).toBe(201);
    expect(accessMock).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1' }), 'ath-1');
    expect(ensureMock).toHaveBeenCalledWith('org-1');
    expect(timedMock).toHaveBeenCalledWith(
      { organizationId: 'org-1', accountId: 'acct-coach', role: 'coach' },
      expect.objectContaining({
        athleteId: 'ath-1', protocolId: 'ppbf-sprint-10m', method: 'phone_app', times: [{ seconds: 2.14 }],
        administeredOn: '2026-12-01', note: 'indoor floor',
      }),
    );
    expect(ensureMock.mock.invocationCallOrder[0]).toBeLessThan(timedMock.mock.invocationCallOrder[0]);
    expect(jumpMock).not.toHaveBeenCalled();
  });

  test.each(['organization_admin', 'admin'] as const)('the %s role records a time behind the same gate, in its own role', async (role) => {
    principalMock.mockResolvedValue(principal(role));
    timedMock.mockResolvedValue([]);
    const response = await POST(postRequest(sprint));
    expect(response.status).toBe(201);
    expect(accessMock).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1', role }), 'ath-1');
    expect(timedMock).toHaveBeenCalledWith({ organizationId: 'org-1', accountId: 'acct-coach', role }, expect.anything());
  });

  test.each(['athlete', 'parent', 'board', 'platform_owner'] as const)('the %s role is refused before the gate and any write', async (role) => {
    principalMock.mockResolvedValue(principal(role));
    const response = await POST(postRequest(sprint));
    expect(response.status).toBe(403);
    expect(accessMock).not.toHaveBeenCalled();
    expect(ensureMock).not.toHaveBeenCalled();
    expect(timedMock).not.toHaveBeenCalled();
  });

  test('an unreachable athlete is refused before any write', async () => {
    accessMock.mockRejectedValue(new Error('Forbidden: coach is not assigned to athlete'));
    const response = await POST(postRequest({ ...sprint, athlete_id: 'ath-other' }));
    expect(response.status).toBe(403);
    expect(ensureMock).not.toHaveBeenCalled();
    expect(timedMock).not.toHaveBeenCalled();
  });

  // The module's real checks (they refuse before any database call; nothing is mocked here but the gate).
  test.each([
    ['a jump id', { protocol_id: 'ppbf-jump-cmj-height' }, 'TIMED_PROTOCOL_INVALID'],
    ['the 20-m shuttle id', { protocol_id: 'ppbf-shuttle-20m' }, 'TIMED_PROTOCOL_INVALID'],
    ['free-text method', { method: 'my phone' }, 'TIMING_METHOD_INVALID'],
    ['no time', { times: [] }, 'TIMED_SIDE_INVALID'],
    ['a turning foot on the sprint', { times: [{ side: 'left', seconds: 2.1 }] }, 'TIMED_SIDE_INVALID'],
    ['two sprint times', { times: [{ seconds: 2.1 }, { seconds: 2.2 }] }, 'TIMED_SIDE_INVALID'],
    ['a 505 time with no foot', { protocol_id: 'ppbf-cod-505-5m', times: [{ seconds: 2.4 }] }, 'TIMED_SIDE_INVALID'],
    ['the same foot twice', { protocol_id: 'ppbf-cod-505-5m', times: [{ side: 'left', seconds: 2.4 }, { side: 'left', seconds: 2.5 }] }, 'TIMED_SIDE_INVALID'],
    ['zero seconds', { times: [{ seconds: 0 }] }, 'TIMED_VALUE_INVALID'],
    ['30 seconds on the sprint', { times: [{ seconds: 30 }] }, 'TIMED_VALUE_INVALID'],
    ['60 seconds on the 4 x 10 m', { protocol_id: 'ppbf-shuttle-4x10m', times: [{ seconds: 60 }] }, 'TIMED_VALUE_INVALID'],
    ['a time as text', { times: [{ seconds: '2.1' }] }, 'TIMED_VALUE_INVALID'],
    ['a future date', { administered_on: '2999-01-01' }, 'ASSESSMENT_DATE_FUTURE'],
  ])('refuses %s with a 400', async (_label, change, code) => {
    timedMock.mockImplementation(actualRecordTimed);
    const response = await POST(postRequest({ ...sprint, ...change }));
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe(code);
  });
});

// TESTREC-1 (PR b): one number for PP-T17, PP-T22 or PP-T29.
describe('imported tests (TESTREC-1)', () => {
  const skin = { athlete_id: 'ath-1', kind: 'imported_test', protocol_id: 'PP-T17', value: 88.5, administered_on: '2026-12-01', note: 'same calipers' };

  test('imported test: GET lists the three tests and this one athlete\'s results for the session\'s gym, behind the same gate', async () => {
    importedTestsMock.mockResolvedValue([{ protocol_id: 'PP-T17', name: 'Sum of 7 skinfolds', summary: 's', unit: 'mm', max: 500, entry_note: '', loaded: true }]);
    importedResultsMock.mockResolvedValue({ results: [], truncated: false });
    const body = await (await GET(getRequest('?athlete_id=ath-1'))).json();
    expect(accessMock).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1' }), 'ath-1');
    expect(importedTestsMock).toHaveBeenCalledWith('org-1');
    expect(importedResultsMock).toHaveBeenCalledWith('org-1', 'ath-1');
    expect(body.imported_tests).toHaveLength(1);
    expect(body.imported_results).toEqual([]);
  });

  test('imported test: a failed read leaves the rest standing and says it is unavailable', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    importedTestsMock.mockRejectedValue(new Error('db'));
    const response = await GET(getRequest('?athlete_id=ath-1'));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.imported_unavailable).toBe(true);
    expect(body.imported_tests).toBeUndefined();
    expect(body.skill_families).toHaveLength(12);
  });

  test('imported test: POST writes through the module after the gate, with the session\'s gym and role, and creates no protocol row', async () => {
    importedRecordMock.mockResolvedValue({
      assessment_id: 'a1', protocol_id: 'PP-T17', protocol_version: 1, test_name: 'Sum of 7 skinfolds',
      administered_on: '2026-12-01', value: 88.5, unit: 'mm', recorded_at: '2026-12-01T00:00:00.000Z',
    });
    const response = await POST(postRequest(skin));
    expect(response.status).toBe(201);
    expect(accessMock).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1' }), 'ath-1');
    expect(importedRecordMock).toHaveBeenCalledWith(
      { organizationId: 'org-1', accountId: 'acct-coach', role: 'coach' },
      expect.objectContaining({ athleteId: 'ath-1', protocolId: 'PP-T17', value: 88.5, administeredOn: '2026-12-01', note: 'same calipers' }),
    );
    expect(ensureMock).not.toHaveBeenCalled();
  });

  test('imported test: the request key is passed on when sent, absent when not, and refused when empty (TESTPANELS-1)', async () => {
    importedRecordMock.mockResolvedValue({
      assessment_id: 'a1', protocol_id: 'PP-T17', protocol_version: 1, test_name: 'Sum of 7 skinfolds',
      administered_on: '2026-12-01', value: 88.5, unit: 'mm', recorded_at: '2026-12-01T00:00:00.000Z',
    });
    expect((await POST(postRequest({ ...skin, request_key: 'press-1' }))).status).toBe(201);
    expect(importedRecordMock).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ requestKey: 'press-1' }));
    expect((await POST(postRequest(skin))).status).toBe(201);
    expect(importedRecordMock).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ requestKey: null }));
    importedRecordMock.mockClear();
    expect((await POST(postRequest({ ...skin, request_key: '  ' }))).status).toBe(400);
    expect(importedRecordMock).not.toHaveBeenCalled();
  });

  test.each(['athlete', 'parent', 'board', 'platform_owner'] as const)('imported test: the %s role is refused before the gate and any write', async (role) => {
    principalMock.mockResolvedValue(principal(role));
    expect((await POST(postRequest(skin))).status).toBe(403);
    expect(accessMock).not.toHaveBeenCalled();
    expect(importedRecordMock).not.toHaveBeenCalled();
  });

  test('imported test: an unreachable athlete is refused before any write', async () => {
    accessMock.mockRejectedValue(new Error('Forbidden: coach is not assigned to athlete'));
    expect((await POST(postRequest({ ...skin, athlete_id: 'ath-other' }))).status).toBe(403);
    expect(importedRecordMock).not.toHaveBeenCalled();
  });
});
