/* SCHED-1 PR b (20A-F1): a family whose coaching request is approved is told
   which coach took it, by display name only (OD-2026-10-06-025 ruling 2, "Show
   coach name, hide ID"): never the account id, never the login email. Staff
   rows are unchanged. How the name is built from the gym-typed name and the
   login is pinned against a real database in
   src/server/pilot/schedulerCancelClass.pg.test.ts. */
import { NextRequest } from 'next/server';

import { GET } from './route';
import { guardianAthleteIds } from '@/src/server/pilot/guardianAccess';
import { requirePrincipal } from '@/src/server/pilot/http';
import { listCoachDisplayNames, listSchedulerStore } from '@/src/server/pilot/schedulerDb';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/access', () => ({
  actorRunsClass: jest.requireActual('@/src/server/pilot/access').actorRunsClass,
  assertActorCanMarkClassAthlete: jest.fn(),
  assertActiveCoachAccount: jest.fn(),
  assertActorCanAccessAthlete: jest.fn(),
  assertAthleteBelongsToOrganization: jest.fn(),
  isOrganizationAdminRole: jest.fn((role: string) => role === 'organization_admin' || role === 'admin'),
  requireRole: jest.requireActual('@/src/server/pilot/access').requireRole,
}));

jest.mock('@/src/server/pilot/coachAthleteRoster', () => ({
  organizationActionableRoster: jest.fn(async () => [{ athlete_id: 'ath-mine' }]),
}));

jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn() }));

jest.mock('@/src/server/pilot/guardianAccess', () => ({ guardianAthleteIds: jest.fn() }));

jest.mock('@/src/server/pilot/schedulerDb', () => ({
  bulkUpsertSchedulerAttendance: jest.fn(),
  cancelSchedulerClass: jest.fn(),
  cancelSchedulerRegistration: jest.fn(),
  createSchedulerClasses: jest.fn(),
  createSchedulerCoachingRequest: jest.fn(),
  getSchedulerClassById: jest.fn(),
  getSchedulerCoachingRequestById: jest.fn(),
  getSchedulerRegistrationById: jest.fn(),
  listCoachDisplayNames: jest.fn(async () => new Map()),
  listLatestClassCoverAudits: jest.fn(async () => new Map()),
  listRegisteredAthleteIdsForClass: jest.fn(),
  listSchedulerStore: jest.fn(),
  markSchedulerRegistrationReviewed: jest.fn(),
  registerForClassTransactionally: jest.fn(),
  resolveSchedulerCoachingRequest: jest.fn(),
  restoreSchedulerClass: jest.fn(),
  setSchedulerClassCover: jest.fn(),
  upsertFamilySchedulerAttendance: jest.fn(),
  upsertSchedulerAttendance: jest.fn(),
  withdrawSchedulerCoachingRequest: jest.fn(),
}));

jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(async () => []),
  queryOne: jest.fn(),
  sanitizedSqlState: jest.fn(),
}));

