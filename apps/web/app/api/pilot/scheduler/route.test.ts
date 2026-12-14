import { NextRequest } from 'next/server';

import { organizationActionableRoster } from '@/src/server/pilot/coachAthleteRoster';

import { GET, POST } from './route';
import {
  assertActiveCoachAccount,
  assertActorCanAccessAthlete,
  assertAthleteBelongsToOrganization,
} from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { query, queryOne } from '@/src/server/pilot/db';
import { ConflictError, ValidationError } from '@/src/server/pilot/errors';
import { formatGymStamp, formatGymTimeOfDay } from '@/src/lib/gymTime';
import { guardianAthleteIds } from '@/src/server/pilot/guardianAccess';
import { isUuid, requirePrincipal } from '@/src/server/pilot/http';
import {
  bulkUpsertSchedulerAttendance,
  cancelSchedulerClass,
  approveCoachingRequestWithSession,
  createSchedulerClasses,
  createSchedulerCoachingRequest,
  getSchedulerClassById,
  getSchedulerCoachingRequestById,
  getSchedulerRegistrationById,
  listLatestClassCoverAudits,
  listRegisteredAthleteIdsForClass,
  listSchedulerStore,
  markSchedulerRegistrationReviewed,
  registerForClassTransactionally,
  resolveSchedulerCoachingRequest,
  restoreSchedulerClass,
  setSchedulerClassCover,
  upsertSchedulerAttendance,
  upsertFamilySchedulerAttendance,
  withdrawSchedulerCoachingRequest,
} from '@/src/server/pilot/schedulerDb';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { familyMedicalRestrictionsFor } from '@/src/server/pilot/medicalRestrictions';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/access', () => ({
  // The class-register rule (OD-2026-10-07-008 question card 1 item 4) runs
  // REAL here: the register tests below pin it, and the PR's mutation proof
  // loosens it in access.ts and watches those tests fail. Its one database
  // read, the walk-in live-row check, goes through the mocked ./db queryOne.
  actorRunsClass: jest.requireActual('@/src/server/pilot/access').actorRunsClass,
  assertActorCanMarkClassAthlete: jest.requireActual('@/src/server/pilot/access').assertActorCanMarkClassAthlete,
  assertActiveCoachAccount: jest.fn(),
  assertActorCanAccessAthlete: jest.fn(),
  // The athlete arm's live-row check. Resolves (a live athlete) unless a
  // test says otherwise; the deleted-athlete refusal is pinned against a
  // real database in athleteSelfDeletionMark.pg.test.ts.
  assertAthleteBelongsToOrganization: jest.fn(),
  isOrganizationAdminRole: jest.fn((role: string) => role === 'organization_admin' || role === 'admin'),
  requireRole: jest.requireActual('@/src/server/pilot/access').requireRole,
}));

/* A COACH'S REACH IS THE WHOLE GYM (OD-2026-10-11-007, issue #1480). The
   route asks organizationActionableRoster for the live athletes of the
   coach's own gym; mockGymAthleteIds is that set. An athlete outside it is
   one the gate refuses (deleted, or another gym's) -- "beyond reach" below. */
const mockGymAthleteIds = jest.fn();
jest.mock('@/src/server/pilot/coachAthleteRoster', () => ({
  organizationActionableRoster: jest.fn(async () =>
    ((await mockGymAthleteIds()) ?? []).map((athlete_id: string) => ({ athlete_id }))),
}));

jest.mock('@/src/server/pilot/audit', () => ({
  writePilotAuditEvent: jest.fn(),
}));

// The parent branch of GET resolves its children through this. Left real, it
// runs against the mocked ./db and answers nothing, which is indistinguishable
// from "this guardian has no children" -- a filter test that passes because
// the fixture is empty proves nothing.
jest.mock('@/src/server/pilot/guardianAccess', () => ({
  guardianAthleteIds: jest.fn(),
}));

jest.mock('@/src/server/pilot/schedulerDb', () => ({
  cancelSchedulerClass: jest.fn(),
  createSchedulerClasses: jest.fn(async () => 'created'),
  createSchedulerCoachingRequest: jest.fn(),
  registerForClassTransactionally: jest.fn(),
  getSchedulerClassById: jest.fn(),
  getSchedulerRegistrationById: jest.fn(),
  markSchedulerRegistrationReviewed: jest.fn(),
  getSchedulerCoachingRequestById: jest.fn(),
  resolveSchedulerCoachingRequest: jest.fn(),
  approveCoachingRequestWithSession: jest.fn(),
  restoreSchedulerClass: jest.fn(),
  setSchedulerClassCover: jest.fn(),
  upsertSchedulerAttendance: jest.fn(),
  upsertFamilySchedulerAttendance: jest.fn(),
  bulkUpsertSchedulerAttendance: jest.fn(),
  listCoachDisplayNames: jest.fn(async () => new Map()),
  listLatestClassCoverAudits: jest.fn(),
  listRegisteredAthleteIdsForClass: jest.fn(),
  listSchedulerStore: jest.fn(),
  withdrawSchedulerCoachingRequest: jest.fn(),
}));

jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
  sanitizedSqlState: jest.fn(),
}));

// The restriction read at check-in (RESTRICT-1): the real module, with its one
// batched read faked; none in force unless a test says otherwise.
jest.mock('@/src/server/pilot/medicalRestrictions', () => ({
  ...jest.requireActual('@/src/server/pilot/medicalRestrictions'),
  familyMedicalRestrictionsFor: jest.fn(),
}));

jest.mock('@/src/server/pilot/safetyGateMatrix', () => ({
  recordSafetyGateEvaluation: jest.fn().mockResolvedValue({ evaluation_id: 'eval-1' }),
  getSafetyGateDefinition: jest.fn().mockResolvedValue({ gate_id: 'gate-1', gate_key: 'training_hold', active_flag: true }),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockRegister = registerForClassTransactionally as jest.Mock;
const mockAssertCanAct = assertActorCanAccessAthlete as jest.Mock;
const mockGetClass = getSchedulerClassById as jest.Mock;
const mockUpsertAttendance = upsertSchedulerAttendance as jest.Mock;
const mockFamilyUpsert = upsertFamilySchedulerAttendance as jest.Mock;
const mockBulkUpsertAttendance = bulkUpsertSchedulerAttendance as jest.Mock;
const mockListRegistered = listRegisteredAthleteIdsForClass as jest.Mock;

const classRecord = {
  class_id: 'class-1',
  title: 'Fundamentals',
  // Today, so a family check-in is on the class's day (#1524).
  start_at: new Date().toISOString(),
  end_at: 'later',
  location: 'Main Floor',
  capacity: 20,
  scheduled_by_account_id: 'acct-coach-1',
  coach_account_id: 'acct-coach-1',
  status: 'open' as const,
  created_at: 'now',
  updated_at: 'now',
};

beforeEach(() => {
  (familyMedicalRestrictionsFor as jest.Mock).mockResolvedValue(new Map());
  mockAssertCanAct.mockResolvedValue(undefined);
  // Re-dated each test, so a run that crosses midnight still has a class today.
  mockGetClass.mockResolvedValue({ ...classRecord, start_at: new Date().toISOString() });
  mockUpsertAttendance.mockResolvedValue(undefined);
  mockFamilyUpsert.mockResolvedValue(true);
  mockBulkUpsertAttendance.mockResolvedValue(undefined);
  mockListRegistered.mockResolvedValue(['ATH-1', 'ATH-2', 'ATH-OUTSIDE']);
  (listLatestClassCoverAudits as jest.Mock).mockResolvedValue(new Map());
  // The athletes a coach reaches: the live athletes of their own gym (issue
  // #1480). ATH-OUTSIDE stands for one the gate refuses (deleted, or another
  // gym's). Tests about reach beyond the register override this.
  mockGymAthleteIds.mockResolvedValue(['ATH-1', 'ATH-2']);
});

afterEach(() => {
  jest.clearAllMocks();
});

function athletePrincipal(): PilotPrincipal {
  return {
    accountId: 'acct-1',
    role: 'athlete',
    organizationId: 'org-1',
    athleteId: 'ath-1',
    sessionToken: 'token',
    authProvider: 'ppbf_local',
  };
}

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

function registerRequest() {
  return new NextRequest('http://localhost/api/pilot/scheduler', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'register_class', class_id: 'class-1' }),
  });
}

function jsonRequest(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/pilot/scheduler', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/pilot/scheduler register_class', () => {
  // Registering twice is a normal thing for a family to do; it has to read as
  // a conflict the UI can explain, never as a masked server error.
  test('409 with a readable reason when the athlete is already registered', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(athletePrincipal());
    mockRegister.mockResolvedValueOnce({ outcome: 'already_registered' });

    const res = await POST(registerRequest());

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'Athlete already registered for this class' });
  });

  test('200 on a first registration', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(athletePrincipal());
    mockRegister.mockResolvedValueOnce({ outcome: 'registered', membershipFlags: [] });

    const res = await POST(registerRequest());

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ ok: true, status: 'registered', membership_flags: [] });
  });

  // Non-blocking membership flag (capability-network audit finding): a
  // lapsed/ended membership never refuses the registration -- the response
  // still comes back 200/registered -- but the coach/admin who registered
  // this athlete needs to see it, so it rides along in the response body.
  test('200 on registration still carries membership_flags when the athlete has a lapsed/ended membership', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(athletePrincipal());
    mockRegister.mockResolvedValueOnce({
      outcome: 'registered',
      membershipFlags: [{ membership_id: 'mem-1', program_name: 'Youth Boxing', status: 'lapsed' }],
    });

    const res = await POST(registerRequest());
    const payload = await res.json();

    expect(res.status).toBe(200);
    expect(payload).toMatchObject({
      ok: true,
      status: 'registered',
      membership_flags: [{ membership_id: 'mem-1', program_name: 'Youth Boxing', status: 'lapsed' }],
    });
  });

  // #82 STOP: the hold refusal carries the hold's own words -- the
  // explanation written for the athlete and the lift condition -- and the
  // blocked attempt is recorded as a gate evaluation so "how often is this
  // child trying to come back" stays answerable.
  test('403 with the athlete explanation when an all-training hold blocks the registration', async () => {
    const { recordSafetyGateEvaluation } = jest.requireMock('@/src/server/pilot/safetyGateMatrix') as {
      recordSafetyGateEvaluation: jest.Mock;
    };
    mockRequirePrincipal.mockResolvedValueOnce(athletePrincipal());
    mockRegister.mockResolvedValueOnce({
      outcome: 'training_hold',
      holdId: 'hold-1',
      athleteExplanation: 'We are giving your head time to heal.',
      liftConditionText: 'A doctor says you are ready.',
    });

    const res = await POST(registerRequest());
    const payload = await res.json();

    expect(res.status).toBe(403);
    expect(payload.athlete_explanation).toBe('We are giving your head time to heal.');
    expect(payload.lift_condition).toBe('A doctor says you are ready.');
    expect(recordSafetyGateEvaluation).toHaveBeenCalledWith(
      expect.objectContaining({ gateKey: 'training_hold', outcome: 'blocked', metadata: { hold_id: 'hold-1' } }),
    );
  });

  // The gate-matrix migration is a separate operator dispatch from the
  // training-holds migration -- an org can have holds placeable before it
  // has the 'training_hold' gate row. The refusal (and the explanation
  // written FOR the athlete) must never depend on the evaluations table
  // accepting the write: without this, the FK violation on a missing gate
  // row would mask the intended 403 as a 500 that eats the explanation.
  test('the 403 still returns, with the explanation, when the gate row does not exist yet', async () => {
    const { getSafetyGateDefinition, recordSafetyGateEvaluation } = jest.requireMock(
      '@/src/server/pilot/safetyGateMatrix',
    ) as { getSafetyGateDefinition: jest.Mock; recordSafetyGateEvaluation: jest.Mock };
    getSafetyGateDefinition.mockResolvedValueOnce(null);
    mockRequirePrincipal.mockResolvedValueOnce(athletePrincipal());
    mockRegister.mockResolvedValueOnce({
      outcome: 'training_hold',
      holdId: 'hold-1',
      athleteExplanation: 'We are giving your head time to heal.',
      liftConditionText: 'A doctor says you are ready.',
    });

    const res = await POST(registerRequest());
    const payload = await res.json();

    expect(res.status).toBe(403);
    expect(payload.athlete_explanation).toBe('We are giving your head time to heal.');
    expect(recordSafetyGateEvaluation).not.toHaveBeenCalled();
  });

  // A fully pre-migration deploy may lack pilot.safety_gates entirely, not
  // just the training_hold row -- the lookup itself throws 42P01, and that
  // must degrade the same way as a missing row: still a 403, never a 500.
  test('the 403 still returns when the whole safety_gates table is missing', async () => {
    const { getSafetyGateDefinition, recordSafetyGateEvaluation } = jest.requireMock(
      '@/src/server/pilot/safetyGateMatrix',
    ) as { getSafetyGateDefinition: jest.Mock; recordSafetyGateEvaluation: jest.Mock };
    getSafetyGateDefinition.mockRejectedValueOnce(
      Object.assign(new Error('relation "pilot.safety_gates" does not exist'), { code: '42P01' }),
    );
    mockRequirePrincipal.mockResolvedValueOnce(athletePrincipal());
    mockRegister.mockResolvedValueOnce({
      outcome: 'training_hold',
      holdId: 'hold-1',
      athleteExplanation: 'We are giving your head time to heal.',
      liftConditionText: 'A doctor says you are ready.',
    });

    const res = await POST(registerRequest());

    expect(res.status).toBe(403);
    expect(recordSafetyGateEvaluation).not.toHaveBeenCalled();
  });
});

// The athlete arm's live-row check, pinned here so the PR suite (which does not
// run the real-database suite) fails if it is removed. What the check reads is
// pinned against real rows in athleteSelfDeletionMark.pg.test.ts.
describe('the athlete arm requires the live athlete row', () => {
  const mockLiveRow = assertAthleteBelongsToOrganization as jest.Mock;

  test('an athlete acting on their own record is checked against their own gym', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(athletePrincipal());
    mockRegister.mockResolvedValueOnce({ outcome: 'registered', membershipFlags: [] });

    const res = await POST(registerRequest());

    expect(res.status).toBe(200);
    expect(mockLiveRow).toHaveBeenCalledWith('org-1', 'ath-1');
  });

  test('a deleted athlete (no live row) is refused with 403 and nothing is written', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(athletePrincipal());
    mockLiveRow.mockRejectedValueOnce(new Error('Forbidden: athlete does not belong to organization'));

    const res = await POST(registerRequest());

    expect(res.status).toBe(403);
    expect(mockRegister).not.toHaveBeenCalled();
  });
});

describe('the admin arm requires the live athlete row', () => {
  const mockLiveRow = assertAthleteBelongsToOrganization as jest.Mock;
  // A queued rejection the route never consumes must not leak into the next
  // describe; clearAllMocks leaves queued one-time values in place.
  afterEach(() => mockLiveRow.mockReset());
  const adminRegister = () => jsonRequest({ action: 'register_class', class_id: 'class-1', athlete_id: 'ath-9' });

  test.each(['organization_admin', 'admin'])('%s acting on an athlete is checked against their own gym', async (role) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal(role, { accountId: 'acct-admin-1' }));
    mockRegister.mockResolvedValueOnce({ outcome: 'registered', membershipFlags: [] });

    const res = await POST(adminRegister());

    expect(res.status).toBe(200);
    expect(mockLiveRow).toHaveBeenCalledWith('org-1', 'ath-9');
  });

  test('a deleted athlete (no live row) cannot be registered by an admin: 403, nothing written', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin', { accountId: 'acct-admin-1' }));
    mockLiveRow.mockRejectedValueOnce(new Error('Forbidden: athlete does not belong to organization'));

    const res = await POST(adminRegister());

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Forbidden: athlete does not belong to organization' });
    expect(mockRegister).not.toHaveBeenCalled();
  });
});

describe('attendance_checkin method attribution', () => {
  // A parent checking in their own linked child was previously recorded as
  // method: 'coach_override' -- the else branch that resolveAttendanceMethod
  // replaces -- misattributing who actually made the call.
  // checked_in_by_role was always correct; only method lied.
  test('a parent checking in their own child is recorded as method "parent", not coach_override', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('parent', { accountId: 'acct-parent-1' }));

    const response = await POST(
      jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-1', status: 'present' }),
    );

    expect(response.status).toBe(200);
    // A family write goes through the statement that cannot change a staff mark (#1524).
    const [, record] = mockFamilyUpsert.mock.calls[0];
    expect(record.method).toBe('parent');
    expect(record.checked_in_by_role).toBe('parent');
  });

  test('a coach override is still recorded as coach_override', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));

    await POST(jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-1', status: 'absent' }));

    const [, record] = mockUpsertAttendance.mock.calls[0];
    expect(record.method).toBe('coach_override');
  });

  test('an admin override is still recorded as admin_override', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin', { accountId: 'acct-admin-1' }));

    await POST(jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-1', status: 'excused' }));

    const [, record] = mockUpsertAttendance.mock.calls[0];
    expect(record.method).toBe('admin_override');
  });

  test('an athlete self-checking-in is still recorded as self', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' }));

    await POST(jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', status: 'present' }));

    const [, record] = mockFamilyUpsert.mock.calls[0];
    expect(record.method).toBe('self');
  });
});

