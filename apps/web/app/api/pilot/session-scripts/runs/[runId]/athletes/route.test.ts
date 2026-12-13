import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import { requirePrincipal } from '@/src/server/pilot/http';
import {
  listPresentAthletes,
  setRunAthletePresent,
  staffPermittedAthletes,
} from '@/src/server/pilot/sessionRunAthletes';
import type { PilotRole } from '@/src/server/pilot/contracts';

// Who is in a session (audit finding F-067). The rules themselves -- the
// delivering coach, while live; staff here who reach the athlete; a read that
// names only permitted athletes -- are proven against real rows in
// sessionRunAthletes.pg.test.ts. With the module mocked, this file asserts what
// only the route decides: which roles are refused before the module runs, that
// the identity and the organization are the session's, that the permitted
// athlete ids come from the server and never from the request, how the body is
// parsed, and how the module's refusals are answered.
//
// requireRole and jsonError are NOT mocked: the gate and the error mapping are
// what this suite proves.

jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));
jest.mock('@/src/server/pilot/sessionRunAthletes', () => ({
  listPresentAthletes: jest.fn(),
  setRunAthletePresent: jest.fn(),
  staffPermittedAthletes: jest.fn(),
}));
jest.mock('@/src/server/pilot/trainingHolds', () => ({
  readStaffHoldWarning: jest.fn(),
}));
// The restriction read is the Schedule's own (checkInRestrictionRead.ts), not mocked: only the rows it
// reads are (lane LIVESESS-1 PR b). By default none is in force.
jest.mock('@/src/server/pilot/medicalRestrictions', () => ({
  ...jest.requireActual('@/src/server/pilot/medicalRestrictions'),
  familyMedicalRestrictionsFor: jest.fn(),
}));

const mockPrincipal = requirePrincipal as jest.Mock;
const mockList = listPresentAthletes as jest.Mock;
const mockSet = setRunAthletePresent as jest.Mock;
const mockPermitted = staffPermittedAthletes as jest.Mock;
const mockHold = jest.requireMock('@/src/server/pilot/trainingHolds').readStaffHoldWarning as jest.Mock;
const mockRestrictions = jest.requireMock('@/src/server/pilot/medicalRestrictions').familyMedicalRestrictionsFor as jest.Mock;
const ADA = { athlete_id: 'ath-1', full_name: 'Ada Reyes' };
const BEN = { athlete_id: 'ath-2', full_name: 'Ben Ortiz' };

const { ForbiddenError } = jest.requireActual('@/src/server/pilot/errors');
const { SessionScriptRunError } = jest.requireActual('@/src/server/pilot/sessionScriptRuns');

// Every PilotRole, as a record so a role added to the union fails to compile
// here until someone says whether it may see or record who was in a session.
const STAFF: Record<PilotRole, boolean> = {
  coach: true,
  organization_admin: true,
  admin: true,
  platform_owner: false,
  athlete: false,
  parent: false,
  board: false,
  volunteer: false,
  staff: false,
};
const ROLES = Object.keys(STAFF) as PilotRole[];

function principal(overrides: Record<string, unknown> = {}) {
  return {
    accountId: 'acct-coach',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'secret-token',
    authProvider: 'microsoft',
    ...overrides,
  };
}

const context = (runId = 'ssrun_1') => ({ params: Promise.resolve({ runId }) });
const URL_FOR = 'http://localhost/api/pilot/session-scripts/runs/ssrun_1/athletes';

function get(url = URL_FOR, runId = 'ssrun_1') {
  return GET(new NextRequest(url), context(runId));
}
function post(body: unknown, runId = 'ssrun_1') {
  return POST(
    new NextRequest(URL_FOR, {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    }),
    context(runId),
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPrincipal.mockResolvedValue(principal());
  mockPermitted.mockResolvedValue([ADA, BEN]);
  mockList.mockResolvedValue([]);
  mockSet.mockResolvedValue({ outcome: 'marked' });
  mockRestrictions.mockResolvedValue(new Map());
  // No hold by default: every present tap now reads it (32A-F2), and a test's hold must not leak.
  mockHold.mockReset();
  mockHold.mockResolvedValue(null);
});

