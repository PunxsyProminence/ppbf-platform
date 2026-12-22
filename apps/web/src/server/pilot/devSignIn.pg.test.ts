// Real PostgreSQL proof for the staging development sign-in (PR #2968, review
// round 3: ChatGPT CHANGES 281f8743, findings 1 to 3; round 3b keeps H7).
//
// WHY REAL POSTGRES. The findings are about rows: a session that outlives a
// privilege change, a labelling row that outlives the door, and close-now
// SQL that has to find every door session. A mocked database answers whatever
// it is told. Here the REAL dev-sign-in and labelling-mode route handlers and
// the REAL auth functions run against an embedded Postgres built with the
// full schema, with db.ts routed to it.
//
// What it proves:
//   1. The door mints a real session and its audit row under the real
//      event_type check (the vocabulary migration admits 'dev_signin').
//   2. A master SHADOW grant after a dev sign-in ends that session at once; a
//      different account's session lives on; the door then refuses the account.
//      Round 4: a grant and a labelling start that overlap, on two connections,
//      in either order, leave no live labelling row behind. Round 5: the same
//      for a Microsoft sign-in, whose session a grant that commits after it
//      revokes, and which waits for a grant that is in flight.
//   3. A dev session ends 60 minutes before the door, so a labelling mode
//      started from it (60 minutes, H7, unchanged) ends by the door's expiry,
//      and none can start once the dev session has ended; a labelling mode
//      from an ordinary 24-hour session also lasts exactly 60 minutes.
//   4. The close-now SQL in docs/current/STAGING_DEV_SIGN_IN.md, read from the
//      doc itself, revokes every session of every account the door ever
//      issued one to (an account taken off the allowlist while the door was
//      open included) and the labelling modes started from them, leaves other
//      sessions alone, and its proof query, built on the very same predicates,
//      then reads 0.
//
// The staging connection string below is a fixture for the fence only: db.ts
// is mocked, so nothing connects to it. Spins up the same disposable,
// local-only embedded Postgres the other .pg suites use. It NEVER connects to
// production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

// Routes db.ts into this suite's embedded database.
let activeClient: Client | null = null;

function live(): Client {
  if (!activeClient) throw new Error('test bug: no active embedded client');
  return activeClient;
}

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => (await live().query(text, params)).rows),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => (await live().query(text, params)).rows[0] ?? null),
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    await live().query('BEGIN');
    try {
      const result = await fn(live());
      await live().query('COMMIT');
      return result;
    } catch (error) {
      await live().query('ROLLBACK');
      throw error;
    }
  }),
  withPoolClient: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(live())),
  isLoopbackPostgresConnectionString: jest.requireActual('./db').isLoopbackPostgresConnectionString,
  sanitizedSqlState: jest.requireActual('./db').sanitizedSqlState,
}));

import { POST as devSignInPost } from '../../../app/api/pilot/auth/dev-sign-in/route';
import { POST as startModeRoute } from '../../../app/api/pilot/teach-shadow/labelling-mode/route';
import { loginWithMicrosoftEmail, resolveLabellingPrincipal, resolvePrincipal, setAccountMasterShadowAccess } from './auth';
import { withTransaction } from './db';
import { PILOT_SESSION_COOKIE } from './env';
import { clearRateLimit, getClientIp } from './rateLimit';
import { createOpaqueToken, hashToken } from './security';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-dev-signin-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DOC_PATH = path.resolve(__dirname, '../../../../../docs/current/STAGING_DEV_SIGN_IN.md');
const TEST_DB_NAME = 'ppbf_test_dev_signin';

const ORG = 'org-dev';
const COACH = 'zz-dev-coach';
const COACH_2 = 'zz-dev-coach-2';
const OTHER = 'zz-dev-other';
const SECRET = 'fixture-secret-of-forty-characters-00000';
const DEV_URL = 'http://localhost/api/pilot/auth/dev-sign-in';
const MODE_URL = 'http://localhost/api/pilot/teach-shadow/labelling-mode';

/**
 * The door closes 80 minutes from the suite's start, so a dev session ends 20
 * minutes from it (one labelling hour before the door, round 3b).
 */
