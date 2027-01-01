import { NextRequest } from 'next/server';

import { type PilotPrincipal, resolvePrincipal } from './auth';
import { query, queryOne, withTransaction } from './db';
import { PILOT_SESSION_COOKIE } from './env';
import { type OwnNameColumns, sessionDisplayName } from './sessionDisplayName';

// The rows themselves, and who they belong to, are proved on real PostgreSQL in
// sessionDisplayName.pg.test.ts. Here: what is made of one row, and that the
// name rides the session lookup.
jest.mock('./db', () => ({
  ...jest.requireActual('./db'),
  query: jest.fn(),
  queryOne: jest.fn(),
  withTransaction: jest.fn(),
}));

function principal(ownName: OwnNameColumns, overrides: Partial<PilotPrincipal> = {}): PilotPrincipal {
  return {
    accountId: 'account-1',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'opaque-token',
    authProvider: 'microsoft',
    ownName,
    ...overrides,
  };
}

afterEach(() => jest.resetAllMocks());

test('the own athlete or guardian record comes before anything from the login', () => {
  expect(sessionDisplayName(principal({ own_athlete_name: 'ZZ-TEST Athlete', own_login_email: 'pat.kid@example.com' })))
    .toBe('ZZ-TEST Athlete');
  expect(sessionDisplayName(principal({ own_parent_name: 'Test Guardian', own_login_email: 'pat.guardian@example.com' })))
    .toBe('Test Guardian');
});

test('a coach is named by the typed name, without the title the role already says', () => {
  expect(sessionDisplayName(principal({ own_staff_name: 'Coach Jordan Smith', own_login_email: 'coach@example.com' })))
    .toBe('Jordan Smith');
});

test('with no typed name, the name other screens build from the login', () => {
  expect(sessionDisplayName(principal({ own_login_email: 'pat.office@example.com' }))).toBe('Pat Office');
});

test.each([
  ['nothing stored', null, null],
  ['a role login', null, 'admin@example.com'],
  ['a role word typed and a role login', 'Admin', 'ppbf@example.com'],
])('%s: the role alone', (_label, staffName, email) => {
  expect(sessionDisplayName(principal({ own_staff_name: staffName, own_login_email: email }))).toBeNull();
});

test('a session resolved without the name columns names nobody', () => {
  expect(sessionDisplayName(principal(undefined as never))).toBeNull();
});

test.each([
  'own_athlete_name',
  'own_parent_name',
  'own_staff_name',
] as const)('an email address, or text holding the account id, stored as %s is passed over', (column) => {
  for (const bad of ['kid@example.com', 'Test <kid@example.com>', 'Sign-In-ID', 'Test Person (sign-in-id)', 'SIGN-IN-ID Test']) {
    const row = { [column]: bad, own_login_email: 'pat.office@example.com' };
    expect(sessionDisplayName(principal(row, { accountId: 'sign-in-id' }))).toBe('Pat Office');
  }
});

test('a name from the login that is the account id is passed over too', () => {
  expect(sessionDisplayName(principal({ own_login_email: 'dave@example.com' }, { accountId: 'dave' }))).toBeNull();
});

test('a title in the login is not said twice beside the role', () => {
  expect(sessionDisplayName(principal({ own_login_email: 'coach.dave@example.com' }))).toBe('Dave');
});

// A "+tag" is mail routing, not a name (#3001). The bar uses the same rule.
test.each([
  ['dave+test@example.test', 'Dave'],
  ['coach+jordan@example.test', null],
])('the login %s reads %s: the +tag is never part of the name', (email, expected) => {
  expect(sessionDisplayName(principal({ own_login_email: email }))).toBe(expected);
});

test.each([
  ['Grace', 'ace', 'Grace'],
  ['Ace Miller', 'mill', 'Ace Miller'],
  ['Test Ace2', 'ace', 'Test Ace2'],
  ['Zoëace', 'ace', 'Zoëace'],
  ['Ace', 'ace', null],
  ['Sam (ACE)', 'ace', null],
  ['ace-Sam', 'Ace', null],
  ['Sam Test.Id', 'test-id', null],
])('"%s" with account id "%s": the id counts only as whole words', (stored, accountId, expected) => {
  expect(sessionDisplayName(principal({ own_athlete_name: stored }, { accountId }))).toBe(expected);
});

test.each([[true], [false]])('the name rides the one session lookup, only when asked (%s)', async (asked) => {
  jest.mocked(queryOne).mockResolvedValue({
    account_id: 'account-1', role: 'coach', home_role: 'coach', home_organization_id: 'org-1', organization_id: 'org-1',
    is_platform_owner: false, athlete_id: null, auth_provider: 'microsoft', active_flag: true,
    has_master_shadow_access: false, must_change_pin: false, organization_status: 'active',
    holds_board_seat: false, sign_in_method: 'microsoft', labelling_mode_id: null, session_expires_at: null,
    own_staff_name: 'Test Coach Person',
  } as never);
  const request = new NextRequest('https://ppbf.example/', { headers: { cookie: `${PILOT_SESSION_COOKIE}=opaque-token` } });

  const resolved = await resolvePrincipal(request, asked);

  expect(queryOne).toHaveBeenCalledTimes(1);
  expect(query).not.toHaveBeenCalled();
  expect(withTransaction).not.toHaveBeenCalled();
  const sql = jest.mocked(queryOne).mock.calls[0][0];
  for (const column of ['own_athlete_name', 'own_parent_name', 'own_staff_name', 'own_login_email']) {
    expect(sql.includes(column)).toBe(asked);
  }
  expect(sessionDisplayName(resolved!)).toBe(asked ? 'Test Coach Person' : null);
});
