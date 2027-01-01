/*
  Audit F-13 (#2997): what an organization admin is told when an address or a
  sign-in ID is held by another gym, or by the platform owner. Intake
  promotion's own cases are in its route test.

  The routes run for real down to the database call -- route -> provisioning ->
  neutralLoginRefusal -> the real jsonError -- so the body and status compared
  here are the ones a caller receives. Only the session and the rows are faked.
*/
import { NextRequest } from 'next/server';

let currentClient: { query: jest.Mock };

jest.mock('./db', () => ({
  ...jest.requireActual('./db'),
  query: jest.fn(),
  queryOne: jest.fn(),
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(currentClient)),
}));
jest.mock('./http', () => ({
  ...jest.requireActual('./http'),
  requireMicrosoftAuthenticatedPrincipal: jest.fn(),
}));
jest.mock('./audit', () => ({ writePilotAuditEvent: jest.fn().mockResolvedValue(undefined) }));

import { POST as createAthleteLogin } from '@/app/api/pilot/admin/athlete-accounts/route';
import { POST as moveGuardian } from '@/app/api/pilot/admin/guardian-login/route';
import { POST as inviteStaff } from '@/app/api/pilot/admin/staff/route';
import { queryOne } from './db';
import { LoginHeldElsewhereError, loginHeldElsewhereReason, neutralLoginRefusal } from './errors';
import { requireMicrosoftAuthenticatedPrincipal } from './http';

const GYM = 'org-a';
const ADDRESS = 'someone@example.test';
const NEUTRAL = { status: 403, body: { error: 'This address or sign-in ID cannot be used here.' } };

type Login = Record<string, unknown>;
const login = (over: Login = {}): Login => ({
  account_id: 'acct-x', organization_id: 'org-b', role: 'coach', auth_provider: 'microsoft',
  is_platform_owner: false, active_flag: true, account_deleted: false, ...over,
});
// The platform owner's login has a home gym too; it may be the caller's own.
const OWNER = login({ organization_id: GYM, role: 'platform_owner', is_platform_owner: true });
const HELD_ELSEWHERE: Array<[string, Login, string]> = [
  ['another gym', login(), 'other_organization'],
  ['another gym, deleted there', login({ account_deleted: true, active_flag: false }), 'other_organization'],
  ['another gym, an athlete PIN login', login({ role: 'athlete', auth_provider: 'ppbf_local' }), 'other_organization'],
  ['the platform owner, homed in this gym', OWNER, 'platform_owner'],
  ['the platform owner, homed elsewhere', login({ role: 'platform_owner', is_platform_owner: true }), 'platform_owner'],
];

let warn: jest.SpyInstance;
// The ask (gymInvitations.ts) keeps its question in a table of its own;
// gymInvitations.pg.test.ts shows whom it asks.
const wrote = () => currentClient.query.mock.calls.some(([sql]) => /insert into(?! pilot\.gym_invitations)|update pilot/.test(String(sql)));

async function send(handler: (request: NextRequest) => Promise<Response>, body: Record<string, unknown>) {
  const response = await handler(new NextRequest('http://localhost/api', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }));
  return { status: response.status, body: await response.json() };
}

/** Rows by statement, so one added read does not shift the others. */
function staffRows(rows: { byEmail?: Login | null; byAccountId?: Login | null; athlete?: Login | null }) {
  (queryOne as jest.Mock).mockImplementation(async (sql: string) => {
    if (sql.includes('from pilot.organizations')) return { organization_id: GYM };
    if (sql.includes('from pilot.athletes')) return rows.athlete ?? null;
    if (sql.includes('lower(login_email) = $1')) return rows.byEmail ?? null;
    if (sql.includes('where account_id = $1')) return rows.byAccountId ?? null;
    return null;
  });
}

