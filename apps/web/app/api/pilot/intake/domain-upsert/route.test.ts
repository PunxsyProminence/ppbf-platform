import { NextRequest } from 'next/server';

import { POST } from './route';
import { assertActiveParentAccount, assertActorCanAccessAthlete } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { withTransaction } from '@/src/server/pilot/db';
import { assertShadowAuthority } from '@/src/server/pilot/shadowAuthority';
import { emitShadowEvent } from '@/src/server/pilot/shadowEvents';
import { writeShadowTelemetryEvent } from '@/src/server/pilot/shadowTelemetry';
import { requirePrincipal } from '@/src/server/pilot/http';
import { createCoachObservation, createCoachObservationOnce, createReadiness, linkGuardianAthlete, upsertGuardian, upsertWaiver } from '@/src/server/pilot/intake';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { ConflictError } from '@/src/server/pilot/errors';
import { GuardianLinkEndedError } from '@/src/server/pilot/guardianAccess';

// The register reconciliation (Wave 9) found this route's coach_note write
// path -- module 002 Raw Observation Intake -- carrying a role gate, athlete
// access check, and org-scoped write with NO test pinning any of it. These
// close that gap: the observation files under the calling coach in their own
// organization, a forbidden role never reaches the write, and the athlete
// access check runs before anything is stored.

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/access', () => {
  const actual = jest.requireActual('@/src/server/pilot/access');
  return { ...actual, assertActorCanAccessAthlete: jest.fn(), assertActiveParentAccount: jest.fn() };
});

// The route runs its writes inside withTransaction. No database exists in this
// suite, so the transaction is stood in for by a function that hands the
// callback a marker client -- which lets each test below assert that a writer
// was given THE TRANSACTION'S client rather than left on the pool. Whether a
// rollback really removes the rows is a question only a real database can
// answer; intakeDomainUpsertAtomic.pg.test.ts asks it.
const TX_CLIENT = { marker: 'transaction-client' };
jest.mock('@/src/server/pilot/db', () => {
  const actual = jest.requireActual('@/src/server/pilot/db');
  return { ...actual, withTransaction: jest.fn() };
});

jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn() }));
jest.mock('@/src/server/pilot/shadowEvents', () => ({ emitShadowEvent: jest.fn() }));
jest.mock('@/src/server/pilot/shadowTelemetry', () => ({ writeShadowTelemetryEvent: jest.fn() }));
jest.mock('@/src/server/pilot/shadowAuthority', () => {
  const actual = jest.requireActual('@/src/server/pilot/shadowAuthority');
  return { ...actual, assertShadowAuthority: jest.fn() };
});

jest.mock('@/src/server/pilot/intake', () => {
  const actual = jest.requireActual('@/src/server/pilot/intake');
  return {
    ...actual,
    createCoachObservation: jest.fn(),
    createCoachObservationOnce: jest.fn(),
    upsertGuardian: jest.fn(),
    linkGuardianAthlete: jest.fn(),
    createReadiness: jest.fn(),
    upsertWaiver: jest.fn(),
  };
});

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockWithTransaction = withTransaction as jest.Mock;
const mockShadowEvent = emitShadowEvent as jest.Mock;
const mockTelemetry = writeShadowTelemetryEvent as jest.Mock;
const mockAuthority = assertShadowAuthority as jest.Mock;

beforeEach(() => {
  mockWithTransaction.mockImplementation(async (fn: (client: unknown) => Promise<unknown>) => fn(TX_CLIENT));
});
const mockAccess = assertActorCanAccessAthlete as jest.Mock;
const mockCreate = createCoachObservation as jest.Mock;
const mockCreateOnce = createCoachObservationOnce as jest.Mock;
const mockCreateReadiness = createReadiness as jest.Mock;
const mockAudit = writePilotAuditEvent as jest.Mock;
const mockAssertActiveParent = assertActiveParentAccount as jest.Mock;
const mockUpsertGuardian = upsertGuardian as jest.Mock;
const mockLinkGuardianAthlete = linkGuardianAthlete as jest.Mock;
const mockUpsertWaiver = upsertWaiver as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
});

