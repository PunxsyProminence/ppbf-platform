import type { PilotPrincipal } from './auth';
import { withTransaction } from './db';
import { OWN_NAME_DEADLINE_MS, readSessionDisplayName } from './sessionDisplayName';

// The rows themselves, and who they belong to, are proved on real PostgreSQL in
// sessionDisplayName.pg.test.ts. Here: what is made of one row, and the limits.
jest.mock('./db', () => ({
  ...jest.requireActual('./db'),
  withTransaction: jest.fn(),
}));

const mockWithTransaction = jest.mocked(withTransaction);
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
  clientQuery.mockImplementation(async (sql: string) => ({ rows: sql.startsWith('set local') ? [] : [row] }));
}

beforeEach(() => {
  mockWithTransaction.mockImplementation((fn) => fn({ query: clientQuery } as never));
});

afterEach(() => {
  jest.useRealTimers();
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
  clientQuery.mockImplementation(async (sql: string) => {
    if (sql.startsWith('set local')) return { rows: [] };
    throw Object.assign(new Error('canceled for account-1'), { code });
  });

  await expect(readSessionDisplayName(principal())).resolves.toBeNull();
  expect(logged.mock.calls).toEqual([[{ event: 'pilot-session-display-name-unavailable', code }]]);
});

test('a connection that never comes does not hold the session check past the deadline', async () => {
  jest.useFakeTimers();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockWithTransaction.mockImplementation(() => new Promise(() => {}));
  let result: string | null | undefined;
  void readSessionDisplayName(principal()).then((value) => { result = value; });

  await jest.advanceTimersByTimeAsync(OWN_NAME_DEADLINE_MS - 1);
  expect(result).toBeUndefined();
  await jest.advanceTimersByTimeAsync(1);
  expect(result).toBeNull();
  expect(OWN_NAME_DEADLINE_MS).toBeLessThanOrEqual(1500);
});
