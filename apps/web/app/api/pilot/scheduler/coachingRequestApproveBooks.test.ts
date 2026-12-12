/* SCHED-1 PR c (22B-F1). Approving a coaching request used to set no time and
   create no session: the request read "Approved" and nothing reached anyone's
   schedule. Overwatch GO on #2597: Q1 = A, an approval books a private session
   (a start defaulting to the preferred time, a length defaulting to 60 minutes,
   a required location) -- one transaction makes a capacity-1 class with the
   assigned coach, registers the athlete, and the approval's audit row names
   the class. A past start is refused. Q2 = A, a hold refuses the approval with
   the hold's words and the request stays pending.

   Route level: what the route reads, what it hands the transaction, and how
   it answers each outcome. That the transaction writes all or nothing is
   pinned against a real database in
   src/server/pilot/schedulerCancelClass.pg.test.ts. */
import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { guardianAthleteIds } from '@/src/server/pilot/guardianAccess';
import { requirePrincipal } from '@/src/server/pilot/http';
import { getSafetyGateDefinition, recordSafetyGateEvaluation } from '@/src/server/pilot/safetyGateMatrix';
import {
  approveCoachingRequestWithSession,
  getSchedulerClassById,
  getSchedulerCoachingRequestById,
  listSchedulerStore,
  registerForClassTransactionally,
  resolveSchedulerCoachingRequest,
  setSchedulerClassCover,
} from '@/src/server/pilot/schedulerDb';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/access', () => ({
  actorRunsClass: jest.requireActual('@/src/server/pilot/access').actorRunsClass,
  assertActorCanMarkClassAthlete: jest.fn(),
  assertActiveCoachAccount: jest.fn(async () => undefined),
  assertActorCanAccessAthlete: jest.fn(async () => undefined),
  assertAthleteBelongsToOrganization: jest.fn(),
  isOrganizationAdminRole: jest.fn((role: string) => role === 'organization_admin' || role === 'admin'),
  requireRole: jest.requireActual('@/src/server/pilot/access').requireRole,
}));

jest.mock('@/src/server/pilot/coachAthleteRoster', () => ({
  organizationActionableRoster: jest.fn(async () => [{ athlete_id: 'ath-1' }]),
}));

jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn() }));

jest.mock('@/src/server/pilot/guardianAccess', () => ({ guardianAthleteIds: jest.fn(async () => []) }));

