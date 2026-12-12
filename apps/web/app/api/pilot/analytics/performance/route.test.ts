import { NextRequest } from 'next/server';

import { GET } from './route';
import { athleteIdsForCoach } from '@/src/server/pilot/access';
import { organizationActionableRoster } from '@/src/server/pilot/coachAthleteRoster';
import { getAthletesForCoach } from '@/src/server/pilot/entities';
import { requirePrincipal } from '@/src/server/pilot/http';
import { getPerformanceRollup } from '@/src/server/pilot/performanceAnalytics';
import { getAttendanceLast28Days } from '@/src/server/pilot/attendancePrecedence';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, athleteIdsForCoach: jest.fn() };
});

jest.mock('@/src/server/pilot/entities', () => ({
  getAthletesForCoach: jest.fn(),
}));

// Scope B: the admin arm reads live athletes only, through the same read the
// coach roster's admin half uses.
jest.mock('@/src/server/pilot/coachAthleteRoster', () => {
  const actual = jest.requireActual('@/src/server/pilot/coachAthleteRoster');
  return { ...actual, organizationActionableRoster: jest.fn() };
});

jest.mock('@/src/server/pilot/performanceAnalytics', () => {
  const actual = jest.requireActual('@/src/server/pilot/performanceAnalytics');
  return { ...actual, getPerformanceRollup: jest.fn() };
});

jest.mock('@/src/server/pilot/attendancePrecedence', () => ({
  getAttendanceLast28Days: jest.fn(async () => new Map()),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockCoachIds = athleteIdsForCoach as jest.Mock;
const mockForCoach = getAthletesForCoach as jest.Mock;
const mockForOrg = organizationActionableRoster as jest.Mock;
const mockRollup = getPerformanceRollup as jest.Mock;
const mockAttendance = getAttendanceLast28Days as jest.Mock;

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
    authProvider: 'ppbf_local',
    ...overrides,
  } as PilotPrincipal;
}

function getRequest(query = '') {
  return new NextRequest(`http://localhost/api/pilot/analytics/performance${query ? `?${query}` : ''}`);
}

const ROLLUP_ROW = {
  athlete_id: 'ath-1',
  sessions_total: 4,
  sessions_completed: 3,
  avg_rpe: 6.5,
  avg_session_load: 390,
  session_load_count: 4,
  training_days: 8,
  readiness_count: 6,
  avg_readiness: 7.1,
  readiness_early_avg: 6.8,
  readiness_late_avg: 7.4,
  open_gaps: 1,
  active_assignments: 2,
  avg_assignment_completion: 55,
};

// This is a staff reporting surface. An athlete or a parent must never reach
// the org-wide rollup; a coach reads their own gym's live roster, as an admin
// does, and never another gym's.
describe('role gating', () => {
  test.each(['athlete', 'parent', 'board', 'volunteer'] as const)('%s is forbidden', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: role as PilotPrincipal['role'] }));

    const response = await GET(getRequest());

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(mockForCoach).not.toHaveBeenCalled();
    expect(mockForOrg).not.toHaveBeenCalled();
    expect(mockRollup).not.toHaveBeenCalled();
  });

  // COACHREACH-1 (OD-2026-10-11-007): a coach's reach is the whole gym, and
  // "Who to See First" is the floor, not a labelled "my athletes" list.
  test('COACHREACH-1: a coach assigned no athlete reads every live athlete of their own gym', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'coach', accountId: 'coach-9' }));
    // Assigned nothing, covering nothing: what the coach sees comes from the
    // whole-gym rule alone.
    mockCoachIds.mockResolvedValue([]);
    mockForOrg.mockResolvedValue([
      { athlete_id: 'ath-1', full_name: 'Jordan Doe' },
      { athlete_id: 'ath-2', full_name: 'Riley Doe' },
    ]);
    mockRollup.mockImplementation(async (_organizationId: string, athleteIds: string[]) =>
      athleteIds.map((athleteId) => ({ ...ROLLUP_ROW, athlete_id: athleteId })),
    );

    const payload = await (await GET(getRequest())).json();

    expect(mockForOrg).toHaveBeenCalledWith('org-1');
    expect(mockRollup).toHaveBeenCalledWith('org-1', ['ath-1', 'ath-2'], 28);
    expect(mockAttendance).toHaveBeenCalledWith('org-1', ['ath-1', 'ath-2'], expect.any(String));
    expect(payload.items.map((item: { full_name: string }) => item.full_name)).toEqual(['Jordan Doe', 'Riley Doe']);
    // Neither the "my athletes" list nor the unfiltered display read decides it.
    expect(mockCoachIds).not.toHaveBeenCalled();
    expect(mockForCoach).not.toHaveBeenCalled();
  });

  test("COACHREACH-1: a coach's roster is read for the principal's own organization only", async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'coach', accountId: 'coach-9', organizationId: 'org-2' }));
    mockForOrg.mockResolvedValue([{ athlete_id: 'ath-7', full_name: 'Sam Roe' }]);
    mockRollup.mockResolvedValue([]);

    await GET(getRequest());

    expect(mockForOrg).toHaveBeenCalledTimes(1);
    expect(mockForOrg).toHaveBeenCalledWith('org-2');
    expect(mockRollup).toHaveBeenCalledWith('org-2', ['ath-7'], 28);
  });

  test('an organization admin reads the whole organization roster', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'organization_admin' }));
    mockForOrg.mockResolvedValue([
      { athlete_id: 'ath-1', full_name: 'Jordan Doe' },
      { athlete_id: 'ath-2', full_name: 'Riley Doe' },
    ]);
    mockRollup.mockResolvedValue([ROLLUP_ROW, { ...ROLLUP_ROW, athlete_id: 'ath-2' }]);

    const response = await GET(getRequest());
    const payload = await response.json();

    expect(mockForOrg).toHaveBeenCalledWith('org-1');
    expect(mockForCoach).not.toHaveBeenCalled();
    expect(payload.items).toHaveLength(2);
  });
});

