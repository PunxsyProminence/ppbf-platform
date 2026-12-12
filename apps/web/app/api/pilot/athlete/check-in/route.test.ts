import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import { assertAthleteBelongsToOrganization } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { requirePrincipal } from '@/src/server/pilot/http';
import { WELLNESS_COLUMNS, checkIn, getTodayCheckIn } from '@/src/server/pilot/athleteCheckIns';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { recordCheckInBodyMass } from '@/src/server/pilot/athleteBodyMass';
import { FormulaRepositoryError } from '@/src/server/pilot/formulas/repository';
import { recordCheckInBaselines } from '@/src/server/pilot/formulas/checkInBaseline';

jest.mock('@/src/server/pilot/formulas/checkInBaseline', () => ({ recordCheckInBaselines: jest.fn() }));

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn() }));

// The live-row read; the rest of access.ts stays real.
jest.mock('@/src/server/pilot/access', () => ({
  ...jest.requireActual('@/src/server/pilot/access'),
  assertAthleteBelongsToOrganization: jest.fn(),
}));

jest.mock('@/src/server/pilot/athleteBodyMass', () => {
  const actual = jest.requireActual('@/src/server/pilot/athleteBodyMass');
  return { ...actual, recordCheckInBodyMass: jest.fn() };
});

jest.mock('@/src/server/pilot/athleteCheckIns', () => {
  const actual = jest.requireActual('@/src/server/pilot/athleteCheckIns');
  return {
    ...actual,
    checkIn: jest.fn(),
    getTodayCheckIn: jest.fn().mockResolvedValue(null),
    listRecentCheckIns: jest.fn().mockResolvedValue([]),
  };
});

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockCheckIn = checkIn as jest.Mock;
const mockToday = getTodayCheckIn as jest.Mock;
const mockAudit = writePilotAuditEvent as jest.Mock;
const mockRecordBodyMass = recordCheckInBodyMass as jest.Mock;
const mockLiveRow = assertAthleteBelongsToOrganization as jest.Mock;

beforeEach(() => {
  mockLiveRow.mockResolvedValue(undefined);
});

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
    authProvider: 'microsoft',
    ...overrides,
  } as PilotPrincipal;
}

const postRequest = (body: Record<string, unknown>) =>
  new NextRequest('http://localhost/api/pilot/athlete/check-in', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const getRequest = () => new NextRequest('http://localhost/api/pilot/athlete/check-in');

test('self only: no other role has a path, and there is no athlete_id parameter to aim elsewhere', async () => {
  for (const role of ['coach', 'parent', 'admin', 'organization_admin', 'platform_owner'] as const) {
    mockRequirePrincipal.mockResolvedValue(principal({ role }));
    expect((await GET(getRequest())).status).toBeGreaterThanOrEqual(400);
    expect((await POST(postRequest({}))).status).toBeGreaterThanOrEqual(400);
  }
  expect(mockCheckIn).not.toHaveBeenCalled();

  // Even as an athlete, a body athlete_id is ignored -- the principal's own
  // athlete id is the only target.
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockCheckIn.mockResolvedValue({ row: { check_in_id: 'ci-1', checked_in_on: '2026-08-16' }, created: true });
  await POST(postRequest({ athlete_id: 'ath-someone-else', energy: 4 }));
  expect(mockCheckIn).toHaveBeenCalledWith(expect.objectContaining({ athleteId: 'ath-1' }));
});

test('an athlete account with no athlete record cannot check in', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ athleteId: undefined }));
  expect((await POST(postRequest({}))).status).toBe(400);
  expect(mockCheckIn).not.toHaveBeenCalled();
});

test('wellness self-reports are optional; present values must be whole 1-5', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));

  expect((await POST(postRequest({ energy: 8.2 }))).status).toBe(400);
  expect((await POST(postRequest({ soreness: 0 }))).status).toBe(400);
  expect((await POST(postRequest({ focus: 'good' }))).status).toBe(400);
  expect(mockCheckIn).not.toHaveBeenCalled();

  mockCheckIn.mockResolvedValue({ row: { check_in_id: 'ci-1', checked_in_on: '2026-08-16' }, created: true });
  const response = await POST(postRequest({ energy: 4, note: 'ready to work' }));
  expect(response.status).toBe(200);
  // Skipped fields go through as absent, never defaulted.
  expect(mockCheckIn).toHaveBeenCalledWith(expect.objectContaining({ energy: 4, soreness: undefined, focus: undefined }));
  expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ entity_type: 'athlete_check_in' }));
  // Never mirrored into the SHADOW feed: the row carries body_mass_sent, a
  // weigh-in signal about a child, which the athlete and their guardians
  // would otherwise read in /api/pilot/shadow/events.
  expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ shadow_mirror: false }));
});