function principal(overrides: Partial<PilotPrincipal>): PilotPrincipal {
  return {
    accountId: 'acct-coach-1',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: undefined,
    sessionToken: 'token',
    authProvider: 'microsoft',
    ...overrides,
  } as PilotPrincipal;
}

const postRequest = (body: Record<string, unknown>) =>
  new NextRequest('http://localhost/api/pilot/intake/domain-upsert', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const COACH_NOTE_BODY = {
  entity_type: 'coach_note',
  athlete_id: 'ath-1',
  payload: { note_type: 'floor_observation', note_text: 'Working left hook off the jab.' },
};

test('a coach observation files under the calling coach in their own organization', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockCreate.mockResolvedValue('note-1');

  const response = await POST(postRequest(COACH_NOTE_BODY));
  const payload = await response.json();

  expect(response.status).toBe(200);
  expect(payload).toMatchObject({ ok: true, entity_type: 'coach_note', entity_id: 'note-1' });
  expect(mockCreate).toHaveBeenCalledWith({
    // The author's role is recorded at write time rather than re-derived from
    // the account on every read, so this note keeps reading as a coach's even
    // if that account's role changes later.
    authorRole: 'coach',
    organizationId: 'org-1',
    athleteId: 'ath-1',
    coachAccountId: 'acct-coach-1',
    noteType: 'floor_observation',
    noteText: 'Working left hook off the jab.',
  }, TX_CLIENT);
  expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
    entity_type: 'intake_coach_note',
    organization_id: 'org-1',
    actor_account_id: 'acct-coach-1',
    // Exactly the athlete: only a waiver adds its type and status (#1526).
    details: { athlete_id: 'ath-1' },
  }), TX_CLIENT);
});

test('a parent cannot write an observation about a child -- the role gate runs before anything', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'parent' }));

  const response = await POST(postRequest(COACH_NOTE_BODY));

  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(mockCreate).not.toHaveBeenCalled();
  expect(mockAudit).not.toHaveBeenCalled();
});

test('an athlete the actor cannot access is refused before the write', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockAccess.mockRejectedValue(Object.assign(new Error('Not found'), { status: 404 }));

  const response = await POST(postRequest({ ...COACH_NOTE_BODY, athlete_id: 'ath-other-org' }));

  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(mockCreate).not.toHaveBeenCalled();
});

test('a missing payload is a 400-class refusal, not a write of empty strings', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));

  const response = await POST(postRequest({ entity_type: 'coach_note', athlete_id: 'ath-1' }));

  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(mockCreate).not.toHaveBeenCalled();
});

// FC-06: a message to the athlete is read on their Dashboard (and, under 18,
// by their guardians), so an empty one or one past 4000 characters -- the
// limit parent/observations holds a guardian's note to -- is refused before
// anything is written.
describe('a message to the athlete is held to some text, up to 4000 characters', () => {
  const athleteMessage = (noteText: string) => ({
    entity_type: 'coach_note',
    athlete_id: 'ath-1',
    payload: { note_type: 'athlete_message', note_text: noteText },
  });

  beforeEach(() => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockAccess.mockResolvedValue(undefined);
    mockCreate.mockResolvedValue('note-1');
  });

  test.each([
    ['empty', ''],
    ['whitespace only', '   \n\t  '],
    ['4001 characters', 'a'.repeat(4001)],
  ])('%s is a 400 and nothing is written', async (_label, noteText) => {
    const response = await POST(postRequest(athleteMessage(noteText)));

    expect(response.status).toBe(400);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('exactly 4000 characters is written', async () => {
    const response = await POST(postRequest(athleteMessage('a'.repeat(4000))));

    expect(response.status).toBe(200);
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({
      noteType: 'athlete_message',
      noteText: 'a'.repeat(4000),
    }), TX_CLIENT);
  });
});

// A guardian_link write attaches an account to an athlete's guardian_links,
// which grants that account ongoing read access to the athlete's training
// holds, safety-gate outcomes, and staff messages (via guardianAthleteIds).
// A prior version of this branch admitted any caller allowed by the route's
// top-level role gate (organization_admin OR coach) and never validated the
// account_id at all -- a coach with legitimate standing on one athlete could
// attach any account in the organization as that athlete's guardian. These
// pin the fix: the branch now requires organization_admin, and validates
// account_id (when supplied) names a real, active, same-organization parent.