describe('window clamping', () => {
  beforeEach(() => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'organization_admin' }));
    mockForOrg.mockResolvedValue([{ athlete_id: 'ath-1', full_name: 'Jordan Doe' }]);
    mockRollup.mockResolvedValue([ROLLUP_ROW]);
  });

  test('missing window_days defaults to 28', async () => {
    const payload = await (await GET(getRequest())).json();
    expect(payload.window_days).toBe(28);
  });

  test('an absurd window is clamped instead of trusted', async () => {
    const payload = await (await GET(getRequest('window_days=99999'))).json();
    expect(payload.window_days).toBe(365);
    expect(mockRollup).toHaveBeenCalledWith('org-1', ['ath-1'], 365);
  });

  test('a non-numeric window falls back to the default', async () => {
    const payload = await (await GET(getRequest('window_days=soon'))).json();
    expect(payload.window_days).toBe(28);
  });
});

describe('attendance over the last 28 days (OD-2026-10-17-026 (c))', () => {
  test('is read for exactly the athletes the rollup covers and attached to each item, whatever the window', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'coach', accountId: 'coach-9' }));
    mockForCoach.mockResolvedValue([
      { athlete_id: 'ath-1', full_name: 'Jordan Doe' },
      { athlete_id: 'ath-2', full_name: 'Riley Doe' },
    ]);
    mockCoachIds.mockResolvedValue(['ath-1']);
    mockRollup.mockResolvedValue([ROLLUP_ROW]);
    const window = {
      athlete_id: 'ath-1', window_from: '2026-09-20', window_to: '2026-10-17', days_present: 3, days_absent: 1,
      days_excused: 0, attendance_rate: 0.75, last_present_day: '2026-10-15', days_since_last_present: 2,
    };
    mockAttendance.mockResolvedValue(new Map([['ath-1', window]]));

    const payload = await (await GET(getRequest('window_days=90'))).json();

    expect(mockAttendance).toHaveBeenCalledWith('org-1', ['ath-1'], expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
    expect(payload.items[0].attendance_28d).toEqual(window);
  });

  test('a role refused at the door reads no attendance either', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'parent' as PilotPrincipal['role'] }));
    await GET(getRequest());
    expect(mockAttendance).not.toHaveBeenCalled();
  });
});