jest.mock('@/src/server/pilot/schedulerDb', () => ({
  approveCoachingRequestWithSession: jest.fn(),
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
const mockGetRequest = getSchedulerCoachingRequestById as jest.Mock;
const mockApprove = approveCoachingRequestWithSession as jest.Mock;
const mockResolve = resolveSchedulerCoachingRequest as jest.Mock;
const mockAudit = writePilotAuditEvent as jest.Mock;
const mockGateDefinition = getSafetyGateDefinition as jest.Mock;
const mockRecordGate = recordSafetyGateEvaluation as jest.Mock;

function principal(role: string, overrides: Record<string, unknown> = {}): PilotPrincipal {
  return {
    accountId: 'acct-admin',
    role,
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'ppbf_local',
    ...overrides,
  } as PilotPrincipal;
}

const PENDING = {
  request_id: 'req-1',
  athlete_id: 'ath-1',
  requested_by_role: 'parent',
  requested_by_account_id: 'acct-parent',
  preferred_at: '2099-01-15T23:00:00.000Z',
  goals: 'Footwork',
  status: 'pending',
  assigned_coach_account_id: null,
  created_at: 'now',
  updated_at: 'now',
};

function post(body: Record<string, unknown>) {
  return POST(new NextRequest('http://localhost/api/pilot/scheduler', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  }));
}

// 6:00 pm at the gym on 15 Jan 2099 (EST, UTC-5): typed as the form sends it.
function approve(extra: Record<string, unknown> = {}) {
  return post({
    action: 'review_coaching_request',
    request_id: 'req-1',
    decision: 'approve',
    assigned_coach_account_id: 'acct-coach',
    start_at: '2099-01-15T18:00',
    location: 'Ring 2',
    ...extra,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRequirePrincipal.mockResolvedValue(principal('organization_admin'));
  mockGetRequest.mockResolvedValue(PENDING);
  mockApprove.mockResolvedValue({ outcome: 'approved', classId: 'class-x', registrationId: 'reg-x', membershipFlags: [] });
  mockResolve.mockResolvedValue(true);
  mockGateDefinition.mockResolvedValue({ gate_key: 'training_hold' });
});

describe('approving a coaching request books a private session (SCHED-1 22B-F1)', () => {
  test('the approval books a 60-minute capacity-1 session with the assigned coach, and the audit row names it', async () => {
    const response = await approve();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      request_id: 'req-1',
      status: 'approved',
      assigned_coach_account_id: 'acct-coach',
      class_id: 'class-x',
      membership_flags: [],
    });
    expect(mockApprove).toHaveBeenCalledTimes(1);
    const [args] = mockApprove.mock.calls[0];
    expect(args).toMatchObject({
      organizationId: 'org-1',
      requestId: 'req-1',
      assignedCoachAccountId: 'acct-coach',
      session: {
        title: 'Private session',
        start_at: '2099-01-15T23:00:00.000Z',
        end_at: '2099-01-16T00:00:00.000Z',
        location: 'Ring 2',
        scheduled_by_account_id: 'acct-admin',
      },
      // A staff booking: not parent-reviewed, as register_class records one.
      registration: {
        requested_by_role: 'organization_admin',
        requested_by_account_id: 'acct-admin',
        parent_reviewed: false,
      },
    });
    expect(typeof args.session.class_id).toBe('string');
    expect(args.session.class_id).not.toBe('');
    expect(typeof args.registration.registration_id).toBe('string');
    // The approval goes through the booking transaction only.
    expect(mockResolve).not.toHaveBeenCalled();

    // The audit row goes into the booking transaction (written there on its
    // client) and names the class and registration the transaction makes.
    expect(mockAudit).not.toHaveBeenCalled();
    expect(args.audit).toEqual({
      event_type: 'update',
      actor_account_id: 'acct-admin',
      actor_role: 'organization_admin',
      organization_id: 'org-1',
      entity_type: 'scheduler_coaching_request',
      entity_id: 'req-1',
      details: {
        action: 'coaching_request_approved',
        athlete_id: 'ath-1',
        assigned_coach_account_id: 'acct-coach',
        class_id: args.session.class_id,
        registration_id: args.registration.registration_id,
      },
      shadow_mirror: false,
    });
  });

  test('with no start given, the session starts at the preferred time', async () => {
    const response = await approve({ start_at: undefined });

    expect(response.status).toBe(200);
    expect(mockApprove.mock.calls[0][0].session).toMatchObject({
      start_at: '2099-01-15T23:00:00.000Z',
      end_at: '2099-01-16T00:00:00.000Z',
    });
  });

  test('a length the admin gives sets the end', async () => {
    const response = await approve({ length_minutes: 90 });

    expect(response.status).toBe(200);
    expect(mockApprove.mock.calls[0][0].session).toMatchObject({
      start_at: '2099-01-15T23:00:00.000Z',
      end_at: '2099-01-16T00:30:00.000Z',
    });
  });

  test.each([
    ['no location', { location: undefined }],
    ['a blank location', { location: '   ' }],
    ['a blank start', { start_at: '  ' }],
    ['a start that is not a time', { start_at: 'next tuesday' }],
    ['a zero length', { length_minutes: 0 }],
    ['a length past the bound', { length_minutes: 481 }],
    ['a fractional length', { length_minutes: 1.5 }],
    ['a length sent as text', { length_minutes: '60' }],
  ])('%s is refused with 400 and nothing is written', async (_name, extra) => {
    const response = await approve(extra);

    expect(response.status).toBe(400);
    expect(mockApprove).not.toHaveBeenCalled();
    expect(mockResolve).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a start that has passed is refused in plain words, and no audit row is written', async () => {
    mockApprove.mockResolvedValueOnce({ outcome: 'start_passed' });

    const response = await approve();

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'That start time has already passed. Choose a later time.' });
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a hold refuses the approval with the hold\'s words; the request is not resolved and no approval is audited', async () => {
    mockApprove.mockResolvedValueOnce({
      outcome: 'training_hold',
      holdId: 'hold-1',
      athleteExplanation: 'Rest until the doctor clears you.',
      liftConditionText: 'A note from your doctor.',
    });

    const response = await approve();

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: 'Training hold: registration is paused for this athlete',
      athlete_explanation: 'Rest until the doctor clears you.',
      lift_condition: 'A note from your doctor.',
    });
    expect(mockResolve).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
    // The blocked attempt is recorded the way register_class records one.
    expect(mockRecordGate).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: 'org-1',
      gateKey: 'training_hold',
      athleteId: 'ath-1',
      outcome: 'blocked',
      contextId: 'req-1',
      metadata: { hold_id: 'hold-1' },
    }));
  });

  test('a request resolved first is refused as already resolved, with no audit row', async () => {
    mockApprove.mockResolvedValueOnce({ outcome: 'not_pending' });

    const response = await approve();

    expect(response.status).toBe(400);
    expect(((await response.json()) as { error?: string }).error).toMatch(/already resolved/);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a decline books nothing and reads no session fields', async () => {
    const response = await post({ action: 'review_coaching_request', request_id: 'req-1', decision: 'decline' });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, request_id: 'req-1', status: 'declined' });
    expect(mockApprove).not.toHaveBeenCalled();
    expect(mockResolve).toHaveBeenCalledWith(expect.objectContaining({ status: 'declined', assignedCoachAccountId: null }));
    expect(mockAudit.mock.calls[0][0].details).toEqual({ action: 'coaching_request_declined', athlete_id: 'ath-1' });
  });

  test.each(['coach', 'parent', 'athlete'])('role %s still cannot approve, and nothing is booked', async (role) => {
    mockRequirePrincipal.mockResolvedValueOnce(principal(role, { accountId: 'acct-coach', athleteId: role === 'athlete' ? 'ath-1' : null }));

    const response = await approve();

    expect(response.status).toBe(403);
    expect(mockApprove).not.toHaveBeenCalled();
    expect(mockResolve).not.toHaveBeenCalled();
  });
});

