// The labelling-only session (PUNCH-1 item 4, design comment 7411059591):
// how auth.ts and http.ts tell it apart from a full session, over a mocked
// database. What only real SQL can prove -- that the filter refuses the row,
// the 60-minute clock, the one-row-per-mode index -- is in
// labellingMode.pg.test.ts.

import { NextRequest } from 'next/server';

type FakeClient = { query: jest.Mock };
let txClient: FakeClient;

jest.mock('./db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(txClient)),
  isLoopbackPostgresConnectionString: jest.requireActual('./db').isLoopbackPostgresConnectionString,
}));

import {
  endLabellingMode,
  LABELLING_MODE_MINUTES,
  LABELLING_MODE_SECONDS,
  logoutWithToken,
  resolveLabellingPrincipal,
  resolvePrincipal,
  startLabellingMode,
  switchLabeller,
  type LabellingPrincipal,
} from './auth';
import { query, queryOne, withTransaction } from './db';
import { PILOT_SESSION_COOKIE } from './env';
import { requireLabellingPrincipal } from './http';
import { eligibleLabellerSql } from './labellerCredentials';
import { hashToken } from './security';

/** The key a labelling row is stored under (ruling 4a-m-Q2 A), stated here independently. */
const labellingKey = (token: string) => `labelling:${hashToken(token)}`;

const mockQueryOne = queryOne as jest.Mock;
const mockQuery = query as jest.Mock;
const mockWithTransaction = withTransaction as jest.Mock;

const MODE_ID = '0b8e1f2a-6c3d-4e5f-8a9b-1c2d3e4f5a6b';
const ENDS = new Date('2026-12-04T13:00:00.000Z');

function requestWithToken(token = 'tablet-token') {
  return new NextRequest('http://localhost/api/pilot/whatever', {
    headers: { cookie: `${PILOT_SESSION_COOKIE}=${token}` },
  });
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    account_id: 'coach-a',
    role: 'coach',
    home_role: 'coach',
    home_organization_id: 'org-1',
    organization_id: 'org-1',
    is_platform_owner: false,
    athlete_id: null,
    auth_provider: 'microsoft',
    active_flag: true,
    has_master_shadow_access: false,
    must_change_pin: false,
    organization_status: 'active',
    holds_board_seat: false,
    sign_in_method: 'magic_link',
    labelling_mode_id: null,
    session_expires_at: new Date('2026-12-05T12:00:00.000Z'),
    ...overrides,
  };
}

const LABELLING_ROW = { sign_in_method: 'labelling_pin', labelling_mode_id: MODE_ID, session_expires_at: ENDS };

beforeEach(() => {
  jest.clearAllMocks();
  txClient = { query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }) };
});

describe('the default deny: resolvePrincipal refuses a labelling session in its own query', () => {
  test('the full-session query excludes a labelling_pin row, and never reads the mode column', async () => {
    mockQueryOne.mockResolvedValueOnce(row());
    await resolvePrincipal(requestWithToken());
    const [sql] = mockQueryOne.mock.calls[0];
    expect(sql).toContain("st.sign_in_method is distinct from 'labelling_pin'");
    // Code deployed ahead of the 4a-m migration must fail labelling-mode
    // requests only, so the query every other route runs must not name it.
    expect(sql).not.toContain('st.labelling_mode_id');
    expect(sql).not.toMatch(/[^ ]labelling_mode_id/);
  });

  test('the labelling query is the same lookup with only that exclusion dropped', async () => {
    mockQueryOne.mockResolvedValueOnce(row());
    await resolvePrincipal(requestWithToken());
    mockQueryOne.mockResolvedValueOnce(row());
    await resolveLabellingPrincipal(requestWithToken());
    const [fullSql, fullParams] = mockQueryOne.mock.calls[0];
    const [labellingSql, labellingParams] = mockQueryOne.mock.calls[1];
    expect(labellingSql).not.toContain("is distinct from 'labelling_pin'");
    expect(labellingSql).toContain('st.labelling_mode_id');
    for (const filter of ['st.revoked_at is null', 'st.expires_at > now()', 'om.active_flag = true', 'and not (a.deleted_at is not null)']) {
      expect(fullSql).toContain(filter);
      expect(labellingSql).toContain(filter);
    }
    // Only the labelling lookup also tries the key a labelling row is stored under.
    expect(fullSql).toContain('where st.token_hash = $1\n');
    expect(labellingSql).toContain('where st.token_hash in ($1, $2)\n');
    expect(fullParams).toEqual([hashToken('tablet-token')]);
    expect(labellingParams).toEqual([hashToken('tablet-token'), labellingKey('tablet-token')]);
  });
});