describe('who may see or record who was in a session', () => {
  it.each(ROLES)('%s: GET and POST are admitted only for a coach or an organization admin', async (role) => {
    mockPrincipal.mockResolvedValue(principal({ role }));

    const read = await get();
    const written = await post({ athlete_id: 'ath-1', present: true });

    if (STAFF[role]) {
      expect(read.status).toBe(200);
      expect(written.status).toBe(200);
    } else {
      expect(read.status).toBe(403);
      expect(written.status).toBe(403);
      // A refusal that has already read who was there is not a refusal.
      expect(mockPermitted).not.toHaveBeenCalled();
      expect(mockList).not.toHaveBeenCalled();
      expect(mockSet).not.toHaveBeenCalled();
    }
  });

  it('refuses before the body is read, so a malformed request gets the same answer', async () => {
    mockPrincipal.mockResolvedValue(principal({ role: 'parent' }));

    expect((await post('not json')).status).toBe(403);
    expect((await post({ athlete_id: 'ath-1', present: true, organization_id: 'org-9' })).status).toBe(403);
  });

  it('no session is a 401 on both verbs, and the module does not run', async () => {
    mockPrincipal.mockRejectedValue(new Error('Unauthorized'));

    expect((await get()).status).toBe(401);
    expect((await post({ athlete_id: 'ath-1', present: true })).status).toBe(401);
    expect(mockList).not.toHaveBeenCalled();
    expect(mockSet).not.toHaveBeenCalled();
  });
});

describe('the run id in the path', () => {
  it('a blank one, or one carrying a NUL byte, is a 400 on both verbs and reaches no read or write', async () => {
    for (const runId of ['   ', 'ssrun\u0000_1']) {
      const read = await get(URL_FOR, runId);
      expect(read.status).toBe(400);
      await expect(read.json()).resolves.toEqual({ error: 'RUN_ID_INVALID' });
      expect((await post({ athlete_id: 'ath-1', present: true }, runId)).status).toBe(400);
    }
    expect(mockPermitted).not.toHaveBeenCalled();
    expect(mockList).not.toHaveBeenCalled();
    expect(mockSet).not.toHaveBeenCalled();
  });
});

describe('GET', () => {
  it("names the present athletes of the session's own gym, filtered to ids the SERVER computed, and is not cached", async () => {
    const admin = principal({ role: 'organization_admin', accountId: 'acct-admin', organizationId: 'org-9' });
    mockPrincipal.mockResolvedValue(admin);
    mockPermitted.mockResolvedValue([{ ...ADA, dob: '2012-01-01', emergency_contact: 'secret' }]);
    mockList.mockResolvedValue([
      { run_id: 'ssrun_1', athlete_id: 'ath-1', full_name: 'Ada Reyes', marked_at: '2026-10-13T22:05:00.000Z' },
    ]);

    // Athlete ids and an organization in the query are not read.
    const response = await get(`${URL_FOR}?athlete_id=ath-77&organization_id=org-1&permitted=ath-77`);

    expect(mockPermitted).toHaveBeenCalledWith(admin);
    expect(mockList).toHaveBeenCalledWith('org-9', ['ssrun_1'], ['ath-1']);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    // The picker is the same server-computed set, id and name only: nothing else from the row passes.
    await expect(response.json()).resolves.toEqual({
      present: [{ athlete_id: 'ath-1', full_name: 'Ada Reyes', marked_at: '2026-10-13T22:05:00.000Z' }],
      gym: [ADA],
    });
  });

  it('a run with nobody marked, or a run id that is not this gym\'s, answers an empty list, not an error', async () => {
    const response = await get(URL_FOR, 'ssrun_other_gym');

    expect(mockList).toHaveBeenCalledWith('org-1', ['ssrun_other_gym'], ['ath-1', 'ath-2']);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ present: [], gym: [ADA, BEN] });
  });
});

