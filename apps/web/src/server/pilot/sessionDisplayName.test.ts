import type { PilotPrincipal } from './auth';
import { withSpareTransaction } from './db';
import { readSessionDisplayName } from './sessionDisplayName';

// The rows themselves, and who they belong to, are proved on real PostgreSQL in
// sessionDisplayName.pg.test.ts. Here: what is made of one row, and the limits.
jest.mock('./db', () => ({
  ...jest.requireActual('./db'),
  withSpareTransaction: jest.fn(),
}));

const mockTransaction = jest.mocked(withSpareTransaction);
const clientQuery = jest.fn();

function principal(overrides: Partial<PilotPrincipal> = {}): PilotPrincipal {
  return {
    accountId: 'account-1',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'opaque-token',
    authProvider: 'microsoft',
    ...overrides,
  };
}

const NOTHING = { athlete_name: null, parent_name: null, staff_name: null, login_email: null };

function answer(row: Record<string, string | null>) {
  clientQuery.mockImplementation(async () => ({ rows: [row] }));
}

beforeEach(() => {
  mockTransaction.mockImplementation((_acquireMs, fn) => fn({ query: clientQuery } as never));
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.resetAllMocks();
});

test('the own athlete or guardian record comes before anything from the login', async () => {
  answer({ ...NOTHING, athlete_name: 'ZZ-TEST Athlete', login_email: 'pat.kid@example.com' });
  await expect(readSessionDisplayName(principal({ role: 'athlete', athleteId: 'ath-1' }))).resolves.toBe('ZZ-TEST Athlete');

  answer({ ...NOTHING, parent_name: 'Test Guardian', login_email: 'pat.guardian@example.com' });
  await expect(readSessionDisplayName(principal({ role: 'parent' }))).resolves.toBe('Test Guardian');
});

test('a coach is named by the typed name, without the title the role already says', async () => {
  answer({ ...NOTHING, staff_name: 'Coach Jordan Smith', login_email: 'coach@example.com' });

  await expect(readSessionDisplayName(principal())).resolves.toBe('Jordan Smith');
});

test('with no typed name, the name other screens build from the login', async () => {
  answer({ ...NOTHING, login_email: 'pat.office@example.com' });

  await expect(readSessionDisplayName(principal({ role: 'organization_admin' }))).resolves.toBe('Pat Office');
});

test.each([
  ['nothing stored', null, null],
  ['a role login', null, 'admin@example.com'],
  ['a role word typed and a role login', 'Admin', 'ppbf@example.com'],
])('%s: the role alone, never an email or account id', async (_label, staffName, email) => {
  answer({ ...NOTHING, staff_name: staffName, login_email: email });

  await expect(readSessionDisplayName(principal({ role: 'organization_admin', accountId: 'test-sign-in-id' }))).resolves.toBeNull();
});

test('the lock and statement waits are bounded before the read', async () => {
  answer(NOTHING);

  await readSessionDisplayName(principal());

  expect(clientQuery.mock.calls.slice(0, 2).map((call) => call[0])).toEqual([
    "set local lock_timeout = '500ms'",
    "set local statement_timeout = '1000ms'",
  ]);
});

test.each(['55P03', '57014'])('a database timeout (%s) gives the role alone and logs no account', async (code) => {
  const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
  clientQuery.mockImplementation(async () => {
    throw Object.assign(new Error('canceled for account-1'), { code });
  });

  await expect(readSessionDisplayName(principal())).resolves.toBeNull();
  expect(logged.mock.calls).toEqual([[{ event: 'pilot-session-display-name-unavailable', code }]]);
});

test.each([
  ['athlete_name', 'athlete'],
  ['parent_name', 'parent'],
  ['staff_name', 'coach'],
])('an email address, or text holding the account id, stored as %s is passed over for the next name', async (column, role) => {
  for (const bad of ['kid@example.com', 'Test <kid@example.com>', 'Sign-In-ID', 'Test Person (sign-in-id)', 'SIGN-IN-ID Test']) {
    answer({ ...NOTHING, [column]: bad, login_email: 'pat.office@example.com' });
    const name = await readSessionDisplayName(principal({ role: role as PilotPrincipal['role'], accountId: 'sign-in-id' }));
    expect(name).toBe('Pat Office');
  }
});

test('a name from the login that is the account id is passed over too', async () => {
  answer({ ...NOTHING, login_email: 'dave@example.com' });

  await expect(readSessionDisplayName(principal({ accountId: 'dave' }))).resolves.toBeNull();
});

test('a title in the login is not said twice beside the role', async () => {
  answer({ ...NOTHING, login_email: 'coach.dave@example.com' });

  await expect(readSessionDisplayName(principal())).resolves.toBe('Dave');
});

test('a pool with nothing to spare gives the role alone, and waits no longer than half a second for one', async () => {
  mockTransaction.mockResolvedValue(null);

  await expect(readSessionDisplayName(principal())).resolves.toBeNull();
  expect(mockTransaction.mock.calls[0][0]).toBe(500);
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
])('"%s" with account id "%s": the id counts only as whole words', async (stored, accountId, expected) => {
  answer({ ...NOTHING, athlete_name: stored });

  await expect(readSessionDisplayName(principal({ role: 'athlete', athleteId: 'ath-1', accountId }))).resolves.toBe(expected);
});
