/* SCHED-1 PR a (22A-F1, 20A-F2): the family cancels its own class registration
   before the class starts, and nobody registers for a class that has ended.

   Who may cancel is Overwatch's Q1 = A: the athlete their own registration, a
   guardian a linked child's, through the assertCanActOnAthlete arms
   register_class uses; staff get no cancel; a refusal is the same 404 as an
   unknown id. The athlete arm runs REAL here (only its live-row read is
   mocked), so "another athlete's registration" is refused by the route's own
   code, not by a mock saying so. What the database does (the compare-and-set,
   the start on its clock, the waitlist promotion) is pinned in
   src/server/pilot/schedulerCancelClass.pg.test.ts. */
import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import { assertActorCanAccessAthlete, assertAthleteBelongsToOrganization } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { guardianAthleteIds } from '@/src/server/pilot/guardianAccess';
import { requirePrincipal } from '@/src/server/pilot/http';
import {
  cancelSchedulerRegistration,
  getSchedulerRegistrationById,
  listSchedulerStore,
  registerForClassTransactionally,
} from '@/src/server/pilot/schedulerDb';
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
const mockGuardianReach = assertActorCanAccessAthlete as jest.Mock;
const mockLiveRow = assertAthleteBelongsToOrganization as jest.Mock;
const mockGetRegistration = getSchedulerRegistrationById as jest.Mock;
const mockCancel = cancelSchedulerRegistration as jest.Mock;
const mockAudit = writePilotAuditEvent as jest.Mock;
const mockRegister = registerForClassTransactionally as jest.Mock;
const mockListStore = listSchedulerStore as jest.Mock;
const mockGuardianAthleteIds = guardianAthleteIds as jest.Mock;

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

function post(body: Record<string, unknown>) {
  return POST(new NextRequest('http://localhost/api/pilot/scheduler', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
}

const cancelRequest = (registrationId = 'reg-mine') => post({ action: 'cancel_registration', registration_id: registrationId });

function registrationRow(overrides: Record<string, unknown> = {}) {
  return {
    registration_id: 'reg-mine',
    class_id: 'class-1',
    athlete_id: 'ath-mine',
    requested_by_role: 'parent',
    requested_by_account_id: 'acct-guardian',
    parent_reviewed: true,
    parent_reviewed_at: 'now',
    status: 'registered',
    created_at: 'now',
    updated_at: 'now',
    ...overrides,
  };
}

const CANCELLED = {
  outcome: 'cancelled',
  classId: 'class-1',
  athleteId: 'ath-mine',
  previousStatus: 'registered',
  promoted: null,
};

beforeEach(() => {
  mockLiveRow.mockResolvedValue(undefined);
  mockGuardianReach.mockResolvedValue(undefined);
  mockGetRegistration.mockResolvedValue(registrationRow());
  mockCancel.mockResolvedValue(CANCELLED);
});

afterEach(() => {
  jest.clearAllMocks();
});

describe('cancel_registration: who may cancel (Q1 = A)', () => {
  test('the athlete cancels their own registration, and one audit row says so', async () => {
    mockRequirePrincipal.mockResolvedValue(athlete());

    const res = await cancelRequest();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, registration_id: 'reg-mine', status: 'cancelled' });
    expect(mockCancel).toHaveBeenCalledWith('org-1', 'reg-mine', expect.any(String));
    // The athlete arm's live-row check ran on their own record.
    expect(mockLiveRow).toHaveBeenCalledWith('org-1', 'ath-mine');
    expect(mockAudit).toHaveBeenCalledTimes(1);
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      event_type: 'update',
      actor_role: 'athlete',
      entity_type: 'scheduler_registration',
      entity_id: 'reg-mine',
      details: { action: 'class_registration_cancelled', athlete_id: 'ath-mine', class_id: 'class-1', previous_status: 'registered' },
      shadow_mirror: false,
    }));
  });

  test('the athlete cancels a waitlisted registration of their own, even one their guardian made', async () => {
    mockRequirePrincipal.mockResolvedValue(athlete());
    mockGetRegistration.mockResolvedValue(registrationRow({ status: 'waitlisted' }));
    mockCancel.mockResolvedValue({ ...CANCELLED, previousStatus: 'waitlisted' });

    const res = await cancelRequest();

    expect(res.status).toBe(200);
    expect(mockAudit.mock.calls[0][0].details.previous_status).toBe('waitlisted');
  });

  test("a guardian cancels a linked child's registration through the guardian arm", async () => {
    mockRequirePrincipal.mockResolvedValue(guardian());

    const res = await cancelRequest();

    expect(res.status).toBe(200);
    expect(mockGuardianReach).toHaveBeenCalledWith(expect.objectContaining({ role: 'parent', accountId: 'acct-guardian' }), 'ath-mine');
  });

  test("another athlete's registration answers the same 404 as an unknown id, byte for byte, and nothing is written", async () => {
    mockRequirePrincipal.mockResolvedValue(athlete());

    mockGetRegistration.mockResolvedValueOnce(null);
    const missing = await cancelRequest('reg-made-up');

    mockGetRegistration.mockResolvedValueOnce(registrationRow({ registration_id: 'reg-other', athlete_id: 'ath-other' }));
    const foreign = await cancelRequest('reg-other');

    expect(missing.status).toBe(404);
    expect(foreign.status).toBe(404);
    expect(await foreign.text()).toBe(await missing.text());
    expect(mockCancel).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test("a guardian's cancel of a child not theirs answers 404, and nothing is written", async () => {
    mockRequirePrincipal.mockResolvedValue(guardian());
    mockGuardianReach.mockRejectedValue(new Error('Forbidden: parent not linked to athlete'));

    const res = await cancelRequest();

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
    expect(mockCancel).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test.each(['coach', 'organization_admin', 'admin'])('%s gets no cancel: refused before any row is read, the same 404 as an unknown id', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal(role));

    const res = await cancelRequest();

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
    expect(mockGetRegistration).not.toHaveBeenCalled();
    expect(mockCancel).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a database fault in the reach check stays a fault, not a "not found"', async () => {
    mockRequirePrincipal.mockResolvedValue(guardian());
    mockGuardianReach.mockRejectedValue(new Error('connection terminated unexpectedly'));

    const res = await cancelRequest();

    expect(res.status).toBe(500);
    expect(mockCancel).not.toHaveBeenCalled();
  });

  test('a missing registration_id is a 400 that names the field', async () => {
    mockRequirePrincipal.mockResolvedValue(athlete());

    const res = await post({ action: 'cancel_registration' });

    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('registration_id');
  });
});