describe('POST', () => {
  it("marks for the session's actor in the session's gym, on the run in the path, and never an actor named in the body", async () => {
    const response = await post({ athlete_id: '  ath-1  ', present: true });

    expect(mockSet).toHaveBeenCalledWith({
      actor: { accountId: 'acct-coach', role: 'coach', organizationId: 'org-1', athleteId: null },
      runId: 'ssrun_1',
      athleteId: 'ath-1',
      present: true,
    });
    // The session token is not handed down.
    expect(JSON.stringify(mockSet.mock.calls[0][0])).not.toContain('secret-token');
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ outcome: 'marked', athlete_id: 'ath-1', present: true });
  });

  // D4 (OD-2026-10-21-002): on a session tied to a class, what the tap did to the register.
  it('answers what a tied tap did to the register, with the hold warning when it wrote a mark or the register kept a later change', async () => {
    const HOLD = { hold_id: 'hold-1', scope: 'contact', reason_category: 'medical', athlete_explanation: '', lift_condition_text: '', expires_at: null };
    mockHold.mockResolvedValue(HOLD);
    // register_newer: a late kept tap marked the athlete here and the register kept a change made after
    // it; the tap is the athlete's only check-in, so the warning still shows (OVERWATCH 7165860051).
    for (const register of [{ effect: 'created' }, { effect: 'flipped', previous_status: 'absent' }, { effect: 'register_newer', status: 'excused' }]) {
      mockSet.mockResolvedValueOnce({ outcome: 'marked', register });
      const response = await post({ athlete_id: 'ath-1', present: true });
      await expect(response.json()).resolves.toEqual({ outcome: 'marked', athlete_id: 'ath-1', present: true, register, hold_warning: HOLD });
    }
    expect(mockHold).toHaveBeenCalledWith('coach', 'org-1', 'ath-1');
    // Already on the register, or not added to it: the tap still marked the athlete here, so the warning
    // shows (32A-F2; OVERWATCH 7681020369 on #2709, which replaces 7165860051's condition).
    for (const register of [{ effect: 'already_present' }, { effect: 'skipped', reason: 'class_cancelled' }]) {
      mockSet.mockResolvedValueOnce({ outcome: 'marked', register });
      const response = await post({ athlete_id: 'ath-1', present: true });
      await expect(response.json()).resolves.toEqual({ outcome: 'marked', athlete_id: 'ath-1', present: true, register, hold_warning: HOLD });
    }
    // A take-back reads nothing.
    mockHold.mockClear();
    for (const register of [{ effect: 'removed' }, { effect: 'kept' }, { effect: 'unchanged' }]) {
      mockSet.mockResolvedValueOnce({ outcome: 'unmarked', register });
      const response = await post({ athlete_id: 'ath-1', present: false });
      await expect(response.json()).resolves.toEqual({ outcome: 'unmarked', athlete_id: 'ath-1', present: false, register });
    }
    expect(mockHold).not.toHaveBeenCalled();
  });

  // LIVESESS-1 PR b (18B-F1, what remains): a medical restriction is named as the Schedule check-in names it.
  describe('a USA Boxing medical restriction in force (the Schedule check-in\'s read)', () => {
    const IN_FORCE = new Map([['ath-1', { minimum_end_date: '2026-12-20', release_needed: true }]]);

    it('sent with the three fields when the tap wrote, flipped or lost to the register, for coach, organization admin and admin', async () => {
      mockHold.mockResolvedValue(null);
      mockRestrictions.mockResolvedValue(IN_FORCE);
      for (const role of ['coach', 'organization_admin', 'admin']) {
        mockPrincipal.mockResolvedValue(principal({ role }));
        for (const register of [{ effect: 'created' }, { effect: 'flipped', previous_status: 'absent' }, { effect: 'register_newer', status: 'excused' }]) {
          mockSet.mockResolvedValueOnce({ outcome: 'marked', register });
          const response = await post({ athlete_id: 'ath-1', present: true });
          await expect(response.json()).resolves.toEqual({
            outcome: 'marked', athlete_id: 'ath-1', present: true, register,
            restriction_note: { on_file: true, minimum_end_date: '2026-12-20', release_needed: true },
          });
        }
      }
      expect(mockRestrictions).toHaveBeenCalledWith('org-1', ['ath-1'], expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
    });

    it('none in force: no key; a read that fails: \'unreadable\', and the mark still answers 200', async () => {
      mockHold.mockResolvedValue(null);
      mockSet.mockResolvedValueOnce({ outcome: 'marked', register: { effect: 'created' } });
      const none = await post({ athlete_id: 'ath-1', present: true });
      expect(await none.json()).not.toHaveProperty('restriction_note');
      jest.spyOn(console, 'error').mockImplementation(() => {});
      mockRestrictions.mockRejectedValueOnce(new Error('db down'));
      mockSet.mockResolvedValueOnce({ outcome: 'marked', register: { effect: 'created' } });
      const failed = await post({ athlete_id: 'ath-1', present: true });
      expect(failed.status).toBe(200);
      await expect(failed.json()).resolves.toEqual(expect.objectContaining({ outcome: 'marked', restriction_note: 'unreadable' }));
    });

    it('not read on a take-back, whatever the register did', async () => {
      mockRestrictions.mockResolvedValue(IN_FORCE);
      for (const answer of [
        { outcome: 'unmarked', register: { effect: 'removed' } },
        { outcome: 'unmarked', register: { effect: 'kept' } },
        { outcome: 'unmarked' },
        { outcome: 'unchanged' },
      ]) {
        mockSet.mockResolvedValueOnce(answer);
        const response = await post({ athlete_id: 'ath-1', present: false });
        const body = await response.json();
        expect(body).not.toHaveProperty('restriction_note');
        expect(body).not.toHaveProperty('hold_warning');
      }
      expect(mockRestrictions).not.toHaveBeenCalled();
      expect(mockHold).not.toHaveBeenCalled();
    });
  });

  // Outside review 32A-F2 (OVERWATCH 7681020369 on #2709): the hold and the restriction are read on every
  // tap that marks the athlete present, whatever the register did, with or without a class, and on a kept
  // tap sent late. Same roles, same answer when a read fails; nothing blocked.
  describe('every tap that marks an athlete present reads the hold and the restriction (32A-F2)', () => {
    const HOLD = { hold_id: 'hold-1', scope: 'contact', reason_category: 'medical', athlete_explanation: '', lift_condition_text: '', expires_at: null };
    const IN_FORCE = new Map([['ath-1', { minimum_end_date: '2026-12-20', release_needed: true }]]);
    const NOTE = { on_file: true, minimum_end_date: '2026-12-20', release_needed: true };
    const CASES: Array<[string, Record<string, unknown>]> = [
      ['an athlete already checked in on the class register', { outcome: 'marked', register: { effect: 'already_present' } }],
      ['a session with no class', { outcome: 'marked' }],
      ['an athlete already marked here, tapped again', { outcome: 'unchanged' }],
      ['a tied session already marked here, tapped again', { outcome: 'unchanged', register: { effect: 'already_present' } }],
    ];

    it.each(CASES)('%s, with a hold: hold_warning is sent', async (_label, answer) => {
      mockHold.mockResolvedValue(HOLD);
      mockSet.mockResolvedValueOnce(answer);
      const response = await post({ athlete_id: 'ath-1', present: true });
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ ...answer, athlete_id: 'ath-1', present: true, hold_warning: HOLD });
      expect(mockHold).toHaveBeenCalledWith('coach', 'org-1', 'ath-1');
    });

    it.each(CASES)('%s, with a restriction in force: restriction_note is sent', async (_label, answer) => {
      mockHold.mockResolvedValue(null);
      mockRestrictions.mockResolvedValue(IN_FORCE);
      mockSet.mockResolvedValueOnce(answer);
      const response = await post({ athlete_id: 'ath-1', present: true });
      await expect(response.json()).resolves.toEqual({ ...answer, athlete_id: 'ath-1', present: true, restriction_note: NOTE });
    });

    it.each(CASES)('%s, reads that fail: both \'unreadable\', and the mark still answers 200', async (_label, answer) => {
      jest.spyOn(console, 'error').mockImplementation(() => {});
      mockHold.mockResolvedValue('unreadable');
      mockRestrictions.mockRejectedValueOnce(new Error('db down'));
      mockSet.mockResolvedValueOnce(answer);
      const response = await post({ athlete_id: 'ath-1', present: true });
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ ...answer, athlete_id: 'ath-1', present: true, hold_warning: 'unreadable', restriction_note: 'unreadable' });
    });

    it('a kept tap sent late, with no class, and its replay: both read', async () => {
      mockHold.mockResolvedValue(HOLD);
      mockRestrictions.mockResolvedValue(IN_FORCE);
      mockSet.mockResolvedValueOnce({ outcome: 'marked' });
      const late = await post({ athlete_id: 'ath-1', present: true, tapped_ms_ago: 30_000, page_id: 'page-1', request_key: 'key-1' });
      await expect(late.json()).resolves.toEqual({ outcome: 'marked', athlete_id: 'ath-1', present: true, hold_warning: HOLD, restriction_note: NOTE });
      mockSet.mockResolvedValueOnce({ outcome: 'marked', replayed: true, live: true });
      const again = await post({ athlete_id: 'ath-1', present: true, tapped_ms_ago: 60_000, page_id: 'page-1', request_key: 'key-1' });
      await expect(again.json()).resolves.toEqual({ outcome: 'marked', athlete_id: 'ath-1', present: true, hold_warning: HOLD, restriction_note: NOTE, replayed: true, live: true });
    });

    it('roles that do not see them get neither (each read\'s own role check), and nothing is blocked', async () => {
      // Every role this route lets in sees both: the same three roles as the Schedule check-in.
      mockHold.mockImplementation(async (role: string) => (['coach', 'organization_admin', 'admin'].includes(role) ? HOLD : null));
      mockRestrictions.mockResolvedValue(IN_FORCE);
      for (const role of ['coach', 'organization_admin', 'admin']) {
        mockPrincipal.mockResolvedValue(principal({ role }));
        mockSet.mockResolvedValueOnce({ outcome: 'marked' });
        const response = await post({ athlete_id: 'ath-1', present: true });
        await expect(response.json()).resolves.toEqual({ outcome: 'marked', athlete_id: 'ath-1', present: true, hold_warning: HOLD, restriction_note: NOTE });
      }
      // The restriction read refuses a role outside MEDICAL_RESTRICTION_WRITER_ROLES before reading rows.
      const { readCheckInRestrictions } = jest.requireActual('@/src/server/pilot/checkInRestrictionRead');
      mockRestrictions.mockClear();
      for (const role of ['platform_owner', 'athlete', 'parent', 'board', 'volunteer', 'staff']) {
        await expect(readCheckInRestrictions(role, 'org-1', ['ath-1'], new Set())).resolves.toBeNull();
      }
      expect(mockRestrictions).not.toHaveBeenCalled();
    });
  });

  it('takes a mark back with present: false', async () => {
    mockSet.mockResolvedValue({ outcome: 'unmarked' });

    const response = await post({ athlete_id: 'ath-1', present: false });

    expect(mockSet.mock.calls[0][0].present).toBe(false);
    await expect(response.json()).resolves.toEqual({ outcome: 'unmarked', athlete_id: 'ath-1', present: false });
  });

  it('accepts no organization, account, role or run from the body', async () => {
    for (const extra of ['organization_id', 'marked_by_account_id', 'marked_by_role', 'run_id', 'removed_at']) {
      const response = await post({ athlete_id: 'ath-1', present: true, [extra]: 'x' });
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: `UNEXPECTED_FIELD:${extra}` });
    }
    expect(mockSet).not.toHaveBeenCalled();
  });

  it('400s a body that names no athlete, or does not say present or not', async () => {
    const bad = [
      'not json',
      [],
      {},
      { present: true },
      { athlete_id: '  ', present: true },
      { athlete_id: 7, present: true },
      { athlete_id: 'ath\u0000-1', present: true },
      { athlete_id: 'ath-1' },
      { athlete_id: 'ath-1', present: 'yes' },
      { athlete_id: 'ath-1', present: null },
    ];
    for (const body of bad) {
      expect((await post(body)).status).toBe(400);
    }
    expect(mockSet).not.toHaveBeenCalled();
  });

  it("answers the module's refusals with their own status: not this coach's run 404, not live 409, not permitted 403", async () => {
    mockSet.mockRejectedValueOnce(new SessionScriptRunError('SESSION_RUN_NOT_FOUND', 404));
    const missing = await post({ athlete_id: 'ath-1', present: true });
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toEqual({ error: 'SESSION_RUN_NOT_FOUND' });

    mockSet.mockRejectedValueOnce(new SessionScriptRunError('SESSION_RUN_NOT_LIVE', 409));
    const settled = await post({ athlete_id: 'ath-1', present: true });
    expect(settled.status).toBe(409);
    await expect(settled.json()).resolves.toEqual({ error: 'SESSION_RUN_NOT_LIVE' });

    mockSet.mockRejectedValueOnce(new ForbiddenError('This account may not record this athlete as present.', 'SESSION_RUN_ATHLETE_NOT_PERMITTED'));
    const refused = await post({ athlete_id: 'ath-elsewhere', present: true });
    expect(refused.status).toBe(403);
    await expect(refused.json()).resolves.toMatchObject({ code: 'SESSION_RUN_ATHLETE_NOT_PERMITTED' });
  });
});

