/*
  Audit F-13 (#2997): what an organization admin is told when an address or a
  sign-in ID is held by another gym, or by the platform owner.

  Both routes run for real down to the database call -- route -> provisioning ->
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
const wrote = () => currentClient.query.mock.calls.some(([sql]) => /insert into|update pilot/.test(String(sql)));

async function send(handler: (request: NextRequest) => Promise<Response>, body: Record<string, unknown>) {
  const response = await handler(new NextRequest('http://localhost/api', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }));
  return { status: response.status, body: await response.json() };
}

/** Rows by statement, so one added read does not shift the others. */
function staffRows(rows: { byEmail?: Login | null; byAccountId?: Login | null }) {
  (queryOne as jest.Mock).mockImplementation(async (sql: string) => {
    if (sql.includes('from pilot.organizations')) return { organization_id: GYM };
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
