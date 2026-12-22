type FakeClient = { query: jest.Mock };
let txClient: FakeClient;

jest.mock('./db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(txClient)),
}));

import { setAccountMasterShadowAccess } from './auth';
import { query, withTransaction } from './db';

const mockQuery = query as jest.Mock;
const mockWithTransaction = withTransaction as jest.Mock;

/** The update's answer: the row it returned, or none. */
const mockAccountUpdate = {
  mockResolvedValueOnce(row: Record<string, unknown> | null) {
    txClient.query.mockResolvedValueOnce({ rows: row ? [row] : [], rowCount: row ? 1 : 0 });
  },
  get mock() {
    return { calls: txClient.query.mock.calls };
  },
};

// The "was it deleted?" lookup after an update that matched nothing. No row:
// the account is not a deleted staff login.
beforeEach(() => {
  txClient = { query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }) };
  mockQuery.mockResolvedValue([]);
});

afterEach(() => {
  jest.clearAllMocks();
});

describe('setAccountMasterShadowAccess', () => {
  test('grants the flag and returns the updated row', async () => {
    mockAccountUpdate.mockResolvedValueOnce({
      account_id: 'staff-1',
      role: 'staff',
      organization_id: 'org-1',
      has_master_shadow_access: true,
    });

    const result = await setAccountMasterShadowAccess('staff-1', true);

    expect(result).toEqual({
      accountId: 'staff-1',
      role: 'staff',
      organizationId: 'org-1',
      hasMasterShadowAccess: true,
    });

    const [sql, params] = mockAccountUpdate.mock.calls[0];
    expect(sql).toContain('update pilot.accounts');
    expect(sql).toContain('has_master_shadow_access');
    expect(sql).toContain("role not in ('athlete', 'parent')");
    expect(params).toEqual(['staff-1', true]);
  });

  test('revokes the flag', async () => {
    mockAccountUpdate.mockResolvedValueOnce({
      account_id: 'staff-1',
      role: 'staff',
      organization_id: 'org-1',
      has_master_shadow_access: false,
    });

    const result = await setAccountMasterShadowAccess('staff-1', false);

    expect(result.hasMasterShadowAccess).toBe(false);
    const [, params] = mockAccountUpdate.mock.calls[0];
    expect(params).toEqual(['staff-1', false]);
  });

  test('throws when the account does not exist', async () => {
    mockAccountUpdate.mockResolvedValueOnce(null);

    await expect(setAccountMasterShadowAccess('missing', true)).rejects.toThrow('Not found');
  });

  // The WHERE clause itself excludes athlete/parent rows, so a targeted athlete
  // or parent account_id matches zero rows and falls into the same "not found"
  // path as a nonexistent account -- deliberately not a different, more
  // informative message, so the response cannot be used to fingerprint which
  // account_ids exist versus which exist but are ineligible.
  test('refuses an athlete or parent target by matching no rows', async () => {
    mockAccountUpdate.mockResolvedValueOnce(null);

    await expect(setAccountMasterShadowAccess('athlete-1', true)).rejects.toThrow(
      'Not found: no such account, or its role cannot hold cross-organization access',
    );
    // The deleted lookup excludes those roles too, so a deleted athlete or
    // parent gets this same answer.
    expect(mockQuery.mock.calls[0][0]).toContain("a.role not in ('athlete', 'parent')");
  });

  // OD-2026-09-30-004 e2: a deleted login is given, or stripped of, nothing.
  test('the update excludes a deleted login, and a deleted staff login is refused 409 by name', async () => {
    mockAccountUpdate.mockResolvedValueOnce(null);
    mockQuery.mockResolvedValueOnce([{ '?column?': 1 }]);

    await expect(setAccountMasterShadowAccess('staff-deleted', true)).rejects.toMatchObject({
      status: 409,
      code: 'DELETED_LOGIN',
    });
    expect(mockAccountUpdate.mock.calls[0][0]).toContain('and not (a.deleted_at is not null)');
  });

  // Review of PR #2968, finding 1: resolvePrincipal reads the flag live, so a
  // session issued before a grant would gain cross-organization access.
  test('a grant ends every session the account holds, in the same transaction as the update', async () => {
    mockAccountUpdate.mockResolvedValueOnce({ account_id: 'staff-1', role: 'staff', organization_id: 'org-1', has_master_shadow_access: true });

    await setAccountMasterShadowAccess('staff-1', true);

    expect(mockWithTransaction).toHaveBeenCalledTimes(1);
    const statements = txClient.query.mock.calls as Array<[string, unknown[]]>;
    expect(statements).toHaveLength(2);
    expect(statements[0][0]).toContain('update pilot.accounts');
    // By account alone, so a labelling row of this account ends with the rest.
    expect(statements[1][0]).toBe('update pilot.session_tokens set revoked_at = now() where account_id = $1 and revoked_at is null');
    expect(statements[1][1]).toEqual(['staff-1']);
  });

  test('a revoke ends no session (the next request already reads the flag off), and a refused grant ends none', async () => {
    mockAccountUpdate.mockResolvedValueOnce({ account_id: 'staff-1', role: 'staff', organization_id: 'org-1', has_master_shadow_access: false });
    await setAccountMasterShadowAccess('staff-1', false);
    expect(txClient.query).toHaveBeenCalledTimes(1);

    txClient.query.mockClear();
    mockAccountUpdate.mockResolvedValueOnce(null);
    await expect(setAccountMasterShadowAccess('athlete-1', true)).rejects.toThrow('Not found');
    expect(txClient.query).toHaveBeenCalledTimes(1);
  });
});