const DOOR_EXPIRES_AT = new Date(Date.now() + 80 * 60 * 1000);
const HOUR_MS = 60 * 60 * 1000;
const DEV_SESSION_ENDS_AT = new Date(DOOR_EXPIRES_AT.getTime() - HOUR_MS);

const DOOR_ENV: Record<string, string> = {
  CONTAINER_APP_NAME: 'app-ppbf-staging',
  AZURE_POSTGRES_CONNECTION_STRING: 'postgresql://fixture:fixture@ppbf-pg-staging-fixture.postgres.database.azure.com:5432/ppbf_staging',
  PPBF_DEV_SIGNIN_ENABLED: 'true',
  PPBF_DEV_SIGNIN_SECRET: SECRET,
  PPBF_DEV_SIGNIN_EXPIRES_AT: DOOR_EXPIRES_AT.toISOString(),
  PPBF_DEV_SIGNIN_ACCOUNT_IDS: `${COACH}, ${COACH_2}`,
};

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let client: Client;
const savedEnv: Record<string, string | undefined> = {};

function connectionStringFor(database: string): string {
  return `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;
}

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') {
        const { port } = address;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error('Could not determine a free port')));
      }
    });
  });
}

function withToken(url: string, method: string, token: string): NextRequest {
  return new NextRequest(url, { method, headers: { cookie: `${PILOT_SESSION_COOKIE}=${token}` } });
}

/** Signs `accountId` in through the door. Returns the response and the session token it set. */
async function signIn(accountId: string): Promise<{ status: number; token: string }> {
  const request = new NextRequest(DEV_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-ppbf-dev-signin-secret': SECRET },
    body: JSON.stringify({ account_id: accountId }),
  });
  // The in-memory limiter holds the IP for a second after each attempt.
  clearRateLimit(`dev_signin_ip:${getClientIp(request)}`);
  const response = await devSignInPost(request);
  return { status: response.status, token: response.cookies.get(PILOT_SESSION_COOKIE)?.value ?? '' };
}

/** An ordinary 24-hour session, as a normal sign-in mints it. */
async function ordinarySession(accountId: string): Promise<string> {
  const token = createOpaqueToken();
  await client.query(
    `insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method)
     values ($1, $2, $3, now() + interval '24 hours', 'magic_link')`,
    [hashToken(token), accountId, ORG],
  );
  return token;
}

/** Starts labelling mode from a full session. Returns the labelling row. */
async function startLabelling(fullToken: string) {
  const response = await startModeRoute(withToken(MODE_URL, 'POST', fullToken));
  expect(response.status).toBe(200);
  const token = response.cookies.get(PILOT_SESSION_COOKIE)?.value ?? '';
  // A labelling row is stored under 'labelling:' + the token's hash (auth.ts labellingTokenHash).
  const { rows } = await client.query(
    'select created_at, expires_at, labelling_mode_id from pilot.session_tokens where token_hash = $1',
    [`labelling:${hashToken(token)}`],
  );
  return { token, endsAt: (await response.json()).ends_at as string, row: rows[0] };
}

async function sessionRow(token: string) {
  const { rows } = await client.query(
    'select account_id, sign_in_method, expires_at, revoked_at from pilot.session_tokens where token_hash = $1',
    [hashToken(token)],
  );
  return rows[0] ?? null;
}

/**
 * Runs every withTransaction call on its own connection, so two transactions
 * really overlap, and holds the first one that runs a statement matching
 * `pauseAfter` open right after that statement until `release` is called.
 */
function ownConnectionTransactions(pauseAfter: (text: string) => boolean) {
  const mockTx = withTransaction as jest.Mock;
  const original = mockTx.getMockImplementation()!;
  let reached!: () => void;
  const paused = new Promise<void>((resolve) => { reached = resolve; });
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  let held = false;
  mockTx.mockImplementation(async (fn: (c: unknown) => Promise<unknown>) => {
    const own = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
    await own.connect();
    try {
      await own.query('BEGIN');
      const result = await fn({
        query: async (text: string, params?: unknown[]) => {
          const out = await own.query(text, params);
          if (!held && pauseAfter(text)) {
            held = true;
            reached();
            await released;
          }
          return out;
        },
      });
      await own.query('COMMIT');
      return result;
    } catch (error) {
      await own.query('ROLLBACK');
      throw error;
    } finally {
      await own.end();
    }
  });
  return { paused, release, restore: () => mockTx.mockImplementation(original) };
}

/** Waits until some backend is blocked on a lock (pg_locks), or fails after five seconds. */
async function untilABackendWaits(): Promise<void> {
  for (let tries = 0; tries < 250; tries += 1) {
    const { rows } = await client.query('select count(*)::int as n from pg_locks where not granted');
    if (rows[0].n > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('no backend ever waited on a lock');
}

/**
 * Starts `first` and holds its transaction open right after the statement
 * `pauseAfter` matches; then starts `second` and requires it to block on a
 * lock (pg_locks) before `first` may commit. Whatever fails, the held
 * transaction is released and both settle before this returns, so no
 * transaction is left open for the next test (review of PR #2968, round 5).
 */
async function overlap<A, B>(
  pauseAfter: (text: string) => boolean,
  first: () => Promise<A>,
  second: () => Promise<B>,
): Promise<[A, B]> {
  const tx = ownConnectionTransactions(pauseAfter);
  let a: Promise<A> | undefined;
  let b: Promise<B> | undefined;
  try {
    a = first();
    const finished = a.then(() => false, () => false);
    if (!(await Promise.race([tx.paused.then(() => true), finished]))) {
      await a;
      throw new Error('the first transaction never reached its pause');
    }
    b = second();
    await untilABackendWaits();
    tx.release();
    return [await a, await b];
  } finally {
    tx.release();
    await Promise.allSettled([a, b].filter((pending) => pending !== undefined));
    tx.restore();
  }
}

const AFTER_LABELLING_INSERT = (text: string) => text.includes('insert into pilot.session_tokens') && text.includes("'labelling_pin'");
const AFTER_MICROSOFT_INSERT = (text: string) => text.includes('insert into pilot.session_tokens') && text.includes("'microsoft')");
const AFTER_GRANT_REVOKE = (text: string) => text.startsWith('update pilot.session_tokens set revoked_at = now() where account_id = $1');

/** The fenced sql block of the doc that contains `marker`, exactly as the doc gives it. */
async function docSql(marker: string): Promise<string> {
  const doc = await fs.readFile(DOC_PATH, 'utf8');
  const blocks = [...doc.matchAll(/```sql\n([\s\S]*?)```/g)].map((match) => match[1]);
  const found = blocks.filter((block) => block.includes(marker));
  expect(found).toHaveLength(1);
  return found[0];
}

beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => {
    stderrOutput += chunk.toString();
  });
  await new Promise<void>((resolve, reject) => {
    const rl = readline.createInterface({ input: serverProcess.stdout });
    const timeout = setTimeout(() => {
      rl.close();
      reject(new Error(`Embedded Postgres did not become ready in time. stderr:\n${stderrOutput}`));
    }, 120_000);
    rl.on('line', (line) => {
      if (line.includes('EMBEDDED_PG_READY')) {
        clearTimeout(timeout);
        rl.close();
        resolve();
      }
    });
    serverProcess.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${TEST_DB_NAME}`);
  await admin.query(`create database ${TEST_DB_NAME}`);
  await admin.end();

  client = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await client.connect();
  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  const applyFullSchema = helper.applyFullSchema as (c: Client, opts?: { infraDir?: string }) => Promise<unknown>;
  await applyFullSchema(client, { infraDir: INFRA_DIR });

  await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [ORG]);
  // Coaches as staff provisioning makes them: auth_provider 'microsoft', signing in by emailed link.
  for (const accountId of [COACH, COACH_2, OTHER]) {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider, active_flag)
       values ($1, 'coach', $2, 'microsoft', true)`,
      [accountId, ORG],
    );
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`,
      [accountId, ORG],
    );
  }
  activeClient = client;

  const names = [...Object.keys(DOOR_ENV), 'PPBF_DEV_SIGNIN_ORGANIZATION_IDS', 'PPBF_DURABLE_RATE_LIMIT'];
  for (const name of names) savedEnv[name] = process.env[name];
  delete process.env.PPBF_DEV_SIGNIN_ORGANIZATION_IDS;
  delete process.env.PPBF_DURABLE_RATE_LIMIT;
  Object.assign(process.env, DOOR_ENV);
});

