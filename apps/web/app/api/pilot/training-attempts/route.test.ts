import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import { assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { requirePrincipal } from '@/src/server/pilot/http';
import { CONTEXT_ID_REFUSAL, listAttemptsPage, recordAttempt } from '@/src/server/pilot/trainingAttempts';
import { ValidationError } from '@/src/server/pilot/errors';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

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

jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, assertActorCanAccessAthlete: jest.fn() };
});

jest.mock('@/src/server/pilot/trainingAttempts', () => {
  const actual = jest.requireActual('@/src/server/pilot/trainingAttempts');
  return { ...actual, listAttemptsPage: jest.fn(), recordAttempt: jest.fn() };
});

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockAccess = assertActorCanAccessAthlete as jest.Mock;
const mockList = listAttemptsPage as jest.Mock;
const mockRecord = recordAttempt as jest.Mock;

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

const getRequest = (query: string) =>
  new NextRequest(`http://localhost/api/pilot/training-attempts?${query}`);

const postRequest = (body: Record<string, unknown>) =>
  new NextRequest('http://localhost/api/pilot/training-attempts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

test('a parent has no path in -- an athlete\'s failure log is not a family scoreboard', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'parent' }));

  expect((await GET(getRequest('athlete_id=ath-1'))).status).toBeGreaterThanOrEqual(400);
  expect((await POST(postRequest({ athlete_id: 'ath-1', metric_kind: 'reps', achieved_value: 5 }))).status).toBeGreaterThanOrEqual(400);
  expect(mockList).not.toHaveBeenCalled();
  expect(mockRecord).not.toHaveBeenCalled();
});

test('the athlete-access check runs before any read or write', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'athlete', athleteId: 'ath-1' }));
  mockAccess.mockRejectedValue(Object.assign(new Error('Not found'), { status: 404 }));

  expect((await GET(getRequest('athlete_id=ath-2'))).status).toBeGreaterThanOrEqual(400);
  expect((await POST(postRequest({ athlete_id: 'ath-2', metric_kind: 'reps', achieved_value: 5 }))).status).toBeGreaterThanOrEqual(400);
  expect(mockList).not.toHaveBeenCalled();
  expect(mockRecord).not.toHaveBeenCalled();
});

// BASE-05: the athlete's own log. An athlete principal reads and records for
// its own athlete_id through the same gate staff use; the standing access
// check (mocked here, real in access.ts) is what admits self and refuses
// everyone else -- the test above already pins that it runs first.
test('an athlete reads and records their own attempts', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'athlete', athleteId: 'ath-1' }));
  mockAccess.mockResolvedValue(undefined);
  mockList.mockResolvedValue({ items: [], hasMore: false });
  mockRecord.mockResolvedValue({ attempt_id: 'att-1' });

  expect((await GET(getRequest('athlete_id=ath-1'))).status).toBe(200);
  expect(mockAccess).toHaveBeenCalledWith(expect.objectContaining({ role: 'athlete', athleteId: 'ath-1' }), 'ath-1');
  expect(mockList).toHaveBeenCalledWith('org-1', 'ath-1', { metricKind: undefined, limit: 50, before: undefined });

  const response = await POST(postRequest({ athlete_id: 'ath-1', metric_kind: 'reps', achieved_value: 8, target_value: 10 }));

  expect(response.status).toBe(200);
  expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({
    organizationId: 'org-1',
    athleteId: 'ath-1',
    metricKind: 'reps',
    achievedValue: 8,
    targetValue: 10,
    recordedByAccountId: 'acct-1',
  }));
});

test('a coach records for their athlete with the verdict left to the module', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockAccess.mockResolvedValue(undefined);
  mockRecord.mockResolvedValue({ attempt_id: 'att-1' });

  const response = await POST(postRequest({
    athlete_id: ' ath-1 ',
    metric_kind: 'time_seconds',
    target_value: 90,
    achieved_value: 92,
    note: 'gassed at 300m',
  }));

  expect(response.status).toBe(200);
  expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({
    organizationId: 'org-1',
    athleteId: 'ath-1',
    metricKind: 'time_seconds',
    targetValue: 90,
    achievedValue: 92,
    recordedByAccountId: 'acct-1',
  }));
  // 'made' is never accepted from the caller.
  expect(Object.keys(mockRecord.mock.calls[0][0])).not.toContain('made');
});

test('validation refuses unknown metrics, negative achieved, and non-positive targets', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockAccess.mockResolvedValue(undefined);

  expect((await POST(postRequest({ athlete_id: 'a', metric_kind: 'vibes', achieved_value: 5 }))).status).toBe(400);
  expect((await POST(postRequest({ athlete_id: 'a', metric_kind: 'reps', achieved_value: -1 }))).status).toBe(400);
  expect((await POST(postRequest({ athlete_id: 'a', metric_kind: 'reps', achieved_value: 5, target_value: 0 }))).status).toBe(400);
  expect(mockRecord).not.toHaveBeenCalled();
});

