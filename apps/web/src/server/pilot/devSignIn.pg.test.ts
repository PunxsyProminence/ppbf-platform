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
//   3. A dev session ends 60 minutes before the door, so a labelling mode
//      started from it (60 minutes, H7, unchanged) ends by the door's expiry,
//      and none can start once the dev session has ended; a labelling mode
//      from an ordinary 24-hour session also lasts exactly 60 minutes.
//   4. The close-now SQL in docs/current/STAGING_DEV_SIGN_IN.md, read from the
//      doc itself, revokes every session the door ever issued (an account
//      taken off the allowlist while the door was open included) and the
//      labelling modes started from them, leaves other sessions alone, and its
//      proof query then reads 0.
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
import { resolveLabellingPrincipal, resolvePrincipal, setAccountMasterShadowAccess } from './auth';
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
    const proof = await docSql('with issued as');
    const revoke = await docSql('with door_accounts as');

    const coach = await signIn(COACH);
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

    for (const token of [coach.token, coach2.token]) {
      expect(await resolvePrincipal(withToken(MODE_URL, 'GET', token))).toBeNull();
    }
    expect(await resolveLabellingPrincipal(withToken(MODE_URL, 'GET', coachMode.token))).toBeNull();
    expect(await resolvePrincipal(withToken(MODE_URL, 'GET', otherToken))).toMatchObject({ accountId: OTHER });
    expect(await resolveLabellingPrincipal(withToken(MODE_URL, 'GET', otherMode.token))).toMatchObject({ accountId: OTHER });
    process.env.PPBF_DEV_SIGNIN_ACCOUNT_IDS = DOOR_ENV.PPBF_DEV_SIGNIN_ACCOUNT_IDS;
  });
});