// W4 item 7, the offline save queue, and Overwatch condition 1 on #2158 (OD-2026-10-21-004 ruling 1,
// "a later register change still wins"): a tap kept in the open page and sent late says how long
// ago it was made, and the module is told the tap's time on the SERVER's clock. Without it, as before.
describe('POST tapped_ms_ago', () => {
  const NOW = Date.parse('2026-11-25T03:00:00.000Z');
  let clock: jest.SpyInstance;
  beforeEach(() => {
    clock = jest.spyOn(Date, 'now').mockReturnValue(NOW);
  });
  afterEach(() => clock.mockRestore());

  it('hands the module the tap time: the server clock less the milliseconds sent', async () => {
    const response = await post({ athlete_id: 'ath-1', present: true, tapped_ms_ago: 90_000 });

    expect(response.status).toBe(200);
    expect(mockSet).toHaveBeenCalledWith(expect.objectContaining({ athleteId: 'ath-1', present: true, tappedAt: '2026-11-25T02:58:30.000Z' }));
  });

  it('a tap sent without it, or with null, reaches the module with no tap time, exactly as before', async () => {
    await post({ athlete_id: 'ath-1', present: true });
    await post({ athlete_id: 'ath-1', present: true, tapped_ms_ago: null });
    expect(mockSet.mock.calls[0][0]).not.toHaveProperty('tappedAt');
    expect(mockSet.mock.calls[1][0]).not.toHaveProperty('tappedAt');
  });

  it('a take-back carries its tap time too', async () => {
    await post({ athlete_id: 'ath-1', present: false, tapped_ms_ago: 5_000 });
    expect(mockSet).toHaveBeenCalledWith(expect.objectContaining({ present: false, tappedAt: '2026-11-25T02:59:55.000Z' }));
  });

  it('accepts 0 and a full day', async () => {
    expect((await post({ athlete_id: 'ath-1', present: true, tapped_ms_ago: 0 })).status).toBe(200);
    expect((await post({ athlete_id: 'ath-1', present: true, tapped_ms_ago: 86_400_000 })).status).toBe(200);
    expect(mockSet.mock.calls[0][0].tappedAt).toBe('2026-11-25T03:00:00.000Z');
    expect(mockSet.mock.calls[1][0].tappedAt).toBe('2026-11-24T03:00:00.000Z');
  });

  it.each([
    ['negative', -1],
    ['a fraction', 1.5],
    ['over a day', 86_400_001],
    ['text', '90000'],
    ['not finite', 'Infinity'],
    ['an object', { ms: 1 }],
  ])('refuses a tapped_ms_ago that is %s, and marks nothing', async (_label, value) => {
    const response = await post({ athlete_id: 'ath-1', present: true, tapped_ms_ago: value });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'tapped_ms_ago' });
    expect(mockSet).not.toHaveBeenCalled();
  });
});