/* Overwatch Q3 = A on #2597 (comment 7625727246): the session the approval
   books stays limited to the approved athlete and the approved coach. A class
   marked with its coaching request (a) takes no register_class, (b) reaches a
   family only for its own athlete, (c) takes no cover_class. (d), the public
   wall, is pinned against a real database in schedulerCancelClass.pg.test.ts. */
describe('a private session stays with the approved athlete and coach (Q3 = A)', () => {
  const PRIVATE = {
    class_id: 'class-private', title: 'Private session', start_at: '2099-01-15T23:00:00.000Z', end_at: '2099-01-16T00:00:00.000Z',
    location: 'Ring 2', capacity: 1, scheduled_by_account_id: 'acct-admin', coach_account_id: 'acct-coach', status: 'full',
    created_at: 'now', updated_at: 'now', coaching_request_id: 'req-1',
  };
  const ORDINARY = { ...PRIVATE, class_id: 'class-open', title: 'Youth Boxing', capacity: 16, status: 'open', coaching_request_id: null };
  const APPROVED = { ...PENDING, status: 'approved', assigned_coach_account_id: 'acct-coach' };
  const OTHER_REQUEST = { ...APPROVED, request_id: 'req-2', athlete_id: 'ath-2' };
  const OTHER_PRIVATE = { ...PRIVATE, class_id: 'class-private-2', coaching_request_id: 'req-2' };

  beforeEach(() => {
    (listSchedulerStore as jest.Mock).mockResolvedValue({
      classes: [PRIVATE, ORDINARY, OTHER_PRIVATE], registrations: [], coaching_requests: [APPROVED, OTHER_REQUEST], attendance: [],
    });
  });

  const classIds = async () => ((await (await GET(new NextRequest('http://localhost/api/pilot/scheduler'))).json()).classes as Array<{ class_id: string; coaching_request_id?: string | null }>);

  test('(b) a guardian sees their own athlete\'s private session, marked, and not another family\'s', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('parent', { accountId: 'acct-parent' }));
    (guardianAthleteIds as jest.Mock).mockResolvedValue(['ath-1']);

    const classes = await classIds();

    expect(classes.map((row) => [row.class_id, row.coaching_request_id])).toEqual([
      ['class-private', 'req-1'],
      ['class-open', null],
    ]);
  });

  test('(b) a guardian of two children sees each child\'s private session', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('parent', { accountId: 'acct-parent' }));
    (guardianAthleteIds as jest.Mock).mockResolvedValue(['ath-1', 'ath-2']);

    expect((await classIds()).map((row) => [row.class_id, row.coaching_request_id])).toEqual([
      ['class-private', 'req-1'],
      ['class-open', null],
      ['class-private-2', 'req-2'],
    ]);
  });

  test('(b) an athlete sees only their own private session; one with no athlete id sees none', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('athlete', { accountId: 'acct-ath-2', athleteId: 'ath-2' }));
    expect((await classIds()).map((row) => row.class_id)).toEqual(['class-open', 'class-private-2']);

    mockRequirePrincipal.mockResolvedValue(principal('athlete', { accountId: 'acct-nobody', athleteId: null }));
    expect((await classIds()).map((row) => row.class_id)).toEqual(['class-open']);
  });

  test('staff still read every class', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('organization_admin'));
    expect((await classIds()).map((row) => row.class_id)).toEqual(['class-private', 'class-open', 'class-private-2']);
  });

  test('(a) register_class on a private session is refused in words', async () => {
    mockRequirePrincipal.mockResolvedValue(principal('coach', { accountId: 'acct-coach-2' }));
    (registerForClassTransactionally as jest.Mock).mockResolvedValueOnce({ outcome: 'private_session', sessionAthleteId: 'ath-1' });

    const response = await post({ action: 'register_class', class_id: 'class-private', athlete_id: 'ath-1' });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'This is a private session. It takes no other bookings.' });
  });

  test('(a)(b) another family is refused as an unknown class would be; the session\'s own family hears the words', async () => {
    const register = async (athleteId: string, outcome: Record<string, unknown>) => {
      (registerForClassTransactionally as jest.Mock).mockResolvedValueOnce(outcome);
      const response = await post({ action: 'register_class', class_id: 'class-private', athlete_id: athleteId });
      return { status: response.status, body: await response.json() };
    };
    const privateOf = (athleteId: string) => ({ outcome: 'private_session', sessionAthleteId: athleteId });

    mockRequirePrincipal.mockResolvedValue(principal('parent', { accountId: 'acct-parent-2' }));
    (guardianAthleteIds as jest.Mock).mockResolvedValue(['ath-2']);
    const unknown = await register('ath-2', { outcome: 'class_not_found' });
    expect(unknown.status).toBe(400);
    expect(await register('ath-2', privateOf('ath-1'))).toEqual(unknown);

    mockRequirePrincipal.mockResolvedValue(principal('athlete', { accountId: 'acct-ath-2', athleteId: 'ath-2' }));
    expect(await register('ath-2', privateOf('ath-1'))).toEqual(await register('ath-2', { outcome: 'class_not_found' }));

    const words = { status: 409, body: { error: 'This is a private session. It takes no other bookings.' } };
    expect(await register('ath-2', privateOf('ath-2'))).toEqual(words);
    mockRequirePrincipal.mockResolvedValue(principal('parent', { accountId: 'acct-parent' }));
    (guardianAthleteIds as jest.Mock).mockResolvedValue(['ath-1', 'ath-2']);
    expect(await register('ath-2', privateOf('ath-1'))).toEqual(words);
  });

  test.each(['coach', 'organization_admin'])('(c) a %s cannot cover a private session; nothing is written', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal(role, { accountId: 'acct-coach-2' }));
    (getSchedulerClassById as jest.Mock).mockResolvedValueOnce(PRIVATE);

    const response = await post({ action: 'cover_class', class_id: 'class-private' });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'A private session keeps the coach the office assigned.' });
    expect(setSchedulerClassCover).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });
});
