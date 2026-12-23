import type { PilotPrincipal } from './auth';
import { queryOne } from './db';
import { readSessionDisplayName } from './sessionDisplayName';

jest.mock('./db', () => ({
  ...jest.requireActual('./db'),
  queryOne: jest.fn(),
}));

const mockQueryOne = jest.mocked(queryOne);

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

afterEach(() => {
  jest.restoreAllMocks();
  mockQueryOne.mockReset();
});

test('an athlete is named from their own athlete record', async () => {
  mockQueryOne.mockResolvedValueOnce({ ...NOTHING, athlete_name: 'ZZ-TEST Athlete', login_email: 'kid@example.com' });

  await expect(readSessionDisplayName(principal({ role: 'athlete', athleteId: 'ath-1' }))).resolves.toBe('ZZ-TEST Athlete');
  expect(mockQueryOne.mock.calls[0][1]).toEqual(['org-1', 'account-1', 'ath-1', null]);
});

test('only the role the session acts in reads the athlete or guardian record', async () => {
  mockQueryOne.mockResolvedValue(NOTHING);

  await readSessionDisplayName(principal({ role: 'coach', athleteId: 'ath-1' }));
  expect(mockQueryOne.mock.calls[0][1]).toEqual(['org-1', 'account-1', null, null]);

  await readSessionDisplayName(principal({ role: 'parent' }));
  expect(mockQueryOne.mock.calls[1][1]).toEqual(['org-1', 'account-1', null, 'account-1']);
});

test('a guardian is named from their own guardian record', async () => {
  mockQueryOne.mockResolvedValueOnce({ ...NOTHING, parent_name: 'Test Guardian', login_email: 'guardian@example.com' });

  await expect(readSessionDisplayName(principal({ role: 'parent' }))).resolves.toBe('Test Guardian');
});

test('a coach is named by the typed name, without the title the role already says', async () => {
  mockQueryOne.mockResolvedValueOnce({ ...NOTHING, staff_name: 'Coach Jordan Smith', login_email: 'coach@example.com' });

  await expect(readSessionDisplayName(principal())).resolves.toBe('Jordan Smith');
});

test.each([null, '   ', 'Admin'])('with no usable typed name (%p) a gym admin is shown their email', async (staffName) => {
  mockQueryOne.mockResolvedValueOnce({ ...NOTHING, staff_name: staffName, login_email: 'admin@example.com' });

  await expect(readSessionDisplayName(principal({ role: 'organization_admin' }))).resolves.toBe('admin@example.com');
});

test('with no name and no email the sign-in ID is shown', async () => {
  mockQueryOne.mockResolvedValueOnce(NOTHING);

  await expect(readSessionDisplayName(principal({ accountId: 'test-sign-in-id' }))).resolves.toBe('test-sign-in-id');
});

test('with nothing at all there is no name', async () => {
  mockQueryOne.mockResolvedValueOnce(NOTHING);

  await expect(readSessionDisplayName(principal({ accountId: '' }))).resolves.toBeNull();
});

test('a failed read costs the name, never the session', async () => {
  const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
  mockQueryOne.mockRejectedValueOnce(Object.assign(new Error('connection terminated for account-1'), { code: '08006' }));

  await expect(readSessionDisplayName(principal())).resolves.toBeNull();
  expect(JSON.stringify(logged.mock.calls)).not.toContain('account-1');
});

test('every lookup is scoped to the caller', async () => {
  mockQueryOne.mockResolvedValueOnce(NOTHING);

  await readSessionDisplayName(principal());

  const sql = mockQueryOne.mock.calls[0][0].replace(/\s+/g, ' ');
  expect(sql).toContain('from pilot.athletes where organization_id = $1 and athlete_id = $3');
  expect(sql).toContain('from pilot.parents where organization_id = $1 and account_id = $4');
  expect(sql).toContain('sdn_ap.organization_id = $1 and sdn_ap.account_id = $2');
  expect(sql).toContain('from pilot.accounts where account_id = $2');
});