const GUARDIAN_LINK_BODY = {
  entity_type: 'guardian_link',
  athlete_id: 'ath-1',
  payload: { parent_id: 'parent-1', account_id: 'acct-parent-1' },
};

test('a coach cannot attach a guardian -- no shipped coach workflow needs this, and it would grant read access to the child’s safety data', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'coach' }));

  const response = await POST(postRequest(GUARDIAN_LINK_BODY));

  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(mockAssertActiveParent).not.toHaveBeenCalled();
  expect(mockUpsertGuardian).not.toHaveBeenCalled();
  expect(mockLinkGuardianAthlete).not.toHaveBeenCalled();
});

test('an organization_admin attaching a guardian must name a real parent account in this organization', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'organization_admin', accountId: 'acct-admin-1' }));
  mockAccess.mockResolvedValue(undefined);
  mockAssertActiveParent.mockResolvedValue(undefined);
  mockUpsertGuardian.mockResolvedValue(undefined);
  mockLinkGuardianAthlete.mockResolvedValue(undefined);

  const response = await POST(postRequest(GUARDIAN_LINK_BODY));
  const payload = await response.json();

  expect(response.status).toBe(200);
  expect(payload).toMatchObject({ ok: true, entity_type: 'guardian_link' });
  expect(mockAssertActiveParent).toHaveBeenCalledWith('org-1', 'acct-parent-1', 'account_id');
  expect(mockUpsertGuardian).toHaveBeenCalledWith(expect.objectContaining({
    organizationId: 'org-1',
    parentId: 'parent-1',
    accountId: 'acct-parent-1',
  }), TX_CLIENT);
  expect(mockLinkGuardianAthlete).toHaveBeenCalledWith(expect.objectContaining({
    organizationId: 'org-1',
    parentId: 'parent-1',
    athleteId: 'ath-1',
  }), TX_CLIENT);
});

test('an organization_admin cannot attach an account that is not an active parent in this organization', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'organization_admin', accountId: 'acct-admin-1' }));
  mockAccess.mockResolvedValue(undefined);
  mockAssertActiveParent.mockRejectedValue(new Error('Missing account_id: must be an active parent account in this organization'));

  const response = await POST(postRequest(GUARDIAN_LINK_BODY));

  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(mockUpsertGuardian).not.toHaveBeenCalled();
  expect(mockLinkGuardianAthlete).not.toHaveBeenCalled();
});

test('a guardian_link write with no account_id skips account validation but still requires organization_admin', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'organization_admin', accountId: 'acct-admin-1' }));
  mockAccess.mockResolvedValue(undefined);
  mockUpsertGuardian.mockResolvedValue(undefined);
  mockLinkGuardianAthlete.mockResolvedValue(undefined);

  const response = await POST(postRequest({
    entity_type: 'guardian_link',
    athlete_id: 'ath-1',
    payload: { parent_id: 'parent-1' },
  }));

  expect(response.status).toBe(200);
  expect(mockAssertActiveParent).not.toHaveBeenCalled();
  expect(mockUpsertGuardian).toHaveBeenCalledWith(expect.objectContaining({ accountId: undefined }), TX_CLIENT);
});

// Lane GA: the paper-only guardian add on an athlete who is 18 or over.
// linkGuardianAthlete refuses inside the transaction (its own tests and
// intakeDomainUpsertAtomic.pg.test.ts prove the read and the rollback); this
// pins what the route does with that refusal.
test('a guardian_link to an athlete 18 or over answers 403 GUARDIAN_LINK_ENDED, and nothing after it is written', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'organization_admin', accountId: 'acct-admin-1' }));
  mockAccess.mockResolvedValue(undefined);
  mockUpsertGuardian.mockResolvedValue(undefined);
  mockLinkGuardianAthlete.mockRejectedValue(new GuardianLinkEndedError());

  const response = await POST(postRequest({
    entity_type: 'guardian_link',
    athlete_id: 'ath-1',
    payload: { parent_id: 'parent-1', full_name: 'Paper Guardian' },
  }));

  expect(response.status).toBe(403);
  await expect(response.json()).resolves.toEqual({
    error: 'Forbidden: this athlete is 18 or older; guardian access has ended',
    code: 'GUARDIAN_LINK_ENDED',
  });
  // The guardian record write is on the same transaction client, so the
  // refusal rolls it back; no audit row, shadow event or metric follows.
  expect(mockUpsertGuardian).toHaveBeenCalledWith(expect.anything(), TX_CLIENT);
  expect(mockLinkGuardianAthlete).toHaveBeenCalledWith(expect.anything(), TX_CLIENT);
  expect(mockAudit).not.toHaveBeenCalled();
  expect(mockShadowEvent).not.toHaveBeenCalled();
  expect(mockTelemetry).not.toHaveBeenCalled();
});