// OD-2026-10-06-024 ruling 1, "Warn only, both places": an active training hold
// never stops a check-in. The coach or admin marking the athlete is told in the
// answer; an athlete's own or a parent's check-in gets nothing new. The hold
// reader here is the real one, over the faked database.
describe('attendance check-in warns on an active training hold and does not block', () => {
  const mockQueryOne = queryOne as jest.Mock;
  const mockQuery = query as jest.Mock;
  afterEach(() => {
    mockQueryOne.mockReset();
    mockQuery.mockReset();
  });

  const HOLD_ROW = {
    hold_id: 'hold-1',
    athlete_id: 'ATH-1',
    scope: 'all_training',
    reason_category: 'administrative',
    reason_text: 'STAFF-ONLY DETAIL: PAYMENT DISPUTE',
    athlete_explanation: 'Training is paused while we sort out paperwork.',
    lift_condition_text: 'Bring the signed waiver.',
    placed_by_account_id: 'acct-coach-1',
    placed_by_role: 'coach',
    placed_at: '2026-10-01 10:00:00+00',
    expires_at: null,
    status: 'active',
  };
  const checkIn = (athleteId = 'ATH-1') =>
    jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: athleteId, status: 'present' });

  test.each(['coach', 'organization_admin', 'admin'])(
    '%s: the mark is stored (200) and the answer carries the hold facts',
    async (role) => {
      // A coach writes attendance only into a class they own (acct-coach-1 owns class-1).
      mockRequirePrincipal.mockResolvedValueOnce(principal(role, { accountId: role === 'coach' ? 'acct-coach-1' : 'acct-caller' }));
      mockQueryOne.mockResolvedValueOnce(HOLD_ROW);

      const response = await POST(checkIn());

      expect(response.status).toBe(200);
      expect(mockUpsertAttendance).toHaveBeenCalledTimes(1);
      const body = await response.json();
      expect(body).toMatchObject({ ok: true, class_id: 'class-1', athlete_id: 'ATH-1' });
      expect(body.hold_warning).toEqual({
        hold_id: 'hold-1',
        scope: 'all_training',
        reason_category: 'administrative',
        athlete_explanation: 'Training is paused while we sort out paperwork.',
        lift_condition_text: 'Bring the signed waiver.',
        expires_at: null,
      });
      expect(JSON.stringify(body)).not.toContain('PAYMENT DISPUTE');
    },
  );

  test('no hold: the answer is exactly what it was before, with no hold_warning key', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockQueryOne.mockResolvedValueOnce(null);

    const response = await POST(checkIn());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, class_id: 'class-1', athlete_id: 'ATH-1', method: 'coach_override', recorded: true });
  });

  test('a failed hold read never fails the check-in; it is "unreadable", not "no hold"', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockQueryOne.mockRejectedValueOnce(new Error('connection reset'));
    const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await POST(checkIn());

    expect(response.status).toBe(200);
    expect(mockUpsertAttendance).toHaveBeenCalledTimes(1);
    expect((await response.json()).hold_warning).toBe('unreadable');
    errors.mockRestore();
  });

  test('an athlete checking themself in, and a parent checking in their child, get nothing new', async () => {
    // The hold is there and would be returned if the reader ran -- so what is
    // asserted is that it never reads for these roles, not that it found none.
    mockQueryOne.mockResolvedValue(HOLD_ROW);

    mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' }));
    const own = await POST(jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', status: 'present' }));

    mockRequirePrincipal.mockResolvedValueOnce(principal('parent', { accountId: 'acct-parent-1' }));
    const parent = await POST(checkIn());

    expect(own.status).toBe(200);
    expect(await own.json()).toEqual({ ok: true, class_id: 'class-1', athlete_id: 'ATH-1', method: 'self', recorded: true });
    expect(parent.status).toBe(200);
    expect(await parent.json()).toEqual({ ok: true, class_id: 'class-1', athlete_id: 'ATH-1', method: 'parent', recorded: true });
    expect(mockFamilyUpsert).toHaveBeenCalledTimes(2);
    expect(mockQueryOne).not.toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('bulk: a coach marking a roster is told which athletes are held; every mark is still stored', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockQuery
      .mockResolvedValueOnce([]) // sweepExpiredHolds
      .mockResolvedValueOnce([HOLD_ROW, { ...HOLD_ROW, hold_id: 'hold-9', athlete_id: 'ATH-NOT-IN-BATCH' }]);

    const response = await POST(
      jsonRequest({
        action: 'bulk_attendance_checkin',
        class_id: 'class-1',
        entries: [
          { athlete_id: 'ATH-1', status: 'present' },
          { athlete_id: 'ATH-2', status: 'present' },
        ],
      }),
    );

    expect(response.status).toBe(200);
    expect(mockBulkUpsertAttendance.mock.calls[0][1]).toHaveLength(2);
    const body = await response.json();
    expect(body.marked_count).toBe(2);
    // Only the held athlete who was in the batch, and no staff-only text.
    expect(body.hold_warnings).toEqual([
      {
        athlete_id: 'ATH-1',
        hold_id: 'hold-1',
        scope: 'all_training',
        reason_category: 'administrative',
        athlete_explanation: 'Training is paused while we sort out paperwork.',
        lift_condition_text: 'Bring the signed waiver.',
        expires_at: null,
      },
    ]);
    expect(JSON.stringify(body)).not.toContain('PAYMENT DISPUTE');
  });

  test('bulk: nobody held means no hold key; a failed list says so rather than saying "none"', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockQuery.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    const clean = await POST(
      jsonRequest({ action: 'bulk_attendance_checkin', class_id: 'class-1', entries: [{ athlete_id: 'ATH-1', status: 'present' }] }),
    );
    expect(await clean.json()).toEqual({ ok: true, class_id: 'class-1', marked_count: 1, athlete_ids: ['ATH-1'] });

    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockQuery.mockRejectedValueOnce(new Error('connection reset'));
    const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const failed = await POST(
      jsonRequest({ action: 'bulk_attendance_checkin', class_id: 'class-1', entries: [{ athlete_id: 'ATH-1', status: 'present' }] }),
    );
    expect(failed.status).toBe(200);
    expect(await failed.json()).toMatchObject({ marked_count: 1, hold_warnings_unreadable: true });
    errors.mockRestore();
  });
});

describe('bulk_attendance_checkin', () => {
  test('a coach marks a whole roster in one call', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));

    const response = await POST(
      jsonRequest({
        action: 'bulk_attendance_checkin',
        class_id: 'class-1',
        entries: [
          { athlete_id: 'ATH-1', status: 'present' },
          { athlete_id: 'ATH-2', status: 'absent', note: 'called in sick' },
        ],
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ ok: true, marked_count: 2 });
    expect(mockBulkUpsertAttendance).toHaveBeenCalledTimes(1);
    const [, records] = mockBulkUpsertAttendance.mock.calls[0];
    expect(records).toHaveLength(2);
    expect(records.map((r: { method: string }) => r.method)).toEqual(['coach_override', 'coach_override']);
    // Reach comes from the class register, not from per-athlete assignment
    // (OD-2026-10-07-008 question card 1 item 4).
    expect(mockAssertCanAct).not.toHaveBeenCalled();
  });

  test('athlete and parent roles are refused -- bulk marking is a coach/admin action', async () => {
    for (const role of ['athlete', 'parent']) {
      mockRequirePrincipal.mockResolvedValueOnce(principal(role, { athleteId: 'ATH-1' }));
      const response = await POST(
        jsonRequest({ action: 'bulk_attendance_checkin', class_id: 'class-1', entries: [{ athlete_id: 'ATH-1', status: 'present' }] }),
      );
      expect(response.status).toBe(403);
    }
    expect(mockBulkUpsertAttendance).not.toHaveBeenCalled();
  });

  test('a duplicate athlete_id in the batch is refused rather than silently overwritten', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));

    const response = await POST(
      jsonRequest({
        action: 'bulk_attendance_checkin',
        class_id: 'class-1',
        entries: [
          { athlete_id: 'ATH-1', status: 'present' },
          { athlete_id: 'ATH-1', status: 'absent' },
        ],
      }),
    );

    expect(response.status).toBe(400);
    expect(mockBulkUpsertAttendance).not.toHaveBeenCalled();
  });

  test('an empty entries array is refused', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));

    const response = await POST(jsonRequest({ action: 'bulk_attendance_checkin', class_id: 'class-1', entries: [] }));

    expect(response.status).toBe(400);
    expect(mockBulkUpsertAttendance).not.toHaveBeenCalled();
  });

  test('one athlete who is neither registered nor a live athlete of the gym fails the whole batch before any write', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    // The walk-in live-row read (assertAthleteBelongsToOrganization) finds
    // nobody: a stranger's id, or a deleted athlete's.
    (queryOne as jest.Mock).mockResolvedValueOnce(null);

    const response = await POST(
      jsonRequest({
        action: 'bulk_attendance_checkin',
        class_id: 'class-1',
        entries: [
          { athlete_id: 'ATH-1', status: 'present' },
          { athlete_id: 'ATH-STRANGER', status: 'present' },
        ],
      }),
    );

    expect(response.status).toBe(403);
    expect(mockBulkUpsertAttendance).not.toHaveBeenCalled();
  });
});

describe('coach class-ownership on attendance writes', () => {
  // Without this, a coach could overwrite another coach's attendance
  // attestations in a class they cannot even read (the summary route 403s
  // them) -- write access without read access, on a safeguarding record.
  test('a coach who does not own the class cannot bulk-mark it', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-2' }));

    const response = await POST(
      jsonRequest({
        action: 'bulk_attendance_checkin',
        class_id: 'class-1',
        entries: [{ athlete_id: 'ATH-1', status: 'absent' }],
      }),
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: expect.stringContaining('only the coach, cover or scheduler of this class'),
    });
    expect(mockBulkUpsertAttendance).not.toHaveBeenCalled();
  });

  test('a coach who does not own the class cannot single-mark it either', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-2' }));

    const response = await POST(
      jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-1', status: 'absent' }),
    );

    expect(response.status).toBe(403);
    expect(mockUpsertAttendance).not.toHaveBeenCalled();
  });

  test('a covering coach owns the class for attendance purposes', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-covering' }));
    mockGetClass.mockResolvedValueOnce({ ...classRecord, covering_coach_account_id: 'acct-covering' });

    const response = await POST(
      jsonRequest({
        action: 'bulk_attendance_checkin',
        class_id: 'class-1',
        entries: [{ athlete_id: 'ATH-1', status: 'present' }],
      }),
    );

    expect(response.status).toBe(200);
  });

  test('admin is not subject to class ownership', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin', { accountId: 'acct-admin-1' }));

    const response = await POST(
      jsonRequest({
        action: 'bulk_attendance_checkin',
        class_id: 'class-1',
        entries: [{ athlete_id: 'ATH-1', status: 'present' }],
      }),
    );

    expect(response.status).toBe(200);
  });
});

describe('attendance requires registration', () => {
  // An unregistered mark counts in the org summary but appears on no class
  // roster -- a number no drill-down can explain -- and it is what let an
  // athlete self-mark 'present' in every class in the gym.
  // Since OD-2026-10-07-008 (question card 1 item 4) a coach running the
  // class may mark an unregistered athlete of the gym PRESENT as a walk-in;
  // absent and excused stay registered-only -- nobody is absent from a class
  // they were never on. The walk-in cases are pinned in the class-register
  // describe below.
  test('single check-in marking an unregistered athlete absent is refused', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockListRegistered.mockResolvedValueOnce(['ATH-2']);
    // A live athlete of the gym -- so the refusal below is the status rule, not the live-row check.
    (queryOne as jest.Mock).mockResolvedValueOnce({ athlete_id: 'ATH-1' });

    const response = await POST(
      jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-1', status: 'absent' }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: expect.stringContaining('not registered for this class; a walk-in can only be marked present'),
    });
    expect(mockUpsertAttendance).not.toHaveBeenCalled();
  });

  test("a parent's mark on an unregistered child is still refused outright", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('parent', { accountId: 'acct-parent-1' }));
    mockListRegistered.mockResolvedValueOnce(['ATH-2']);

    const response = await POST(
      jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-1', status: 'present' }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: expect.stringContaining('not registered') });
    expect(mockUpsertAttendance).not.toHaveBeenCalled();
  });

  test('an athlete cannot self-check-in to a class they are not registered for', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' }));
    mockListRegistered.mockResolvedValueOnce([]);

    const response = await POST(jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', status: 'present' }));

    expect(response.status).toBe(400);
    expect(mockUpsertAttendance).not.toHaveBeenCalled();
  });

  test('a bulk batch marking one unregistered athlete absent fails whole before any write', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockListRegistered.mockResolvedValueOnce(['ATH-1']);
    (queryOne as jest.Mock).mockResolvedValueOnce({ athlete_id: 'ATH-2' });

    const response = await POST(
      jsonRequest({
        action: 'bulk_attendance_checkin',
        class_id: 'class-1',
        entries: [
          { athlete_id: 'ATH-1', status: 'present' },
          { athlete_id: 'ATH-2', status: 'absent' },
        ],
      }),
    );

    expect(response.status).toBe(400);
    expect(mockBulkUpsertAttendance).not.toHaveBeenCalled();
  });
});

/* THE CLASS REGISTER: WHOLE CLASS PLUS WALK-INS (OD-2026-10-07-008, question
   card 1 item 4). The coach who teaches, scheduled, or is covering a class
   marks every athlete registered to it, assigned to them or not, and may mark
   an unregistered athlete of the gym present as a walk-in. A coach who does
   not run the class gets nothing from it. Everything outside the register
   stays assigned-coach only (OD-2026-10-05-024 item 2).

   assertActorCanAccessAthlete is mocked and watched: the register path must
   never consult it, or the rule has quietly fallen back to assignment. The
   walk-in live-row read is the mocked queryOne. */
describe('the class register: whole class plus walk-ins', () => {
  const mockQueryOne = queryOne as jest.Mock;
  const mockQuery = query as jest.Mock;
  const mockAudit = writePilotAuditEvent as jest.Mock;
  afterEach(() => {
    mockQueryOne.mockReset();
    mockQuery.mockReset();
  });

  // class-1: coach_account_id and scheduled_by_account_id are acct-coach-1.
  const runs = {
    teaches: { accountId: 'acct-coach-1', cls: classRecord },
    scheduled: { accountId: 'acct-scheduler', cls: { ...classRecord, coach_account_id: 'acct-other', scheduled_by_account_id: 'acct-scheduler' } },
    covers: { accountId: 'acct-cover', cls: { ...classRecord, covering_coach_account_id: 'acct-cover' } },
  };

  test.each(Object.entries(runs))(
    'a coach who %s the class marks a registered athlete they are not assigned to',
    async (_label, who) => {
      mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: who.accountId }));
      mockGetClass.mockResolvedValueOnce(who.cls);
      mockListRegistered.mockResolvedValueOnce(['ATH-NOT-MINE']);
      // The hold read after the mark: no hold.
      mockQueryOne.mockResolvedValueOnce(null);

      const response = await POST(
        jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-NOT-MINE', status: 'absent' }),
      );

      expect(response.status).toBe(200);
      expect(mockAssertCanAct).not.toHaveBeenCalled();
      const [, record] = mockUpsertAttendance.mock.calls[0];
      expect(record).toMatchObject({ athlete_id: 'ATH-NOT-MINE', status: 'absent', method: 'coach_override' });
      // A registered athlete needs no live-row read: the roster already excludes deleted athletes.
      expect(mockQueryOne.mock.calls.some(([sql]) => String(sql).includes('pilot.athletes'))).toBe(false);
    },
  );

  test('a coach who does not run the class is refused for a registered athlete, even one assigned to them', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-2' }));
    mockListRegistered.mockResolvedValueOnce(['ATH-1']);

    const response = await POST(
      jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-1', status: 'present' }),
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: 'Forbidden: only the coach, cover or scheduler of this class can mark its register',
    });
    expect(mockUpsertAttendance).not.toHaveBeenCalled();
    // The class decides; assignment is not consulted either way.
    expect(mockAssertCanAct).not.toHaveBeenCalled();
  });

  test('a walk-in: the coach running the class marks an unregistered athlete of the gym present, stored as walk_in', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockListRegistered.mockResolvedValueOnce(['ATH-1']);
    // The live-row read finds the athlete in this gym; the hold read after
    // the mark finds no hold.
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ATH-WALKIN' }).mockResolvedValueOnce(null);

    const response = await POST(
      jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-WALKIN', status: 'present' }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, class_id: 'class-1', athlete_id: 'ATH-WALKIN', method: 'walk_in', recorded: true });
    const [, record] = mockUpsertAttendance.mock.calls[0];
    expect(record).toMatchObject({ athlete_id: 'ATH-WALKIN', status: 'present', method: 'walk_in', checked_in_by_role: 'coach' });
    // The live-row read is scoped to this gym and to live athletes.
    const [sql, params] = mockQueryOne.mock.calls[0];
    expect(sql).toContain('deleted_at is null');
    expect(params).toEqual(['ATH-WALKIN', 'org-1']);
    expect(mockAssertCanAct).not.toHaveBeenCalled();
  });

  test('a walk-in who is not a live athlete of this gym is refused, and nothing is written', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockListRegistered.mockResolvedValueOnce(['ATH-1']);
    mockQueryOne.mockResolvedValueOnce(null);

    const response = await POST(
      jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-ELSEWHERE', status: 'present' }),
    );

    expect(response.status).toBe(403);
    expect(mockUpsertAttendance).not.toHaveBeenCalled();
  });

  test('a coach who does not run the class cannot mark a walk-in on it either', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-2' }));
    mockListRegistered.mockResolvedValueOnce([]);
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ATH-WALKIN' });

    const response = await POST(
      jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-WALKIN', status: 'present' }),
    );

    expect(response.status).toBe(403);
    expect(mockUpsertAttendance).not.toHaveBeenCalled();
    expect(mockQueryOne).not.toHaveBeenCalled();
  });

  test('an admin marks a walk-in too, stored as walk_in, not admin_override', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin', { accountId: 'acct-admin-1' }));
    mockListRegistered.mockResolvedValueOnce(['ATH-1']);
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ATH-WALKIN' }).mockResolvedValueOnce(null);

    const response = await POST(
      jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-WALKIN', status: 'present' }),
    );

    expect(response.status).toBe(200);
    const [, record] = mockUpsertAttendance.mock.calls[0];
    expect(record.method).toBe('walk_in');
  });

  test('bulk: a registered athlete and a walk-in in one batch keep their own methods', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockListRegistered.mockResolvedValueOnce(['ATH-1']);
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'ATH-WALKIN' });
    // readStaffHoldWarnings' list read: nobody held.
    mockQuery.mockResolvedValueOnce([]);

    const response = await POST(
      jsonRequest({
        action: 'bulk_attendance_checkin',
        class_id: 'class-1',
        entries: [
          { athlete_id: 'ATH-1', status: 'excused' },
          { athlete_id: 'ATH-WALKIN', status: 'present' },
        ],
      }),
    );

    expect(response.status).toBe(200);
    const [, records] = mockBulkUpsertAttendance.mock.calls[0];
    expect(records.map((r: { athlete_id: string; method: string }) => [r.athlete_id, r.method])).toEqual([
      ['ATH-1', 'coach_override'],
      ['ATH-WALKIN', 'walk_in'],
    ]);
    expect(mockAssertCanAct).not.toHaveBeenCalled();
  });

  test('cover_class writes an audit row naming the class, the previous cover and the new one (route-survey B6), in the cover\'s own transaction (#1595)', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-2' }));
    mockGetClass.mockResolvedValueOnce({ ...classRecord, covering_coach_account_id: 'acct-before' });

    const response = await POST(jsonRequest({ action: 'cover_class', class_id: 'class-1' }));

    expect(response.status).toBe(200);
    // Handed to setSchedulerClassCover, which writes it with the cover; never a separate best-effort write.
    expect(mockAudit).not.toHaveBeenCalled();
    const coverCall = (setSchedulerClassCover as jest.Mock).mock.calls[0];
    expect(coverCall.slice(0, 3)).toEqual(['org-1', 'class-1', 'acct-coach-2']);
    expect(coverCall[4]).toMatchObject({
      event_type: 'update',
      actor_account_id: 'acct-coach-2',
      actor_role: 'coach',
      organization_id: 'org-1',
      entity_type: 'scheduler_class',
      entity_id: 'class-1',
      details: {
        action: 'cover_class',
        class_id: 'class-1',
        previous_covering_coach_account_id: 'acct-before',
        covering_coach_account_id: 'acct-coach-2',
      },
    });
  });

  test('cover_class on a class nobody covered records the previous cover as null', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-2' }));

    await POST(jsonRequest({ action: 'cover_class', class_id: 'class-1' }));

    expect((setSchedulerClassCover as jest.Mock).mock.calls[0][4].details).toMatchObject({ previous_covering_coach_account_id: null });
  });
});