afterAll(async () => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  activeClient = null;
  await client?.end();
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(safetyTimer);
      resolve();
    };
    const safetyTimer = setTimeout(finish, 15_000);
    safetyTimer.unref();
    serverProcess.once('exit', finish);
    serverProcess.kill('SIGTERM');
  });
  await fs.rm(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => {});
});

describe('the door against a real database', () => {
  test('mints a real session that ends an hour before the door, and its audit row under the real event_type check', async () => {
    const { status, token } = await signIn(COACH);
    expect(status).toBe(200);
    expect(await sessionRow(token)).toMatchObject({ account_id: COACH, sign_in_method: 'magic_link', revoked_at: null });
    expect((await sessionRow(token)).expires_at.getTime()).toBe(DEV_SESSION_ENDS_AT.getTime());

    const { rows } = await client.query(
      `select entity_id, details from pilot.audit_events
        where event_type = 'dev_signin' and details->>'outcome' = 'issued' and details->>'session_token_hash_prefix' = $1`,
      [hashToken(token).slice(0, 16)],
    );
    expect(rows).toEqual([expect.objectContaining({ entity_id: COACH })]);
    expect(await resolvePrincipal(withToken(MODE_URL, 'GET', token))).toMatchObject({ accountId: COACH, hasMasterShadowAccess: false });
  });
});