// W4 item 7, #2182 round 12: the page a kept tap was made on, so the register lets it win over that
// page's own no-shows Absent and nothing else's (schedulerDb.ts writeSessionRegisterPresent).
describe('POST page_id', () => {
  it('hands the module the page id; without it, or with null, none, exactly as before', async () => {
    await post({ athlete_id: 'ath-1', present: true, tapped_ms_ago: 1_000, page_id: 'page-1' });
    await post({ athlete_id: 'ath-1', present: true, tapped_ms_ago: 1_000 });
    await post({ athlete_id: 'ath-1', present: true, page_id: null });
    expect(mockSet.mock.calls[0][0]).toEqual(expect.objectContaining({ pageId: 'page-1' }));
    expect(mockSet.mock.calls[1][0]).not.toHaveProperty('pageId');
    expect(mockSet.mock.calls[2][0]).not.toHaveProperty('pageId');
  });

  it('takes a page id of 200 characters, and a surrogate pair', async () => {
    expect((await post({ athlete_id: 'ath-1', present: true, page_id: 'p'.repeat(200) })).status).toBe(200);
    expect((await post({ athlete_id: 'ath-1', present: true, page_id: `p-${String.fromCharCode(0xd83e, 0xdd4a)}` })).status).toBe(200);
  });

  it.each([
    ['empty', ''],
    ['blank', '  '],
    ['too long', 'p'.repeat(201)],
    ['a number', 7],
    ['with a NUL', `p${String.fromCharCode(0)}1`],
    ['with a lone high surrogate', `p${String.fromCharCode(0xd800)}`],
    ['with a lone low surrogate', `p${String.fromCharCode(0xdc00)}`],
  ])('refuses a page_id that is %s, and marks nothing', async (_label, value) => {
    const response = await post({ athlete_id: 'ath-1', present: true, page_id: value });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'page_id' });
    expect(mockSet).not.toHaveBeenCalled();
  });
});