// Audit s3: a mistyped date on the schedule screen answered 500 with the
// field name replaced by "Internal server error". Caller-fixable input is a
// 400 that names the field.
/* WHAT THE REGISTER DOES NOT HAND OVER (adversarial review of W3).

   The register lets the coach running a class mark athletes they do not
   otherwise reach. Two things must not come with it:
   - the hold's explanation, reason and lift condition -- the training-holds
     route refuses those to an unassigned coach, so the check-in answer must
     not become a way round it (only "on hold" and its scope come back);
   - the note: they cannot read it (Overwatch option B), so their mark must
     not overwrite it, and they cannot write one either. */
describe('the class register does not reach past the register', () => {
  const mockQueryOne = queryOne as jest.Mock;
  const mockQuery = query as jest.Mock;
  const mockReach = mockGymAthleteIds;
  afterEach(() => {
    mockQueryOne.mockReset();
    mockQuery.mockReset();
  });

  const HOLD_ROW = {
    hold_id: 'hold-9',
    athlete_id: 'ATH-NOT-MINE',
    scope: 'contact_only',
    reason_category: 'medical',
    reason_text: 'STAFF-ONLY',
    athlete_explanation: 'PRIVATE EXPLANATION',
    lift_condition_text: 'PRIVATE LIFT CONDITION',
    placed_by_account_id: 'acct-other',
    placed_by_role: 'coach',
    placed_at: '2026-10-01 10:00:00+00',
    expires_at: null,
    status: 'active',
  };

  test('a held athlete the coach does not reach: the answer says on hold and the scope, nothing more', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockListRegistered.mockResolvedValueOnce(['ATH-NOT-MINE']);
    mockReach.mockResolvedValueOnce(['ATH-1']);
    mockQueryOne.mockResolvedValueOnce(HOLD_ROW);

    const response = await POST(
      jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-NOT-MINE', status: 'present' }),
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.hold_warning).toMatchObject({ scope: 'contact_only', details_withheld: true });
    const text = JSON.stringify(body);
    expect(text).not.toContain('PRIVATE EXPLANATION');
    expect(text).not.toContain('PRIVATE LIFT CONDITION');
    expect(text).not.toContain('medical');
  });

  test('bulk: hold details are withheld for athletes beyond reach and kept for athletes the coach reaches', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockListRegistered.mockResolvedValueOnce(['ATH-1', 'ATH-NOT-MINE']);
    mockReach.mockResolvedValueOnce(['ATH-1']);
    mockQuery.mockImplementation(async (sql: string) =>
      (String(sql).includes('training_holds')
        ? [HOLD_ROW, { ...HOLD_ROW, hold_id: 'hold-1', athlete_id: 'ATH-1', athlete_explanation: 'OWN ATHLETE EXPLANATION' }]
        : []));

    const response = await POST(
      jsonRequest({
        action: 'bulk_attendance_checkin',
        class_id: 'class-1',
        entries: [
          { athlete_id: 'ATH-1', status: 'present' },
          { athlete_id: 'ATH-NOT-MINE', status: 'present' },
        ],
      }),
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    const byAthlete = Object.fromEntries(
      (body.hold_warnings as Array<{ athlete_id: string }>).map((row) => [row.athlete_id, row]),
    );
    expect(byAthlete['ATH-1']).toMatchObject({ athlete_explanation: 'OWN ATHLETE EXPLANATION' });
    expect(byAthlete['ATH-NOT-MINE']).toMatchObject({ scope: 'contact_only', details_withheld: true });
    expect(JSON.stringify(body)).not.toContain('PRIVATE EXPLANATION');
  });

  test('a mark on an athlete beyond reach keeps the stored note instead of erasing it', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockListRegistered.mockResolvedValueOnce(['ATH-NOT-MINE']);
    mockReach.mockResolvedValueOnce(['ATH-1']);
    mockQueryOne.mockResolvedValueOnce(null);

    await POST(jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-NOT-MINE', status: 'present' }));

    expect(mockUpsertAttendance).toHaveBeenCalledWith('org-1', expect.objectContaining({ athlete_id: 'ATH-NOT-MINE' }), {
      keepExistingNote: true,
    });
  });

  test('a mark on an athlete the coach reaches writes the note as before', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockQueryOne.mockResolvedValueOnce(null);

    await POST(jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-1', status: 'present', note: 'late' }));

    expect(mockUpsertAttendance).toHaveBeenCalledWith('org-1', expect.objectContaining({ athlete_id: 'ATH-1', note: 'late' }), {
      keepExistingNote: false,
    });
  });

  // 18A-F5 (CLASSEDIT-1 PR c): a staff mark with no note keeps the stored one; note: '' erases.
  test('18A-F5: a staff mark that sends no note keeps the stored note; a new row still gets an empty one', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockQueryOne.mockResolvedValueOnce(null);

    await POST(jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-1', status: 'absent' }));

    expect(mockUpsertAttendance).toHaveBeenCalledWith('org-1', expect.objectContaining({ athlete_id: 'ATH-1', status: 'absent', note: '' }), {
      keepExistingNote: true,
    });
  });

  test('18A-F5: a staff mark that sends an empty note erases on purpose', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockQueryOne.mockResolvedValueOnce(null);

    await POST(jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-1', status: 'present', note: '' }));

    expect(mockUpsertAttendance).toHaveBeenCalledWith('org-1', expect.objectContaining({ athlete_id: 'ATH-1', note: '' }), {
      keepExistingNote: false,
    });
  });

  test('18A-F5: a bulk entry with no note keeps the stored note; one with a note writes it', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockListRegistered.mockResolvedValueOnce(['ATH-1', 'ATH-2']);
    mockReach.mockResolvedValueOnce(['ATH-1', 'ATH-2']);
    mockQuery.mockResolvedValue([]);

    await POST(
      jsonRequest({
        action: 'bulk_attendance_checkin',
        class_id: 'class-1',
        entries: [
          { athlete_id: 'ATH-1', status: 'present' },
          { athlete_id: 'ATH-2', status: 'absent', note: 'Away' },
        ],
      }),
    );

    expect(mockBulkUpsertAttendance).toHaveBeenCalledWith('org-1', expect.any(Array), {
      keepExistingNoteFor: ['ATH-1'],
    });
  });

  test('bulk keeps the stored note for every athlete beyond reach, and only those', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockListRegistered.mockResolvedValueOnce(['ATH-1', 'ATH-NOT-MINE']);
    mockReach.mockResolvedValueOnce(['ATH-1']);
    mockQuery.mockResolvedValue([]);

    await POST(
      jsonRequest({
        action: 'bulk_attendance_checkin',
        class_id: 'class-1',
        entries: [
          // A note sent (empty, on purpose) for the athlete the coach reaches: written (18A-F5).
          { athlete_id: 'ATH-1', status: 'present', note: '' },
          { athlete_id: 'ATH-NOT-MINE', status: 'absent', note: '' },
        ],
      }),
    );

    expect(mockBulkUpsertAttendance).toHaveBeenCalledWith('org-1', expect.any(Array), {
      keepExistingNoteFor: ['ATH-NOT-MINE'],
    });
  });

  test('a note on an athlete beyond reach is refused, and nothing is written', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockListRegistered.mockResolvedValueOnce(['ATH-NOT-MINE']);
    mockReach.mockResolvedValueOnce(['ATH-1']);

    const response = await POST(
      jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-NOT-MINE', status: 'present', note: 'x' }),
    );

    expect(response.status).toBe(403);
    expect(mockUpsertAttendance).not.toHaveBeenCalled();
  });

  test('an organization admin reaches every athlete: full hold details and notes, no reach read', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin'));
    mockListRegistered.mockResolvedValueOnce(['ATH-NOT-MINE']);
    mockQueryOne.mockResolvedValueOnce(HOLD_ROW);

    const response = await POST(
      jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-NOT-MINE', status: 'present', note: 'n' }),
    );

    expect(response.status).toBe(200);
    expect((await response.json()).hold_warning).toMatchObject({ athlete_explanation: 'PRIVATE EXPLANATION' });
    expect(mockUpsertAttendance).toHaveBeenCalledWith('org-1', expect.objectContaining({ note: 'n' }), { keepExistingNote: false });
    expect(mockReach).not.toHaveBeenCalled();
  });
});

describe('POST /api/pilot/scheduler answers bad class fields with 400 and plain words (37-F1)', () => {
  const mockCreateClass = createSchedulerClasses as jest.Mock;

  const cases: Array<[string, Record<string, unknown>, string]> = [
    ['an unparseable start_at', { start_at: 'next tuesday' }, 'Pick a start time.'],
    ['an empty start_at', { start_at: '' }, 'Pick a start time.'],
    ['a missing end_at', { end_at: undefined }, 'Pick an end time.'],
    ['a blank title', { title: '   ' }, 'Give the class a title.'],
    ['a blank location', { location: '' }, 'Say where the class is.'],
    ['an empty places box', { capacity: null }, 'Places must be a whole number from 1 to 200.'],
    ['a fractional capacity', { capacity: 12.5 }, 'Places must be a whole number from 1 to 200.'],
    ['a capacity over 200', { capacity: 500 }, 'Places must be a whole number from 1 to 200.'],
  ];

  test.each(cases)('%s', async (_label, patch, message) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    const response = await POST(jsonRequest({
      action: 'create_class',
      title: 'Evening boxing',
      start_at: '2026-07-15T18:00',
      end_at: '2026-07-15T19:30',
      location: 'Main Floor',
      capacity: 20,
      ...patch,
    }));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: message });
    expect(mockCreateClass).not.toHaveBeenCalled();
  });

  test('a bad attendance status names the field', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    const response = await POST(
      jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-1', status: 'here' }),
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'status must be present, absent, or excused' });
  });
});

describe('review_coaching_request', () => {
  const mockGetCoachingRequest = getSchedulerCoachingRequestById as jest.Mock;
  const mockResolveRequest = resolveSchedulerCoachingRequest as jest.Mock;
  // SCHED-1 22B-F1: an approval resolves the request and books its session in
  // one transaction; a decline still goes through the CAS above.
  const mockApproveRequest = approveCoachingRequestWithSession as jest.Mock;
  const mockAssertActiveCoach = assertActiveCoachAccount as jest.Mock;
  const mockAssertCanAccess = assertActorCanAccessAthlete as jest.Mock;
  const mockAuditEvent = writePilotAuditEvent as jest.Mock;

  const pendingRequest = {
    request_id: 'req-1',
    athlete_id: 'ath-1',
    requested_by_role: 'parent',
    requested_by_account_id: 'acct-parent',
    preferred_at: '2026-08-20T17:00:00.000Z',
    goals: 'Southpaw defense',
    status: 'pending',
    assigned_coach_account_id: null,
    created_at: 'now',
    updated_at: 'now',
  };

  function reviewRequest(extra: Record<string, unknown> = {}) {
    return jsonRequest({
      action: 'review_coaching_request',
      request_id: 'req-1',
      decision: 'approve',
      assigned_coach_account_id: 'acct-coach-9',
      start_at: '2099-08-20T17:00:00.000Z',
      location: 'Ring 2',
      ...extra,
    });
  }

  beforeEach(() => {
    mockGetCoachingRequest.mockResolvedValue(pendingRequest);
    mockResolveRequest.mockResolvedValue(true);
    mockApproveRequest.mockResolvedValue({
      outcome: 'approved', classId: 'class-new', registrationId: 'reg-new', membershipFlags: [],
    });
    mockAssertActiveCoach.mockResolvedValue(undefined);
    mockAssertCanAccess.mockResolvedValue(undefined);
  });

  // Owner policy 2026-08-14: org-admin-only. A coach must never approve,
  // decline, self-assign, or claim a request for 1:1 time with a minor.
  test.each(['coach', 'parent', 'athlete'])('%s cannot resolve a coaching request', async (role) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal(role, role === 'athlete' ? { athleteId: 'ath-1' } : {}));

    const response = await POST(reviewRequest());

    expect(response.status).toBe(403);
    expect(mockResolveRequest).not.toHaveBeenCalled();
    expect(mockApproveRequest).not.toHaveBeenCalled();
  });

  test('a coach cannot self-assign by approving with their own account id', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));

    const response = await POST(reviewRequest({ assigned_coach_account_id: 'acct-caller' }));

    expect(response.status).toBe(403);
    expect(mockResolveRequest).not.toHaveBeenCalled();
    expect(mockApproveRequest).not.toHaveBeenCalled();
  });

  test('an approval records the assigned coach and audits the resolution', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin'));

    const response = await POST(reviewRequest());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      request_id: 'req-1',
      status: 'approved',
      assigned_coach_account_id: 'acct-coach-9',
    });
    expect(mockAssertActiveCoach).toHaveBeenCalledWith('org-1', 'acct-coach-9', 'assigned_coach_account_id');
    // The named coach is asked through the gate as that coach: since #1480
    // any active coach of the gym reaches the athlete (#1480 Q2).
    expect(mockAssertCanAccess).toHaveBeenCalledWith(
      { accountId: 'acct-coach-9', role: 'coach', organizationId: 'org-1', athleteId: null },
      'ath-1',
    );
    expect(mockApproveRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org-1',
        requestId: 'req-1',
        assignedCoachAccountId: 'acct-coach-9',
      }),
    );
    expect(mockResolveRequest).not.toHaveBeenCalled();
    // SCHED-1 22B-F1: the approval's audit row is written inside its booking
    // transaction, so it reaches the transaction rather than the audit writer.
    expect(mockAuditEvent).not.toHaveBeenCalled();
    const event = mockApproveRequest.mock.calls[0][0].audit;
    expect(event).toMatchObject({
      entity_type: 'scheduler_coaching_request',
      entity_id: 'req-1',
      organization_id: 'org-1',
    });
    expect(event.details).toMatchObject({
      action: 'coaching_request_approved',
      athlete_id: 'ath-1',
      assigned_coach_account_id: 'acct-coach-9',
    });
  });

  test('a decline needs no coach checks', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('admin'));

    const response = await POST(jsonRequest({ action: 'review_coaching_request', request_id: 'req-1', decision: 'decline' }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ ok: true, status: 'declined' });
    expect(mockAssertActiveCoach).not.toHaveBeenCalled();
    expect(mockAssertCanAccess).not.toHaveBeenCalled();
    expect(mockResolveRequest).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'declined', assignedCoachAccountId: null }),
    );
    expect(mockApproveRequest).not.toHaveBeenCalled();
  });

  test('approving without naming a coach is refused before any check runs', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin'));

    const response = await POST(jsonRequest({ action: 'review_coaching_request', request_id: 'req-1', decision: 'approve' }));

    expect(response.status).toBe(400);
    expect(mockResolveRequest).not.toHaveBeenCalled();
  });

  test('an account that is not an active coach in this organization cannot be assigned', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin'));
    mockAssertActiveCoach.mockRejectedValueOnce(
      new Error('Missing assigned_coach_account_id: must be an active coach account in this organization'),
    );

    const response = await POST(reviewRequest({ assigned_coach_account_id: 'acct-parent' }));

    expect(response.status).toBe(400);
    expect(mockResolveRequest).not.toHaveBeenCalled();
  });

  test('a coach the gate refuses for this athlete is refused, and nothing is resolved', async () => {
    // The assignment rides the coach<->athlete access model. Since #1480 any
    // active coach of the gym reaches a live athlete, so the gate refuses
    // only an athlete who is not live in the gym (deleted, or another gym's).
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin'));
    mockAssertCanAccess.mockRejectedValueOnce(new Error('Missing athlete record'));

    const response = await POST(reviewRequest());

    expect(response.status).toBe(403);
    const body = (await response.json()) as { error?: string };
    expect(body.error).toMatch(/cannot reach this athlete/);
    expect(mockResolveRequest).not.toHaveBeenCalled();
    expect(mockApproveRequest).not.toHaveBeenCalled();
  });

  test('a coach with no assignment or coverage for the athlete may be named (#1480 Q2)', async () => {
    // Nothing about coach of record or coverage is consulted: the gate, asked
    // as the named coach, is the whole check.
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin'));

    const response = await POST(reviewRequest({ assigned_coach_account_id: 'acct-coach-unassigned' }));

    expect(response.status).toBe(200);
    expect(mockAssertCanAccess).toHaveBeenCalledWith(
      { accountId: 'acct-coach-unassigned', role: 'coach', organizationId: 'org-1', athleteId: null },
      'ath-1',
    );
    expect(mockApproveRequest).toHaveBeenCalledWith(
      expect.objectContaining({ assignedCoachAccountId: 'acct-coach-unassigned' }),
    );
  });

  test('an already-resolved request is refused without a second write', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin'));
    mockGetCoachingRequest.mockResolvedValueOnce({ ...pendingRequest, status: 'approved' });

    const response = await POST(reviewRequest());

    expect(response.status).toBe(400);
    const body = (await response.json()) as { error?: string };
    expect(body.error).toMatch(/already resolved/);
    expect(mockResolveRequest).not.toHaveBeenCalled();
  });

  test('losing the CAS race reports already-resolved rather than overwriting', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin'));
    mockApproveRequest.mockResolvedValueOnce({ outcome: 'not_pending' });

    const response = await POST(reviewRequest());

    expect(response.status).toBe(400);
    const body = (await response.json()) as { error?: string };
    expect(body.error).toMatch(/already resolved/);
  });

  test('a request outside the acting organization reads as missing', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin'));
    mockGetCoachingRequest.mockResolvedValueOnce(null);

    const response = await POST(reviewRequest());

    expect(response.status).toBe(400);
    expect(mockResolveRequest).not.toHaveBeenCalled();
  });
});