describe('finding 1: a master SHADOW grant after a dev sign-in', () => {
  test('ends that session at once, leaves another account\'s session live, and the door then refuses the account', async () => {
    const { token } = await signIn(COACH);
    const otherToken = await ordinarySession(OTHER);
    expect(await resolvePrincipal(withToken(MODE_URL, 'GET', token))).not.toBeNull();

    await setAccountMasterShadowAccess(COACH, true);

    expect(await resolvePrincipal(withToken(MODE_URL, 'GET', token))).toBeNull();
    expect((await sessionRow(token)).revoked_at).not.toBeNull();
    expect(await resolvePrincipal(withToken(MODE_URL, 'GET', otherToken))).toMatchObject({ accountId: OTHER });
    expect((await signIn(COACH)).status).toBe(404);

    // A revoke ends nothing; the account signs in again without the flag.
    await setAccountMasterShadowAccess(COACH, false);
    const again = await signIn(COACH);
    expect(again.status).toBe(200);
    expect(await resolvePrincipal(withToken(MODE_URL, 'GET', again.token))).toMatchObject({ hasMasterShadowAccess: false });
  });
});

// Review of PR #2968, round 4 (ChatGPT CHANGES fbe3ee6a, 1): each transaction
// on its own connection, so the grant and the labelling start really overlap.
describe('round 4: a grant and a labelling start that overlap', () => {
  test('labelling start first: the grant waits on the account lock, then revokes the row the start committed', async () => {
    const { token } = await signIn(COACH);
    try {
      const [started] = await overlap(
        AFTER_LABELLING_INSERT, // the labelling row is written, not committed
        () => startModeRoute(withToken(MODE_URL, 'POST', token)),
        () => setAccountMasterShadowAccess(COACH, true),
      );
      expect(started.status).toBe(200);
      const labellingToken = started.cookies.get(PILOT_SESSION_COOKIE)?.value ?? '';
      const { rows } = await client.query(
        'select revoked_at from pilot.session_tokens where token_hash = $1',
        [`labelling:${hashToken(labellingToken)}`],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].revoked_at).not.toBeNull();
      expect(await resolveLabellingPrincipal(withToken(MODE_URL, 'GET', labellingToken))).toBeNull();
    } finally {
      await setAccountMasterShadowAccess(COACH, false);
    }
  });

  // The reverse order holds without the account lock too: the start's own
  // revoke of the full session waits on the row the grant revoked.
  test('grant first: the labelling start waits for the grant, then finds its session revoked and mints nothing', async () => {
    const { token } = await signIn(COACH);
    const before = (await client.query('select count(*)::int as n from pilot.session_tokens where labelling_mode_id is not null')).rows[0].n;
    try {
      const [, started] = await overlap(
        AFTER_GRANT_REVOKE, // the grant has revoked, not committed
        () => setAccountMasterShadowAccess(COACH, true),
        () => startModeRoute(withToken(MODE_URL, 'POST', token)),
      );
      expect(started.status).toBe(401);
      expect((await client.query('select count(*)::int as n from pilot.session_tokens where labelling_mode_id is not null')).rows[0].n).toBe(before);
      expect(await resolvePrincipal(withToken(MODE_URL, 'GET', token))).toBeNull();
    } finally {
      await setAccountMasterShadowAccess(COACH, false);
    }
  });
});