describe('resolveLabellingPrincipal', () => {
  test('a labelling row resolves with its mode and end time', async () => {
    mockQueryOne.mockResolvedValueOnce(row(LABELLING_ROW));
    const principal = await resolveLabellingPrincipal(requestWithToken());
    expect(principal).toMatchObject({
      accountId: 'coach-a',
      role: 'coach',
      organizationId: 'org-1',
      sessionToken: 'tablet-token',
      signInMethod: 'labelling_pin',
      labellingModeId: MODE_ID,
      expiresAt: ENDS,
    });
  });

  test('a full session resolves exactly as resolvePrincipal resolves it, with no mode and no end time', async () => {
    mockQueryOne.mockResolvedValueOnce(row());
    const viaFull = await resolvePrincipal(requestWithToken());
    mockQueryOne.mockResolvedValueOnce(row());
    const viaLabelling = await resolveLabellingPrincipal(requestWithToken());
    expect(viaLabelling).toEqual({ ...viaFull, labellingModeId: null, expiresAt: null });
    expect(viaFull).not.toHaveProperty('labellingModeId');
  });

  test('no cookie is nobody, with no query', async () => {
    expect(await resolveLabellingPrincipal(new NextRequest('http://localhost/x'))).toBeNull();
    expect(mockQueryOne).not.toHaveBeenCalled();
  });

  // The same post-lookup checks as resolvePrincipal, because it is the same code.
  test.each([
    ['an inactive account', { active_flag: false }],
    ['a suspended organization', { organization_status: 'suspended' }],
    ['a membership role the sign-in credential does not fit', { role: 'organization_admin', home_role: 'coach' }],
    ['a labelling method with no mode id', { sign_in_method: 'labelling_pin', labelling_mode_id: null }],
    ['a mode id on a session that is not a labelling one', { sign_in_method: 'magic_link', labelling_mode_id: MODE_ID }],
  ])('refuses %s', async (_label, overrides) => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockQueryOne.mockResolvedValueOnce(row({ ...LABELLING_ROW, ...overrides }));
    expect(await resolveLabellingPrincipal(requestWithToken())).toBeNull();
    warn.mockRestore();
  });

  test.each([
    ['a labelling row, under its labelling key', LABELLING_ROW, labellingKey('tablet-token')],
    ['a full session, under its plain key', {}, hashToken('tablet-token')],
  ])('revokes a privileged local session: %s', async (_label, overrides, key) => {
    mockQueryOne.mockResolvedValueOnce(row({ ...overrides, auth_provider: 'ppbf_local' }));
    expect(await resolveLabellingPrincipal(requestWithToken())).toBeNull();
    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toContain('update pilot.session_tokens set revoked_at = now()');
    expect(params).toEqual([key]);
  });

  test('logoutWithToken revokes the cookie\'s row under either key', async () => {
    await logoutWithToken('tablet-token');
    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toContain('where token_hash in ($1, $2) and revoked_at is null');
    expect(params).toEqual([hashToken('tablet-token'), labellingKey('tablet-token')]);
  });
});

describe('requireLabellingPrincipal', () => {
  test('no session is Unauthorized', async () => {
    mockQueryOne.mockResolvedValueOnce(null);
    await expect(requireLabellingPrincipal(requestWithToken())).rejects.toThrow(/^Unauthorized/);
  });

  test('keeps requirePrincipal\'s stop for a session that still owes a PIN change', async () => {
    mockQueryOne.mockResolvedValueOnce(row({ ...LABELLING_ROW, must_change_pin: true }));
    await expect(requireLabellingPrincipal(requestWithToken())).rejects.toThrow('Forbidden: PIN change required');
  });

  // The labelling page's 18 handlers used to take requirePrincipal, whose stop
  // refuses a full session that owes a PIN change; this gate must still
  // refuse it (review of 4a-2, B1).
  test('keeps the stop for a FULL session that still owes a PIN change, too', async () => {
    mockQueryOne.mockResolvedValueOnce(row({ must_change_pin: true }));
    await expect(requireLabellingPrincipal(requestWithToken())).rejects.toThrow('Forbidden: PIN change required');
  });

  test('admits a labelling session and a full session alike', async () => {
    mockQueryOne.mockResolvedValueOnce(row(LABELLING_ROW));
    await expect(requireLabellingPrincipal(requestWithToken())).resolves.toMatchObject({ labellingModeId: MODE_ID });
    mockQueryOne.mockResolvedValueOnce(row());
    await expect(requireLabellingPrincipal(requestWithToken())).resolves.toMatchObject({ labellingModeId: null });
  });
});