describe('GET /api/pilot/scheduler scopes coaching requests to a coach’s reachable athletes', () => {
  const mockListStore = listSchedulerStore as jest.Mock;

  // The bug: the coach branch of filterStateForActor returned
  // store.coaching_requests unfiltered, while the parent and athlete branches
  // scope by athlete-reachability. A coaching request is athlete-linked and
  // carries free-text goals, so this disclosed every athlete's 1:1 coaching
  // request org-wide to any coach.
  test('a coach receives coaching requests only for live athletes of their own gym (#1480)', async () => {
    mockRequirePrincipal.mockResolvedValue({
      accountId: 'acct-coach',
      role: 'coach',
      organizationId: 'org-1',
      athleteId: null,
      sessionToken: 'token',
      authProvider: 'microsoft',
    });
    mockGymAthleteIds.mockResolvedValue(['ath-mine']);
    mockListStore.mockResolvedValue({
      classes: [],
      registrations: [],
      attendance: [],
      coaching_requests: [
        { coaching_request_id: 'cr-mine', athlete_id: 'ath-mine', goals: 'private mine', preferred_at: null, status: 'open', requested_by_account_id: 'p-1' },
        { coaching_request_id: 'cr-other', athlete_id: 'ath-other', goals: 'private other', preferred_at: null, status: 'open', requested_by_account_id: 'p-2' },
      ],
    });

    const response = await GET(new NextRequest('http://localhost/api/pilot/scheduler'));

    expect(response.status).toBe(200);
    const body = await response.json();
    const athleteIds = body.coaching_requests.map((row: { athlete_id: string }) => row.athlete_id);
    expect(athleteIds).toEqual(['ath-mine']);
    expect(athleteIds).not.toContain('ath-other');
    // ath-other stands for an athlete the gate refuses (deleted, or another
    // gym's); the reach is read for the coach's own organization only.
    expect(organizationActionableRoster).toHaveBeenCalledWith('org-1');
  });
});

/**
 * The same leak the block above closed for coaching_requests, on the two
 * properties that were missed.
 *
 * registrations and attendance were scoped by CLASS OWNERSHIP alone. That is
 * self-granting: cover_class checks only that the caller is a coach and then
 * writes their own accountId as covering_coach_account_id, with no approval,
 * no check that the class's own coach is unavailable, no time bound and no
 * audit row -- and covering_coach_account_id is one of the three things the
 * ownership set counts. One POST therefore bought any coach every
 * registration and attendance row, including free-text notes, for any class
 * in the organization.
 *
 * The write side was never open: assertCanActOnAthlete still gates per-athlete
 * writes. This is a read scope.
 */
describe('GET /api/pilot/scheduler scopes athlete-linked rows, not just classes', () => {
  const mockListStore = listSchedulerStore as jest.Mock;

  function coachPrincipal() {
    return {
      accountId: 'acct-coach',
      role: 'coach' as const,
      organizationId: 'org-1',
      athleteId: null,
      sessionToken: 'token',
      authProvider: 'microsoft' as const,
    };
  }

  /** A class the coach owns ONLY by having covered it themselves. */
  function storeWithCoveredClass() {
    return {
      classes: [
        {
          class_id: 'cls-not-mine',
          coach_account_id: 'acct-other-coach',
          scheduled_by_account_id: 'acct-other-coach',
          covering_coach_account_id: 'acct-coach',
          start_at: '2026-09-01T10:00:00Z',
          end_at: '2026-09-01T11:00:00Z',
          status: 'scheduled',
        },
      ],
      registrations: [
        { registration_id: 'reg-mine', class_id: 'cls-not-mine', athlete_id: 'ath-mine', status: 'registered' },
        { registration_id: 'reg-other', class_id: 'cls-not-mine', athlete_id: 'ath-other', status: 'registered' },
      ],
      attendance: [
        { attendance_id: 'att-mine', class_id: 'cls-not-mine', athlete_id: 'ath-mine', status: 'present', note: 'mine' },
        { attendance_id: 'att-other', class_id: 'cls-not-mine', athlete_id: 'ath-other', status: 'present', note: 'private other' },
      ],
      coaching_requests: [],
    };
  }

  /* OD-2026-10-07-008 ruling 4 + Overwatch option B (2026-10-09): the coach
     running a class takes its whole register, so they SEE every registration
     and every attendance STATUS on it. Attendance note text -- free text a
     coach wrote about a child -- stays with athletes they reach, so a
     self-granted cover still reads no other coach's notes (CL-A2, #1266). */
  test('the coach running a class sees every registration on it', async () => {
    mockRequirePrincipal.mockResolvedValue(coachPrincipal());
    mockGymAthleteIds.mockResolvedValue(['ath-mine']);
    mockListStore.mockResolvedValue(storeWithCoveredClass());

    const body = await (await GET(new NextRequest('http://localhost/api/pilot/scheduler'))).json();

    const athleteIds = body.registrations.map((row: { athlete_id: string }) => row.athlete_id).sort();
    expect(athleteIds).toEqual(['ath-mine', 'ath-other']);
  });

  test('the coach running a class sees every attendance status, but notes only for athletes they reach', async () => {
    mockRequirePrincipal.mockResolvedValue(coachPrincipal());
    mockGymAthleteIds.mockResolvedValue(['ath-mine']);
    mockListStore.mockResolvedValue(storeWithCoveredClass());

    const body = await (await GET(new NextRequest('http://localhost/api/pilot/scheduler'))).json();

    const byAthlete = Object.fromEntries(
      body.attendance.map((row: { athlete_id: string; status: string; note: string }) => [row.athlete_id, row]),
    );
    expect(byAthlete['ath-other'].status).toBe('present');
    expect(byAthlete['ath-mine'].note).toBe('mine');
    // The note is the part that matters: free text a coach wrote about a child.
    expect(JSON.stringify(body.attendance)).not.toContain('private other');
  });

  test('a class the coach does not run discloses no registration or attendance', async () => {
    mockRequirePrincipal.mockResolvedValue(coachPrincipal());
    mockGymAthleteIds.mockResolvedValue(['ath-mine']);
    const store = storeWithCoveredClass();
    store.classes[0].covering_coach_account_id = 'acct-someone-else';
    mockListStore.mockResolvedValue(store);

    const body = await (await GET(new NextRequest('http://localhost/api/pilot/scheduler'))).json();

    expect(body.registrations).toEqual([]);
    expect(body.attendance).toEqual([]);
  });

  test('a reachable athlete on an owned class is still returned', async () => {
    // Guards against "fixing" this by filtering everything out.
    mockRequirePrincipal.mockResolvedValue(coachPrincipal());
    mockGymAthleteIds.mockResolvedValue(['ath-mine']);
    mockListStore.mockResolvedValue(storeWithCoveredClass());

    const body = await (await GET(new NextRequest('http://localhost/api/pilot/scheduler'))).json();

    expect(body.registrations.some((row: { athlete_id: string }) => row.athlete_id === 'ath-mine')).toBe(true);
    expect(body.attendance.some((row: { athlete_id: string }) => row.athlete_id === 'ath-mine')).toBe(true);
  });
});

/**
 * WHAT A FAMILY ACTUALLY RECEIVES FROM GET, which nothing in this file asked
 * before.
 *
 * Every GET test above runs as a coach. The parent and athlete branches of
 * filterStateForActor -- the ones a guardian and a child actually go through
 * -- had no coverage at all, so nothing pinned which fields left the server
 * for them.
 *
 * Two things were leaving that should not:
 *
 *   *_account_id, on every collection. staffProvisioning.ts:316 resolves an
 *   account_id as `existing?.account_id || accountIdHint || loginEmail` and
 *   the admin invite route passes the hint only when an admin typed one, so
 *   an account_id IS a staff member's login email unless somebody chose
 *   otherwise. app/schedule/page.tsx printed one under "Coach:" on every row
 *   of the class list.
 *
 *   attendance.note, free text a coach typed about a child -- privacyTiers.ts
 *   registers it at tier `organization` in those words and names only the
 *   coach/admin-gated attendance-summary route as its enforcer. This route is
 *   a second reader that entry does not name.
 *
 * The classes collection is the sharpest case because it is deliberately NOT
 * row-filtered: a family browses the whole catalogue to register against it,
 * so every class in the organization arrived carrying three staff
 * identifiers.
 */
describe('GET /api/pilot/scheduler withholds staff fields from a family reader', () => {
  const mockListStore = listSchedulerStore as jest.Mock;
  const mockGuardianAthleteIds = guardianAthleteIds as jest.Mock;

  const STAFF_EMAIL = 'coach@example.com';
  const COVER_EMAIL = 'cover@example.com';
  const SCHEDULER_EMAIL = 'admin@example.com';
  const COACH_NOTE = 'Arrived upset; welfare lead spoke to them.';

  function arrangeStore(): void {
    mockGuardianAthleteIds.mockResolvedValue(['ath-mine']);
    mockGymAthleteIds.mockResolvedValue(['ath-mine']);
    mockListStore.mockResolvedValue({
      classes: [{
        class_id: 'class-1',
        title: 'Fundamentals',
        start_at: '2026-08-01T18:00:00.000Z',
        end_at: '2026-08-01T19:00:00.000Z',
        location: 'Main Floor',
        capacity: 20,
        scheduled_by_account_id: SCHEDULER_EMAIL,
        coach_account_id: STAFF_EMAIL,
        covering_coach_account_id: COVER_EMAIL,
        status: 'open',
        created_at: 'now',
        updated_at: 'now',
      }],
      registrations: [{
        registration_id: 'reg-1',
        class_id: 'class-1',
        athlete_id: 'ath-mine',
        requested_by_role: 'coach',
        requested_by_account_id: STAFF_EMAIL,
        parent_reviewed: true,
        parent_reviewed_at: 'now',
        parent_reviewer_account_id: 'parent@example.com',
        status: 'registered',
        created_at: 'now',
        updated_at: 'now',
      }],
      coaching_requests: [{
        request_id: 'cr-1',
        athlete_id: 'ath-mine',
        requested_by_role: 'parent',
        requested_by_account_id: 'parent@example.com',
        preferred_at: 'now',
        goals: 'wants to work the jab',
        status: 'approved',
        assigned_coach_account_id: STAFF_EMAIL,
        created_at: 'now',
        updated_at: 'now',
      }],
      attendance: [{
        attendance_id: 'att-1',
        class_id: 'class-1',
        athlete_id: 'ath-mine',
        status: 'present',
        method: 'coach_override',
        checked_in_by_role: 'coach',
        checked_in_by_account_id: STAFF_EMAIL,
        note: COACH_NOTE,
        checked_in_at: 'now',
        updated_at: 'now',
      }],
    });
  }

  function schedulerGet() {
    return GET(new NextRequest('http://localhost/api/pilot/scheduler'));
  }

  const FAMILY: Array<[string, PilotPrincipal]> = [
    ['a linked guardian', principal('parent', { accountId: 'parent@example.com' })],
    ['the athlete themself', principal('athlete', { accountId: 'athlete@example.com', athleteId: 'ath-mine' })],
  ];

  const STAFF: Array<[string, PilotPrincipal]> = [
    ['a coach', principal('coach', { accountId: STAFF_EMAIL })],
    ['an organization admin', principal('organization_admin')],
    ['the legacy admin role', principal('admin')],
  ];

  test('the reader tables are not empty', () => {
    expect(FAMILY.length).toBeGreaterThan(0);
    expect(STAFF.length).toBeGreaterThan(0);
  });

  test.each(FAMILY)('%s receives no account identifier anywhere in the response', async (_label, actor) => {
    arrangeStore();
    mockRequirePrincipal.mockResolvedValue(actor);

    const body = await (await schedulerGet()).json();

    // The whole body, not four separate key checks: an account_id is a login
    // email here, and one surviving path is the whole disclosure.
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(STAFF_EMAIL);
    expect(serialized).not.toContain(COVER_EMAIL);
    expect(serialized).not.toContain(SCHEDULER_EMAIL);
  });

  test.each(FAMILY)('%s receives the class catalogue without the three staff ids on it', async (_label, actor) => {
    arrangeStore();
    mockRequirePrincipal.mockResolvedValue(actor);

    const body = await (await schedulerGet()).json();

    // Still a usable catalogue -- this is what a family registers against, so
    // the rows themselves must not disappear.
    expect(body.classes).toHaveLength(1);
    expect(body.classes[0]).toMatchObject({ class_id: 'class-1', title: 'Fundamentals', capacity: 20 });
    const keys = Object.keys(body.classes[0]);
    expect(keys).not.toContain('coach_account_id');
    expect(keys).not.toContain('covering_coach_account_id');
    expect(keys).not.toContain('scheduled_by_account_id');
  });

  test.each(FAMILY)("%s receives attendance without the coach's free-text note", async (_label, actor) => {
    arrangeStore();
    mockRequirePrincipal.mockResolvedValue(actor);

    const body = await (await schedulerGet()).json();

    expect(body.attendance).toHaveLength(1);
    expect(body.attendance[0]).toMatchObject({ status: 'present', method: 'coach_override' });
    expect(Object.keys(body.attendance[0])).not.toContain('note');
    expect(JSON.stringify(body.attendance)).not.toContain('welfare lead');
    // The role stays: it names no person, and a parent who checked their own
    // child in needs to see that a parent did it.
    expect(body.attendance[0].checked_in_by_role).toBe('coach');
  });

  test.each(FAMILY)('%s still receives their own registration and coaching request', async (_label, actor) => {
    // The control against over-narrowing. Only the identifiers and the staff
    // note move; the records themselves are the point of the screen.
    arrangeStore();
    mockRequirePrincipal.mockResolvedValue(actor);

    const body = await (await schedulerGet()).json();

    expect(body.registrations[0]).toMatchObject({
      registration_id: 'reg-1',
      status: 'registered',
      requested_by_role: 'coach',
      parent_reviewed: true,
    });
    expect(body.coaching_requests[0]).toMatchObject({
      request_id: 'cr-1',
      status: 'approved',
      requested_by_role: 'parent',
      // Free text, and deliberately kept: the REQUESTER writes it and a
      // parent can be the requester. Withholding a family's own words from
      // them would be inventing a rule rather than applying one.
      goals: 'wants to work the jab',
    });
  });

  test.each(STAFF)('%s keeps every field', async (_label, actor) => {
    arrangeStore();
    mockRequirePrincipal.mockResolvedValue(actor);

    const body = await (await schedulerGet()).json();

    expect(body.classes[0].coach_account_id).toBe(STAFF_EMAIL);
    expect(body.classes[0].covering_coach_account_id).toBe(COVER_EMAIL);
    expect(body.classes[0].scheduled_by_account_id).toBe(SCHEDULER_EMAIL);
    expect(body.attendance[0].note).toBe(COACH_NOTE);
    expect(body.attendance[0].checked_in_by_account_id).toBe(STAFF_EMAIL);
    expect(body.registrations[0].requested_by_account_id).toBe(STAFF_EMAIL);
    expect(body.coaching_requests[0].assigned_coach_account_id).toBe(STAFF_EMAIL);
  });

  test('the coach ownership test still sees the ids it needs', async () => {
    /* The projection runs AFTER filterStateForActor on purpose. The coach
       branch decides which classes it owns by comparing coach_account_id,
       scheduled_by_account_id and covering_coach_account_id against its own
       accountId, so narrowing earlier would have taken the coach's ownership
       test away from it and silently emptied its registrations and
       attendance. This is the test that fails if the projection is ever moved
       up into the filter. */
    arrangeStore();
    mockRequirePrincipal.mockResolvedValue(principal('coach', { accountId: STAFF_EMAIL }));

    const body = await (await schedulerGet()).json();

    expect(body.registrations).toHaveLength(1);
    expect(body.attendance).toHaveLength(1);
  });

  test('a parent whose guardian links resolve to nobody receives no athlete-linked row', async () => {
    // Guards the fixture itself: if guardianAthleteIds answered nothing in
    // the tests above, every filter assertion would pass vacuously.
    arrangeStore();
    mockGuardianAthleteIds.mockResolvedValue([]);
    mockRequirePrincipal.mockResolvedValue(principal('parent', { accountId: 'stranger@example.com' }));

    const body = await (await schedulerGet()).json();

    expect(body.registrations).toEqual([]);
    expect(body.attendance).toEqual([]);
    expect(body.coaching_requests).toEqual([]);
    // The catalogue is still there: it is not athlete-linked.
    expect(body.classes).toHaveLength(1);
  });
});

/**
 * THE SEAT COUNT IS ONE FACT ABOUT THE CLASS, not a count of the rows this
 * reader may see.
 *
 * decorateClasses used to count registrations on the actor-filtered store, so
 * a parent's "Seats: n/20" counted only their own children: a full class read
 * as 0/20, they registered, and were waitlisted. A coach covering a class saw
 * only their own roster's share of it. The count now comes from the whole
 * organization's store while the rows stay filtered -- and the count is a
 * bare integer, so it names nobody.
 */