// Review of PR #2968, round 5 (ChatGPT CHANGES 7fbb165a, 1): a Microsoft
// sign-in writes its session under the account row's share lock, in one
// transaction with it. The PIN sign-in is not here: off the offline local
// runtime it admits only athletes, whom the grant refuses (auth.ts comment on
// setAccountMasterShadowAccess).
describe('round 5: a grant and a Microsoft sign-in that overlap', () => {
  const MS = 'zz-dev-ms';
  const MS_EMAIL = 'zz-dev-ms@dev.test';

  beforeAll(async () => {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider, active_flag, login_email)
       values ($1, 'coach', $2, 'microsoft', true, $3)`,
      [MS, ORG, MS_EMAIL],
    );
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`,
      [MS, ORG],
    );
  });

  test('sign-in first: the grant waits on the account lock, then revokes the session the sign-in committed', async () => {
    try {
      const [login] = await overlap(
        AFTER_MICROSOFT_INSERT, // the session row is written, not committed
        () => loginWithMicrosoftEmail(MS_EMAIL),
        () => setAccountMasterShadowAccess(MS, true),
      );
      expect(login?.principal.accountId).toBe(MS);
      expect((await sessionRow(login!.token)).revoked_at).not.toBeNull();
      expect(await resolvePrincipal(withToken(MODE_URL, 'GET', login!.token))).toBeNull();
    } finally {
      await setAccountMasterShadowAccess(MS, false);
    }
  });

  test('grant first: the sign-in waits for the grant, so its session is written after it and holds the grant from the start', async () => {
    const earlier = await ordinarySession(MS);
    try {
      const [, login] = await overlap(
        AFTER_GRANT_REVOKE, // the grant has revoked, not committed
        () => setAccountMasterShadowAccess(MS, true),
        () => loginWithMicrosoftEmail(MS_EMAIL),
      );
      expect((await sessionRow(earlier)).revoked_at).not.toBeNull();
      expect((await sessionRow(login!.token)).revoked_at).toBeNull();
      expect(await resolvePrincipal(withToken(MODE_URL, 'GET', login!.token))).toMatchObject({ accountId: MS, hasMasterShadowAccess: true });
      // Round 6 (ChatGPT CHANGES 65f728dd): the principal the sign-in hands
      // back, which the callback's 'login' audit records, says so too.
      expect(login!.principal.hasMasterShadowAccess).toBe(true);
    } finally {
      await setAccountMasterShadowAccess(MS, false);
    }
  });

  // Round 6: the locking read re-checks what the first read decided on the
  // account row, so a deactivation that commits while the sign-in waits
  // refuses it, as the first read would have, and writes no session.
  test('deactivation first: the sign-in waits for it, then is refused under the lock and writes no session', async () => {
    const sessionsOf = async () => (await client.query(
      'select count(*)::int as n from pilot.session_tokens where account_id = $1', [MS],
    )).rows[0].n as number;
    const before = await sessionsOf();
    try {
      const [, login] = await overlap(
        (text) => text.startsWith('update pilot.accounts set active_flag = false'), // not committed
        () => withTransaction(async (tx) => {
          await tx.query('update pilot.accounts set active_flag = false where account_id = $1', [MS]);
        }),
        () => loginWithMicrosoftEmail(MS_EMAIL),
      );
      expect(login).toBeNull();
      expect(await sessionsOf()).toBe(before);
    } finally {
      await client.query('update pilot.accounts set active_flag = true where account_id = $1', [MS]);
    }
  });
});