test('the list read is scoped and filterable', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockAccess.mockResolvedValue(undefined);
  mockList.mockResolvedValue({ items: [], hasMore: false });

  expect((await GET(getRequest('athlete_id=ath-1&metric_kind=reps'))).status).toBe(200);
  expect(mockList).toHaveBeenCalledWith('org-1', 'ath-1', { metricKind: 'reps', limit: 50, before: undefined });
  expect((await GET(getRequest('athlete_id=ath-1&metric_kind=vibes'))).status).toBe(400);
});

// CAPS-1: "Show older". The cursor and limit are read only after the access check.
test('a cursor and limit reach the reader, and has_more comes back beside items', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'coach' }));
  mockAccess.mockResolvedValue(undefined);
  mockList.mockResolvedValue({ items: [{ attempt_id: 'att-9' }], hasMore: true });

  const response = await GET(getRequest('athlete_id=ath-1&limit=25&before_at=2026-09-07T18:00:00.123Z&before_id=att-10'));

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ items: [{ attempt_id: 'att-9' }], has_more: true });
  expect(mockList).toHaveBeenCalledWith('org-1', 'ath-1', {
    metricKind: undefined,
    limit: 25,
    before: { attemptedAt: '2026-09-07T18:00:00.123Z', attemptId: 'att-10' },
  });
});

test.each([
  'before_at=2026-09-07T18:00:00.000Z',
  'before_id=att-1',
  'before_at=not-a-date&before_id=att-1',
  'before_at=2026-09-07T18:00:00.000Z&before_id=',
  'limit=0',
  'limit=abc',
])('a bad cursor or limit (%s) is a 400 and nothing is read', async (extra) => {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'coach' }));
  mockAccess.mockResolvedValue(undefined);

  expect((await GET(getRequest(`athlete_id=ath-1&${extra}`))).status).toBe(400);
  expect(mockList).not.toHaveBeenCalled();
});

test('a refused athlete never reaches the cursor read', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'athlete', athleteId: 'ath-1' }));
  mockAccess.mockRejectedValue(new Error('Forbidden'));

  expect((await GET(getRequest('athlete_id=ath-2&before_at=2026-09-07T18:00:00.000Z&before_id=att-1'))).status).toBeGreaterThanOrEqual(400);
  expect(mockList).not.toHaveBeenCalled();
});

// ATTEMPTS-1 (26E-F2): the context id.
test('a context id that is not text is refused before anything is recorded', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockAccess.mockResolvedValue(undefined);

  for (const contextId of [42, { id: 'x' }, ['x'], true]) {
    const response = await POST(postRequest({
      athlete_id: 'ath-1', metric_kind: 'reps', achieved_value: 5,
      context_type: 'drill_assignment', context_id: contextId,
    }));
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error?: string }).error).toBe(CONTEXT_ID_REFUSAL);
  }
  expect(mockRecord).not.toHaveBeenCalled();
});

test('a text context id reaches the module, which owns the record check; its refusal is a 400 with the reason', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockAccess.mockResolvedValue(undefined);
  mockRecord.mockRejectedValueOnce(new ValidationError(CONTEXT_ID_REFUSAL));

  const response = await POST(postRequest({
    athlete_id: 'ath-1', metric_kind: 'reps', achieved_value: 5,
    context_type: 'drill_assignment', context_id: 'asg-of-another-athlete',
  }));

  expect(response.status).toBe(400);
  expect(((await response.json()) as { error?: string }).error).toBe(CONTEXT_ID_REFUSAL);
  expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({
    athleteId: 'ath-1', contextType: 'drill_assignment', contextId: 'asg-of-another-athlete',
  }));
});

// ATTEMPTLINK-1 (R2 B-F9): the id a retry carries reaches the module; anything
// that is not a UUID is refused before the athlete check or any write.
test('an attempt_id is passed to the module as attemptId', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockAccess.mockResolvedValue(undefined);
  mockRecord.mockResolvedValue({ attempt_id: '11111111-2222-4333-8444-555555555555' });

  const response = await POST(postRequest({
    athlete_id: 'ath-1', metric_kind: 'reps', achieved_value: 5, attempt_id: '11111111-2222-4333-8444-555555555555',
  }));

  expect(response.status).toBe(200);
  expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({ attemptId: '11111111-2222-4333-8444-555555555555' }));
});

test('an attempt_id that is not a UUID is a 400 and nothing is recorded', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockAccess.mockResolvedValue(undefined);

  const response = await POST(postRequest({ athlete_id: 'ath-1', metric_kind: 'reps', achieved_value: 5, attempt_id: 'att-1' }));

  expect(response.status).toBe(400);
  expect(mockRecord).not.toHaveBeenCalled();
});

test('a refused replay is the module\'s one generic refusal, passed on unchanged', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockAccess.mockResolvedValue(undefined);
  mockRecord.mockRejectedValue(new ValidationError('That attempt id was already used for a different attempt.'));

  const response = await POST(postRequest({
    athlete_id: 'ath-1', metric_kind: 'reps', achieved_value: 5, attempt_id: '11111111-2222-4333-8444-555555555555',
  }));

  expect(response.status).toBe(400);
  expect(JSON.stringify(await response.json())).toContain('already used for a different attempt');
});
