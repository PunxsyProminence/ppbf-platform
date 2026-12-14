import { NextRequest } from 'next/server';

import { POST } from './route';
import { assertActiveCoachAccount } from '@/src/server/pilot/access';
import { ValidationError } from '@/src/server/pilot/errors';
import { requirePrincipal } from '@/src/server/pilot/http';
import {
  editSchedulerClass,
  getSchedulerClassById,
  listLatestClassCoverAudits,
} from '@/src/server/pilot/schedulerDb';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

/* CLASSEDIT-1 (12B-F11): the edit_class action of POST /api/pilot/scheduler.
   The decision itself (who may, what is refused) runs under the class lock in
   editSchedulerClass, pinned by schedulerEditClass.test.ts and, against a real
   database, schedulerEditClass.pg.test.ts. This suite pins the route: who
   reaches it, the checks create makes, the organization it asks in, what it
   passes down, the one audit row, and how each outcome is answered. */

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/access', () => ({
  ...jest.requireActual('@/src/server/pilot/access'),
  assertActiveCoachAccount: jest.fn(),
  isOrganizationAdminRole: jest.fn((role: string) => role === 'organization_admin' || role === 'admin'),
}));

jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn() }));

jest.mock('@/src/server/pilot/schedulerDb', () => ({
  editSchedulerClass: jest.fn(),
  getSchedulerClassById: jest.fn(),
  listLatestClassCoverAudits: jest.fn(),
}));

jest.mock('@/src/server/pilot/db', () => ({ query: jest.fn(), queryOne: jest.fn(), sanitizedSqlState: jest.fn() }));

const mockPrincipal = requirePrincipal as jest.Mock;
const mockEdit = editSchedulerClass as jest.Mock;
const mockGetClass = getSchedulerClassById as jest.Mock;
const mockCoverAudits = listLatestClassCoverAudits as jest.Mock;
const mockActiveCoach = assertActiveCoachAccount as jest.Mock;

const STORED = {
  class_id: 'class-1',
  title: 'Boxing basics',
  start_at: '2026-12-14 23:00:00+00',
  end_at: '2026-12-15 00:00:00+00',
  location: 'Main floor',
  capacity: 12,
  scheduled_by_account_id: 'acct-office',
  coach_account_id: 'acct-coach',
  status: 'open',
  created_at: '2026-12-01 12:00:00+00',
  updated_at: '2026-12-01 12:00:00+00',
  coaching_request_id: null,
};

// What the form was opened on, and what it sends: the gym-time strings the screen types.
const OPENED = {
  title: 'Boxing basics',
  start_at: '2026-12-14T18:00',
  end_at: '2026-12-14T19:00',
  location: 'Main floor',
  capacity: 12,
  coach_account_id: 'acct-coach',
};

function principal(role: string, accountId = 'acct-caller', organizationId = 'org-1'): PilotPrincipal {
  return {
    accountId,
    role,
    organizationId,
    athleteId: role === 'athlete' ? 'ath-1' : null,
    sessionToken: 'token',
    authProvider: 'ppbf_local',
  } as PilotPrincipal;
}

function edit(changes: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return POST(new NextRequest('http://localhost/api/pilot/scheduler', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'edit_class', class_id: 'class-1', ...OPENED, ...changes, opened: OPENED, ...extra }),
  }));
}

const EDITED = {
  outcome: 'edited',
  status: 'open',
  before: { location: 'Main floor' },
  after: { location: 'Ring two' },
  movedUp: [],
};

beforeEach(() => {
  mockGetClass.mockResolvedValue(STORED);
  mockCoverAudits.mockResolvedValue(new Map());
  mockActiveCoach.mockResolvedValue(undefined);
  mockEdit.mockResolvedValue(EDITED);
});

afterEach(() => jest.clearAllMocks());