function labellingPrincipal(): LabellingPrincipal {
  return {
    accountId: 'coach-a',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'tablet-token',
    authProvider: 'microsoft',
    signInMethod: 'labelling_pin',
    labellingModeId: MODE_ID,
    expiresAt: ENDS,
  };
}

/**
 * Review of PR #2968, round 4: taken on the account a new row is derived for,
 * before it is written, so a master SHADOW grant (which updates that account
 * row) and the derivation serialize. labellingMode.pg.test.ts and
 * devSignIn.pg.test.ts prove the ordering against real Postgres.
 */
const ACCOUNT_SHARE_LOCK = 'select 1 from pilot.accounts where account_id = $1 for share';

/** Every statement the transaction ran, in order, as [sql, params]. */
function statements(): Array<[string, unknown[]]> {
  return txClient.query.mock.calls as Array<[string, unknown[]]>;
}

describe('the three writes each run in one transaction, and never outside it', () => {
  test('the mode is 60 minutes', () => {
    expect(LABELLING_MODE_MINUTES).toBe(60);
    expect(LABELLING_MODE_SECONDS).toBe(3600);
  });

  test('start locks the account, revokes the caller\'s own full token, then mints a labelling row with an explicit end', async () => {
    txClient.query
      .mockResolvedValueOnce({ rows: [{}], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ labelling_mode_id: MODE_ID, expires_at: ENDS }], rowCount: 1 });
    const full = { ...labellingPrincipal(), sessionToken: 'full-token', signInMethod: 'magic_link' as const };
    const minted = await startLabellingMode(full);

    expect(mockWithTransaction).toHaveBeenCalledTimes(1);
    expect(mockQuery).not.toHaveBeenCalled();
    const [[accountLock, accountLockParams], [revoke, revokeParams], [mint, mintParams]] = statements();
    expect(accountLock).toBe(ACCOUNT_SHARE_LOCK);
    expect(accountLockParams).toEqual(['coach-a']);
    expect(revoke).toContain('set revoked_at = now()');
    expect(revoke).toContain("sign_in_method is distinct from 'labelling_pin'");
    expect(revokeParams).toEqual([hashToken('full-token'), 'coach-a', 'org-1']);
    expect(mint).toContain('insert into pilot.session_tokens');
    expect(mint).toContain('expires_at');
    expect(mint).toContain("'labelling_pin'");
    expect(mint).toContain('gen_random_uuid()');
    expect(mintParams).toEqual([labellingKey(minted.token), 'coach-a', 'org-1', 60]);
    expect(minted).toEqual({ token: expect.stringMatching(/^[0-9a-f]{64}$/), labellingModeId: MODE_ID, expiresAt: ENDS });
  });

  test('start mints nothing when the caller\'s token was not live to revoke', async () => {
    txClient.query
      .mockResolvedValueOnce({ rows: [{}], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(startLabellingMode(labellingPrincipal())).rejects.toThrow(/^Unauthorized/);
    expect(statements()).toHaveLength(2);
  });

  // One statement revokes the live row and mints the next one from it, so the
  // end time, mode id and organization are the live row's own, copied in SQL
  // (review of 4a-m, F1 and F6), never taken from the request or recomputed.
  test('switch revokes the live, unexpired row of this mode and mints the next labeller from that row, in one statement', async () => {
    txClient.query
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{}], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ labelling_mode_id: MODE_ID, expires_at: ENDS, seconds_left: 1234 }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ role: 'organization_admin' }], rowCount: 1 });
    const minted = await switchLabeller(labellingPrincipal(), 'admin-b');

    expect(mockWithTransaction).toHaveBeenCalledTimes(1);
    expect(mockQuery).not.toHaveBeenCalled();
    const [[lock, lockParams], [accountLock, accountLockParams], [swap, swapParams], [member, memberParams]] = statements();
    // The mode's lock, the one an end takes too (review of 4a-1, A1).
    expect(lock).toContain('pg_advisory_xact_lock');
    expect(lockParams).toEqual([MODE_ID]);
    // Then the next labeller's account, before the row minted for it.
    expect(accountLock).toBe(ACCOUNT_SHARE_LOCK);
    expect(accountLockParams).toEqual(['admin-b']);
    expect(swap).toContain('set revoked_at = now()');
    expect(swap).toContain('revoked_at is null');
    expect(swap).toContain('expires_at > clock_timestamp()');
    expect(swap).toContain('returning organization_id, labelling_mode_id, expires_at');
    expect(swap).toContain("select $4, $5, e.organization_id, e.expires_at, 'labelling_pin', e.labelling_mode_id");
    expect(swapParams).toEqual([labellingKey('tablet-token'), 'org-1', MODE_ID, labellingKey(minted.token), 'admin-b']);
    // The seconds left come from the database clock (review of 4a-1, A3).
    expect(swap).toContain('floor(extract(epoch from expires_at - now()))');
    expect(member).toContain('pilot.organization_memberships');
    expect(member).toContain("role in ('coach', 'organization_admin', 'admin')");
    // The PIN check's own eligibility (review of 4a-1, A2).
    expect(member).toContain(eligibleLabellerSql('$2'));
    expect(memberParams).toEqual(['admin-b', 'org-1']);
    expect(minted).toMatchObject({ labellingModeId: MODE_ID, expiresAt: ENDS, secondsLeft: 1234, role: 'organization_admin' });
  });

  test('switch mints nothing for a mode that has ended or expired', async () => {
    txClient.query
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{}], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(switchLabeller(labellingPrincipal(), 'admin-b')).rejects.toThrow(/^Unauthorized/);
    expect(statements()).toHaveLength(3);
  });

  test('switch is undone when the picked labeller holds no labelling membership here', async () => {
    txClient.query
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{}], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ labelling_mode_id: MODE_ID, expires_at: ENDS, seconds_left: 1 }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(switchLabeller(labellingPrincipal(), 'parent-b')).rejects.toThrow(/^Forbidden/);
  });

  // The database bounds each row only against its own created_at (review of
  // 4a-m, F1 and F5), so no statement here may write it, or anything but
  // revoked_at on an existing row.
  test('no statement writes created_at, and every update sets revoked_at and nothing else', async () => {
    txClient.query.mockResolvedValue({ rows: [{ labelling_mode_id: MODE_ID, expires_at: ENDS, role: 'coach' }], rowCount: 1 });
    await startLabellingMode({ ...labellingPrincipal(), signInMethod: 'magic_link' });
    await switchLabeller(labellingPrincipal(), 'coach-b');
    await endLabellingMode(labellingPrincipal());
    expect(statements().length).toBeGreaterThanOrEqual(4);
    for (const [sql] of statements()) {
      expect(sql).not.toContain('created_at');
      for (const set of sql.match(/\bset\s+[\s\S]*?\bwhere\b/g) ?? []) {
        expect(set.replace(/\s+/g, ' ')).toBe('set revoked_at = now() where');
      }
    }
  });

  test('switch and end refuse a full session outright', async () => {
    const full = { ...labellingPrincipal(), labellingModeId: null, expiresAt: null };
    await expect(switchLabeller(full, 'admin-b')).rejects.toThrow(/^Forbidden/);
    await expect(endLabellingMode(full)).rejects.toThrow(/^Forbidden/);
    expect(statements()).toHaveLength(0);
  });

  // Review of 4a-1, A1: an end ends the mode, not only the cookie's row, so a
  // switch that committed after the caller resolved is ended too.
  test('end finds the mode by the cookie\'s own row, takes the mode\'s lock, and revokes every live row of it', async () => {
    txClient.query
      .mockResolvedValueOnce({ rows: [{ labelling_mode_id: MODE_ID, organization_id: 'org-1' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 2 });
    expect(await endLabellingMode(labellingPrincipal())).toBe(2);
    expect(mockWithTransaction).toHaveBeenCalledTimes(1);
    const [[own, ownParams], [lock, lockParams], [end, endParams]] = statements();
    expect(own).not.toContain('revoked_at');
    expect(ownParams).toEqual([labellingKey('tablet-token')]);
    expect(lock).toContain('pg_advisory_xact_lock');
    expect(lockParams).toEqual([MODE_ID]);
    expect(end).toContain('set revoked_at = now()');
    expect(end).toContain('where labelling_mode_id = $1');
    expect(end).not.toContain('token_hash');
    expect(endParams).toEqual([MODE_ID, 'org-1']);
  });

  test('end revokes nothing when the cookie names no labelling row', async () => {
    txClient.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    expect(await endLabellingMode(labellingPrincipal())).toBe(0);
    expect(statements()).toHaveLength(1);
  });
});