jest.mock('@/src/server/pilot/safetyGateMatrix', () => ({
  recordSafetyGateEvaluation: jest.fn(),
  getSafetyGateDefinition: jest.fn(),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockListStore = listSchedulerStore as jest.Mock;
const mockCoachNames = listCoachDisplayNames as jest.Mock;
const mockGuardianAthleteIds = guardianAthleteIds as jest.Mock;

// An account id that is a login email, as most are (staffProvisioning.ts): the
// thing that must never reach a family.
const COACH_ID = 'dana.k@gym.example';

function principal(role: string, overrides: Record<string, unknown> = {}): PilotPrincipal {
  return {
    accountId: 'acct-caller',
    role,
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'ppbf_local',
    ...overrides,
  } as PilotPrincipal;
}

const athlete = () => principal('athlete', { accountId: 'acct-athlete', athleteId: 'ath-mine' });
const guardian = () => principal('parent', { accountId: 'acct-guardian' });
const admin = () => principal('organization_admin', { accountId: 'acct-admin' });

function request(id: string, status: string, assigned: string | null = null) {
  return {
    request_id: id,
    athlete_id: 'ath-mine',
    requested_by_role: 'athlete',
    requested_by_account_id: 'acct-athlete',
    preferred_at: '2026-12-20T15:00:00Z',
    goals: 'Footwork',
    status,
    assigned_coach_account_id: assigned,
    created_at: 'now',
    updated_at: 'now',
  };
}

const REQUESTS = [
  request('req-approved', 'approved', COACH_ID),
  request('req-pending', 'pending'),
  request('req-declined', 'declined'),
  request('req-withdrawn', 'withdrawn'),
];

const read = async () => (await GET(new NextRequest('http://localhost/api/pilot/scheduler'))).json();

beforeEach(() => {
  mockGuardianAthleteIds.mockResolvedValue(['ath-mine']);
  mockListStore.mockResolvedValue({ classes: [], registrations: [], coaching_requests: REQUESTS, attendance: [] });
  mockCoachNames.mockImplementation(async (_org: string, ids: string[]) => new Map(ids.map((id) => [id, 'Coach Dana'])));
});

afterEach(() => {
  jest.clearAllMocks();
});

describe('GET: the family reads the name of the coach who took the request', () => {
  test.each([['the athlete', athlete], ['a guardian', guardian]])('%s: the approved request names the coach; the rest name nobody', async (_who, who) => {
    mockRequirePrincipal.mockResolvedValue(who());

    const payload = await read();
    const names = Object.fromEntries(
      (payload.coaching_requests as Array<{ request_id: string; assigned_coach_name: string | null }>)
        .map((row) => [row.request_id, row.assigned_coach_name]),
    );

    expect(names).toEqual({
      'req-approved': 'Coach Dana',
      'req-pending': null,
      'req-declined': null,
      'req-withdrawn': null,
    });
    // Looked up once, in this organization, for the approved request's coach only.
    expect(mockCoachNames).toHaveBeenCalledTimes(1);
    expect(mockCoachNames).toHaveBeenCalledWith('org-1', [COACH_ID]);
  });

  test('the family row gains assigned_coach_name and nothing else; no id or email anywhere in the reply', async () => {
    mockRequirePrincipal.mockResolvedValue(athlete());

    const payload = await read();

    expect(Object.keys(payload.coaching_requests[0]).sort()).toEqual([
      'assigned_coach_name',
      'athlete_id',
      'can_withdraw',
      'created_at',
      'goals',
      'preferred_at',
      'request_id',
      'requested_by_role',
      'status',
      'updated_at',
    ]);
    const text = JSON.stringify(payload);
    expect(text).not.toContain(COACH_ID);
    expect(text).not.toContain('dana.k');
    expect(text).not.toContain('@');
  });

  test('a coach the name read did not answer for reads null, not the id', async () => {
    mockRequirePrincipal.mockResolvedValue(athlete());
    mockCoachNames.mockResolvedValue(new Map());

    const payload = await read();

    expect(payload.coaching_requests[0].assigned_coach_name).toBeNull();
    expect(JSON.stringify(payload)).not.toContain(COACH_ID);
  });

  test('a failed name read leaves the name unknown and the schedule still loads', async () => {
    mockRequirePrincipal.mockResolvedValue(athlete());
    mockCoachNames.mockRejectedValue(new Error('connection reset'));
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});

    const res = await GET(new NextRequest('http://localhost/api/pilot/scheduler'));
    const payload = await res.json();

    expect(res.status).toBe(200);
    expect(payload.coaching_requests[0].assigned_coach_name).toBeNull();
    expect(JSON.stringify(payload)).not.toContain(COACH_ID);
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  test("a coach whose stored name is their own account id is not named by it (the real name read)", async () => {
    mockRequirePrincipal.mockResolvedValue(athlete());
    mockListStore.mockResolvedValue({
      classes: [],
      registrations: [],
      coaching_requests: [request('req-approved', 'approved', 'acct-coach-7')],
      attendance: [],
    });
    mockCoachNames.mockImplementation(jest.requireActual('@/src/server/pilot/schedulerDb').listCoachDisplayNames);
    const db = jest.requireMock('@/src/server/pilot/db') as { query: jest.Mock };
    db.query.mockImplementation(async (sql: string) => (/from pilot\.accounts a\b/.test(sql)
      ? [{ account_id: 'acct-coach-7', login_email: 'dana.k@gym.example', staff_display_name: 'acct-coach-7' }]
      : []));

    const payload = await read();
    db.query.mockImplementation(async () => []);

    expect(payload.coaching_requests[0].assigned_coach_name).toBe('Coach Dana K');
    expect(JSON.stringify(payload)).not.toContain('acct-coach-7');
  });

  test('no approved request visible: the read is asked for nobody', async () => {
    mockRequirePrincipal.mockResolvedValue(athlete());
    mockListStore.mockResolvedValue({
      classes: [],
      registrations: [],
      coaching_requests: [request('req-pending', 'pending'), request('req-declined', 'declined', COACH_ID)],
      attendance: [],
    });

    const payload = await read();

    expect(payload.coaching_requests.map((row: { assigned_coach_name: unknown }) => row.assigned_coach_name)).toEqual([null, null]);
    expect(mockCoachNames).toHaveBeenCalledTimes(1);
    expect(mockCoachNames).toHaveBeenCalledWith('org-1', []);
  });
});

describe('GET: staff rows are as before', () => {
  test('the office reads the stored rows unchanged, with the coach id and no name field, and no name read is made', async () => {
    mockRequirePrincipal.mockResolvedValue(admin());

    const payload = await read();

    expect(payload.coaching_requests).toEqual(REQUESTS);
    expect(mockCoachNames).not.toHaveBeenCalled();
  });
});