// CL-B8. A missing full_name used to reach upsertGuardian as the literal
// 'Guardian', which then replaced the real name on file. An omitted name is
// now passed as omitted, and upsertGuardian keeps the existing one.
test('a guardian_link write with no full_name does not invent one', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'organization_admin', accountId: 'acct-admin-1' }));
  mockAccess.mockResolvedValue(undefined);
  mockAssertActiveParent.mockResolvedValue(undefined);
  mockUpsertGuardian.mockResolvedValue(undefined);
  mockLinkGuardianAthlete.mockResolvedValue(undefined);

  for (const fullName of [undefined, '', '   ']) {
    mockUpsertGuardian.mockClear();
    const response = await POST(postRequest({
      ...GUARDIAN_LINK_BODY,
      payload: { ...GUARDIAN_LINK_BODY.payload, ...(fullName === undefined ? {} : { full_name: fullName }) },
    }));

    expect(response.status).toBe(200);
    expect(mockUpsertGuardian).toHaveBeenCalledTimes(1);
    expect(mockUpsertGuardian.mock.calls[0][0].fullName).toBeUndefined();
  }
});

test('a supplied full_name is passed through, trimmed', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'organization_admin', accountId: 'acct-admin-1' }));
  mockAccess.mockResolvedValue(undefined);
  mockAssertActiveParent.mockResolvedValue(undefined);
  mockUpsertGuardian.mockResolvedValue(undefined);
  mockLinkGuardianAthlete.mockResolvedValue(undefined);

  await POST(postRequest({
    ...GUARDIAN_LINK_BODY,
    payload: { ...GUARDIAN_LINK_BODY.payload, full_name: '  Pat Example ' },
  }));

  expect(mockUpsertGuardian).toHaveBeenCalledWith(expect.objectContaining({ fullName: 'Pat Example' }), TX_CLIENT);
});

// Naming an existing guardian record with a different login is refused by
// upsertGuardian (proved against a real database in guardianUpsert.pg.test.ts).
// This pins what the route does with that refusal: the admin sees a 409 that
// names the conflict, and the athlete is NOT linked to the guardian record.
test('a guardian record already linked to another login is refused with a 409, and no link is made', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({ role: 'organization_admin', accountId: 'acct-admin-1' }));
  mockAccess.mockResolvedValue(undefined);
  mockAssertActiveParent.mockResolvedValue(undefined);
  mockUpsertGuardian.mockRejectedValueOnce(new ConflictError(
    'Conflict: guardian record "parent-1" is already linked to another login account, not "acct-parent-1".',
    'GUARDIAN_ACCOUNT_CONFLICT',
  ));

  const response = await POST(postRequest(GUARDIAN_LINK_BODY));
  const payload = await response.json();

  expect(response.status).toBe(409);
  expect(String(payload.error)).toMatch(/already linked to another login account/);
  expect(mockLinkGuardianAthlete).not.toHaveBeenCalled();
  expect(mockAudit).not.toHaveBeenCalled();
});

// pilot.readiness.score is a NOT NULL column a coach-facing triage board
// (readinessBoard.ts) reads as ground truth. A missing or non-numeric score
// used to be silently coerced to a stored 0 via Number(value || 0) -- a
// fabricated "adjust the plan" reading for an athlete nobody measured. These
// pin the refusal instead.
const READINESS_BODY = {
  entity_type: 'readiness',
  athlete_id: 'ath-1',
  payload: { score: 6.5, category: 'general', measured_at: '2026-08-17T12:00:00Z' },
};