describe('edit_class: who reaches it', () => {
  test.each(['athlete', 'parent', 'volunteer', 'staff'])('%s is refused before anything is read', async (role) => {
    mockPrincipal.mockResolvedValue(principal(role));
    const res = await edit({ location: 'Ring two' });
    expect(res.status).toBe(403);
    expect(mockGetClass).not.toHaveBeenCalled();
    expect(mockEdit).not.toHaveBeenCalled();
  });

  test('board is refused (aggregate-only)', async () => {
    mockPrincipal.mockResolvedValue(principal('board'));
    expect((await edit({ location: 'Ring two' })).status).toBe(403);
    expect(mockEdit).not.toHaveBeenCalled();
  });

  test.each([
    ['coach', { accountId: 'acct-caller', isOffice: false, isCoach: true }],
    ['organization_admin', { accountId: 'acct-caller', isOffice: true, isCoach: false }],
    ['admin', { accountId: 'acct-caller', isOffice: true, isCoach: false }],
  ])('%s reaches the decision as the cancel rule names it', async (role, actor) => {
    mockPrincipal.mockResolvedValue(principal(role));
    const res = await edit({ location: 'Ring two' });
    expect(res.status).toBe(200);
    expect(mockEdit).toHaveBeenCalledWith(expect.objectContaining({ actor }));
  });

  test("the class is read in the caller's own gym; another gym's class answers as missing", async () => {
    mockPrincipal.mockResolvedValue(principal('organization_admin', 'acct-caller', 'org-2'));
    mockGetClass.mockResolvedValue(null);
    const res = await edit({ location: 'Ring two' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Missing class record' });
    expect(mockGetClass).toHaveBeenCalledWith('org-2', 'class-1');
    expect(mockEdit).not.toHaveBeenCalled();
  });

  test('the edit is made in the caller\'s gym, with that class\'s cover audit', async () => {
    mockPrincipal.mockResolvedValue(principal('coach'));
    const cover = { covering_coach_account_id: 'acct-caller', created_at: '2026-12-13T10:00:00.000Z' };
    mockCoverAudits.mockResolvedValue(new Map([['class-1', cover]]));
    await edit({ location: 'Ring two' });
    expect(mockCoverAudits).toHaveBeenCalledWith('org-1', ['class-1']);
    expect(mockEdit).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: 'org-1', classId: 'class-1', coverAudit: cover,
    }));
  });
});

describe('edit_class: the checks create makes', () => {
  beforeEach(() => mockPrincipal.mockResolvedValue(principal('organization_admin')));

  test.each([
    // 37-F1 (PR d item 4): the class field words, the same as Create class.
    [{ title: ' ' }, 'Give the class a title.'],
    [{ location: '' }, 'Say where the class is.'],
    [{ start_at: '' }, 'Pick a start time.'],
    [{ start_at: 'soon' }, 'Pick a start time.'],
    [{ end_at: '' }, 'Pick an end time.'],
    [{ capacity: 0 }, 'Places must be a whole number from 1 to 200.'],
    [{ capacity: null }, 'Places must be a whole number from 1 to 200.'],
    [{ capacity: 201 }, 'Places must be a whole number from 1 to 200.'],
    [{ capacity: 2.5 }, 'Places must be a whole number from 1 to 200.'],
    [{ coach_account_id: '' }, 'Pick a coach.'],
    [{ end_at: '2026-12-14T18:00' }, 'The class must end after it starts.'],
  ])('%o is refused: %s', async (changes, message) => {
    const res = await edit(changes);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(message);
    expect(mockEdit).not.toHaveBeenCalled();
  });

  test('the values the form opened on are required', async () => {
    const res = await edit({}, { opened: { ...OPENED, title: undefined } });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('opened.title must be a non-empty string');
    expect(mockEdit).not.toHaveBeenCalled();
  });

  test('typed times are the gym clock, sent down as instants', async () => {
    await edit({ start_at: '2026-12-14T17:30' });
    const call = mockEdit.mock.calls[0][0];
    // 5:30 pm Eastern on a December day is 22:30 UTC.
    expect(call.next.start_at).toBe('2026-12-14T22:30:00.000Z');
    expect(call.opened.start_at).toBe('2026-12-14T23:00:00.000Z');
  });

  test('a new coach named by the office must be an active coach of the gym', async () => {
    mockActiveCoach.mockRejectedValue(new ValidationError('coach_account_id must name an active coach'));
    const res = await edit({ coach_account_id: 'acct-not-a-coach' });
    expect(res.status).toBe(400);
    expect(mockActiveCoach).toHaveBeenCalledWith('org-1', 'acct-not-a-coach', 'coach_account_id');
    expect(mockEdit).not.toHaveBeenCalled();
  });

  test('a coach the form did not open on is checked even when the stored row already names them', async () => {
    mockGetClass.mockResolvedValue({ ...STORED, coach_account_id: 'acct-coach-2' });
    await edit({ coach_account_id: 'acct-coach-2' });
    expect(mockActiveCoach).toHaveBeenCalledWith('org-1', 'acct-coach-2', 'coach_account_id');
  });

  test('the coach left as it is is not re-checked', async () => {
    await edit({ location: 'Ring two' });
    expect(mockActiveCoach).not.toHaveBeenCalled();
  });
});