// OVERWATCH 7170099938 on #2178: a kept here tap carries its own request key, and the module decides a
// resend by it; a resend of a recorded key is answered with the first answer, replayed.
describe('POST request_key', () => {
  it('hands the module the key; without it, or with null, none, exactly as before', async () => {
    await post({ athlete_id: 'ath-1', present: true, request_key: 'key-1' });
    await post({ athlete_id: 'ath-1', present: true });
    await post({ athlete_id: 'ath-1', present: true, request_key: null });
    expect(mockSet.mock.calls[0][0]).toEqual(expect.objectContaining({ requestKey: 'key-1' }));
    expect(mockSet.mock.calls[1][0]).not.toHaveProperty('requestKey');
    expect(mockSet.mock.calls[2][0]).not.toHaveProperty('requestKey');
  });

  it('answers a replay with replayed and live, and a first answer without them', async () => {
    mockSet.mockResolvedValueOnce({ outcome: 'marked', replayed: true, live: false });
    const replay = await post({ athlete_id: 'ath-1', present: true, request_key: 'key-1' });
    await expect(replay.json()).resolves.toEqual({ outcome: 'marked', athlete_id: 'ath-1', present: true, replayed: true, live: false });
    mockSet.mockResolvedValueOnce({ outcome: 'marked' });
    const first = await post({ athlete_id: 'ath-1', present: true, request_key: 'key-2' });
    await expect(first.json()).resolves.toEqual({ outcome: 'marked', athlete_id: 'ath-1', present: true });
  });

  it('takes a key of 200 characters, and a surrogate pair', async () => {
    expect((await post({ athlete_id: 'ath-1', present: true, request_key: 'k'.repeat(200) })).status).toBe(200);
    expect((await post({ athlete_id: 'ath-1', present: true, request_key: `k-${String.fromCharCode(0xd83e, 0xdd4a)}` })).status).toBe(200);
  });

  it.each([
    ['empty', ''],
    ['blank', '  '],
    ['too long', 'k'.repeat(201)],
    ['a number', 7],
    ['with a NUL', `k${String.fromCharCode(0)}1`],
    ['with a lone high surrogate', `k${String.fromCharCode(0xd800)}`],
    ['with a lone low surrogate', `k${String.fromCharCode(0xdc00)}`],
  ])('refuses a request_key that is %s, and marks nothing', async (_label, value) => {
    const response = await post({ athlete_id: 'ath-1', present: true, request_key: value });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'request_key' });
    expect(mockSet).not.toHaveBeenCalled();
  });

  it('answers the same key sent for another tap with 409 and its code', async () => {
    mockSet.mockRejectedValueOnce(new SessionScriptRunError('SESSION_RUN_KEY_REUSED', 409));
    const response = await post({ athlete_id: 'ath-1', present: false, request_key: 'key-1' });
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: 'SESSION_RUN_KEY_REUSED' });
  });
});