test('a readiness score is stored as the number given, not coerced or defaulted', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  // afterEach only clears call history, not implementations (jest.clearAllMocks,
  // not resetAllMocks) -- an earlier test's mockAccess.mockRejectedValue would
  // otherwise leak forward and turn this into a false 404. Each test below
  // arranges its own precondition rather than trusting file order.
  mockAccess.mockResolvedValue(undefined);
  mockCreateReadiness.mockResolvedValue('readiness-1');

  const response = await POST(postRequest(READINESS_BODY));
  const payload = await response.json();

  expect(response.status).toBe(200);
  expect(payload).toMatchObject({ ok: true, entity_type: 'readiness', entity_id: 'readiness-1' });
  expect(mockCreateReadiness).toHaveBeenCalledWith({
    organizationId: 'org-1',
    athleteId: 'ath-1',
    score: 6.5,
    category: 'general',
    measuredAt: '2026-08-17T12:00:00Z',
    method: 'staff_entered_intake',
    recordedByAccountId: 'acct-coach-1',
  }, TX_CLIENT);
});

test('a missing readiness score is refused, never fabricated as 0', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockAccess.mockResolvedValue(undefined);

  const response = await POST(
    postRequest({ ...READINESS_BODY, payload: { category: 'general', measured_at: '2026-08-17T12:00:00Z' } }),
  );
  const payload = await response.json();

  expect(response.status).toBe(400);
  expect(String(payload.error)).toMatch(/Unsupported payload\.score/);
  expect(mockCreateReadiness).not.toHaveBeenCalled();
});

test('a non-numeric readiness score is refused, never coerced by Number()', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockAccess.mockResolvedValue(undefined);

  const response = await POST(
    postRequest({ ...READINESS_BODY, payload: { ...READINESS_BODY.payload, score: 'not-a-number' } }),
  );
  const payload = await response.json();

  expect(response.status).toBe(400);
  expect(String(payload.error)).toMatch(/Unsupported payload\.score/);
  expect(mockCreateReadiness).not.toHaveBeenCalled();
});

test('a zero readiness score is a real, legitimate reading -- accepted, not mistaken for absence', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockAccess.mockResolvedValue(undefined);
  mockCreateReadiness.mockResolvedValue('readiness-2');

  const response = await POST(postRequest({ ...READINESS_BODY, payload: { ...READINESS_BODY.payload, score: 0 } }));

  expect(response.status).toBe(200);
  expect(mockCreateReadiness).toHaveBeenCalledWith(expect.objectContaining({ score: 0 }), TX_CLIENT);
});

// ---------------------------------------------------------------------------
// automation_mode is the second of the two unchecked assertShadowAuthority
// call sites named in shadow/medical-status/route.ts's header.
//
// The value was taken straight off the body, typed ShadowAutomationMode by an
// `as` cast that proves nothing at runtime, and handed to the authority
// decider -- whose automatic-actor refusals all compare `=== 'automatic'` --
// before being persisted verbatim into pilot.shadow_authority_checks,
// pilot.shadow_events and pilot.shadow_telemetry_events, none of which carry a
// CHECK on the column. So an unrecognised value was both a gate that never
// fired and an audit vocabulary a caller could write anything into.

const INVALID_AUTOMATION_MODES: Array<[string, unknown]> = [
  ['a cased near-miss', 'Automatic'],
  ['an upper-cased near-miss', 'AUTOMATIC'],
  ['a padded near-miss', ' automatic '],
  ['an unknown word', 'supervised'],
  ['an empty string', ''],
  ['an object', { mode: 'manual' }],
  ['an array', ['manual']],
  ['a number', 1],
  ['a boolean', false],
];