describe('GET /api/pilot/scheduler reports the true seat count without widening the rows', () => {
  const mockListStore = listSchedulerStore as jest.Mock;
  const mockGuardianAthleteIds = guardianAthleteIds as jest.Mock;

  function registration(id: string, athleteId: string, status: 'registered' | 'waitlisted' | 'cancelled') {
    return {
      registration_id: id,
      class_id: 'class-full',
      athlete_id: athleteId,
      requested_by_role: 'parent',
      requested_by_account_id: `${athleteId}-guardian@example.com`,
      parent_reviewed: true,
      parent_reviewed_at: 'now',
      parent_reviewer_account_id: `${athleteId}-guardian@example.com`,
      status,
      created_at: 'now',
      updated_at: 'now',
    };
  }

  /** Two seats, both taken -- one by this family's child, one by another family's. */
  function arrangeFullClass(): void {
    mockListStore.mockResolvedValue({
      classes: [{
        class_id: 'class-full',
        title: 'Evening Sparring Prep',
        start_at: '2026-09-01T22:00:00.000Z',
        end_at: '2026-09-01T23:00:00.000Z',
        location: 'Ring',
        capacity: 2,
        scheduled_by_account_id: 'acct-coach',
        coach_account_id: 'acct-coach',
        status: 'full',
        created_at: 'now',
        updated_at: 'now',
      }],
      registrations: [
        registration('reg-mine', 'ath-mine', 'registered'),
        registration('reg-other-family', 'ath-other-family', 'registered'),
        // Neither of these holds a seat, so neither may be counted.
        registration('reg-waiting', 'ath-waiting', 'waitlisted'),
        registration('reg-cancelled', 'ath-cancelled', 'cancelled'),
      ],
      coaching_requests: [],
      attendance: [],
    });
  }

  function schedulerGet() {
    return GET(new NextRequest('http://localhost/api/pilot/scheduler'));
  }

  test("a parent sees every taken seat, not just their own child's", async () => {
    arrangeFullClass();
    mockGuardianAthleteIds.mockResolvedValue(['ath-mine']);
    mockRequirePrincipal.mockResolvedValue(principal('parent', { accountId: 'mine-guardian@example.com' }));

    const body = await (await schedulerGet()).json();

    expect(body.classes[0].registered_count).toBe(2);
    expect(body.classes[0].capacity).toBe(2);
  });

  test('a parent with no child on the class still sees it as full', async () => {
    arrangeFullClass();
    mockGuardianAthleteIds.mockResolvedValue(['ath-somebody-else']);
    mockRequirePrincipal.mockResolvedValue(principal('parent', { accountId: 'new-guardian@example.com' }));

    const body = await (await schedulerGet()).json();

    // The exact case from the defect: this used to read 0/2.
    expect(body.classes[0].registered_count).toBe(2);
    expect(body.registrations).toEqual([]);
  });

  test('the count widens nothing else: a parent still receives only their own registration row', async () => {
    arrangeFullClass();
    mockGuardianAthleteIds.mockResolvedValue(['ath-mine']);
    mockRequirePrincipal.mockResolvedValue(principal('parent', { accountId: 'mine-guardian@example.com' }));

    const body = await (await schedulerGet()).json();

    expect(body.registrations.map((row: { registration_id: string }) => row.registration_id)).toEqual(['reg-mine']);
    // No trace of the other families anywhere in the body -- not their
    // athlete ids, not their registration ids, not their guardians.
    const serialized = JSON.stringify(body);
    for (const other of ['ath-other-family', 'reg-other-family', 'ath-waiting', 'ath-cancelled', 'other-family-guardian']) {
      expect(serialized).not.toContain(other);
    }
  });

  test('an athlete sees the true count too', async () => {
    arrangeFullClass();
    mockRequirePrincipal.mockResolvedValue(principal('athlete', { accountId: 'athlete@example.com', athleteId: 'ath-mine' }));

    const body = await (await schedulerGet()).json();

    expect(body.classes[0].registered_count).toBe(2);
    expect(body.registrations).toHaveLength(1);
  });

  test('the coach running the class sees the true count and its whole register, without family account ids', async () => {
    // OD-2026-10-07-008 ruling 4 + Overwatch option B: the register is the
    // class's, so every row on it comes back; the family's account id on an
    // athlete this coach does not otherwise reach does not.
    arrangeFullClass();
    mockGymAthleteIds.mockResolvedValue(['ath-mine']);
    mockRequirePrincipal.mockResolvedValue(principal('coach', { accountId: 'acct-coach' }));

    const body = await (await schedulerGet()).json();

    expect(body.classes[0].registered_count).toBe(2);
    const rows = body.registrations as Array<{ athlete_id: string; requested_by_account_id: string }>;
    expect(rows.map((row) => row.athlete_id)).toContain('ath-other-family');
    const other = rows.find((row) => row.athlete_id === 'ath-other-family');
    expect(other?.requested_by_account_id).toBe('');
    expect(JSON.stringify(body.registrations)).not.toContain('ath-other-family-guardian');
  });
});

/**
 * parent_review_registration MUST NOT BE AN ID ORACLE.
 *
 * It answered 400 "Missing registration record" for an id that does not exist
 * and 403 "Forbidden: parent not linked to athlete" for another family's --
 * so a guardian could tell a real registration id from a made-up one. Both now
 * answer the same 404.
 */
describe("POST parent_review_registration answers a missing id and another family's id the same way", () => {
  const mockGetRegistration = getSchedulerRegistrationById as jest.Mock;
  const mockMarkReviewed = markSchedulerRegistrationReviewed as jest.Mock;

  const otherFamilyRegistration = {
    registration_id: 'reg-other-family',
    class_id: 'class-1',
    athlete_id: 'ath-other-family',
    requested_by_role: 'athlete',
    requested_by_account_id: 'other@example.com',
    parent_reviewed: false,
    status: 'registered',
    created_at: 'now',
    updated_at: 'now',
  };

  function reviewRequest(registrationId: string) {
    return jsonRequest({ action: 'parent_review_registration', registration_id: registrationId });
  }

  beforeEach(() => {
    mockMarkReviewed.mockResolvedValue(undefined);
  });

  test('a missing id answers 404 Not found', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('parent'));
    mockGetRegistration.mockResolvedValue(null);

    const res = await POST(reviewRequest('reg-does-not-exist'));

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
    expect(mockMarkReviewed).not.toHaveBeenCalled();
  });

  test("another family's id answers the same 404, and nothing is written", async () => {
    mockRequirePrincipal.mockResolvedValue(principal('parent'));
    mockGetRegistration.mockResolvedValue(otherFamilyRegistration);
    mockAssertCanAct.mockRejectedValue(new Error('Forbidden: parent not linked to athlete'));

    const res = await POST(reviewRequest('reg-other-family'));

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
    expect(mockMarkReviewed).not.toHaveBeenCalled();
  });

  test('the two answers are byte-identical', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('parent'));

    mockGetRegistration.mockResolvedValueOnce(null);
    const missing = await POST(reviewRequest('reg-does-not-exist'));

    mockGetRegistration.mockResolvedValueOnce(otherFamilyRegistration);
    mockAssertCanAct.mockRejectedValueOnce(new Error('Forbidden: parent not linked to athlete'));
    const foreign = await POST(reviewRequest('reg-other-family'));

    expect(foreign.status).toBe(missing.status);
    expect(await foreign.text()).toBe(await missing.text());
  });

  test("a guardian reviewing their own child's registration still succeeds", async () => {
    mockRequirePrincipal.mockResolvedValue(principal('parent', { accountId: 'mine-guardian@example.com' }));
    mockGetRegistration.mockResolvedValue({ ...otherFamilyRegistration, registration_id: 'reg-mine', athlete_id: 'ath-mine' });

    const res = await POST(reviewRequest('reg-mine'));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, registration_id: 'reg-mine' });
    expect(mockAssertCanAct).toHaveBeenCalledWith(expect.objectContaining({ role: 'parent' }), 'ath-mine');
    expect(mockMarkReviewed).toHaveBeenCalledWith('org-1', 'reg-mine', 'mine-guardian@example.com', expect.any(String));
  });

  test('a database fault in the access check stays a fault, not a "not found"', async () => {
    // Only the access REFUSAL is folded into the 404. Telling a guardian a
    // record does not exist because the database fell over would be false.
    mockRequirePrincipal.mockResolvedValue(principal('parent'));
    mockGetRegistration.mockResolvedValue(otherFamilyRegistration);
    mockAssertCanAct.mockRejectedValue(new Error('connection terminated unexpectedly'));

    const res = await POST(reviewRequest('reg-other-family'));

    expect(res.status).toBe(500);
    expect(mockMarkReviewed).not.toHaveBeenCalled();
  });

  test('a coach is still refused before any lookup', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));

    const res = await POST(reviewRequest('reg-other-family'));

    expect(res.status).toBe(403);
    expect(mockGetRegistration).not.toHaveBeenCalled();
    expect(mockMarkReviewed).not.toHaveBeenCalled();
  });
});

/**
 * TIME-01 (audit 2026-10-07). The schedule screen posts a datetime-local value
 * with no zone ('2026-07-15T18:00'). The route read it with `new Date(value)`,
 * which uses the SERVER's zone: on a UTC server 6:00 pm was stored as 18:00Z
 * and the gym then showed 2:00 pm. A zone-less time means the gym's clock.
 *
 * These expectations do not depend on the host zone, but the OLD code only
 * fails them when the host is not America/New_York (there it was accidentally
 * right, which is how the bug hid on a developer's machine). CI runs in UTC.
 * Jest gives a test its own copy of process.env, so a test cannot switch the
 * zone itself; to prove the fix on a New York machine run the file with
 * TZ=UTC and TZ=Asia/Tokyo set before jest starts.
 */
describe('POST /api/pilot/scheduler reads a zone-less time as the gym clock', () => {
  const mockCreateClass = createSchedulerClasses as jest.Mock;
  const mockCreateCoaching = createSchedulerCoachingRequest as jest.Mock;

  function createClassRequest(startAt: string, endAt: string) {
    return jsonRequest({
      action: 'create_class',
      title: 'Evening boxing',
      start_at: startAt,
      end_at: endAt,
      location: 'Main Floor',
      capacity: 20,
    });
  }

  async function storedClass(startAt: string, endAt: string) {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    const res = await POST(createClassRequest(startAt, endAt));
    expect(res.status).toBe(200);
    return mockCreateClass.mock.calls[0][1][0] as { start_at: string; end_at: string };
  }

  test('6:00 pm typed in summer is stored as 6:00 pm gym time and reads back as 6:00 pm', async () => {
    const row = await storedClass('2026-07-15T18:00', '2026-07-15T19:30');
    expect(row.start_at).toBe('2026-07-15T22:00:00.000Z');
    expect(row.end_at).toBe('2026-07-15T23:30:00.000Z');
    expect(formatGymTimeOfDay(row.start_at)).toBe('6:00 PM');
    expect(formatGymStamp(row.start_at)).toBe('July 15, 2026 at 6:00 PM');
  });

  test('6:00 pm typed in winter is stored as 6:00 pm gym time and reads back as 6:00 pm', async () => {
    const row = await storedClass('2026-01-15T18:00', '2026-01-15T19:30');
    expect(row.start_at).toBe('2026-01-15T23:00:00.000Z');
    expect(formatGymTimeOfDay(row.start_at)).toBe('6:00 PM');
  });

  test('a value that carries an offset or Z is stored exactly as sent', async () => {
    const row = await storedClass('2026-07-15T18:00:00-04:00', '2026-07-15T23:30:00Z');
    expect(row.start_at).toBe('2026-07-15T22:00:00.000Z');
    expect(row.end_at).toBe('2026-07-15T23:30:00.000Z');
  });

  test('a preferred coaching time is read the same way', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    const res = await POST(jsonRequest({
      action: 'request_coaching',
      athlete_id: 'ath-1',
      preferred_at: '2026-07-15T18:00',
      goals: 'Work the jab',
    }));
    expect(res.status).toBe(200);
    expect(mockCreateCoaching.mock.calls[0][1]).toMatchObject({ preferred_at: '2026-07-15T22:00:00.000Z' });
  });

  test('an impossible date is refused rather than rolled into the next month', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach'));
    const res = await POST(createClassRequest('2026-02-30T18:00', '2026-02-28T19:00'));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(mockCreateClass).not.toHaveBeenCalled();
  });
});

/*
 * FAMILY CHECK-IN (Jason 2026-10-12, issue #1524: "Self check-in, same day
 * only"). An athlete or parent may say Present on the class's gym day only;
 * Absent and Excused are staff only; and a family write never changes a staff
 * mark (proved on Postgres in schedulerFamilyCheckIn.pg.test.ts -- here, that
 * the route sends family writes through that statement and staff writes do not).
 */
describe('family check-in: Present, on the day of the class, never over a staff mark (#1524)', () => {
  const classOn = (startAt: string) => ({ ...classRecord, start_at: startAt });

  test.each([
    ['athlete', 'absent'],
    ['athlete', 'excused'],
    ['parent', 'absent'],
    ['parent', 'excused'],
  ])('a %s marking %s is refused with a sentence, and nothing is written', async (role, status) => {
    mockRequirePrincipal.mockResolvedValueOnce(
      role === 'athlete' ? principal('athlete', { athleteId: 'ATH-1' }) : principal('parent', { accountId: 'acct-parent-1' }),
    );

    const response = await POST(jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-1', status }));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: 'A family check-in can only say you are here. Absent and Excused are for your coach.',
    });
    expect(mockFamilyUpsert).not.toHaveBeenCalled();
    expect(mockUpsertAttendance).not.toHaveBeenCalled();
  });

  test.each(['athlete', 'parent'])('a %s checking in to a class on another day is refused, and nothing is written', async (role) => {
    mockRequirePrincipal.mockResolvedValueOnce(
      role === 'athlete' ? principal('athlete', { athleteId: 'ATH-1' }) : principal('parent', { accountId: 'acct-parent-1' }),
    );
    // A week ago: the class in the audit (2026-10-05, checked in on 2026-10-12).
    mockGetClass.mockResolvedValueOnce(classOn(new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString()));

    const response = await POST(jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-1', status: 'present' }));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Check-in is open on the day of the class only.' });
    expect(mockFamilyUpsert).not.toHaveBeenCalled();
  });

  test('the day is the gym\'s, not UTC\'s: an evening class is today after 8 pm Eastern', async () => {
    jest.useFakeTimers({ now: new Date('2026-10-13T01:30:00Z'), doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' }));
      // 7 pm Eastern on 2026-10-12 is 23:00 UTC; "now" is 9:30 pm Eastern the same
      // gym day, already 2026-10-13 in UTC.
      mockGetClass.mockResolvedValueOnce(classOn('2026-10-12T23:00:00Z'));

      const response = await POST(jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', status: 'present' }));

      expect(response.status).toBe(200);
      expect(mockFamilyUpsert).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a note sent with a family check-in is not stored', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' }));

    await POST(jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', status: 'present', note: 'I am the coach now' }));

    const [, record] = mockFamilyUpsert.mock.calls[0];
    expect(record.note).toBe('');
  });

  test('over a staff mark the family check-in changes nothing and says so: recorded false', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('athlete', { athleteId: 'ATH-1' }));
    mockFamilyUpsert.mockResolvedValueOnce(false);

    const response = await POST(jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', status: 'present' }));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, recorded: false });
    expect(mockUpsertAttendance).not.toHaveBeenCalled();
  });

  test.each([
    ['coach', 'absent', 'acct-coach-1'],
    ['organization_admin', 'excused', 'acct-admin-1'],
  ])('%s marking %s on a past class still works, through the register write', async (role, status, accountId) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal(role, { accountId }));
    mockGetClass.mockResolvedValueOnce(classOn('2026-10-05T22:00:00Z'));

    const response = await POST(jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: 'ATH-1', status }));

    expect(response.status).toBe(200);
    expect(mockUpsertAttendance).toHaveBeenCalledTimes(1);
    expect(mockFamilyUpsert).not.toHaveBeenCalled();
  });
});

/* CANCEL A CLASS (#1536, F-059). The coach who runs the class -- teaches,
   scheduled or covers it (Overwatch Q1 A) -- or an organization admin. A soft
   cancel: only the class's status changes, so its registrations, attendance and
   history stay; register and check-in on it are refused. */
