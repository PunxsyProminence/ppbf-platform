// NUTRI-1 PR 2 (docs/current/NUTRI1_PLAN.md, section 5): the check-in route
// takes sleep_opportunity_hours and fatigue. Accepts them, refuses bad values
// with the stated reason, passes absence through as absence, and the personal
// baseline still receives only its five items.

import { NextRequest } from 'next/server';

import { POST } from './route';
import { assertAthleteBelongsToOrganization } from '@/src/server/pilot/access';
import { checkIn, sleepOpportunityHoursError } from '@/src/server/pilot/athleteCheckIns';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { recordCheckInBaselines } from '@/src/server/pilot/formulas/checkInBaseline';
import { requirePrincipal } from '@/src/server/pilot/http';

jest.mock('@/src/server/pilot/formulas/checkInBaseline', () => ({ recordCheckInBaselines: jest.fn() }));
jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));
jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn() }));
jest.mock('@/src/server/pilot/access', () => ({
  ...jest.requireActual('@/src/server/pilot/access'),
  assertAthleteBelongsToOrganization: jest.fn(),
}));
jest.mock('@/src/server/pilot/athleteCheckIns', () => ({
  ...jest.requireActual('@/src/server/pilot/athleteCheckIns'),
  checkIn: jest.fn(),
  getTodayCheckIn: jest.fn().mockResolvedValue(null),
  listRecentCheckIns: jest.fn().mockResolvedValue([]),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockCheckIn = checkIn as jest.Mock;
const mockBaselines = recordCheckInBaselines as jest.Mock;

const ATHLETE = {
  accountId: 'acct-1', role: 'athlete', organizationId: 'org-1', athleteId: 'ath-1',
  sessionToken: 'token', authProvider: 'microsoft',
} as PilotPrincipal;

const post = (body: Record<string, unknown>) => POST(new NextRequest('http://localhost/api/pilot/athlete/check-in', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
}));

const STORED = {
  check_in_id: 'ci-1',
  checked_in_on: '2026-12-16',
  created_at: '2026-12-16T12:00:00.000Z',
  sleep_hours: 7,
  energy: 4,
  soreness: 2,
  stress: 3,
  mood: 4,
  sleep_opportunity_hours: 8.5,
  fatigue: 5,
};

beforeEach(() => {
  (assertAthleteBelongsToOrganization as jest.Mock).mockResolvedValue(undefined);
  mockRequirePrincipal.mockResolvedValue(ATHLETE);
  mockCheckIn.mockResolvedValue({ row: STORED, created: true });
});

afterEach(() => {
  jest.clearAllMocks();
});

test('both reach the data layer under their own names', async () => {
  const response = await post({ sleep_opportunity_hours: 8.5, fatigue: 5 });
  expect(response.status).toBe(200);
  expect(mockCheckIn).toHaveBeenCalledWith(expect.objectContaining({ sleepOpportunityHours: 8.5, fatigue: 5 }));
});

test('skipping either is legal, and absent stays absent: nothing defaults', async () => {
  expect((await post({ energy: 3 })).status).toBe(200);
  const sent = mockCheckIn.mock.calls[0][0];
  expect(sent.sleepOpportunityHours).toBeUndefined();
  expect(sent.fatigue).toBeUndefined();

  // An explicit null is absence too.
  expect((await post({ sleep_opportunity_hours: null, fatigue: null })).status).toBe(200);
});

test('the edges of the range and one decimal are accepted', async () => {
  // Every one-decimal value 0.0-24.0, built as JSON would send it.
  for (let tenths = 0; tenths <= 240; tenths += 1) {
    const hours = Number((tenths / 10).toFixed(1));
    expect({ hours, error: sleepOpportunityHoursError(hours) }).toEqual({ hours, error: null });
  }
  for (const hours of [0, 0.5, 7.3, 24]) {
    expect({ hours, status: (await post({ sleep_opportunity_hours: hours })).status }).toEqual({ hours, status: 200 });
  }
  for (const fatigue of [1, 5]) {
    expect({ fatigue, status: (await post({ fatigue })).status }).toEqual({ fatigue, status: 200 });
  }
});

test('sleep opportunity outside 0-24, with two decimals, or not a number is refused with the reason', async () => {
  for (const bad of [-0.1, 24.1, 7.25, 7.30000000001, 'eight', true, '8']) {
    const response = await post({ sleep_opportunity_hours: bad });
    expect({ bad, status: response.status }).toEqual({ bad, status: 400 });
    expect((await response.json()).error).toBe(
      'sleep_opportunity_hours must be a number of hours from 0 to 24, with at most one decimal, or omitted.',
    );
  }
  expect(mockCheckIn).not.toHaveBeenCalled();
});

test('fatigue outside 1-5 or not a whole number is refused with the reason', async () => {
  for (const bad of [0, 6, 2.5, 'tired']) {
    const response = await post({ fatigue: bad });
    expect({ bad, status: response.status }).toEqual({ bad, status: 400 });
    expect((await response.json()).error).toBe('fatigue must be a whole number from 1 to 5, or omitted.');
  }
  expect(mockCheckIn).not.toHaveBeenCalled();
});

test('the baseline call still receives only the five items, never fatigue or sleep opportunity', async () => {
  // The stored row carries both new values; the baseline gets exactly its five.
  await post({ sleep_opportunity_hours: 8.5, fatigue: 5, energy: 4 });
  expect(mockBaselines).toHaveBeenCalledTimes(1);
  const values = mockBaselines.mock.calls[0][0].values as Record<string, unknown>;
  expect(Object.keys(values).sort()).toEqual(['energy', 'mood', 'sleep_hours', 'soreness', 'stress']);
  expect(values).toEqual({ sleep_hours: 7, energy: 4, soreness: 2, stress: 3, mood: 4 });
});

test('the answer is the stored row and adds no band, score, target or warning', async () => {
  const payload = await (await post({ sleep_opportunity_hours: 8.5, fatigue: 5 })).json();
  expect(Object.keys(payload).sort()).toEqual(
    ['already_checked_in', 'baseline_failed', 'body_mass_failed', 'body_mass_saved', 'item'],
  );
  expect(payload.item).toEqual(STORED);
});