test('EVERY wellness column is validated, not just the three that shipped first', async () => {
  // Swept from WELLNESS_COLUMNS rather than listed by hand, because a list
  // written by hand here is exactly what the route used to have: the next
  // measure migration adds a column, the route forgets to validate it, and
  // the only thing that refuses a hydration of 47 is the database -- which
  // returns a Postgres error instead of the stated reason the contract
  // promises. This case fails the moment a column is added without validation.
  mockRequirePrincipal.mockResolvedValue(principal({}));

  for (const column of WELLNESS_COLUMNS) {
    for (const bad of [0, 6, 2.5, 'lots']) {
      const response = await POST(postRequest({ [column]: bad }));
      expect({ column, bad, status: response.status }).toEqual({ column, bad, status: 400 });
    }
  }
  expect(mockCheckIn).not.toHaveBeenCalled();
});

test('sleep is hours, so it takes half hours and refuses impossible days', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));

  expect((await POST(postRequest({ sleep_hours: -1 }))).status).toBe(400);
  expect((await POST(postRequest({ sleep_hours: 25 }))).status).toBe(400);
  expect((await POST(postRequest({ sleep_hours: 'eight' }))).status).toBe(400);
  expect(mockCheckIn).not.toHaveBeenCalled();

  // 7.5 is the case the 1-5 wellness rule would have rejected: sleep is a
  // quantity and must not inherit the rating validator.
  mockCheckIn.mockResolvedValue({ row: { check_in_id: 'ci-1', checked_in_on: '2026-08-16' }, created: true });
  expect((await POST(postRequest({ sleep_hours: 7.5 }))).status).toBe(200);
  expect(mockCheckIn).toHaveBeenCalledWith(expect.objectContaining({ sleepHours: 7.5 }));
});

test('the extended measures reach the data layer under their own names', async () => {
  // The API speaks snake_case and the module speaks camelCase, so every one of
  // these crosses a rename. A field dropped in that crossing is stored as null
  // while the athlete is told it was saved -- silent, and indistinguishable
  // from having skipped the question.
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockCheckIn.mockResolvedValue({ row: { check_in_id: 'ci-1', checked_in_on: '2026-08-16' }, created: true });

  await POST(postRequest({
    energy: 4, soreness: 2, focus: 3, sleep_hours: 8,
    hydration: 5, motivation: 4, mental_clarity: 3, stress: 1, nutrition_compliance: 2, mood: 5,
  }));

  expect(mockCheckIn).toHaveBeenCalledWith(expect.objectContaining({
    energy: 4,
    soreness: 2,
    focus: 3,
    sleepHours: 8,
    hydration: 5,
    motivation: 4,
    mentalClarity: 3,
    stress: 1,
    nutritionCompliance: 2,
    mood: 5,
  }));
});

test('mood is a whole number 1-5 or omitted, like every other rating', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  for (const mood of [0, 6, 2.5, 'great']) {
    const response = await POST(postRequest({ mood }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain('mood');
  }
  expect(mockCheckIn).not.toHaveBeenCalled();
});

test('a repeat check-in is idempotent: acknowledged, not double-counted, not re-audited', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockCheckIn.mockResolvedValue({ row: { check_in_id: 'ci-1', checked_in_on: '2026-08-16' }, created: false });

  const response = await POST(postRequest({}));
  const payload = await response.json();
  expect(payload.already_checked_in).toBe(true);
  expect(mockAudit).not.toHaveBeenCalled();
});