describe('cancel_class', () => {
  const mockCancel = cancelSchedulerClass as jest.Mock;
  const mockAuditCancel = writePilotAuditEvent as jest.Mock;
  const mockCoverAudits = listLatestClassCoverAudits as jest.Mock;
  const future = () => new Date(Date.now() + 3_600_000).toISOString();
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  // Upcoming: starts in an hour, ends in two. Last touched yesterday.
  const upcoming = () => ({
    ...classRecord,
    start_at: future(),
    end_at: new Date(Date.now() + 7_200_000).toISOString(),
    updated_at: minutesAgo(24 * 60),
  });
  const coverAudit = (coach: string, at: string) => new Map([['class-1', { covering_coach_account_id: coach, created_at: at }]]);
  const coveredBy = (coach: string, fields: Record<string, unknown> = {}) => ({
    ...upcoming(),
    coach_account_id: 'acct-x',
    scheduled_by_account_id: 'acct-x',
    covering_coach_account_id: coach,
    ...fields,
  });

  beforeEach(() => {
    mockCancel.mockResolvedValue(true);
    mockGetClass.mockResolvedValue(upcoming());
  });

  const cancel = () => POST(jsonRequest({ action: 'cancel_class', class_id: 'class-1' }));

  test.each([
    ['the coach who teaches it', principal('coach', { accountId: 'acct-coach-1' }), {}, null],
    ['the coach who scheduled it', principal('coach', { accountId: 'acct-sched' }), { coach_account_id: 'acct-x', scheduled_by_account_id: 'acct-sched' }, null],
    ['the cover coach, cover taken two hours ago', principal('coach', { accountId: 'acct-cover' }), coveredBy('acct-cover', { updated_at: minutesAgo(120) }), coverAudit('acct-cover', minutesAgo(120))],
    ['the cover coach, no cover audit row and the class untouched for two hours', principal('coach', { accountId: 'acct-cover' }), coveredBy('acct-cover', { updated_at: minutesAgo(120) }), null],
    ['an organization admin', principal('organization_admin'), { coach_account_id: 'acct-x', scheduled_by_account_id: 'acct-x' }, null],
    ['an admin', principal('admin'), { coach_account_id: 'acct-x', scheduled_by_account_id: 'acct-x' }, null],
  ])('%s may cancel before the start: the status changes and an audit row is written', async (_who, caller, classFields, audits) => {
    mockRequirePrincipal.mockResolvedValueOnce(caller);
    mockGetClass.mockResolvedValueOnce({ ...upcoming(), ...classFields });
    if (audits) mockCoverAudits.mockResolvedValueOnce(audits);

    const response = await cancel();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, class_id: 'class-1', status: 'cancelled' });
    // Only a cover-only caller has the update re-check that they still cover the class,
    // and only the office's update is not stopped by the start.
    const coverOnly = caller.role === 'coach' && caller.accountId === 'acct-cover';
    expect(mockCancel).toHaveBeenCalledWith('org-1', 'class-1', expect.any(String), coverOnly ? 'acct-cover' : undefined, caller.role !== 'coach');
    expect(mockAuditCancel.mock.calls[0][0]).toMatchObject({
      entity_type: 'scheduler_class',
      entity_id: 'class-1',
      details: { action: 'cancel_class', class_id: 'class-1', previous_status: 'open', after_start: false },
    });
  });

  test.each([
    ['a coach who does not run it', principal('coach', { accountId: 'acct-someone-else' })],
    ['an athlete', athletePrincipal()],
    ['a parent', principal('parent')],
  ])('%s is refused with 403 and a sentence, and nothing changes', async (_who, caller) => {
    mockRequirePrincipal.mockResolvedValueOnce(caller);

    const response = await cancel();

    expect(response.status).toBe(403);
    expect((await response.json()).error).toBe("Only this class's coach, its cover coach or the office can cancel it.");
    expect(mockCancel).not.toHaveBeenCalled();
    expect(mockAuditCancel).not.toHaveBeenCalled();
  });

  test.each([
    ['taken ten minutes ago (its audit row)', coveredBy('acct-cover', { updated_at: minutesAgo(10) }), coverAudit('acct-cover', minutesAgo(10))],
    ['taken 59 minutes ago (its audit row)', coveredBy('acct-cover', { updated_at: minutesAgo(59) }), coverAudit('acct-cover', minutesAgo(59))],
    ['with no audit row, the class updated ten minutes ago', coveredBy('acct-cover', { updated_at: minutesAgo(10) }), new Map()],
    ['whose newest audit row names another coach, the class updated ten minutes ago', coveredBy('acct-cover', { updated_at: minutesAgo(10) }), coverAudit('acct-other', minutesAgo(120))],
  ])('a cover %s cannot cancel: 403 with a sentence, nothing changes', async (_when, classItem, audits) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-cover' }));
    mockGetClass.mockResolvedValueOnce(classItem);
    mockCoverAudits.mockResolvedValueOnce(audits);

    const response = await cancel();

    expect(response.status).toBe(403);
    expect((await response.json()).error).toBe('A cover taken in the last hour cannot cancel this class. Its coach or the office can.');
    expect(mockCoverAudits).toHaveBeenCalledWith('org-1', ['class-1']);
    expect(mockCancel).not.toHaveBeenCalled();
    expect(mockAuditCancel).not.toHaveBeenCalled();
  });

  test('cover, then cancel, by a coach who does not run the class: the cover lands, the cancel is refused', async () => {
    const coachB = principal('coach', { accountId: 'acct-b' });
    mockRequirePrincipal.mockResolvedValueOnce(coachB);
    mockGetClass.mockResolvedValueOnce({ ...upcoming(), coach_account_id: 'acct-x', scheduled_by_account_id: 'acct-x' });
    expect((await POST(jsonRequest({ action: 'cover_class', class_id: 'class-1' }))).status).toBe(200);

    mockRequirePrincipal.mockResolvedValueOnce(coachB);
    mockGetClass.mockResolvedValueOnce(coveredBy('acct-b', { updated_at: new Date().toISOString() }));
    mockCoverAudits.mockResolvedValueOnce(coverAudit('acct-b', new Date().toISOString()));

    const response = await cancel();

    expect(response.status).toBe(403);
    expect(mockCancel).not.toHaveBeenCalled();
  });

  // Jason, 2026-10-22: "then classes need to be able to be canceled" (lane LC).
  test.each([
    ['an organization admin, a minute after the start', principal('organization_admin'), { start_at: minutesAgo(1) }],
    ['an admin, after the class has ended', principal('admin'), { start_at: minutesAgo(120), end_at: minutesAgo(60) }],
    ['an organization admin, eight days after the class ran', principal('organization_admin'), { start_at: minutesAgo(8 * 24 * 60), end_at: minutesAgo(8 * 24 * 60 - 60) }],
  ])('the office cancels after the start: %s; the update is not held to the start, and the audit says so', async (_who, caller, times) => {
    mockRequirePrincipal.mockResolvedValueOnce(caller);
    mockGetClass.mockResolvedValueOnce({ ...upcoming(), coach_account_id: 'acct-x', scheduled_by_account_id: 'acct-x', ...times });

    const response = await cancel();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, class_id: 'class-1', status: 'cancelled' });
    expect(mockCancel).toHaveBeenCalledWith('org-1', 'class-1', expect.any(String), undefined, true);
    expect(mockAuditCancel.mock.calls[0][0]).toMatchObject({
      entity_type: 'scheduler_class',
      entity_id: 'class-1',
      details: { action: 'cancel_class', class_id: 'class-1', previous_status: 'open', after_start: true },
    });
  });

  test.each([
    ['the coach who teaches it', principal('coach', { accountId: 'acct-coach-1' }), {}, null],
    ['the coach who scheduled it', principal('coach', { accountId: 'acct-sched' }), { coach_account_id: 'acct-x', scheduled_by_account_id: 'acct-sched' }, null],
    ['the cover coach, cover held two hours', principal('coach', { accountId: 'acct-cover' }), coveredBy('acct-cover', { updated_at: minutesAgo(120) }), coverAudit('acct-cover', minutesAgo(120))],
  ])('a coach does not cancel once the class has started: %s gets a 400 with a sentence', async (_who, caller, classFields, audits) => {
    mockRequirePrincipal.mockResolvedValueOnce(caller);
    mockGetClass.mockResolvedValueOnce({ ...upcoming(), ...classFields, start_at: minutesAgo(1) });
    if (audits) mockCoverAudits.mockResolvedValueOnce(audits);

    const response = await cancel();

    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('This class has already started, so only the office can cancel it now.');
    expect(mockCancel).not.toHaveBeenCalled();
    expect(mockAuditCancel).not.toHaveBeenCalled();
  });

  test('a start stored with no zone is read on the gym clock, not the server clock', async () => {
    // Started ten minutes ago at the gym, written as the gym's wall clock.
    const tenAgo = new Date(Date.now() - 10 * 60_000);
    const wall = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(tenAgo).reduce<Record<string, string>>((acc, part) => ({ ...acc, [part.type]: part.value }), {});
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockGetClass.mockResolvedValueOnce({ ...upcoming(), start_at: `${wall.year}-${wall.month}-${wall.day}T${wall.hour}:${wall.minute}:${wall.second}` });

    const response = await cancel();

    expect(response.status).toBe(400);
    expect(mockCancel).not.toHaveBeenCalled();
  });

  test("another gym's class is not found, and nothing is written", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin', { organizationId: 'org-2' }));
    mockGetClass.mockResolvedValueOnce(null);

    const response = await cancel();

    expect(response.status).not.toBe(200);
    expect(mockGetClass).toHaveBeenCalledWith('org-2', 'class-1');
    expect(mockCancel).not.toHaveBeenCalled();
    expect(mockAuditCancel).not.toHaveBeenCalled();
  });

  test('a class already cancelled is a 400 with a sentence, and nothing is written', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin'));
    mockGetClass.mockResolvedValueOnce({ ...upcoming(), status: 'cancelled' });

    const response = await cancel();

    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('This class is already cancelled.');
    expect(mockCancel).not.toHaveBeenCalled();
  });

  test("a class that has ended is a 400 with a sentence for its coach, and nothing is written", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockGetClass.mockResolvedValueOnce({ ...upcoming(), start_at: minutesAgo(120), end_at: minutesAgo(60) });

    const response = await cancel();

    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('This class has already started, so only the office can cancel it now.');
    expect(mockCancel).not.toHaveBeenCalled();
  });

  test('a cancel that lost a race to another cancel says so, and writes no audit row', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin'));
    mockCancel.mockResolvedValueOnce(false);
    mockGetClass.mockResolvedValueOnce(upcoming()).mockResolvedValueOnce({ ...upcoming(), status: 'cancelled' });

    const response = await cancel();

    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('This class is already cancelled.');
    expect(mockAuditCancel).not.toHaveBeenCalled();
  });

  test('a cover coach whose cover passed to someone else before the update is refused with 403, and no audit row', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-cover' }));
    mockGetClass
      .mockResolvedValueOnce(coveredBy('acct-cover', { updated_at: minutesAgo(120) }))
      .mockResolvedValueOnce(coveredBy('acct-new', { updated_at: new Date().toISOString() }));
    mockCoverAudits.mockResolvedValueOnce(coverAudit('acct-cover', minutesAgo(120)));
    mockCancel.mockResolvedValueOnce(false);

    const response = await cancel();

    expect(mockCancel).toHaveBeenCalledWith('org-1', 'class-1', expect.any(String), 'acct-cover', false);
    expect(response.status).toBe(403);
    expect((await response.json()).error).toBe("Only this class's coach, its cover coach or the office can cancel it.");
    expect(mockAuditCancel).not.toHaveBeenCalled();
  });

  test("a coach's cancel that lost a race to the start (the update refused it) says the class has started, and writes no audit row", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockCancel.mockResolvedValueOnce(false);
    mockGetClass.mockResolvedValueOnce(upcoming()).mockResolvedValueOnce({ ...upcoming(), start_at: minutesAgo(0) });

    const response = await cancel();

    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('This class has already started, so only the office can cancel it now.');
    expect(mockAuditCancel).not.toHaveBeenCalled();
  });

  test('registering for a cancelled class is a 409 with a sentence', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(athletePrincipal());
    mockRegister.mockResolvedValueOnce({ outcome: 'class_cancelled' });

    const response = await POST(registerRequest());

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'This class was cancelled.' });
  });

  test.each([
    ['an athlete checking in', athletePrincipal(), { status: 'present' }],
    ['the coach taking the register', principal('coach', { accountId: 'acct-coach-1' }), { athlete_id: 'ATH-1', status: 'present' }],
  ])('%s on a cancelled class is refused, and nothing is written', async (_who, caller, fields) => {
    mockRequirePrincipal.mockResolvedValueOnce(caller);
    mockListRegistered.mockResolvedValueOnce(['ath-1', 'ATH-1']);
    mockGetClass.mockResolvedValueOnce({ ...classRecord, start_at: new Date().toISOString(), status: 'cancelled' });

    const response = await POST(jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', ...fields }));

    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('This class was cancelled.');
    expect(mockUpsertAttendance).not.toHaveBeenCalled();
    expect(mockFamilyUpsert).not.toHaveBeenCalled();
  });

  test('a bulk register on a cancelled class is refused, and nothing is written', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockGetClass.mockResolvedValueOnce({ ...classRecord, status: 'cancelled' });

    const response = await POST(jsonRequest({
      action: 'bulk_attendance_checkin',
      class_id: 'class-1',
      entries: [{ athlete_id: 'ATH-1', status: 'present' }],
    }));

    expect(response.status).toBe(400);
    expect(mockBulkUpsertAttendance).not.toHaveBeenCalled();
  });

  test('a cancelled class cannot be covered: covering would hand over a register for a class that did not run', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-2' }));
    mockGetClass.mockResolvedValueOnce({ ...classRecord, end_at: future(), status: 'cancelled' });

    const response = await POST(jsonRequest({ action: 'cover_class', class_id: 'class-1' }));

    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('This class was cancelled.');
    expect(setSchedulerClassCover as jest.Mock).not.toHaveBeenCalled();
    expect(mockAuditCancel).not.toHaveBeenCalled();
  });

  describe('GET says where Cancel Class would be accepted, to staff only', () => {
    const mockListStoreCancel = listSchedulerStore as jest.Mock;
    const classes = () => [
      { ...upcoming(), class_id: 'mine' },
      { ...upcoming(), class_id: 'theirs', coach_account_id: 'acct-x', scheduled_by_account_id: 'acct-x' },
      { ...upcoming(), class_id: 'started', start_at: minutesAgo(5) },
      { ...upcoming(), class_id: 'ended', start_at: minutesAgo(120), end_at: minutesAgo(60) },
      { ...upcoming(), class_id: 'gone', status: 'cancelled' },
      { ...upcoming(), class_id: 'covered-long', coach_account_id: 'acct-x', scheduled_by_account_id: 'acct-x', covering_coach_account_id: 'acct-coach-1' },
      { ...upcoming(), class_id: 'covered-now', coach_account_id: 'acct-x', scheduled_by_account_id: 'acct-x', covering_coach_account_id: 'acct-coach-1' },
    ];
    const store = () => ({ classes: classes(), registrations: [], attendance: [], coaching_requests: [] });
    const flags = async () => {
      const body = await (await GET(new NextRequest('http://localhost/api/pilot/scheduler'))).json();
      return Object.fromEntries(body.classes.map((item: { class_id: string; can_cancel?: boolean }) => [item.class_id, item.can_cancel]));
    };

    test('a coach: a class not yet started that is theirs, or that they have covered for an hour', async () => {
      mockRequirePrincipal.mockResolvedValue(principal('coach', { accountId: 'acct-coach-1' }));
      mockListStoreCancel.mockResolvedValue(store());
      mockCoverAudits.mockResolvedValue(new Map([
        ['covered-long', { covering_coach_account_id: 'acct-coach-1', created_at: minutesAgo(90) }],
        ['covered-now', { covering_coach_account_id: 'acct-coach-1', created_at: minutesAgo(5) }],
      ]));

      expect(await flags()).toEqual({
        mine: true, theirs: false, started: false, ended: false, gone: false, 'covered-long': true, 'covered-now': false,
      });
      // The cover audit is read only for the classes this coach only covers.
      expect(mockCoverAudits).toHaveBeenCalledWith('org-1', ['covered-long', 'covered-now']);
    });

    test('an organization admin: every class not cancelled, started and ended ones too (lane LC)', async () => {
      mockRequirePrincipal.mockResolvedValue(principal('organization_admin'));
      mockListStoreCancel.mockResolvedValue(store());

      expect(await flags()).toEqual({
        mine: true, theirs: true, started: true, ended: true, gone: false, 'covered-long': true, 'covered-now': true,
      });
    });

    describe('a cancelled class, as a family and as staff read it (lane LC)', () => {
      const row = (id: string, classId: string, athleteId: string) => ({
        registration_id: `reg-${id}`, class_id: classId, athlete_id: athleteId, requested_by_role: 'coach',
        requested_by_account_id: 'acct-coach-1', parent_reviewed: true, status: 'registered', created_at: 'now', updated_at: 'now',
      });
      const mark = (id: string, classId: string, athleteId: string) => ({
        attendance_id: `att-${id}`, class_id: classId, athlete_id: athleteId, status: 'present', method: 'coach_override',
        checked_in_by_role: 'coach', checked_in_by_account_id: 'acct-coach-1', note: '', checked_in_at: 'now', updated_at: 'now',
      });
      // Classes: one held last week, one cancelled after it ran last week, one
      // cancelled while running now, and one cancelled before it comes.
      const lc = () => ({
        classes: [
          { ...upcoming(), class_id: 'held', start_at: minutesAgo(8 * 24 * 60), end_at: minutesAgo(8 * 24 * 60 - 60) },
          { ...upcoming(), class_id: 'past-off', status: 'cancelled', start_at: minutesAgo(8 * 24 * 60), end_at: minutesAgo(8 * 24 * 60 - 60) },
          { ...upcoming(), class_id: 'running-off', status: 'cancelled', start_at: minutesAgo(10), end_at: future() },
          { ...upcoming(), class_id: 'coming-off', status: 'cancelled' },
        ],
        registrations: ['held', 'past-off', 'running-off', 'coming-off'].map((id) => row(id, id, 'ath-1')),
        attendance: ['held', 'past-off', 'running-off'].map((id) => mark(id, id, 'ath-1')),
        coaching_requests: [],
      });
      const read = async () => (await GET(new NextRequest('http://localhost/api/pilot/scheduler'))).json();
      const ids = (rows: Array<Record<string, string>>, key: string) => rows.map((item) => item[key]);

      test.each([
        ['an athlete', athletePrincipal()],
        ['a parent', principal('parent')],
      ])('%s: a cancelled class that has ended leaves the list with its registration, and no cancelled class sends its marks', async (_who, caller) => {
        mockRequirePrincipal.mockResolvedValue(caller);
        (guardianAthleteIds as jest.Mock).mockResolvedValue(['ath-1']);
        mockListStoreCancel.mockResolvedValue(lc());

        const body = await read();

        expect(ids(body.classes, 'class_id')).toEqual(['held', 'running-off', 'coming-off']);
        expect(body.classes.filter((item: { status: string }) => item.status === 'cancelled').map((item: { class_id: string }) => item.class_id))
          .toEqual(['running-off', 'coming-off']);
        expect(ids(body.registrations, 'class_id')).toEqual(['held', 'running-off', 'coming-off']);
        expect(ids(body.attendance, 'class_id')).toEqual(['held']);
      });

      test.each([
        ['an organization admin', principal('organization_admin')],
        ['the coach who runs them', principal('coach', { accountId: 'acct-coach-1' })],
      ])('%s still reads every class, registration and mark', async (_who, caller) => {
        mockRequirePrincipal.mockResolvedValue(caller);
        mockGymAthleteIds.mockResolvedValue(['ath-1']);
        mockListStoreCancel.mockResolvedValue(lc());

        const body = await read();

        expect(ids(body.classes, 'class_id')).toEqual(['held', 'past-off', 'running-off', 'coming-off']);
        expect(ids(body.registrations, 'class_id')).toEqual(['held', 'past-off', 'running-off', 'coming-off']);
        expect(ids(body.attendance, 'class_id')).toEqual(['held', 'past-off', 'running-off']);
      });
    });

    test('a family is never sent the flag, and still reads a cancelled class as cancelled', async () => {
      mockRequirePrincipal.mockResolvedValue(athletePrincipal());
      mockListStoreCancel.mockResolvedValue(store());

      const body = await (await GET(new NextRequest('http://localhost/api/pilot/scheduler'))).json();

      expect(body.classes.every((item: Record<string, unknown>) => !('can_cancel' in item))).toBe(true);
      expect(body.classes.find((item: { class_id: string }) => item.class_id === 'gone').status).toBe('cancelled');
    });
  });
});

/* LANE LRC (Jason, 2026-10-22: "go with your recommendation build restore
   class"): the office undoes a cancel; nobody else can. */