describe('finding 3: a labelling mode from a dev session ends by the door, and still lasts 60 minutes (H7)', () => {
  test('started from a dev session, it lasts exactly 60 minutes and ends by the door\'s expiry', async () => {
    const { token } = await signIn(COACH);
    const labelling = await startLabelling(token);
    expect(labelling.row.expires_at.getTime() - labelling.row.created_at.getTime()).toBe(HOUR_MS);
    expect(labelling.row.expires_at.getTime()).toBeLessThanOrEqual(DOOR_EXPIRES_AT.getTime());
    expect(await resolveLabellingPrincipal(withToken(MODE_URL, 'GET', labelling.token))).toMatchObject({ accountId: COACH });
  });

  // Why that bound holds at the last moment too: a mode can start only from a
  // live session, and the dev session is dead an hour before the door.
  test('once the dev session has ended, no labelling mode can start from it', async () => {
    const { token } = await signIn(COACH);
    await client.query("update pilot.session_tokens set expires_at = now() - interval '1 second' where token_hash = $1", [hashToken(token)]);
    const response = await startModeRoute(withToken(MODE_URL, 'POST', token));
    expect(response.status).toBe(401);
    expect(response.cookies.get(PILOT_SESSION_COOKIE)?.value ?? '').toBe('');
  });

  test('started from an ordinary 24-hour session, it still lasts exactly 60 minutes (H7)', async () => {
    const labelling = await startLabelling(await ordinarySession(OTHER));
    expect(labelling.row.expires_at.getTime() - labelling.row.created_at.getTime()).toBe(60 * 60 * 1000);
  });
});

describe('finding 2: the documented close-now SQL', () => {
  test('revokes every session the door ever issued and the labelling modes from them, and nothing else; the proof then reads 0', async () => {
    const revoke = await docSql('update pilot.session_tokens');
    const proof = await docSql('as live');
    // Round 4 (ChatGPT CHANGES fbe3ee6a, 2): the proof counts exactly what the
    // revocation targets, the same account list and the same where clause.
    // Each marker must be found, or the comparison below would hold vacuously.
    const at = (sql: string, marker: string) => {
      const index = sql.indexOf(marker);
      expect(index).toBeGreaterThan(-1);
      return index;
    };
    const cte = (sql: string) => sql.slice(0, at(sql, '\n)\n') + 3);
    const where = (sql: string) => sql.slice(at(sql, ' where revoked_at is null'));
    expect(cte(proof)).toBe(cte(revoke));
    expect(where(proof).replace(/;\s*$/, '')).toBe(where(revoke).replace(/;\s*$/, ''));

    const coach = await signIn(COACH);
    // A door account's session from an ordinary sign-in is revoked too, and counted.
    const coachOrdinary = await ordinarySession(COACH_2);
    const coachMode = await startLabelling((await signIn(COACH)).token);
    // An account taken off the allowlist while the door was open keeps its session.
    const coach2 = await signIn(COACH_2);
    expect(coach2.status).toBe(200);
    process.env.PPBF_DEV_SIGNIN_ACCOUNT_IDS = COACH;
    const otherToken = await ordinarySession(OTHER);
    const otherMode = await startLabelling(await ordinarySession(OTHER));

    expect((await client.query(proof)).rows[0].live).toBeGreaterThan(0);
    await client.query(revoke);
    expect((await client.query(proof)).rows[0].live).toBe(0);

    for (const token of [coach.token, coach2.token, coachOrdinary]) {
      expect(await resolvePrincipal(withToken(MODE_URL, 'GET', token))).toBeNull();
    }
    expect(await resolveLabellingPrincipal(withToken(MODE_URL, 'GET', coachMode.token))).toBeNull();
    expect(await resolvePrincipal(withToken(MODE_URL, 'GET', otherToken))).toMatchObject({ accountId: OTHER });
    expect(await resolveLabellingPrincipal(withToken(MODE_URL, 'GET', otherMode.token))).toMatchObject({ accountId: OTHER });
    process.env.PPBF_DEV_SIGNIN_ACCOUNT_IDS = DOOR_ENV.PPBF_DEV_SIGNIN_ACCOUNT_IDS;
  });
});