describe('automation_mode is held to the closed vocabulary', () => {
  // A table-driven guard over an empty list passes without running.
  test('the invalid-mode table is not empty', () => {
    expect(INVALID_AUTOMATION_MODES.length).toBeGreaterThan(0);
  });

  test.each(INVALID_AUTOMATION_MODES)('%s automation_mode is refused before the write', async (_label, mode) => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockAccess.mockResolvedValue(undefined);
    mockCreate.mockResolvedValue('note-1');

    const response = await POST(postRequest({ ...COACH_NOTE_BODY, automation_mode: mode }));

    expect(response.status).toBe(400);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test.each(['automatic', 'assisted', 'manual'])('the vocabulary value %p is accepted', async (mode) => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockAccess.mockResolvedValue(undefined);
    mockCreate.mockResolvedValue('note-1');

    const response = await POST(postRequest({ ...COACH_NOTE_BODY, automation_mode: mode }));

    expect(response.status).toBe(200);
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  test('an omitted automation_mode still defaults to assisted', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockAccess.mockResolvedValue(undefined);
    mockCreate.mockResolvedValue('note-1');

    const response = await POST(postRequest(COACH_NOTE_BODY));

    expect(response.status).toBe(200);
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });
});

/* pilot_waivers_status_check holds pilot.waivers.status to four values. This
   route used to store asString(payload.status, 'signed') -- any string a
   caller sent, and 'signed' for null or a number. The constraint would turn
   that into a raw 500; the route checks first and answers 400 instead. */
describe('a waiver status is held to the vocabulary before it is written', () => {
  const WAIVER_BODY = {
    entity_type: 'waiver',
    athlete_id: 'ath-1',
    payload: {
      waiver_type: 'travel',
      signed_by_name: 'Pat Guardian',
      signed_by_role: 'guardian',
      signed_at: '2026-09-29T12:00:00.000Z',
      consent_version: 'v1',
    },
  };

  beforeEach(() => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockAccess.mockResolvedValue(undefined);
    mockUpsertWaiver.mockResolvedValue('waiver-1');
  });

  test.each(['signed', 'declined', 'withdrawn', 'missing'])('%p is written as given', async (status) => {
    const response = await POST(postRequest({ ...WAIVER_BODY, payload: { ...WAIVER_BODY.payload, status } }));

    expect(response.status).toBe(200);
    expect(mockUpsertWaiver).toHaveBeenCalledWith(expect.objectContaining({ status }), TX_CLIENT);
  });

  test('an omitted status still defaults to signed', async () => {
    const response = await POST(postRequest(WAIVER_BODY));

    expect(response.status).toBe(200);
    expect(mockUpsertWaiver).toHaveBeenCalledWith(expect.objectContaining({ status: 'signed' }), TX_CLIENT);
  });

  test.each([
    ['padded and capitalised', ' Signed '],
    ['upper case', 'SIGNED'],
    ['outside the vocabulary', 'pending'],
    ['empty', ''],
    ['null', null],
    ['a number', 1],
  ])('a status that is %s is refused 400 and nothing is written', async (_label, status) => {
    const response = await POST(postRequest({ ...WAIVER_BODY, payload: { ...WAIVER_BODY.payload, status } }));
    const payload = await response.json();

    expect(response.status).toBe(400);
    expect(String(payload.error)).toMatch(/^Unsupported payload\.status/);
    expect(mockUpsertWaiver).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });
});

describe('the record and its three accounting rows are one transaction', () => {
  test('all four writes are handed the transaction client, in one transaction', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockCreate.mockResolvedValue('note-1');

    const response = await POST(postRequest(COACH_NOTE_BODY));

    expect(response.status).toBe(200);
    expect(mockWithTransaction).toHaveBeenCalledTimes(1);
    for (const writer of [mockCreate, mockAudit, mockShadowEvent, mockTelemetry]) {
      expect(writer).toHaveBeenCalledTimes(1);
      expect(writer.mock.calls[0][1]).toBe(TX_CLIENT);
    }
  });

  test.each([
    ['the audit row', mockAudit],
    ['the shadow event', mockShadowEvent],
    ['the metric', mockTelemetry],
  ])('a failure on %s is thrown INSIDE the transaction, so it is rolled back rather than swallowed', async (_name, writer) => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockCreate.mockResolvedValue('note-1');
    (writer as jest.Mock).mockRejectedValueOnce(new Error('connection terminated unexpectedly'));
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const response = await POST(postRequest(COACH_NOTE_BODY));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Internal server error' });
    // The rejection reached withTransaction's callback, which is what makes
    // it roll back: a writer awaited after the callback returned would not.
    await expect(mockWithTransaction.mock.results[0].value).rejects.toThrow('connection terminated unexpectedly');
    errorSpy.mockRestore();
  });

  test('a refused request opens no transaction, and its authority check has already been recorded', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({}));
    mockAccess.mockRejectedValueOnce(new Error('Forbidden: coach not assigned to athlete'));

    const response = await POST(postRequest(COACH_NOTE_BODY));

    expect(response.status).toBe(403);
    expect(mockAuthority).toHaveBeenCalledTimes(1);
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  test('the guardian account read happens before the transaction opens, never while holding its connection', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'organization_admin', accountId: 'acct-admin-1' }));
    const order: string[] = [];
    mockAssertActiveParent.mockImplementationOnce(async () => { order.push('account-read'); });
    mockWithTransaction.mockImplementationOnce(async (fn: (client: unknown) => Promise<unknown>) => {
      order.push('transaction');
      return fn(TX_CLIENT);
    });

    const response = await POST(postRequest({
      entity_type: 'guardian_link',
      athlete_id: 'ath-1',
      payload: { parent_id: 'par-1', account_id: 'acct-parent-1', full_name: 'Pat Parent' },
    }));

    expect(response.status).toBe(200);
    expect(order).toEqual(['account-read', 'transaction']);
  });
});