describe('cancel_registration: what the database refuses', () => {
  test.each([
    ['class_started', 409, 'This class has already started.'],
    ['class_cancelled', 409, 'This class was cancelled.'],
    ['already_cancelled', 409, 'This registration is already cancelled.'],
    ['already_marked', 409, 'This class register already has a mark for this booking, so it cannot be cancelled. Ask your coach.'],
  ])('%s answers %i with its own words, and no audit row', async (outcome, status, words) => {
    mockRequirePrincipal.mockResolvedValue(athlete());
    mockCancel.mockResolvedValue({ outcome });

    const res = await cancelRequest();

    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error: words });
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a registration gone by the time of the write answers the same 404', async () => {
    mockRequirePrincipal.mockResolvedValue(athlete());
    mockCancel.mockResolvedValue({ outcome: 'not_found' });

    const res = await cancelRequest();

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a freed seat given to the waitlist is named in the same audit row (Q2 = A)', async () => {
    mockRequirePrincipal.mockResolvedValue(athlete());
    mockCancel.mockResolvedValue({ ...CANCELLED, promoted: { registrationId: 'reg-waiting', athleteId: 'ath-waiting' } });

    const res = await cancelRequest();

    expect(res.status).toBe(200);
    expect(mockAudit).toHaveBeenCalledTimes(1);
    expect(mockAudit.mock.calls[0][0].details).toEqual(expect.objectContaining({
      promoted_registration_id: 'reg-waiting',
      promoted_athlete_id: 'ath-waiting',
    }));
  });
});

describe('register_class refuses a class that has ended (20A-F2)', () => {
  test('409 "This class has ended."', async () => {
    mockRequirePrincipal.mockResolvedValue(athlete());
    mockRegister.mockResolvedValue({ outcome: 'class_ended' });

    const res = await post({ action: 'register_class', class_id: 'class-1' });

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'This class has ended.' });
  });
});