describe('edit_class: how each outcome is answered', () => {
  beforeEach(() => mockPrincipal.mockResolvedValue(principal('organization_admin')));

  test('an edit answers changed, the status, and how many moved up from the waitlist', async () => {
    mockEdit.mockResolvedValue({ ...EDITED, status: 'open', movedUp: [
      { registrationId: 'reg-7', athleteId: 'ATH-7' }, { registrationId: 'reg-8', athleteId: 'ATH-8' },
    ] });
    const res = await edit({ capacity: 14 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, class_id: 'class-1', changed: true, status: 'open', moved_up: 2 });
  });

  test('a save that changes nothing answers changed: false', async () => {
    mockEdit.mockResolvedValue({ outcome: 'unchanged', status: 'open' });
    expect(await (await edit()).json()).toEqual({ ok: true, class_id: 'class-1', changed: false, status: 'open', moved_up: 0 });
  });

  test('the one audit row carries the old and new values and who moved up', async () => {
    await edit({ location: 'Ring two' });
    const { audit } = mockEdit.mock.calls[0][0];
    expect(audit({
      before: { location: 'Main floor' },
      after: { location: 'Ring two' },
      movedUp: [{ registrationId: 'reg-7', athleteId: 'ATH-7' }],
    })).toEqual({
      event_type: 'update',
      actor_account_id: 'acct-caller',
      actor_role: 'organization_admin',
      organization_id: 'org-1',
      entity_type: 'scheduler_class',
      entity_id: 'class-1',
      details: {
        action: 'edit_class',
        class_id: 'class-1',
        before: { location: 'Main floor' },
        after: { location: 'Ring two' },
        moved_up: [{ registration_id: 'reg-7', athlete_id: 'ATH-7' }],
      },
      shadow_mirror: false,
    });
  });

  test('changed since the form opened: 409 with the class as it is now', async () => {
    const current = { ...OPENED, start_at: '2026-12-14T22:00:00.000Z', end_at: '2026-12-14T23:00:00.000Z', title: 'Moved' };
    mockEdit.mockResolvedValue({ outcome: 'refused', refusal: 'changed', current });
    const res = await edit({ location: 'Ring two' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'This class was changed by someone else. Here it is now.',
      code: 'CLASS_CHANGED',
      class_id: 'class-1',
      current,
    });
  });

  test.each([
    [1, '1 athlete is registered. Capacity cannot be lower than that.'],
    [6, '6 athletes are registered. Capacity cannot be lower than that.'],
  ])('a capacity below %i registered is refused with the count', async (registered, message) => {
    mockEdit.mockResolvedValue({ outcome: 'refused', refusal: 'capacity_below', registered });
    const res = await edit({ capacity: 1 });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: message, code: 'CLASS_CAPACITY_BELOW_REGISTERED' });
  });

  test.each([
    ['cancelled', 400, 'This class was cancelled.'],
    ['ended', 400, 'This class has ended, so it can no longer be changed.'],
    ['started', 400, 'This class has already started, so only the office can change it now.'],
    ['attendance_taken', 400, 'Attendance has been taken for this class, so it can no longer be changed.'],
    ['session_tied', 400, 'A session is tied to this class, so its start and end cannot change.'],
    ['private_session_fields', 400, 'A private session keeps its title, capacity and coach. Only its start, end and place can change.'],
    ['not_class_coach', 403, "Only this class's coach, its cover coach or the office can change it."],
    ['cover_too_recent', 403, 'A cover taken in the last hour cannot change this class. Its coach or the office can.'],
    ['private_session_office', 403, 'Only the office can change a private session.'],
    ['coach_office_only', 403, 'Only the office can change who coaches a class.'],
    // 36-F4, App Overwatch's words on #2738.
    ['time_passed', 400, 'That time has already passed. Pick a later one.'],
    // PR d item 3: booking's limit.
    ['session_too_long', 400, 'A private session can be at most 480 minutes long.'],
  ])('%s answers %i with its reason', async (refusal, status, message) => {
    mockEdit.mockResolvedValue({ outcome: 'refused', refusal });
    const res = await edit({ location: 'Ring two' });
    expect(res.status).toBe(status);
    expect((await res.json()).error).toBe(message);
  });

  test('a class gone between the read and the lock answers as missing', async () => {
    mockEdit.mockResolvedValue({ outcome: 'not_found' });
    const res = await edit({ location: 'Ring two' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Missing class record' });
  });
});