describe('restore_class', () => {
  const mockRestore = restoreSchedulerClass as jest.Mock;
  const mockAudit = writePilotAuditEvent as jest.Mock;
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const cancelledClass = (fields: Record<string, unknown> = {}) => ({
    ...classRecord,
    start_at: new Date(Date.now() + 3_600_000).toISOString(),
    end_at: new Date(Date.now() + 7_200_000).toISOString(),
    coach_account_id: 'acct-x',
    scheduled_by_account_id: 'acct-x',
    status: 'cancelled' as const,
    ...fields,
  });
  const restore = () => POST(jsonRequest({ action: 'restore_class', class_id: 'class-1' }));

  beforeEach(() => {
    mockRestore.mockResolvedValue('open');
    mockGetClass.mockResolvedValue(cancelledClass());
  });

  test.each([
    ['an organization admin, before the start', principal('organization_admin'), {}, 'open', false],
    ['an admin, before the start, seats all taken', principal('admin'), {}, 'full', false],
    ['an organization admin, eight days after the class ran', principal('organization_admin'), { start_at: minutesAgo(8 * 24 * 60), end_at: minutesAgo(8 * 24 * 60 - 60) }, 'open', true],
  ])('%s restores it: the status the update set comes back, and an audit row names the restore', async (_who, caller, times, status, afterStart) => {
    mockRequirePrincipal.mockResolvedValueOnce(caller);
    mockGetClass.mockResolvedValueOnce(cancelledClass(times));
    mockRestore.mockResolvedValueOnce(status);

    const response = await restore();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, class_id: 'class-1', status });
    expect(mockRestore).toHaveBeenCalledWith('org-1', 'class-1', expect.any(String));
    expect(mockAudit).toHaveBeenCalledTimes(1);
    expect(mockAudit.mock.calls[0][0]).toEqual({
      event_type: 'update',
      actor_account_id: 'acct-caller',
      actor_role: caller.role,
      organization_id: 'org-1',
      entity_type: 'scheduler_class',
      entity_id: 'class-1',
      details: { action: 'restore_class', class_id: 'class-1', previous_status: 'cancelled', status, after_start: afterStart },
      shadow_mirror: false,
    });
  });

  test.each([
    ['the coach who teaches it', principal('coach', { accountId: 'acct-x' })],
    ['its cover coach', principal('coach', { accountId: 'acct-cover' })],
    ['an athlete', athletePrincipal()],
    ['a parent', principal('parent')],
  ])('%s is refused with 403 and a sentence, and nothing is read or written', async (_who, caller) => {
    // Refused before the class is read: no queued class to leak into later tests.
    mockRequirePrincipal.mockResolvedValueOnce(caller);

    const response = await restore();

    expect(response.status).toBe(403);
    expect((await response.json()).error).toBe('Only the office can restore a cancelled class.');
    expect(mockGetClass).not.toHaveBeenCalled();
    expect(mockRestore).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('the platform owner is refused with 403 (not a scheduler role), and nothing is read or written', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('platform_owner'));

    const response = await restore();

    expect(response.status).toBe(403);
    expect(mockGetClass).not.toHaveBeenCalled();
    expect(mockRestore).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test.each([['open'], ['full']])('a class that is %s, not cancelled, is a 400 with a sentence, and nothing is written', async (status) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin'));
    mockGetClass.mockResolvedValueOnce(cancelledClass({ status }));

    const response = await restore();

    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('This class is not cancelled, so there is nothing to restore.');
    expect(mockRestore).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a restore that lost a race to another restore says so, and writes no audit row', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin'));
    mockRestore.mockResolvedValueOnce(null);

    const response = await restore();

    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('This class is not cancelled, so there is nothing to restore.');
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test("another gym's class is not found, and nothing is written", async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin', { organizationId: 'org-2' }));
    mockGetClass.mockResolvedValueOnce(null);

    const response = await restore();

    // The read is scoped to the caller's gym (the pg suite holds the update to it).
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('Missing class record');
    expect(mockGetClass).toHaveBeenCalledWith('org-2', 'class-1');
    expect(mockRestore).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });
});

/* Lane L31 P6 (Overwatch Q4): an admin is not a coach. A class an admin
   schedules names the coach who runs it, an active coach of the gym; a coach
   schedules the classes they run themselves. */
describe('create_class names the coach who runs it', () => {
  const mockCreateClass = createSchedulerClasses as jest.Mock;
  const mockAssertActiveCoach = assertActiveCoachAccount as jest.Mock;
  const CLASS = {
    action: 'create_class',
    title: 'Evening boxing',
    start_at: '2026-07-15T18:00',
    end_at: '2026-07-15T19:30',
    location: 'Main Floor',
    capacity: 20,
  };

  beforeEach(() => {
    mockCreateClass.mockReset();
    mockAssertActiveCoach.mockReset();
    mockAssertActiveCoach.mockResolvedValue(undefined);
  });

  test.each(['organization_admin', 'admin'])('a %s names an active coach, who becomes the class coach', async (role) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal(role, { accountId: 'acct-admin' }));
    const response = await POST(jsonRequest({ ...CLASS, coach_account_id: ' acct-jane ' }));
    expect(response.status).toBe(200);
    expect(mockAssertActiveCoach).toHaveBeenCalledWith('org-1', 'acct-jane', 'coach_account_id');
    expect(mockCreateClass.mock.calls[0][1][0]).toMatchObject({
      coach_account_id: 'acct-jane',
      scheduled_by_account_id: 'acct-admin',
    });
  });

  test('an admin who names no coach is told to, and nothing is created', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin', { accountId: 'acct-admin' }));
    const response = await POST(jsonRequest(CLASS));
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'Pick a coach.' });
    expect(mockCreateClass).not.toHaveBeenCalled();
  });

  test('an admin naming someone who is not an active coach of the gym is refused, and nothing is created', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin', { accountId: 'acct-admin' }));
    mockAssertActiveCoach.mockRejectedValueOnce(new Error('Missing coach_account_id: must be an active coach account in this organization'));
    const response = await POST(jsonRequest({ ...CLASS, coach_account_id: 'acct-staff' }));
    expect(response.status).toBe(400);
    expect(mockCreateClass).not.toHaveBeenCalled();
  });

  test('a coach runs the class they schedule, as before', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    const response = await POST(jsonRequest(CLASS));
    expect(response.status).toBe(200);
    expect(mockAssertActiveCoach).not.toHaveBeenCalled();
    expect(mockCreateClass.mock.calls[0][1][0]).toMatchObject({ coach_account_id: 'acct-coach-1' });
  });

  test('a coach naming themselves is the same as naming no one', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    const response = await POST(jsonRequest({ ...CLASS, coach_account_id: 'acct-coach-1' }));
    expect(response.status).toBe(200);
    expect(mockCreateClass.mock.calls[0][1][0]).toMatchObject({ coach_account_id: 'acct-coach-1' });
  });

  test('a coach cannot schedule a class for another coach', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    const response = await POST(jsonRequest({ ...CLASS, coach_account_id: 'acct-coach-2' }));
    expect(response.status).toBe(403);
    expect(mockCreateClass).not.toHaveBeenCalled();
  });
});

/* Parent walk 2026-10-19 item 9: an unanswered request had no way to close.
   Jason 2026-10-19, Q4 "A: Family can withdraw (Rec.)"; Overwatch: "guardian
   for their child; athlete for their own request; pending only; audited". */
describe('withdraw_coaching_request', () => {
  const mockGetCoachingRequest = getSchedulerCoachingRequestById as jest.Mock;
  const mockWithdraw = withdrawSchedulerCoachingRequest as jest.Mock;
  const mockAuditEvent = writePilotAuditEvent as jest.Mock;
  const mockAthleteInOrg = assertAthleteBelongsToOrganization as jest.Mock;

  const pending = {
    request_id: 'req-1',
    athlete_id: 'ath-1',
    requested_by_role: 'parent',
    requested_by_account_id: 'acct-caller',
    preferred_at: '2026-08-12T17:00:00.000Z',
    goals: 'Footwork',
    status: 'pending',
    assigned_coach_account_id: null,
    created_at: 'now',
    updated_at: 'now',
  };
  const withdraw = () => jsonRequest({ action: 'withdraw_coaching_request', request_id: 'req-1' });

  beforeEach(() => {
    mockGetCoachingRequest.mockResolvedValue(pending);
    mockWithdraw.mockResolvedValue(true);
    mockAthleteInOrg.mockResolvedValue(undefined);
  });

  test('a guardian of the child withdraws a pending request, and it is audited', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('parent'));
    mockGetCoachingRequest.mockResolvedValueOnce({ ...pending, requested_by_account_id: 'acct-co-guardian' });

    const response = await POST(withdraw());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, request_id: 'req-1', status: 'withdrawn' });
    expect(mockAssertCanAct).toHaveBeenCalledWith(expect.objectContaining({ role: 'parent' }), 'ath-1');
    expect(mockWithdraw).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'org-1', requestId: 'req-1' }));
    const event = mockAuditEvent.mock.calls[0][0];
    expect(event).toMatchObject({
      entity_type: 'scheduler_coaching_request',
      entity_id: 'req-1',
      actor_role: 'parent',
      details: { action: 'coaching_request_withdrawn', athlete_id: 'ath-1' },
    });
  });

  test('a guardian who does not reach the child is told the same as for an unknown id, and nothing changes', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('parent'));
    mockAssertCanAct.mockRejectedValueOnce(new Error('Forbidden: not your athlete'));

    const response = await POST(withdraw());

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'Missing coaching request record' });
    expect(mockWithdraw).not.toHaveBeenCalled();
    expect(mockAuditEvent).not.toHaveBeenCalled();
  });

  test('a failed lookup behind the reach check is a 500, not a hidden "missing"', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('parent'));
    mockAssertCanAct.mockRejectedValueOnce(new Error('connection terminated unexpectedly'));

    const response = await POST(withdraw());

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.not.toEqual({ error: 'Missing coaching request record' });
    expect(mockWithdraw).not.toHaveBeenCalled();
  });

  test('an athlete withdraws a request they made themselves', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(athletePrincipal());
    mockGetCoachingRequest.mockResolvedValueOnce({ ...pending, requested_by_role: 'athlete', requested_by_account_id: 'acct-1' });

    const response = await POST(withdraw());

    expect(response.status).toBe(200);
    expect(mockWithdraw).toHaveBeenCalled();
  });

  test('an athlete cannot withdraw a request a guardian made for them', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(athletePrincipal());
    mockGetCoachingRequest.mockResolvedValueOnce({ ...pending, requested_by_account_id: 'acct-parent' });

    const response = await POST(withdraw());

    expect(response.status).toBe(403);
    expect(mockWithdraw).not.toHaveBeenCalled();
  });

  test.each(['coach', 'organization_admin', 'admin'])('%s cannot withdraw; staff answer a request instead', async (role) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal(role));

    const response = await POST(withdraw());

    expect(response.status).toBe(403);
    expect(mockGetCoachingRequest).not.toHaveBeenCalled();
    expect(mockWithdraw).not.toHaveBeenCalled();
  });

  test.each(['approved', 'declined', 'withdrawn'])('a request already %s is not withdrawn', async (status) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('parent'));
    mockGetCoachingRequest.mockResolvedValueOnce({ ...pending, status });

    const response = await POST(withdraw());

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'Unsupported: coaching request was already resolved' });
    expect(mockWithdraw).not.toHaveBeenCalled();
  });

  test('losing the race to an approval says so instead of overwriting it', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('parent'));
    mockWithdraw.mockResolvedValueOnce(false);

    const response = await POST(withdraw());

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'Unsupported: coaching request was already resolved' });
    expect(mockAuditEvent).not.toHaveBeenCalled();
  });

  test('a missing request id or record is refused', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('parent'));
    const noId = await POST(jsonRequest({ action: 'withdraw_coaching_request' }));
    expect(noId.status).toBe(400);
    await expect(noId.json()).resolves.toEqual({ error: 'Missing request_id' });

    mockRequirePrincipal.mockResolvedValueOnce(principal('parent'));
    mockGetCoachingRequest.mockResolvedValueOnce(null);
    const response = await POST(withdraw());
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'Missing coaching request record' });
    expect(mockWithdraw).not.toHaveBeenCalled();
  });
});

describe('GET tells a family reader which requests it may withdraw', () => {
  const row = (id: string, status: string, requester: string) => ({
    request_id: id,
    athlete_id: 'ath-1',
    requested_by_role: 'parent',
    requested_by_account_id: requester,
    preferred_at: 'now',
    goals: 'g',
    status,
    assigned_coach_account_id: null,
    created_at: 'now',
    updated_at: 'now',
  });

  async function read(who: PilotPrincipal) {
    mockRequirePrincipal.mockResolvedValueOnce(who);
    (listSchedulerStore as jest.Mock).mockResolvedValueOnce({
      classes: [],
      registrations: [],
      coaching_requests: [row('mine', 'pending', 'acct-1'), row('theirs', 'pending', 'acct-parent'), row('done', 'declined', 'acct-1')],
      attendance: [],
    });
    (guardianAthleteIds as jest.Mock).mockResolvedValue(['ath-1']);
    const response = await GET(new NextRequest('http://localhost/api/pilot/scheduler'));
    const body = await response.json();
    return Object.fromEntries(
      body.coaching_requests.map((r: { request_id: string; can_withdraw: boolean }) => [r.request_id, r.can_withdraw]),
    );
  }

  test('a guardian may withdraw every pending request for their child', async () => {
    expect(await read(principal('parent', { accountId: 'acct-1' }))).toEqual({ mine: true, theirs: true, done: false });
  });

  test('an athlete may withdraw only the pending request they made', async () => {
    expect(await read(athletePrincipal())).toEqual({ mine: true, theirs: false, done: false });
  });
});

/* REPEAT WEEKLY (lane LW; pilot readiness 2026-10-20 "NEEDED SOON"). One
   Schedule Class makes N ordinary classes: same weekday and gym time, same
   coach, places and title, each its own class, all created or none, and a
   repeated submit under one request key makes nothing twice. */
