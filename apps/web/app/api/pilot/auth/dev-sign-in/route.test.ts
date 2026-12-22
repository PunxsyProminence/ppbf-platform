/**
 * @jest-environment node
 */
import { NextRequest } from 'next/server';

import { POST } from './route';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { withTransaction } from '@/src/server/pilot/db';
import { PILOT_SESSION_COOKIE } from '@/src/server/pilot/env';
import { hashToken } from '@/src/server/pilot/security';

/*
  The route and mintDevSession together, against a fake transaction client
  that answers the account and organization reads and records every session
  insert. "No session" below means both: no cookie on the response, and no
  committed insert into pilot.session_tokens.
*/

jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn(async () => undefined) }));
jest.mock('@/src/server/pilot/db', () => ({
  ...jest.requireActual('@/src/server/pilot/db'),
  withTransaction: jest.fn(),
}));
// PPBF_DURABLE_RATE_LIMIT is unset here, so the limiter is the in-memory one.
jest.mock('@/src/server/pilot/rateLimit', () => {
  const actual = jest.requireActual('@/src/server/pilot/rateLimit');
  return {
    ...actual,
    getClientIp: () => '203.0.113.7',
    reserveAttempts: jest.fn(actual.reserveAttempts),
    clearDurableRateLimit: jest.fn(actual.clearDurableRateLimit),
  };
});

const audit = jest.mocked(writePilotAuditEvent);
const transaction = jest.mocked(withTransaction);
const rateLimit = jest.requireMock('@/src/server/pilot/rateLimit') as {
  reserveAttempts: jest.Mock;
  clearDurableRateLimit: jest.Mock;
  clearRateLimit: (key: string) => void;
};

const SECRET = 'fixture-secret-of-forty-characters-00000';
const IP_KEY = 'dev_signin_ip:203.0.113.7';
const STAGING_ENV = {
  CONTAINER_APP_NAME: 'app-ppbf-staging',
  AZURE_POSTGRES_CONNECTION_STRING: 'postgresql://u:p@ppbf-pg-staging-ab12cd.postgres.database.azure.com:5432/ppbf_staging?sslmode=require',
  PPBF_DEV_SIGNIN_ENABLED: 'true',
  PPBF_DEV_SIGNIN_SECRET: SECRET,
  // A week ahead: inside the 31-day limit, and later than a normal 24-hour session.
  PPBF_DEV_SIGNIN_EXPIRES_AT: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
  PPBF_DEV_SIGNIN_ACCOUNT_IDS: 'zz_test_athlete,zz_test_admin,zz_test_owner,zz_test_local_coach,zz_test_master_coach',
  PPBF_DEV_SIGNIN_ORGANIZATION_IDS: undefined as string | undefined,
};
const PRODUCTION_LIKE = {
  ...STAGING_ENV,
  CONTAINER_APP_NAME: 'app-ppbf-production',
  AZURE_POSTGRES_CONNECTION_STRING: 'postgresql://u:p@ppbf-pg-195892.postgres.database.azure.com:5432/postgres?sslmode=require',
};

interface AccountFixture {
  account_id: string;
  role: string;
  organization_id: string | null;
  is_platform_owner: boolean;
  auth_provider: string;
  active_flag: boolean;
  account_deleted: boolean;
  has_master_shadow_access: boolean;
  membership_role: string | null;
}
const ACCOUNTS: Record<string, AccountFixture> = {
  zz_test_athlete: {
    account_id: 'zz_test_athlete', role: 'athlete', organization_id: 'org-test', is_platform_owner: false,
    auth_provider: 'ppbf_local', active_flag: true, account_deleted: false, has_master_shadow_access: false, membership_role: 'athlete',
  },
  zz_test_admin: {
    account_id: 'zz_test_admin', role: 'organization_admin', organization_id: 'org-test', is_platform_owner: false,
    auth_provider: 'microsoft', active_flag: true, account_deleted: false, has_master_shadow_access: false, membership_role: 'organization_admin',
  },
  zz_test_owner: {
    account_id: 'zz_test_owner', role: 'platform_owner', organization_id: 'org-test', is_platform_owner: true,
    auth_provider: 'microsoft', active_flag: true, account_deleted: false, has_master_shadow_access: false, membership_role: 'platform_owner',
  },
  zz_test_local_coach: {
    account_id: 'zz_test_local_coach', role: 'coach', organization_id: 'org-test', is_platform_owner: false,
    auth_provider: 'ppbf_local', active_flag: true, account_deleted: false, has_master_shadow_access: false, membership_role: 'coach',
  },
  zz_test_master_coach: {
    account_id: 'zz_test_master_coach', role: 'coach', organization_id: 'org-test', is_platform_owner: false,
    auth_provider: 'microsoft', active_flag: true, account_deleted: false, has_master_shadow_access: true, membership_role: 'coach',
  },
};