/* Jason 2026-10-07, OD-2026-10-07-009 "Remove it, send to consent screen".
   The register page stopped offering photo_media; this is the server saying
   the same thing, so a direct API call cannot file a media "consent" that
   names no guardian and that no media gate reads. */
describe('photo and media consent is refused on the general register', () => {
  beforeEach(() => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'organization_admin', accountId: 'acct-admin-1' }));
    mockAccess.mockResolvedValue(undefined);
    mockUpsertWaiver.mockResolvedValue('waiver-1');
  });

  test('a photo_media waiver is a 400 pointing at the consent desk, and nothing is written', async () => {
    const response = await POST(postRequest({
      entity_type: 'waiver',
      athlete_id: 'ath-1',
      payload: { waiver_type: 'photo_media', signed_by_name: 'Pat Guardian', status: 'signed' },
    }));
    const payload = await response.json();

    expect(response.status).toBe(400);
    expect(String(payload.error)).toMatch(/^Unsupported waiver_type: photo and media consent is recorded guardian by guardian/);
    expect(String(payload.error)).toContain('/admin/athlete-consent');
    expect(mockUpsertWaiver).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('the other register types are still written', async () => {
    for (const waiverType of ['general', 'medical_release', 'travel']) {
      mockUpsertWaiver.mockClear();
      const response = await POST(postRequest({
        entity_type: 'waiver',
        athlete_id: 'ath-1',
        payload: { waiver_type: waiverType, signed_by_name: 'Pat Guardian' },
      }));
      expect(response.status).toBe(200);
      expect(mockUpsertWaiver).toHaveBeenCalledWith(expect.objectContaining({ waiverType }), TX_CLIENT);
    }
  });
});

/*
 * THE OFFICE RECORDS A PAPER WAIVER (Jason 2026-10-12, OD-2026-10-12-009;
 * Overwatch GO on #1526, Q1 A). /admin/waiver-status posts here. An
 * organization admin writes in their own gym, recorded as the account that
 * typed it, with an audit event; another gym's athlete, an athlete and a
 * parent are refused before anything is written. Coaches keep this path, as
 * they had it (Q1 A).
 */