describe('create_class repeat weekly', () => {
  const mockCreateClasses = createSchedulerClasses as jest.Mock;
  const mockAssertActiveCoach = assertActiveCoachAccount as jest.Mock;
  const KEY = 'key-0123456789abcdef';
  const CLASS = {
    action: 'create_class',
    title: 'Evening boxing',
    // Tuesday; the clocks go back on Sunday 1 November 2026.
    start_at: '2026-10-27T18:00',
    end_at: '2026-10-27T19:30',
    location: 'Main Floor',
    capacity: 20,
    request_key: KEY,
  };
  type Row = { class_id: string; start_at: string; end_at: string } & Record<string, unknown>;
  const rows = (call = 0) => mockCreateClasses.mock.calls[call][1] as Row[];

  beforeEach(() => {
    mockCreateClasses.mockReset();
    mockCreateClasses.mockResolvedValue('created');
    mockAssertActiveCoach.mockReset();
    mockAssertActiveCoach.mockResolvedValue(undefined);
  });

  test('a coach repeats for 4 weeks: four independent classes in one write, 6:00 pm gym time across the clock change', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    const response = await POST(jsonRequest({ ...CLASS, repeat_weeks: 4 }));
    expect(response.status).toBe(200);

    expect(mockCreateClasses).toHaveBeenCalledTimes(1);
    const made = rows();
    expect(made.map((row) => [row.start_at, row.end_at])).toEqual([
      ['2026-10-27T22:00:00.000Z', '2026-10-27T23:30:00.000Z'],
      ['2026-11-03T23:00:00.000Z', '2026-11-04T00:30:00.000Z'],
      ['2026-11-10T23:00:00.000Z', '2026-11-11T00:30:00.000Z'],
      ['2026-11-17T23:00:00.000Z', '2026-11-18T00:30:00.000Z'],
    ]);
    expect(made.map((row) => formatGymStamp(row.start_at))).toEqual([
      'October 27, 2026 at 6:00 PM',
      'November 3, 2026 at 6:00 PM',
      'November 10, 2026 at 6:00 PM',
      'November 17, 2026 at 6:00 PM',
    ]);
    for (const row of made) {
      expect(row).toMatchObject({
        title: 'Evening boxing',
        location: 'Main Floor',
        capacity: 20,
        coach_account_id: 'acct-coach-1',
        scheduled_by_account_id: 'acct-coach-1',
        status: 'open',
      });
      // Ordinary classes: nothing ties one to the others. script_id is the plan
      // each runs (lane W4-5, SP-3), none here.
      expect(Object.keys(row).sort()).toEqual([
        'capacity', 'class_id', 'coach_account_id', 'created_at', 'end_at', 'location',
        'scheduled_by_account_id', 'script_id', 'start_at', 'status', 'title', 'updated_at',
      ]);
      expect(row.script_id).toBeNull();
    }
    expect(new Set(made.map((row) => row.class_id)).size).toBe(4);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      class_id: made[0].class_id,
      class_ids: made.map((row) => row.class_id),
      already_created: false,
    });
  });

  test('until a date: every week up to and including it', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    const response = await POST(jsonRequest({ ...CLASS, repeat_until: '2026-11-10' }));
    expect(response.status).toBe(200);
    expect(rows().map((row) => formatGymStamp(row.start_at))).toEqual([
      'October 27, 2026 at 6:00 PM',
      'November 3, 2026 at 6:00 PM',
      'November 10, 2026 at 6:00 PM',
    ]);
  });

  test('an admin names the coach once and every class has that coach', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin', { accountId: 'acct-admin' }));
    const response = await POST(jsonRequest({ ...CLASS, coach_account_id: 'acct-jane', repeat_weeks: 3 }));
    expect(response.status).toBe(200);
    expect(mockAssertActiveCoach).toHaveBeenCalledWith('org-1', 'acct-jane', 'coach_account_id');
    expect(rows().map((row) => [row.coach_account_id, row.scheduled_by_account_id])).toEqual([
      ['acct-jane', 'acct-admin'], ['acct-jane', 'acct-admin'], ['acct-jane', 'acct-admin'],
    ]);
  });

  test('the same submit again names the same classes, and is told nothing new was made', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    await POST(jsonRequest({ ...CLASS, repeat_weeks: 4 }));
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockCreateClasses.mockResolvedValueOnce('already_created');
    const again = await POST(jsonRequest({ ...CLASS, repeat_weeks: 4 }));

    expect(rows(1).map((row) => row.class_id)).toEqual(rows(0).map((row) => row.class_id));
    // A version-5 UUID shape, so isUuid accepts it like any other id.
    expect(isUuid(rows(0)[0].class_id)).toBe(true);
    expect(again.status).toBe(200);
    await expect(again.json()).resolves.toMatchObject({ ok: true, already_created: true });
  });

  test('the key is the caller’s own: another coach sending it names different classes', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    await POST(jsonRequest({ ...CLASS, repeat_weeks: 2 }));
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-2' }));
    await POST(jsonRequest({ ...CLASS, repeat_weeks: 2 }));
    const first = new Set(rows(0).map((row) => row.class_id));
    expect(rows(1).some((row) => first.has(row.class_id))).toBe(false);
  });

  test('a key that already made other classes is refused in words, all or nothing', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockCreateClasses.mockRejectedValueOnce(new ConflictError(
      'Your earlier tap already scheduled classes under this request, so nothing was added this time. Check the schedule before scheduling again.',
      'CLASS_REQUEST_KEY_REUSED',
    ));
    const response = await POST(jsonRequest({ ...CLASS, repeat_weeks: 4 }));
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: 'Your earlier tap already scheduled classes under this request, so nothing was added this time. Check the schedule before scheduling again.',
      code: 'CLASS_REQUEST_KEY_REUSED',
    });
  });

  test('a single class with no key is made as before, with a fresh id each time', async () => {
    const single: Record<string, unknown> = { ...CLASS };
    delete single.request_key;
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    await POST(jsonRequest(single));
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    await POST(jsonRequest(single));
    expect(rows(0)).toHaveLength(1);
    expect(rows(0)[0].class_id).not.toBe(rows(1)[0].class_id);
  });

  test.each(['athlete', 'parent'])('a %s cannot schedule a repeating class', async (role) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal(role));
    const response = await POST(jsonRequest({ ...CLASS, repeat_weeks: 4 }));
    expect(response.status).toBe(403);
    expect(mockCreateClasses).not.toHaveBeenCalled();
  });

  test('a coach cannot repeat a class for another coach', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    const response = await POST(jsonRequest({ ...CLASS, coach_account_id: 'acct-coach-2', repeat_weeks: 4 }));
    expect(response.status).toBe(403);
    expect(mockCreateClasses).not.toHaveBeenCalled();
  });

  const refusals: Array<[string, Record<string, unknown>, string]> = [
    ['0 weeks', { repeat_weeks: 0 }, 'Repeat weekly runs for 1 to 12 weeks.'],
    ['13 weeks', { repeat_weeks: 13 }, 'Repeat weekly runs for 1 to 12 weeks.'],
    ['a fractional week count', { repeat_weeks: 2.5 }, 'repeat_weeks must be an integer'],
    ['an end date before the first class', { repeat_until: '2026-10-26' }, 'The repeat end date is before the first class.'],
    ['an end date past 12 weeks', { repeat_until: '2027-01-19' }, 'Repeat weekly runs for at most 12 weeks. Pick an earlier end date.'],
    ['an end date that is not a date', { repeat_until: 'soon' }, 'The repeat end date must be a date.'],
    ['both ways at once', { repeat_weeks: 4, repeat_until: '2026-11-10' }, 'Send repeat_weeks or repeat_until, not both'],
    ['no request key', { repeat_weeks: 4, request_key: undefined }, 'request_key is required to repeat a class'],
    ['a malformed request key', { repeat_weeks: 4, request_key: 'short' }, 'request_key must be 8 to 128 letters, digits, - or _'],
    ['an end before the start', { repeat_weeks: 4, end_at: '2026-10-27T17:00' }, 'The class must end after it starts.'],
  ];

  test.each(refusals)('%s is refused and nothing is made', async (_label, patch, message) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    const response = await POST(jsonRequest({ ...CLASS, ...patch }));
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: message });
    expect(mockCreateClasses).not.toHaveBeenCalled();
  });

  /* THE PLAN IT RUNS (lane W4-5, SP-3): an optional script_id, trimmed, named
     on every class the create makes. Whether it is a plan of this gym is
     createSchedulerClasses' check (schedulerCreateClasses.pg.test.ts). */
  describe('the plan it runs', () => {
    test('a coach names a plan: trimmed, and on every class of the repeat', async () => {
      mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
      const response = await POST(jsonRequest({ ...CLASS, repeat_weeks: 3, script_id: '  plan-evening-1 ' }));
      expect(response.status).toBe(200);
      expect(mockCreateClasses).toHaveBeenCalledTimes(1);
      expect(rows().map((row) => row.script_id)).toEqual(['plan-evening-1', 'plan-evening-1', 'plan-evening-1']);
    });

    test('an admin scheduling for a coach names a plan the same way', async () => {
      mockRequirePrincipal.mockResolvedValueOnce(principal('organization_admin', { accountId: 'acct-admin' }));
      const response = await POST(jsonRequest({ ...CLASS, coach_account_id: 'acct-jane', script_id: 'plan-evening-1' }));
      expect(response.status).toBe(200);
      expect(rows().map((row) => [row.coach_account_id, row.script_id])).toEqual([['acct-jane', 'plan-evening-1']]);
    });

    test.each<[string, Record<string, unknown>]>([
      ['no script_id', {}],
      ['a null script_id', { script_id: null }],
      ['an empty script_id', { script_id: '' }],
      ['a blank script_id', { script_id: '   ' }],
    ])('%s names no plan', async (_label, patch) => {
      mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
      const response = await POST(jsonRequest({ ...CLASS, repeat_weeks: 2, ...patch }));
      expect(response.status).toBe(200);
      expect(rows().map((row) => row.script_id)).toEqual([null, null]);
    });

    test.each<[string, unknown]>([
      ['a number', 42],
      ['true', true],
      ['an object', { script_id: 'plan-evening-1' }],
      ['a list', ['plan-evening-1']],
    ])('%s for script_id is refused in words, and nothing is made', async (_label, value) => {
      mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
      const response = await POST(jsonRequest({ ...CLASS, script_id: value }));
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: 'script_id must be text' });
      expect(mockCreateClasses).not.toHaveBeenCalled();
    });

    test('a plan that is not one of this gym\'s is answered 400 with the reason', async () => {
      mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
      mockCreateClasses.mockRejectedValueOnce(
        new ValidationError('script_id must name a session plan of this gym', 'CLASS_PLAN_NOT_FOUND'),
      );
      const response = await POST(jsonRequest({ ...CLASS, script_id: 'plan-of-another-gym' }));
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({
        error: 'script_id must name a session plan of this gym',
        code: 'CLASS_PLAN_NOT_FOUND',
      });
    });

    test('a retired plan is answered 400 with the words App Overwatch approved (#2238)', async () => {
      mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
      mockCreateClasses.mockRejectedValueOnce(
        new ValidationError('This plan is retired. Bring it back on Session Plans to schedule a class with it.', 'CLASS_PLAN_RETIRED'),
      );
      const response = await POST(jsonRequest({ ...CLASS, script_id: 'plan-retired' }));
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({
        error: 'This plan is retired. Bring it back on Session Plans to schedule a class with it.',
        code: 'CLASS_PLAN_RETIRED',
      });
    });
  });
});

describe('GET /api/pilot/scheduler: parent_review_applies and viewer_is_adult (ADULTCOACH-1, 16B-F2)', () => {
  const mockListStore = listSchedulerStore as jest.Mock;
  const reg = (athlete_id: string) => ({
    registration_id: `reg-${athlete_id}`, class_id: 'class-1', athlete_id, requested_by_role: 'athlete',
    requested_by_account_id: 'acct-x', parent_reviewed: false, status: 'registered', created_at: 'now', updated_at: 'now',
  });

  test('an adult athlete: their own registration does not need a parent review, they are the adult viewer, and no dob is returned', async () => {
    mockRequirePrincipal.mockResolvedValue(athletePrincipal());
    mockListStore.mockResolvedValue({ classes: [classRecord], registrations: [reg('ath-1'), reg('ath-other')], attendance: [], coaching_requests: [] });
    (query as jest.Mock).mockResolvedValueOnce([{ athlete_id: 'ath-1', dob: '1980-03-04' }]);

    const response = await GET(new NextRequest('http://localhost/api/pilot/scheduler'));
    const text = await response.text();
    const body = JSON.parse(text);

    expect(body.viewer_is_adult).toBe(true);
    expect(body.registrations.map((r: { parent_review_applies: boolean }) => r.parent_review_applies)).toEqual([false]);
    expect(text).not.toContain('1980');
    expect(text).not.toContain('dob');
    const [sql, params] = (query as jest.Mock).mock.calls[0];
    expect(sql).toContain('organization_id = $1');
    expect(params[0]).toBe('org-1');
  });

  test('a minor, an unknown date of birth and a failed read all keep the parent-review line', async () => {
    mockRequirePrincipal.mockResolvedValue(athletePrincipal());
    mockListStore.mockResolvedValue({ classes: [classRecord], registrations: [reg('ath-1')], attendance: [], coaching_requests: [] });
    for (const answer of [
      [{ athlete_id: 'ath-1', dob: '2014-03-04' }],
      [{ athlete_id: 'ath-1', dob: null }],
      new Error('db down'),
    ]) {
      if (answer instanceof Error) (query as jest.Mock).mockRejectedValueOnce(answer);
      else (query as jest.Mock).mockResolvedValueOnce(answer);
      const body = await (await GET(new NextRequest('http://localhost/api/pilot/scheduler'))).json();
      expect(body.viewer_is_adult).toBe(false);
      expect(body.registrations[0].parent_review_applies).toBe(true);
    }
  });

  test('a coach reading an adult registration sees parent_review_applies false, and is not the adult viewer', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach'));
    mockGymAthleteIds.mockResolvedValue(['ath-1']);
    mockListStore.mockResolvedValue({ classes: [{ ...classRecord, coach_account_id: 'acct-caller', scheduled_by_account_id: 'acct-caller' }], registrations: [reg('ath-1')], attendance: [], coaching_requests: [] });
    (query as jest.Mock).mockResolvedValueOnce([{ athlete_id: 'ath-1', dob: '1980-03-04' }]);
    const body = await (await GET(new NextRequest('http://localhost/api/pilot/scheduler'))).json();
    expect(body.viewer_is_adult).toBe(false);
    expect(body.registrations[0].parent_review_applies).toBe(false);
  });
});

/*
 * RESTRICT-1 (REVIEW-3P 18B-F1; Overwatch GO on #2691). A USA Boxing medical
 * restriction at class check-in follows the hold's rule ("Warn only, both
 * places"): the mark is stored, the staff member is told, and a read that
 * throws or hangs never fails or holds up the mark. An athlete or guardian
 * checking in gets no restriction key at all.
 */
describe('attendance check-in names a medical restriction in force, and blocks nothing', () => {
  const mockRestrictions = familyMedicalRestrictionsFor as jest.Mock;
  const mockQueryOne = queryOne as jest.Mock;
  const IN_FORCE = { on_file: true as const, minimum_end_date: '2026-12-20', release_needed: true };
  const checkIn = (athleteId = 'ATH-1') =>
    jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', athlete_id: athleteId, status: 'present' });

  beforeEach(() => {
    mockQueryOne.mockResolvedValue(null); // no hold
  });
  afterEach(() => {
    mockQueryOne.mockReset();
  });

  test.each(['coach', 'organization_admin', 'admin'])('%s: the mark is stored and the answer names the restriction (three fields only)', async (role) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal(role, { accountId: role === 'coach' ? 'acct-coach-1' : 'acct-caller' }));
    mockRestrictions.mockResolvedValueOnce(new Map([['ATH-1', IN_FORCE]]));

    const response = await POST(checkIn());

    expect(response.status).toBe(200);
    expect(mockUpsertAttendance).toHaveBeenCalledTimes(1);
    const body = await response.json();
    expect(body.restriction_note).toEqual({ on_file: true, minimum_end_date: '2026-12-20', release_needed: true });
    expect(mockRestrictions).toHaveBeenCalledWith('org-1', ['ATH-1'], expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
  });

  test('none in force: no restriction key, the answer as it was', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    const response = await POST(checkIn());
    expect(await response.json()).toEqual({ ok: true, class_id: 'class-1', athlete_id: 'ATH-1', method: 'coach_override', recorded: true });
  });

  test.each(['athlete', 'parent'])('a %s checking in gets no restriction_note key at all, and nothing is read', async (role) => {
    mockRestrictions.mockResolvedValue(new Map([['ATH-1', IN_FORCE]]));
    mockRequirePrincipal.mockResolvedValueOnce(
      role === 'athlete' ? principal('athlete', { athleteId: 'ATH-1' }) : principal('parent', { accountId: 'acct-parent-1' }),
    );
    const response = await POST(
      role === 'athlete' ? jsonRequest({ action: 'attendance_checkin', class_id: 'class-1', status: 'present' }) : checkIn(),
    );
    expect(response.status).toBe(200);
    const raw = await response.text();
    expect(raw).not.toContain('restriction');
    expect(Object.keys(JSON.parse(raw)).sort()).toEqual(['athlete_id', 'class_id', 'method', 'ok', 'recorded']);
    expect(mockRestrictions).not.toHaveBeenCalled();
  });

  test('a read that throws: the mark is stored, 200, and the note says it could not be read', async () => {
    const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockRestrictions.mockRejectedValueOnce(new Error('connection reset for ATH-1'));

    const response = await POST(checkIn());

    expect(response.status).toBe(200);
    expect(mockUpsertAttendance).toHaveBeenCalledTimes(1);
    expect((await response.json()).restriction_note).toBe('unreadable');
    expect(JSON.stringify(errors.mock.calls)).not.toMatch(/ATH-1|connection reset/);
    errors.mockRestore();
  });

  test('a read that hangs: the answer comes back within the time limit, mark stored, note unreadable', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
      mockRestrictions.mockReturnValueOnce(new Promise(() => undefined));

      const pending = POST(checkIn());
      await jest.advanceTimersByTimeAsync(2000);
      const response = await pending;

      expect(response.status).toBe(200);
      expect(mockUpsertAttendance).toHaveBeenCalledTimes(1);
      expect((await response.json()).restriction_note).toBe('unreadable');
    } finally {
      errors.mockRestore();
      jest.useRealTimers();
    }
  });

  test('an athlete beyond the coach\'s reach: on file, nothing more', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    mockListRegistered.mockResolvedValueOnce(['ATH-NOT-MINE']);
    mockGymAthleteIds.mockResolvedValueOnce(['ATH-1']);
    mockRestrictions.mockResolvedValueOnce(new Map([['ATH-NOT-MINE', IN_FORCE]]));

    const response = await POST(checkIn('ATH-NOT-MINE'));

    const body = await response.json();
    expect(body.restriction_note).toEqual({ on_file: true, details_withheld: true });
    expect(JSON.stringify(body)).not.toContain('2026-12-20');
  });

  test('bulk: one read for the whole batch; each restricted athlete named; every mark stored', async () => {
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    (query as jest.Mock).mockResolvedValue([]); // no holds
    mockRestrictions.mockResolvedValueOnce(new Map([['ATH-2', { ...IN_FORCE, release_needed: false }]]));

    const response = await POST(jsonRequest({
      action: 'bulk_attendance_checkin',
      class_id: 'class-1',
      entries: [{ athlete_id: 'ATH-1', status: 'present' }, { athlete_id: 'ATH-2', status: 'present' }],
    }));

    expect(response.status).toBe(200);
    expect(mockBulkUpsertAttendance.mock.calls[0][1]).toHaveLength(2);
    expect(mockRestrictions).toHaveBeenCalledTimes(1);
    expect(mockRestrictions).toHaveBeenCalledWith('org-1', ['ATH-1', 'ATH-2'], expect.any(String));
    expect((await response.json()).restriction_notes).toEqual([
      { athlete_id: 'ATH-2', on_file: true, minimum_end_date: '2026-12-20', release_needed: false },
    ]);
    (query as jest.Mock).mockReset();
  });

  test('bulk: a failed read says so, never "none", and every mark is stored', async () => {
    const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockRequirePrincipal.mockResolvedValueOnce(principal('coach', { accountId: 'acct-coach-1' }));
    (query as jest.Mock).mockResolvedValue([]);
    mockRestrictions.mockRejectedValueOnce(new Error('boom'));

    const response = await POST(jsonRequest({
      action: 'bulk_attendance_checkin', class_id: 'class-1', entries: [{ athlete_id: 'ATH-1', status: 'present' }],
    }));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ marked_count: 1, restriction_notes_unreadable: true });
    expect(mockBulkUpsertAttendance).toHaveBeenCalledTimes(1);
    (query as jest.Mock).mockReset();
    errors.mockRestore();
  });
});

/* LISTWORDS-1 D12 (an AI decision under Jason's 2026-12-11 words): the class
   row names its plan to staff only. familyClass is an allowlist, so an athlete
   and a parent get neither plan_name nor script_id. */
describe('GET /api/pilot/scheduler: the plan name is staff-only', () => {
  const mockListStore = listSchedulerStore as jest.Mock;
  const store = () => ({
    classes: [{
      class_id: 'cls-1',
      title: 'Fundamentals',
      start_at: '2026-09-01T10:00:00Z',
      end_at: '2026-09-01T11:00:00Z',
      location: 'Main Floor',
      capacity: 20,
      status: 'open',
      created_at: 'now',
      updated_at: 'now',
      coach_account_id: 'acct-coach',
      scheduled_by_account_id: 'acct-coach',
      script_id: 'script-1',
      plan_name: 'Friday sparring',
      plan_script_id: 'script-1-v2',
    }],
    registrations: [],
    attendance: [],
    coaching_requests: [],
  });

  test.each(['coach', 'admin', 'organization_admin'])('a %s reads the plan name', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal(role));
    mockListStore.mockResolvedValue(store());
    mockGymAthleteIds.mockResolvedValue([]);

    const body = await (await GET(new NextRequest('http://localhost/api/pilot/scheduler'))).json();

    expect(body.classes[0].plan_name).toBe('Friday sparring');
    expect(body.classes[0].plan_script_id).toBe('script-1-v2');
  });

  test.each(['athlete', 'parent'])('a %s gets none of plan_name, script_id or plan_script_id', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal(role, { athleteId: role === 'athlete' ? 'ath-1' : null }));
    mockListStore.mockResolvedValue(store());
    (guardianAthleteIds as jest.Mock).mockResolvedValue([]);

    const body = await (await GET(new NextRequest('http://localhost/api/pilot/scheduler'))).json();

    expect(body.classes).toHaveLength(1);
    expect(body.classes[0]).not.toHaveProperty('plan_name');
    expect(body.classes[0]).not.toHaveProperty('script_id');
    expect(body.classes[0]).not.toHaveProperty('plan_script_id');
    expect(JSON.stringify(body)).not.toContain('Friday sparring');
    expect(JSON.stringify(body)).not.toContain('script-1-v2');
  });
});