describe('optional body mass (elite-boxing item 5)', () => {
  const row = { check_in_id: 'ci-1', checked_in_on: '2026-10-04', created_at: '2026-10-04T17:00:00.000Z' };

  test('a weight in pounds is stored as kilograms on the athlete own body_weight record', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockCheckIn.mockResolvedValue({ row, created: true });

    const response = await POST(postRequest({ body_mass: 150, body_mass_unit: 'lb' }));
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.body_mass_saved).toBe(true);
    expect(mockRecordBodyMass).toHaveBeenCalledWith({
      organizationId: 'org-1',
      athleteId: 'ath-1',
      checkInId: 'ci-1',
      kilograms: 68.04,
      observedAt: '2026-10-04T17:00:00.000Z',
      accountId: 'acct-1',
    });
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      details: expect.objectContaining({ body_mass_sent: true }),
    }));
  });

  test('no weight sent, nothing recorded', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockCheckIn.mockResolvedValue({ row, created: true });

    const payload = await (await POST(postRequest({ energy: 3 }))).json();
    expect(payload.body_mass_saved).toBe(false);
    expect(mockRecordBodyMass).not.toHaveBeenCalled();
  });

  test.each([
    [{ body_mass: 150 }],
    [{ body_mass: 150, body_mass_unit: 'stone' }],
    [{ body_mass: 'heavy', body_mass_unit: 'lb' }],
    [{ body_mass: 5, body_mass_unit: 'kg' }],
  ])('a refused weight %j refuses the check-in before anything is written', async (body) => {
    mockRequirePrincipal.mockResolvedValue(principal({}));

    const response = await POST(postRequest(body));
    expect(response.status).toBe(400);
    expect(mockCheckIn).not.toHaveBeenCalled();
    expect(mockRecordBodyMass).not.toHaveBeenCalled();
  });

  test('a repeat submission may add a missing weight, but cannot replace a stored one', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockCheckIn.mockResolvedValue({ row, created: false });
    mockRecordBodyMass.mockRejectedValueOnce(new FormulaRepositoryError('IDEMPOTENCY_CONFLICT', 'different payload'));

    const response = await POST(postRequest({ body_mass: 70, body_mass_unit: 'kg' }));
    const payload = await response.json();
    expect(response.status).toBe(200);
    expect(payload).toMatchObject({ already_checked_in: true, body_mass_saved: false });
  });

  test('any other storage failure is a stated partial success: check-in saved and audited, weight failed', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockCheckIn.mockResolvedValue({ row, created: true });
    mockRecordBodyMass.mockRejectedValueOnce(new Error('database down'));
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await POST(postRequest({ body_mass: 70, body_mass_unit: 'kg' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      item: row, already_checked_in: false, body_mass_saved: false, body_mass_failed: true,
    });
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ entity_id: 'ci-1' }));
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });

  test('a conflict is not a failure', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockCheckIn.mockResolvedValue({ row, created: false });
    mockRecordBodyMass.mockRejectedValueOnce(new FormulaRepositoryError('IDEMPOTENCY_CONFLICT', 'different payload'));

    const payload = await (await POST(postRequest({ body_mass: 70, body_mass_unit: 'kg' }))).json();
    expect(payload).toMatchObject({ body_mass_saved: false, body_mass_failed: false });
  });

  test('a retry after that failure stores the missing weight on the existing check-in', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockCheckIn.mockResolvedValue({ row, created: false });

    const payload = await (await POST(postRequest({ body_mass: 70, body_mass_unit: 'kg' }))).json();
    expect(payload).toMatchObject({ already_checked_in: true, body_mass_saved: true });
    expect(mockRecordBodyMass).toHaveBeenCalledWith(expect.objectContaining({ checkInId: 'ci-1', kilograms: 70 }));
  });
});

describe('adding the weight to a check-in that already saved (CHECKIN-1, 22D-F2)', () => {
  const row = { check_in_id: 'ci-1', checked_in_on: '2026-12-11', created_at: '2026-12-11T17:00:00.000Z' };
  const add = (extra: Record<string, unknown> = {}) =>
    postRequest({ check_in_id: 'ci-1', body_mass: 70, body_mass_unit: 'kg', ...extra });

  test('stores the weight on today\'s own check-in, with no new check-in and no audit row', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockToday.mockResolvedValueOnce(row);
    const payload = await (await POST(add())).json();
    expect(payload).toMatchObject({ already_checked_in: true, body_mass_saved: true, body_mass_failed: false });
    expect(mockRecordBodyMass).toHaveBeenCalledWith(expect.objectContaining({
      athleteId: 'ath-1', checkInId: 'ci-1', kilograms: 70, accountId: 'acct-1',
    }));
    expect(mockCheckIn).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a check-in that is not today\'s own is refused and nothing is written', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    for (const stored of [null, { ...row, check_in_id: 'ci-other' }]) {
      mockToday.mockResolvedValueOnce(stored);
      expect((await POST(add())).status).toBe(400);
    }
    expect(mockRecordBodyMass).not.toHaveBeenCalled();
    expect(mockCheckIn).not.toHaveBeenCalled();
  });

  test('the weight rules are the same: a bad value or a missing number is refused with its reason', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    expect((await POST(add({ body_mass: 'heavy' }))).status).toBe(400);
    expect((await POST(add({ body_mass: -5 }))).status).toBe(400);
    expect((await POST(add({ body_mass_unit: 'stone' }))).status).toBe(400);
    expect(mockRecordBodyMass).not.toHaveBeenCalled();
  });

  test('a stored weight is never replaced, and a storage failure is stated, not a 500', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockToday.mockResolvedValue(row);
    mockRecordBodyMass.mockRejectedValueOnce(new FormulaRepositoryError('IDEMPOTENCY_CONFLICT', 'different payload'));
    expect(await (await POST(add())).json()).toMatchObject({ body_mass_saved: false, body_mass_failed: false });
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockRecordBodyMass.mockRejectedValueOnce(new Error('database down'));
    const failed = await POST(add());
    expect(failed.status).toBe(200);
    expect(await failed.json()).toMatchObject({ body_mass_saved: false, body_mass_failed: true });
    consoleError.mockRestore();
  });

  test('self only: no other role reaches it, and a deleted athlete session is refused', async () => {
    for (const role of ['coach', 'parent', 'admin'] as const) {
      mockRequirePrincipal.mockResolvedValue(principal({ role }));
      expect((await POST(add())).status).toBe(403);
    }
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockLiveRow.mockRejectedValueOnce(new Error('Forbidden: athlete does not belong to organization'));
    expect((await POST(add())).status).toBe(403);
    expect(mockRecordBodyMass).not.toHaveBeenCalled();
  });
});