describe('GET tells a family reader which registrations it may cancel', () => {
  const HOUR = 3_600_000;
  const iso = (ms: number) => new Date(ms).toISOString();

  function arrange(): void {
    const now = Date.now();
    const klass = (id: string, startMs: number, status = 'open') => ({
      class_id: id,
      title: id,
      start_at: iso(startMs),
      end_at: iso(startMs + HOUR),
      location: 'Main Floor',
      capacity: 20,
      scheduled_by_account_id: 'acct-coach',
      coach_account_id: 'acct-coach',
      status,
      created_at: 'now',
      updated_at: 'now',
    });
    mockGuardianAthleteIds.mockResolvedValue(['ath-mine']);
    mockListStore.mockResolvedValue({
      classes: [
        klass('class-later', now + 24 * HOUR),
        klass('class-running', now - HOUR / 2),
        klass('class-off', now + 24 * HOUR, 'cancelled'),
      ],
      registrations: [
        registrationRow({ registration_id: 'reg-later', class_id: 'class-later' }),
        registrationRow({ registration_id: 'reg-waiting', class_id: 'class-later', status: 'waitlisted', created_at: 'later' }),
        registrationRow({ registration_id: 'reg-running', class_id: 'class-running' }),
        registrationRow({ registration_id: 'reg-off', class_id: 'class-off' }),
        registrationRow({ registration_id: 'reg-gone', class_id: 'class-later', status: 'cancelled' }),
      ],
      coaching_requests: [],
      attendance: marks,
    });
  }
  let marks: unknown[] = [];
  beforeEach(() => {
    marks = [];
  });

  test.each([['the athlete', athlete], ['a guardian', guardian]])('%s: only a live booking on a class still to start', async (_who, who) => {
    mockRequirePrincipal.mockResolvedValue(who());
    arrange();

    const payload = await (await GET(new NextRequest('http://localhost/api/pilot/scheduler'))).json();
    const canCancel = Object.fromEntries(
      (payload.registrations as Array<{ registration_id: string; can_cancel: boolean }>).map((row) => [row.registration_id, row.can_cancel]),
    );

    expect(canCancel).toEqual({
      'reg-later': true,
      'reg-waiting': true,
      'reg-running': false,
      'reg-off': false,
      'reg-gone': false,
    });
  });

  test('the family row gains can_cancel and nothing else', async () => {
    mockRequirePrincipal.mockResolvedValue(athlete());
    arrange();

    const payload = await (await GET(new NextRequest('http://localhost/api/pilot/scheduler'))).json();

    expect(Object.keys(payload.registrations[0]).sort()).toEqual([
      'athlete_id',
      'can_cancel',
      'class_id',
      'created_at',
      'parent_review_applies',
      'parent_reviewed',
      'parent_reviewed_at',
      'registration_id',
      'requested_by_role',
      'status',
      'updated_at',
    ]);
  });

  test('a staff reader gets no can_cancel: staff have no cancel', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('organization_admin'));
    arrange();

    const payload = await (await GET(new NextRequest('http://localhost/api/pilot/scheduler'))).json();

    expect(payload.registrations.length).toBeGreaterThan(0);
    for (const row of payload.registrations) expect(row).not.toHaveProperty('can_cancel');
  });

  test('a booking the register already holds a mark for is not cancellable (review of PR a)', async () => {
    mockRequirePrincipal.mockResolvedValue(athlete());
    marks = [{
      attendance_id: 'att-1', class_id: 'class-later', athlete_id: 'ath-mine', status: 'present', method: 'self',
      checked_in_by_role: 'athlete', checked_in_by_account_id: 'acct-athlete', note: '', checked_in_at: 'now', updated_at: 'now',
    }];
    arrange();

    const payload = await (await GET(new NextRequest('http://localhost/api/pilot/scheduler'))).json();
    const later = (payload.registrations as Array<{ registration_id: string; can_cancel: boolean }>)
      .find((row) => row.registration_id === 'reg-later');

    expect(later?.can_cancel).toBe(false);
  });
});