let committedSessions: unknown[][];
let organizationStatus: string;
const saved: Record<string, string | undefined> = {};

function setEnv(env: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(env)) {
    if (!(key in saved)) saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  rateLimit.clearRateLimit(IP_KEY);
  committedSessions = [];
  organizationStatus = 'active';
  setEnv(STAGING_ENV);
  transaction.mockImplementation(async (fn) => {
    const pending: unknown[][] = [];
    const client = {
      query: jest.fn(async (sql: string, params: unknown[]) => {
        if (/from pilot\.accounts a/.test(sql)) {
          const row = ACCOUNTS[String(params[0])];
          return { rows: row ? [row] : [] };
        }
        if (/from pilot\.organizations o/.test(sql)) return { rows: [{ status: organizationStatus }] };
        if (/insert into pilot\.session_tokens/.test(sql)) pending.push(params);
        return { rows: [] };
      }),
    };
    // Commits only when the callback returns, as the real helper does.
    const result = await fn(client as never);
    committedSessions.push(...pending);
    return result;
  });
});

afterAll(() => setEnv(Object.fromEntries(Object.keys(saved).map((key) => [key, saved[key]]))));

function post(accountId: unknown, secret: string | null = SECRET) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (secret !== null) headers['x-ppbf-dev-signin-secret'] = secret;
  return POST(new NextRequest('http://localhost/api/pilot/auth/dev-sign-in', {
    method: 'POST',
    headers,
    body: JSON.stringify({ account_id: accountId }),
  }));
}

function auditedReasons(): unknown[] {
  return audit.mock.calls.map(([event]) => (event.details as { reason?: unknown }).reason);
}

async function expectRefused(response: Response) {
  expect(response.status).toBe(404);
  expect(await response.text()).toBe('');
  expect(response.headers.get('set-cookie')).toBeNull();
  expect(committedSessions).toEqual([]);
}