test("a deleted athlete's surviving session is refused on GET and POST, and nothing is read or written", async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockLiveRow.mockRejectedValue(new Error('Forbidden: athlete does not belong to organization'));

  const responses = [await GET(getRequest()), await POST(postRequest({ energy: 4, body_mass: 60, body_mass_unit: 'kg' }))];
  expect(responses.map((response) => response.status)).toEqual([403, 403]);
  expect(mockLiveRow).toHaveBeenCalledWith('org-1', 'ath-1');
  expect(mockCheckIn).not.toHaveBeenCalled();
  expect(mockRecordBodyMass).not.toHaveBeenCalled();
  expect(mockAudit).not.toHaveBeenCalled();
});

// PERSONAL BASELINE (MVP-09, lane L50; Jason 2026-10-17, OD-2026-10-17-020).
describe('personal baseline inputs', () => {
  const mockBaselines = recordCheckInBaselines as jest.Mock;
  const storedRow = {
    check_in_id: 'ci-9',
    checked_in_on: '2026-10-17',
    created_at: '2026-10-17T12:00:00.000Z',
    sleep_hours: 7.5,
    energy: 4,
    soreness: 2,
    stress: 3,
    mood: 4,
  };

  test('sleep, energy, soreness, stress and mood are recorded from the STORED check-in, keyed by it', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    // A repeat submission the same day: the body differs, the stored row wins.
    mockCheckIn.mockResolvedValue({ row: storedRow, created: false });

    const response = await POST(postRequest({ energy: 1, soreness: 5, sleep_hours: 3 }));

    expect(response.status).toBe(200);
    expect(mockBaselines).toHaveBeenCalledWith({
      organizationId: 'org-1',
      athleteId: 'ath-1',
      checkInId: 'ci-9',
      observedAt: '2026-10-17T12:00:00.000Z',
      accountId: 'acct-1',
      values: { sleep_hours: 7.5, energy: 4, soreness: 2, stress: 3, mood: 4 },
    });
  });

  test('a baseline failure never turns a stored check-in into a failed one', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockCheckIn.mockResolvedValue({ row: storedRow, created: true });
    mockBaselines.mockRejectedValueOnce(new Error('db down'));
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await POST(postRequest({ energy: 4 }));

    expect(response.status).toBe(200);
    expect((await response.json()).item.check_in_id).toBe('ci-9');
    quiet.mockRestore();
  });
});