describe('recording a paper waiver from Waiver Compliance (#1526)', () => {
  const RECORD = {
    entity_type: 'waiver',
    athlete_id: 'ath-1',
    payload: {
      waiver_type: 'medical_release',
      status: 'signed',
      signed_by_name: 'Pat T.',
      signed_by_role: 'guardian',
      signed_at: '2026-10-01T12:00:00.000Z',
      consent_version: 'v1',
      notes: '',
    },
  };

  beforeEach(() => {
    mockAccess.mockResolvedValue(undefined);
    mockUpsertWaiver.mockResolvedValue('waiver-9');
  });

  test.each(['signed', 'withdrawn'])('an organization admin records %s in their own gym, as themself, with an audit event', async (status) => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'organization_admin', accountId: 'acct-admin-1' }));

    const response = await POST(postRequest({ ...RECORD, payload: { ...RECORD.payload, status } }));

    expect(response.status).toBe(200);
    expect(mockUpsertWaiver).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: 'org-1',
      athleteId: 'ath-1',
      waiverType: 'medical_release',
      status,
      signedByName: 'Pat T.',
      recordedByAccountId: 'acct-admin-1',
    }), TX_CLIENT);
    // The trail says which waiver and what it now says: a recording and a
    // withdrawal read apart without a join.
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      organization_id: 'org-1',
      actor_account_id: 'acct-admin-1',
      entity_type: 'intake_waiver',
      details: { athlete_id: 'ath-1', waiver_type: 'medical_release', status },
    }), TX_CLIENT);
  });

  // The refusal itself is assertActorCanAccessAthlete's (pinned on Postgres,
  // e.g. softDeletedAthleteAccess.pg.test.ts); what this pins is that the
  // waiver write waits for it and writes nothing when it refuses.
  test("when the athlete gate refuses (another gym's athlete), nothing is written and nothing is audited", async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: 'organization_admin', accountId: 'acct-admin-1' }));
    mockAccess.mockRejectedValue(new Error('Forbidden: athlete does not belong to organization'));

    const response = await POST(postRequest({ ...RECORD, athlete_id: 'ath-other-gym' }));

    expect(response.status).toBe(403);
    expect(mockUpsertWaiver).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test.each(['athlete', 'parent'])('a %s cannot record a waiver', async (role) => {
    mockRequirePrincipal.mockResolvedValue(principal({ role: role as PilotPrincipal['role'] }));

    const response = await POST(postRequest(RECORD));

    expect(response.status).toBe(403);
    expect(mockUpsertWaiver).not.toHaveBeenCalled();
  });
});

// LOSTREPLY-1 (23B-F6): a coach message re-sent after a lost reply is one record.
const NOTE_ID = '3f2b8a54-6a1e-4d0f-9d51-0c4f0a1b2c3d';
const MESSAGE_BODY = {
  entity_type: 'coach_note',
  athlete_id: 'ath-1',
  payload: { note_type: 'athlete_message', note_text: 'Great work.', note_id: NOTE_ID },
};

test('LOSTREPLY-1 a message with a note_id is written once under that id, with its audit row', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockCreateOnce.mockResolvedValue({ noteId: NOTE_ID, replayed: false });

  const response = await POST(postRequest(MESSAGE_BODY));
  expect(await response.json()).toMatchObject({ ok: true, entity_id: NOTE_ID });
  expect(mockCreateOnce).toHaveBeenCalledWith(expect.objectContaining({ noteId: NOTE_ID, coachAccountId: 'acct-coach-1' }), TX_CLIENT);
  expect(mockCreate).not.toHaveBeenCalled();
  expect(mockAudit).toHaveBeenCalledTimes(1);
});

test('LOSTREPLY-1 the same note_id sent again answers the same and writes no second audit, shadow or metric row', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockCreateOnce.mockResolvedValue({ noteId: NOTE_ID, replayed: true });

  const response = await POST(postRequest(MESSAGE_BODY));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, entity_id: NOTE_ID, athlete_id: 'ath-1' });
  expect(mockAudit).not.toHaveBeenCalled();
  expect(mockShadowEvent).not.toHaveBeenCalled();
  expect(mockTelemetry).not.toHaveBeenCalled();
});

test('LOSTREPLY-1 a note_id used for a different message is refused, nothing else written', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockCreateOnce.mockRejectedValue(new ConflictError('That message id is already used for a different message. Try the send again.'));

  const response = await POST(postRequest(MESSAGE_BODY));
  expect(response.status).toBe(409);
  expect(mockAudit).not.toHaveBeenCalled();
});

test('LOSTREPLY-1 a note_id that is not a UUID is refused before any write', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));

  const response = await POST(postRequest({ ...MESSAGE_BODY, payload: { ...MESSAGE_BODY.payload, note_id: 'not-a-uuid' } }));
  expect(response.status).toBe(400);
  expect(mockCreateOnce).not.toHaveBeenCalled();
  expect(mockCreate).not.toHaveBeenCalled();
});

test('LOSTREPLY-1 a message with no note_id still takes the old path', async () => {
  mockRequirePrincipal.mockResolvedValue(principal({}));
  mockCreate.mockResolvedValue('note-9');

  await POST(postRequest({ ...MESSAGE_BODY, payload: { note_type: 'athlete_message', note_text: 'Hi.' } }));
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(mockCreateOnce).not.toHaveBeenCalled();
});