describe('production is refused even with every door variable copied onto it', () => {
  test('404, no session, and nothing read or written: no limiter, no audit row, no database', async () => {
    setEnv(PRODUCTION_LIKE);
    await expectRefused(await post('zz_test_athlete'));
    expect(rateLimit.reserveAttempts).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  test.each([
    ['production app name only', { CONTAINER_APP_NAME: 'app-ppbf-production' }],
    ['production database only', { AZURE_POSTGRES_CONNECTION_STRING: PRODUCTION_LIKE.AZURE_POSTGRES_CONNECTION_STRING }],
    ['no container app name', { CONTAINER_APP_NAME: undefined }],
  ])('%s: refused the same way', async (_label, change) => {
    setEnv(change);
    await expectRefused(await post('zz_test_athlete'));
    expect(audit).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });
});

describe('a closed door on staging is refused like production: 404, and nothing read or written', () => {
  test.each([
    ['disabled', { PPBF_DEV_SIGNIN_ENABLED: undefined }],
    ['expired', { PPBF_DEV_SIGNIN_EXPIRES_AT: '2020-01-01T00:00:00Z' }],
    // Round 3b: a dev session ends 60 minutes before the door, so a door within the hour is closed.
    ['expiry 59 minutes ahead', { PPBF_DEV_SIGNIN_EXPIRES_AT: new Date(Date.now() + 59 * 60 * 1000).toISOString() }],
    ['expiry missing', { PPBF_DEV_SIGNIN_EXPIRES_AT: undefined }],
    ['secret unset on the server', { PPBF_DEV_SIGNIN_SECRET: undefined }],
    ['account allowlist unset', { PPBF_DEV_SIGNIN_ACCOUNT_IDS: undefined }],
  ])('%s', async (_label, change) => {
    setEnv(change);
    await expectRefused(await post('zz_test_athlete'));
    expect(rateLimit.reserveAttempts).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });
});

describe('every refusal behind an open door is a bare 404 with no session, and is audited with its reason', () => {

  test.each([
    ['missing secret header', null],
    ['wrong secret', `${SECRET.slice(0, -1)}1`],
  ])('%s: counted before the compare, refused as bad_secret', async (_label, secret) => {
    await expectRefused(await post('zz_test_athlete', secret));
    expect(rateLimit.reserveAttempts).toHaveBeenCalledWith([IP_KEY]);
    expect(auditedReasons()).toEqual(['bad_secret']);
    expect(transaction).not.toHaveBeenCalled();
  });

  test('rate limited: refused before the secret is compared; logged, not audited, so the per-IP limit bounds audit rows', async () => {
    rateLimit.reserveAttempts.mockResolvedValueOnce({ isLimited: true, key: IP_KEY, durable: false, delayMs: 1000 });
    await expectRefused(await post('zz_test_athlete'));
    expect(audit).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  test('a burst of wrong secrets from one IP writes at most a few audit rows', async () => {
    for (let i = 0; i < 8; i += 1) await post('zz_test_athlete', 'a-guess-that-is-not-the-secret');
    expect(auditedReasons().length).toBeGreaterThan(0);
    expect(auditedReasons().length).toBeLessThan(8);
    expect(auditedReasons().every((reason) => reason === 'bad_secret')).toBe(true);
  });

  test('an account that is not on the test allowlist: recorded as unlisted plus its length, never by name', async () => {
    await expectRefused(await post('real_member_account'));
    expect(auditedReasons()).toEqual(['not_allowlisted']);
    expect(audit.mock.calls[0][0]).toMatchObject({
      event_type: 'dev_signin', entity_id: 'unlisted', organization_id: null,
      details: { outcome: 'refused', reason: 'not_allowlisted', submitted_length: 'real_member_account'.length },
    });
    expect(JSON.stringify(audit.mock.calls)).not.toContain('real_member_account');
    expect(transaction).not.toHaveBeenCalled();
  });

  // Review of PR #2968, finding 5: the secret pasted into the account field.
  test('a secret submitted as the account id never reaches an audit row or the log', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await expectRefused(await post(SECRET));
    rateLimit.clearRateLimit(IP_KEY); // the in-memory limiter holds the IP for a second after each attempt
    await expectRefused(await post(`${SECRET}${'x'.repeat(200)}`));
    expect(auditedReasons()).toEqual(['not_allowlisted', 'no_account_id']);
    expect(audit.mock.calls.map(([event]) => event.entity_id)).toEqual(['unlisted', 'unlisted']);
    expect(JSON.stringify(audit.mock.calls)).not.toContain(SECRET.slice(0, 12));
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SECRET.slice(0, 12));
    warn.mockRestore();
  });

  test('no account id', async () => {
    await expectRefused(await post(undefined));
    expect(auditedReasons()).toEqual(['no_account_id']);
    expect(audit.mock.calls[0][0]).toMatchObject({ entity_id: 'unknown', details: { outcome: 'refused', reason: 'no_account_id' } });
  });

  test('an allowlisted account refused later is recorded by its id', async () => {
    await expectRefused(await post('zz_test_owner'));
    expect(audit.mock.calls[0][0]).toMatchObject({ entity_id: 'zz_test_owner', details: { outcome: 'refused', reason: 'platform_admin' } });
  });

  test('a platform owner, even when allowlisted', async () => {
    await expectRefused(await post('zz_test_owner'));
    expect(auditedReasons()).toEqual(['platform_admin']);
  });

  test('an account with master SHADOW access, even when allowlisted', async () => {
    await expectRefused(await post('zz_test_master_coach'));
    expect(auditedReasons()).toEqual(['master_shadow_access']);
  });

  test('an account whose gym is not on PPBF_DEV_SIGNIN_ORGANIZATION_IDS, when that is set', async () => {
    setEnv({ PPBF_DEV_SIGNIN_ORGANIZATION_IDS: 'org-other' });
    await expectRefused(await post('zz_test_athlete'));
    expect(auditedReasons()).toEqual(['organization_not_allowlisted']);
  });

  test('a local coach (its own sign-in could not mint this session)', async () => {
    await expectRefused(await post('zz_test_local_coach'));
    expect(auditedReasons()).toEqual(['credential_mismatch']);
  });

  test('a suspended organization', async () => {
    organizationStatus = 'suspended';
    await expectRefused(await post('zz_test_athlete'));
    expect(auditedReasons()).toEqual(['organization_not_active']);
  });

  test('no secret value ever reaches an audit row', async () => {
    await post('zz_test_athlete', 'a-guess-that-is-not-the-secret');
    await post('zz_test_athlete');
    expect(JSON.stringify(audit.mock.calls)).not.toContain(SECRET);
    expect(JSON.stringify(audit.mock.calls)).not.toContain('a-guess-that-is-not-the-secret');
  });
});

describe('success issues the normal session for an allowlisted test account', () => {
  test('a test athlete: the normal cookie, one pin session row, one issued audit row in the same transaction', async () => {
    const response = await post('zz_test_athlete');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true, account_id: 'zz_test_athlete', role: 'athlete', organization_id: 'org-test', sign_in_method: 'pin',
    });

    const cookie = response.cookies.get(PILOT_SESSION_COOKIE);
    expect(cookie?.value).toMatch(/^[0-9a-f]{64}$/);
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/' });

    expect(committedSessions).toHaveLength(1);
    const [tokenHash, accountId, organizationId, expiresAt, method] = committedSessions[0];
    expect(tokenHash).toBe(hashToken(cookie!.value));
    expect([accountId, organizationId, method]).toEqual(['zz_test_athlete', 'org-test', 'pin']);
    // The normal 24-hour lifetime (the door's expiry is far off here).
    expect((expiresAt as Date).getTime() - Date.now()).toBeGreaterThan(23.9 * 60 * 60 * 1000);

    expect(audit).toHaveBeenCalledTimes(1);
    const [event, client] = audit.mock.calls[0];
    expect(client).toBeDefined();
    expect(event).toMatchObject({
      event_type: 'dev_signin',
      actor_account_id: 'zz_test_athlete',
      organization_id: 'org-test',
      entity_id: 'zz_test_athlete',
      details: { outcome: 'issued', sign_in_method: 'pin', session_token_hash_prefix: hashToken(cookie!.value).slice(0, 16) },
    });
    // A prefix, not the hash: enough to find the row, nothing to present.
    expect(JSON.stringify(event)).not.toContain(hashToken(cookie!.value));
    expect(JSON.stringify(event)).not.toContain(cookie!.value);
    expect(rateLimit.clearDurableRateLimit).toHaveBeenCalledWith(IP_KEY);
  });

  test('an account in a gym named on PPBF_DEV_SIGNIN_ORGANIZATION_IDS is admitted', async () => {
    setEnv({ PPBF_DEV_SIGNIN_ORGANIZATION_IDS: 'org-other, org-test' });
    expect((await post('zz_test_athlete')).status).toBe(200);
  });

  test('a test gym admin gets a microsoft session', async () => {
    const response = await post('zz_test_admin');
    expect(response.status).toBe(200);
    expect(committedSessions[0][4]).toBe('microsoft');
  });

  // Round 3b (App Overwatch, H7 kept): one labelling hour before the door, so a
  // 60-minute labelling mode started from this session still ends by the door.
  test('the session ends 60 minutes before the door, if that is sooner than 24 hours', async () => {
    const door = new Date(Date.now() + 90 * 60 * 1000);
    setEnv({ PPBF_DEV_SIGNIN_EXPIRES_AT: door.toISOString() });
    const response = await post('zz_test_athlete');
    expect(response.status).toBe(200);
    expect((committedSessions[0][3] as Date).getTime()).toBe(door.getTime() - 60 * 60 * 1000);
    expect(response.cookies.get(PILOT_SESSION_COOKIE)?.maxAge).toBeLessThanOrEqual(30 * 60);
  });

  test('if the audit row cannot be written, no session exists', async () => {
    audit.mockImplementationOnce(async () => {
      throw Object.assign(new Error('check violation'), { code: '23514' });
    });
    await expectRefused(await post('zz_test_athlete'));
  });
});