// WEIGH-1 (19A-F3): a failed baseline write is answered, and today's baseline
// can be retried on its own. The retry names today's own check-in and writes
// only the baseline: no check-in, no weight, no audit row.
describe('a failed baseline is answered and can be retried on its own (WEIGH-1, 19A-F3)', () => {
  const mockBaselines = recordCheckInBaselines as jest.Mock;
  const stored = {
    check_in_id: 'ci-7',
    checked_in_on: '2026-12-11',
    created_at: '2026-12-11T15:00:00.000Z',
    sleep_hours: 8,
    energy: 3,
    soreness: 1,
    stress: 2,
    mood: 5,
  };
  const retry = (extra: Record<string, unknown> = {}) =>
    postRequest({ check_in_id: 'ci-7', retry_baseline: true, ...extra });
  let quiet: jest.SpyInstance;
  beforeEach(() => {
    quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => quiet.mockRestore());

  test('the check-in answer says baseline_failed when the baseline write fails, and is still 200', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockCheckIn.mockResolvedValue({ row: stored, created: true });
    mockBaselines.mockRejectedValueOnce(new Error('db down'));
    const response = await POST(postRequest({ energy: 3 }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      item: { check_in_id: 'ci-7' }, already_checked_in: false, body_mass_failed: false, baseline_failed: true,
    });
    expect(mockAudit).toHaveBeenCalledTimes(1);
  });

  test('baseline_failed is false when the baseline saved, and when nothing was answered', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockCheckIn.mockResolvedValue({ row: stored, created: true });
    mockBaselines.mockResolvedValueOnce([]);
    expect(await (await POST(postRequest({ energy: 3 }))).json()).toMatchObject({ baseline_failed: false });
    const blank = { ...stored, sleep_hours: null, energy: null, soreness: null, stress: null, mood: null };
    mockCheckIn.mockResolvedValue({ row: blank, created: true });
    mockBaselines.mockResolvedValueOnce([]);
    expect(await (await POST(postRequest({}))).json()).toMatchObject({ baseline_failed: false });
  });

  test('the retry writes today\'s baseline from the STORED row and nothing else', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockToday.mockResolvedValueOnce(stored);
    mockBaselines.mockResolvedValueOnce([]);
    const response = await POST(retry());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ item: stored, already_checked_in: true, baseline_failed: false });
    expect(mockBaselines).toHaveBeenCalledWith({
      organizationId: 'org-1',
      athleteId: 'ath-1',
      checkInId: 'ci-7',
      observedAt: '2026-12-11T15:00:00.000Z',
      accountId: 'acct-1',
      values: { sleep_hours: 8, energy: 3, soreness: 1, stress: 2, mood: 5 },
    });
    expect(mockToday).toHaveBeenCalledWith('org-1', 'ath-1');
    expect(mockCheckIn).not.toHaveBeenCalled();
    expect(mockRecordBodyMass).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a retry that fails again is stated as baseline_failed, not a 500', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockToday.mockResolvedValueOnce(stored);
    mockBaselines.mockRejectedValueOnce(new Error('db down'));
    const response = await POST(retry());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ already_checked_in: true, baseline_failed: true });
    expect(mockCheckIn).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a check-in that is not today\'s own is refused and nothing is written', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    for (const today of [null, { ...stored, check_in_id: 'ci-other' }]) {
      mockToday.mockResolvedValueOnce(today);
      expect((await POST(retry())).status).toBe(400);
    }
    expect(mockBaselines).not.toHaveBeenCalled();
    expect(mockCheckIn).not.toHaveBeenCalled();
    expect(mockRecordBodyMass).not.toHaveBeenCalled();
  });

  test('a malformed retry is refused before anything is read: no id, a non-string id, not true, or a weight with it', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    for (const body of [
      { retry_baseline: true },
      { check_in_id: 7, retry_baseline: true },
      { check_in_id: 'ci-7', retry_baseline: 'yes' },
      { check_in_id: 'ci-7', retry_baseline: false },
      { check_in_id: 'ci-7', retry_baseline: true, body_mass: 70, body_mass_unit: 'kg' },
      { energy: 3, retry_baseline: true },
    ]) {
      expect((await POST(postRequest(body))).status).toBe(400);
    }
    expect(mockToday).not.toHaveBeenCalled();
    expect(mockBaselines).not.toHaveBeenCalled();
    expect(mockCheckIn).not.toHaveBeenCalled();
    expect(mockRecordBodyMass).not.toHaveBeenCalled();
  });

  test('self only: no other role reaches the retry, and a deleted athlete session is refused', async () => {
    for (const role of ['coach', 'parent', 'admin', 'organization_admin', 'platform_owner'] as const) {
      mockRequirePrincipal.mockResolvedValue(principal({ role }));
      expect((await POST(retry())).status).toBe(403);
    }
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockLiveRow.mockRejectedValueOnce(new Error('Forbidden: athlete does not belong to organization'));
    expect((await POST(retry())).status).toBe(403);
    expect(mockToday).not.toHaveBeenCalled();
    expect(mockBaselines).not.toHaveBeenCalled();
  });
});