function athleteRows(existing: Login | null) {
  currentClient.query.mockImplementation(async (sql: string) => {
    if (sql.includes('from pilot.athletes')) return { rows: [{ athlete_id: 'ath-1' }] };
    if (sql.includes('from pilot.accounts where account_id = $1')) return { rows: existing ? [existing] : [] };
    if (sql.includes('insert into pilot.account_activation_tokens')) return { rows: [{ expires_at: '2027-01-01T00:00:00Z' }] };
    return { rows: [] };
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  (queryOne as jest.Mock).mockReset();
  currentClient = {
    query: jest.fn(async (sql: string) => ({
      rows: sql.includes('insert into pilot.accounts') ? [{ account_id: 'written' }] : [],
    })),
  };
  (requireMicrosoftAuthenticatedPrincipal as jest.Mock).mockResolvedValue({
    accountId: 'acct-admin-a', role: 'organization_admin', organizationId: GYM,
    athleteId: null, sessionToken: 'token', authProvider: 'microsoft',
  });
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => warn.mockRestore());

const invite = { login_email: ADDRESS, role: 'coach' };

describe('POST /api/pilot/admin/staff', () => {
  test.each(HELD_ELSEWHERE)('an address held by %s gets the one neutral refusal, and only the log says why', async (_l, row, reason) => {
    staffRows({ byEmail: row });
    expect(await send(inviteStaff, invite)).toEqual(NEUTRAL);
    expect(warn.mock.calls).toEqual([['login-held-elsewhere-refused', { route: 'admin/staff', reason }]]);
    expect(wrote()).toBe(false);
  });

  test('an address the ask does find is answered as asked, and is written nowhere else', async () => {
    staffRows({ byEmail: login() });
    currentClient.query.mockImplementation(async (sql: string) => {
      if (sql.includes('for no key update')) return { rows: [{ account_id: 'acct-x', email: ADDRESS, at_home: false, askable: true }] };
      return { rows: [], rowCount: sql.includes('insert into pilot.gym_invitations') ? 1 : 0 };
    });
    expect(await send(inviteStaff, invite)).toEqual({ status: 202, body: { ok: true, invited: true, role: 'coach', login_email: ADDRESS } });
    expect(warn).not.toHaveBeenCalled();
    expect(wrote()).toBe(false);
  });

  test.each(HELD_ELSEWHERE)('an account_id held by %s gets the same refusal', async (_l, row, reason) => {
    staffRows({ byAccountId: row });
    expect(await send(inviteStaff, { ...invite, account_id: 'acct-x' })).toEqual(NEUTRAL);
    expect(warn.mock.calls).toEqual([['login-held-elsewhere-refused', { route: 'admin/staff', reason }]]);
    expect(wrote()).toBe(false);
  });

  test('a login moved to another gym between the read and the write gets the same refusal', async () => {
    staffRows({ byEmail: login({ organization_id: GYM }) });
    currentClient.query.mockResolvedValue({ rows: [] });
    expect(await send(inviteStaff, invite)).toEqual(NEUTRAL);
  });

  test('a login marked the platform owner\'s between the read and the write gets the same refusal', async () => {
    staffRows({ byEmail: login({ organization_id: GYM }) });
    currentClient.query.mockImplementation(async (sql: string) => (
      { rows: sql.includes('as account_deleted') ? [{ ...OWNER, role: 'coach' }] : [] }
    ));
    expect(await send(inviteStaff, invite)).toEqual(NEUTRAL);
    expect(warn.mock.calls).toEqual([['login-held-elsewhere-refused', { route: 'admin/staff', reason: 'platform_owner' }]]);
  });

  test('a free address, and a coach of this gym, are invited as before', async () => {
    staffRows({});
    expect(await send(inviteStaff, invite)).toMatchObject({ status: 200, body: { created: true } });
    staffRows({ byEmail: login({ organization_id: GYM }) });
    expect(await send(inviteStaff, invite)).toMatchObject({ status: 200, body: { created: false } });
    expect(warn).not.toHaveBeenCalled();
  });

  test("this gym's own refusals keep their words", async () => {
    staffRows({ byAccountId: login({ organization_id: GYM }) });
    expect(await send(inviteStaff, { ...invite, account_id: 'acct-x' })).toEqual({
      status: 403, body: { error: 'Forbidden: account_id is already in use by another identity' },
    });
    staffRows({ byEmail: login({ organization_id: GYM, role: 'athlete', auth_provider: 'ppbf_local' }) });
    expect(await send(inviteStaff, invite)).toEqual({
      status: 403, body: { error: 'Forbidden: this email is already used by a PIN-based athlete account' },
    });
  });
});

// A-017: with the address checked first, an invite naming an athlete it could
// never link told a free address from a held one and created nothing.
describe('a parent invite names its athlete before any address is looked up', () => {
  const parentInvite = {
    login_email: ADDRESS, role: 'parent',
    guardian: { athlete_id: 'ath-x', full_name: 'Test Guardian', relationship_to_athlete: 'parent' },
  };
  const UNLINKABLE: Array<[string, Login | null, unknown]> = [
    ['made up, or another gym\'s', null, { status: 400, body: { error: 'Missing athlete_id: no athlete record "ath-x" in this organization' } }],
    ['deleted', { athlete_id: 'ath-x', deleted: true, dob: null },
      { status: 403, body: { error: 'Forbidden: athlete record "ath-x" is deleted; a guardian cannot be linked to it' } }],
    ['18 or over', { athlete_id: 'ath-x', deleted: false, dob: '1990-01-01' },
      { status: 403, body: { error: 'Forbidden: this athlete is 18 or older; guardian access has ended', code: 'GUARDIAN_LINK_ENDED' } }],
  ];

  test.each(UNLINKABLE)('an athlete who is %s: one answer, whoever holds the address or the account_id', async (_l, athlete, answer) => {
    const holders = [null, login({ organization_id: GYM }), ...HELD_ELSEWHERE.map(([, row]) => row)];
    for (const row of holders) {
      for (const rows of [{ byEmail: row }, { byAccountId: row }]) {
        staffRows({ ...rows, athlete });
        expect(await send(inviteStaff, { ...parentInvite, account_id: 'acct-x' })).toEqual(answer);
      }
    }
    const reads = (queryOne as jest.Mock).mock.calls.map(([sql]) => String(sql));
    expect(reads.some((sql) => sql.includes('pilot.accounts'))).toBe(false);
    expect(wrote()).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  test('the athlete is looked up in the session\'s gym', async () => {
    staffRows({});
    await send(inviteStaff, { ...parentInvite, organization_id: 'org-b' });
    const read = (queryOne as jest.Mock).mock.calls.find(([sql]) => String(sql).includes('from pilot.athletes'));
    expect(read?.[1]).toEqual([GYM, 'ath-x']);
  });

  test('with an athlete of this gym, a held address is still refused neutrally and a free one is invited', async () => {
    const athlete = { athlete_id: 'ath-x', deleted: false, dob: null };
    staffRows({ athlete, byEmail: login() });
    expect(await send(inviteStaff, parentInvite)).toEqual(NEUTRAL);
    expect(wrote()).toBe(false);

    staffRows({ athlete });
    currentClient.query.mockImplementation(async (sql: string) => {
      if (sql.includes('from pilot.athletes')) return { rows: [athlete] };
      return { rows: sql.includes('insert into pilot.accounts') ? [{ account_id: ADDRESS }] : [] };
    });
    expect(await send(inviteStaff, parentInvite)).toMatchObject({
      status: 200, body: { created: true, guardian_link: { athlete_id: 'ath-x' } },
    });
  });
});

describe('POST /api/pilot/admin/guardian-login', () => {
  const move = { parent_id: 'par-1', from_account_id: 'acct-old', to_email: ADDRESS };
  const here = (over: Login = {}) => login({
    organization_id: GYM, role: 'parent', membership_role: 'parent', membership_active: true, ...over,
  });
  /** byId is the login that already has the new address as its account_id. */
  function moveRows(rows: { byEmail?: Login; byId?: Login; locked?: Login | null }) {
    currentClient.query.mockImplementation(async (sql: string) => {
      if (sql.includes('for update of a')) {
        return { rows: [here({ account_id: 'acct-old' }), ...(rows.locked === null ? [] : [rows.locked ?? here()])] };
      }
      if (sql.includes('from pilot.parents')) return { rows: [{ account_id: 'acct-old' }], rowCount: 1 };
      if (sql.includes('lower(login_email) = $1 and organization_id')) return { rows: [] };
      if (sql.includes('lower(login_email) = $1')) return { rows: rows.byEmail ? [rows.byEmail] : [] };
      if (sql.includes('from pilot.accounts where account_id = $1')) return { rows: rows.byId ? [rows.byId] : [] };
      return { rows: [], rowCount: 0 };
    });
  }
  const moved = () => currentClient.query.mock.calls.some(([sql]) => String(sql).includes('update pilot.parents'));

  test.each(HELD_ELSEWHERE)('an address held by %s gets the one neutral refusal, and only the log says why', async (_l, row, reason) => {
    moveRows({ byEmail: row });
    expect(await send(moveGuardian, move)).toEqual(NEUTRAL);
    expect(warn.mock.calls).toEqual([['login-held-elsewhere-refused', { route: 'admin/guardian-login', reason }]]);
    expect(wrote()).toBe(false);
  });

  test.each(HELD_ELSEWHERE)('a new address that is the account_id of %s gets the same refusal', async (_l, row, reason) => {
    moveRows({ byId: row });
    expect(await send(moveGuardian, move)).toEqual(NEUTRAL);
    expect(warn.mock.calls).toEqual([['login-held-elsewhere-refused', { route: 'admin/guardian-login', reason }]]);
    expect(moved()).toBe(false);
  });

  test.each([
    ['flag', { is_platform_owner: true }],
    ['role', { is_platform_owner: true, role: 'platform_owner' }],
  ])('a login marked the platform owner\'s (%s) between the read and the lock gets the same refusal', async (_l, mark) => {
    moveRows({ byEmail: here(), locked: here(mark) });
    expect(await send(moveGuardian, move)).toEqual(NEUTRAL);
    expect(moved()).toBe(false);
    // The rows are faked, so that the locked read selects the flag is pinned here.
    const locked = currentClient.query.mock.calls.find(([sql]) => String(sql).includes('for update of a'));
    expect(String(locked?.[0])).toContain('a.is_platform_owner');
  });

  test('a login that left this gym between the read and the lock gets it too, and neither the answer nor the log names it', async () => {
    moveRows({ byEmail: here({ account_id: 'acct-resolved' }), locked: null });
    const answer = await send(moveGuardian, move);
    expect(answer).toEqual(NEUTRAL);
    expect(JSON.stringify([answer, warn.mock.calls])).not.toMatch(/acct-resolved|someone@/);
    expect(moved()).toBe(false);
  });

  test("this gym's own refusals keep their status and code", async () => {
    moveRows({ byEmail: here({ role: 'coach' }), locked: here({ role: 'coach', membership_role: 'coach' }) });
    expect(await send(moveGuardian, move)).toMatchObject({ status: 409, body: { code: 'GUARDIAN_MOVE_TARGET_NOT_PARENT' } });
    moveRows({ byId: here() });
    expect(await send(moveGuardian, move)).toMatchObject({ status: 409, body: { code: 'GUARDIAN_MOVE_ACCOUNT_ID_TAKEN' } });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('POST /api/pilot/admin/athlete-accounts', () => {
  const create = { account_id: 'acct-x', athlete_id: 'ath-1' };

  test.each(HELD_ELSEWHERE)('a sign-in ID held by %s gets the one neutral refusal, and only the log says why', async (_l, row, reason) => {
    athleteRows(row);
    expect(await send(createAthleteLogin, create)).toEqual(NEUTRAL);
    expect(warn.mock.calls).toEqual([['login-held-elsewhere-refused', { route: 'admin/athlete-accounts', reason }]]);
    expect(wrote()).toBe(false);
  });

  test("a free ID is created, and this gym's own taken ID still answers 409", async () => {
    athleteRows(null);
    expect(await send(createAthleteLogin, create)).toMatchObject({ status: 200, body: { ok: true, account_id: 'acct-x' } });
    athleteRows(login({ organization_id: GYM }));
    expect(await send(createAthleteLogin, create)).toEqual({ status: 409, body: { error: 'Account already exists' } });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('the shared pieces', () => {
  test('a login with no recorded gym is not treated as this gym\'s own', () => {
    expect(loginHeldElsewhereReason({ organization_id: null, role: 'coach', is_platform_owner: false }, GYM)).toBe('other_organization');
    expect(loginHeldElsewhereReason({ organization_id: GYM, role: 'coach', is_platform_owner: false }, GYM)).toBeNull();
    // Either owner mark alone is enough.
    expect(loginHeldElsewhereReason({ organization_id: GYM, role: 'coach', is_platform_owner: true }, GYM)).toBe('platform_owner');
    expect(loginHeldElsewhereReason({ organization_id: GYM, role: 'platform_owner', is_platform_owner: false }, GYM)).toBe('platform_owner');
  });

  test('any other error passes through untouched, and the log line carries no address or id', () => {
    const other = new Error('Missing something');
    expect(neutralLoginRefusal(other, 'r')).toBe(other);
    expect(warn).not.toHaveBeenCalled();
    neutralLoginRefusal(new LoginHeldElsewhereError(`names ${ADDRESS}`, 'other_organization'), 'r');
    expect(JSON.stringify(warn.mock.calls)).not.toContain(ADDRESS);
  });
});
