// Real PostgreSQL proof of the labelling-only session (lane PUNCH-1, PR 4a-1;
// item 4 design comment 7411059591, OVERWATCH GO comment 7411334502).
//
// WHY REAL POSTGRES. The default deny is a filter in resolvePrincipal's SQL,
// the clock is the 4a-m migration's checks plus the rows the mint writes, and
// "a failed PIN writes nothing" is a statement about every table. A mocked
// database would return whatever it was told. Here the REAL route handlers
// run over the REAL auth functions against an embedded Postgres built with
// the full schema (the 4a-m migration included), with db.ts routed to it.
//
// What it proves:
//   1. A labelling session is refused by a page gate, /api/pilot/auth/session,
//      a route outside the labelling list (labeller-pin GET) and the generic
//      sign-out, while a full session still passes each of them.
//   2. Start: the caller's full token is revoked, the labelling row ends 60
//      minutes after it was made, and a labelling session cannot start one.
//   3. Switch: the next labeller's row keeps the mode id and the end time to
//      the microsecond; an ended or expired mode cannot switch.
//   4. A failed PIN changes no table but the limiter's buckets, and writes no
//      audit row; the station key slows that tablet and not another.
//   5. "Sign out everywhere" and an admin's revoke end a labelling session.
//   6. (PR 4a-2) A route on the labelling page's list serves the session, and
//      a full one, from the real database, while projects POST, clips POST and
//      the agreement read-out, which are not on it, refuse it. A full session
//      that owes a PIN change is refused on the list, as requirePrincipal
//      refused it there before.
//   7. (PR #2968 round 4) A master SHADOW grant to the next labeller that
//      overlaps a switch waits for it, then revokes the row it minted.
//
// Spins up the same disposable, local-only embedded Postgres the other .pg
// suites use. It NEVER connects to production or staging.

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
  // The durable limiter's half: on, so a failed PIN's bucket is a real row.
  withPoolClient: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(live())),
  isLoopbackPostgresConnectionString: jest.requireActual('./db').isLoopbackPostgresConnectionString,
  sanitizedSqlState: jest.requireActual('./db').sanitizedSqlState,
}));

jest.mock('next/headers', () => ({ headers: jest.fn() }));
jest.mock('next/navigation', () => ({
  redirect: jest.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));

import { headers } from 'next/headers';

import { POST as adminRevokePost } from '../../../app/api/pilot/admin/accounts/revoke/route';
import { POST as logoutAllPost } from '../../../app/api/pilot/auth/logout-all/route';
import { POST as logoutPost } from '../../../app/api/pilot/auth/logout/route';
import { POST as sessionPost } from '../../../app/api/pilot/auth/session/route';
import { GET as annotationSetGet } from '../../../app/api/pilot/calibration/annotation-set/route';
import { GET as agreementGet } from '../../../app/api/pilot/calibration/body-points/agreement/route';
import { POST as clipsPost } from '../../../app/api/pilot/calibration/clips/route';
import { GET as projectsGet, POST as projectsPost } from '../../../app/api/pilot/calibration/projects/route';
import { GET as labellerPinGet } from '../../../app/api/pilot/teach-shadow/labeller-pin/route';
import {
  DELETE as endModeRoute,
  GET as modeStateRoute,
  POST as startModeRoute,
  PUT as switchRoute,
} from '../../../app/api/pilot/teach-shadow/labelling-mode/route';
import { resolveLabellingPrincipal, resolvePrincipal, setAccountMasterShadowAccess, switchLabeller } from './auth';
import { withTransaction } from './db';
import { PILOT_SESSION_COOKIE } from './env';
import { labellerPinTargetKey, setOwnLabellerCredential } from './labellerCredentials';
import { requirePageRole } from './pageGuard';
import { clearRateLimit } from './rateLimit';
import { createOpaqueToken, hashToken } from './security';

/** The key a labelling row is stored under (ruling 4a-m-Q2 A), stated here independently. */
const labellingKey = (token: string) => `labelling:${hashToken(token)}`;

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-labelling-mode-auth-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_labelling_mode_auth';

const ORG = 'org-lm';
const COACH_A = 'coach-lm-a';
const COACH_B = 'coach-lm-b';
const ADMIN_C = 'admin-lm-c';
const PIN_A = '2580';
const PIN_B = '3691';
const LOCAL_COACH = 'coach-lm-local';
const PIN_LOCAL = '4702';
const MODE_URL = 'http://localhost/api/pilot/teach-shadow/labelling-mode';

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

function request(method: string, token: string | null, url = MODE_URL, body?: unknown): NextRequest {
  return new NextRequest(url, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token === null ? {} : { cookie: `${PILOT_SESSION_COOKIE}=${token}` }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** A full session for the account, as a sign-in path would mint it. Returns the raw token. */
async function fullSession(accountId: string, method: string | null = 'magic_link'): Promise<string> {
  const token = createOpaqueToken();
  await client.query(
    `insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method)
     values ($1, $2, $3, now() + interval '24 hours', $4)`,
    [hashToken(token), accountId, ORG, method],
  );
  return token;
}

async function row(token: string) {
  const { rows } = await client.query(
    `select account_id, organization_id, sign_in_method, labelling_mode_id, revoked_at, created_at, expires_at,
            expires_at - created_at = interval '60 minutes' as exactly_an_hour,
            extract(epoch from expires_at - now())::float as seconds_left
       from pilot.session_tokens where token_hash in ($1, $2)`,
    [hashToken(token), labellingKey(token)],
  );
  return rows[0] ?? null;
}

/** Starts a mode from a fresh full session of `accountId`. Returns the labelling token and the mode id. */
async function startMode(accountId: string): Promise<{ token: string; modeId: string; fullToken: string }> {
  const fullToken = await fullSession(accountId);
  const response = await startModeRoute(request('POST', fullToken));
  expect(response.status).toBe(200);
  const token = response.cookies.get(PILOT_SESSION_COOKIE)?.value ?? '';
  const minted = await row(token);
  return { token, modeId: minted.labelling_mode_id, fullToken };
}

/** The limiter's memory and its durable table, emptied: each test starts unthrottled. */
async function forgetLimiter(keys: string[]): Promise<void> {
  for (const key of keys) clearRateLimit(key);
  await client.query('delete from pilot.auth_rate_limit_buckets');
}

function stationKey(modeId: string): string {
  return `labeller_pin_station:${modeId}`;
}

async function auditRows(action: string) {
  const { rows } = await client.query(
    `select event_type, actor_account_id, actor_role, organization_id, entity_type, entity_id, details
       from pilot.audit_events where details->>'action' = $1 order by audit_id`,
    [action],
  );
  return rows;
}

async function liveRowsOfMode(modeId: string): Promise<number> {
  const { rows } = await client.query(
    'select count(*)::int as n from pilot.session_tokens where labelling_mode_id = $1 and revoked_at is null',
    [modeId],
  );
  return rows[0].n;
}

/** Holds the next transaction until released; `reached` settles when it is asked for. */
function holdNextTransaction(): { reached: Promise<void>; release: () => void } {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let entered!: () => void;
  const reached = new Promise<void>((resolve) => { entered = resolve; });
  const mockTx = withTransaction as jest.Mock;
  const original = mockTx.getMockImplementation()!;
  mockTx.mockImplementationOnce(async (fn: (c: unknown) => Promise<unknown>) => {
    entered();
    await gate;
    return original(fn);
  });
  return { reached, release };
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

/** Every row of every table outside the catalogs, as text, except the limiter's buckets. */
async function everyTableExceptBuckets(): Promise<Record<string, string>> {
  const { rows: tables } = await client.query(
    `select schemaname, tablename from pg_tables
      where schemaname not in ('pg_catalog', 'information_schema')
        and not (schemaname = 'pilot' and tablename = 'auth_rate_limit_buckets')
      order by schemaname, tablename`,
  );
  const out: Record<string, string> = {};
  for (const { schemaname, tablename } of tables) {
    const { rows } = await client.query(
      `select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text), '[]'::jsonb)::text as body
         from "${schemaname}"."${tablename}" t`,
    );
    out[`${schemaname}.${tablename}`] = rows[0].body;
  }
  return out;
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
  // Coaches carry auth_provider 'microsoft' and sign in by emailed link, as
  // staff provisioning makes them; the admin signs in with Microsoft.
  for (const [accountId, role] of [[COACH_A, 'coach'], [COACH_B, 'coach'], [ADMIN_C, 'organization_admin']]) {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider, active_flag)
       values ($1, $2, $3, 'microsoft', true)`,
      [accountId, role, ORG],
    );
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)`,
      [accountId, ORG, role],
    );
  }
  activeClient = client;
  await setOwnLabellerCredential({ organizationId: ORG, accountId: COACH_A, displayName: 'Coach A', pin: PIN_A });
  await setOwnLabellerCredential({ organizationId: ORG, accountId: COACH_B, displayName: 'Coach B', pin: PIN_B });

  for (const name of ['PPBF_DURABLE_RATE_LIMIT', 'AZURE_POSTGRES_CONNECTION_STRING']) savedEnv[name] = process.env[name];
  process.env.PPBF_DURABLE_RATE_LIMIT = 'true';
  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
});

beforeEach(async () => {
  await forgetLimiter([COACH_A, COACH_B, ADMIN_C].map((id) => labellerPinTargetKey(ORG, id)));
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

describe('the default deny: a labelling session reaches nothing outside its list', () => {
  test('resolvePrincipal refuses the row; the labelling resolver admits it', async () => {
    const { token, modeId } = await startMode(COACH_A);
    expect(await resolvePrincipal(request('GET', token))).toBeNull();
    expect(await resolveLabellingPrincipal(request('GET', token))).toMatchObject({
      accountId: COACH_A,
      signInMethod: 'labelling_pin',
      labellingModeId: modeId,
    });
  });

  test('a session whose method was never recorded (null) still resolves: the deny is `is distinct from`, not `<>`', async () => {
    const token = await fullSession(COACH_A, null);
    expect(await resolvePrincipal(request('GET', token))).toMatchObject({ accountId: COACH_A, signInMethod: null });
  });

  test('a page gate sends it to /login, and lets a full session through', async () => {
    const { token } = await startMode(COACH_A);
    const fullToken = await fullSession(COACH_A);
    const mockHeaders = jest.mocked(headers);

    mockHeaders.mockResolvedValue(new Headers({ cookie: `${PILOT_SESSION_COOKIE}=${token}` }) as never);
    await expect(requirePageRole(['coach'])).rejects.toThrow('REDIRECT:/login');

    mockHeaders.mockResolvedValue(new Headers({ cookie: `${PILOT_SESSION_COOKIE}=${fullToken}` }) as never);
    await expect(requirePageRole(['coach'])).resolves.toMatchObject({ accountId: COACH_A });
  });

  test('/api/pilot/auth/session answers {authenticated: false}, and true for a full session', async () => {
    const { token } = await startMode(COACH_A);
    const fullToken = await fullSession(COACH_A);
    const refused = await sessionPost(request('POST', token, 'http://localhost/api/pilot/auth/session'));
    expect(refused.status).toBe(200);
    expect(await refused.json()).toEqual({ authenticated: false });
    const admitted = await sessionPost(request('POST', fullToken, 'http://localhost/api/pilot/auth/session'));
    expect(await admitted.json()).toMatchObject({ authenticated: true, account_id: COACH_A });
  });

  test('a route outside the list (labeller-pin GET) answers 401, and 200 for a full session', async () => {
    const { token } = await startMode(COACH_A);
    const fullToken = await fullSession(COACH_A);
    const url = 'http://localhost/api/pilot/teach-shadow/labeller-pin';
    expect((await labellerPinGet(request('GET', token, url))).status).toBe(401);
    expect((await labellerPinGet(request('GET', fullToken, url))).status).toBe(200);
  });

  test('the row is stored under its labelling: key, which the plain-hash lookup of every older build never finds', async () => {
    const { token } = await startMode(COACH_A);
    const byPlainKey = await client.query('select 1 from pilot.session_tokens where token_hash = $1', [hashToken(token)]);
    expect(byPlainKey.rowCount).toBe(0);
    const byLabellingKey = await client.query('select sign_in_method from pilot.session_tokens where token_hash = $1', [labellingKey(token)]);
    expect(byLabellingKey.rows).toEqual([{ sign_in_method: 'labelling_pin' }]);
  });

  // Ruling 4a-1-Q A: /auth/logout takes a labelling session, as it only takes
  // access away; /auth/logout-all does not.
  test('/auth/logout revokes the labelling row and clears the cookie; logout-all still refuses it with 401', async () => {
    const { token } = await startMode(COACH_A);
    const phone = await fullSession(COACH_A);
    const refused = await logoutAllPost(request('POST', token, 'http://localhost/api/pilot/auth/logout-all'));
    expect(refused.status).toBe(401);
    expect(refused.cookies.get(PILOT_SESSION_COOKIE)).toBeUndefined();
    expect((await row(token)).revoked_at).toBeNull();

    const response = await logoutPost(request('POST', token, 'http://localhost/api/pilot/auth/logout'));
    expect(response.status).toBe(200);
    expect(response.cookies.get(PILOT_SESSION_COOKIE)).toMatchObject({ value: '', maxAge: 0, httpOnly: true, path: '/' });
    expect((await row(token)).revoked_at).not.toBeNull();
    expect((await row(phone)).revoked_at).toBeNull();
  });
});

describe('the labelling page\'s own routes take the session, and no others (PR 4a-2)', () => {
  const NO_SUCH_ID = '4a2d0000-0000-4000-8000-0000000000ff';

  test('projects GET and annotation-set GET pass it; projects POST, clips POST and the agreement read-out answer 401', async () => {
    const { token } = await startMode(COACH_A);
    const fullToken = await fullSession(COACH_A);
    const projectsUrl = 'http://localhost/api/pilot/calibration/projects';

    const listed = await projectsGet(request('GET', token, projectsUrl));
    expect(listed.status).toBe(200);
    expect((await listed.json()).projects).toEqual([]);
    expect((await projectsGet(request('GET', fullToken, projectsUrl))).status).toBe(200);
    // Past both gates to the handler's own lookup, which finds no such clip.
    const workspace = await annotationSetGet(
      request('GET', token, `http://localhost/api/pilot/calibration/annotation-set?calibration_clip_id=${NO_SUCH_ID}`),
    );
    expect(workspace.status).toBe(404);

    expect((await projectsPost(request('POST', token, projectsUrl, { name: 'Round 3' }))).status).toBe(401);
    expect((await client.query('select count(*)::int as n from pilot.calibration_projects')).rows[0].n).toBe(0);
    // 401 is the gate's answer; past it, the missing project would be a 404.
    const clipsUrl = 'http://localhost/api/pilot/calibration/clips';
    expect((await clipsPost(request('POST', token, clipsUrl, { calibration_project_id: NO_SUCH_ID }))).status).toBe(401);
    expect((await client.query('select count(*)::int as n from pilot.calibration_clips')).rows[0].n).toBe(0);

    const agreementUrl = `http://localhost/api/pilot/calibration/body-points/agreement?calibration_project_id=${NO_SUCH_ID}`;
    expect((await agreementGet(request('GET', token, agreementUrl))).status).toBe(401);
    expect((await agreementGet(request('GET', fullToken, agreementUrl))).status).toBe(404);
  });

  test('a full session that still owes a PIN change is refused there, as requirePrincipal refused it', async () => {
    const fullToken = await fullSession(COACH_A);
    await client.query('update pilot.accounts set must_change_pin = true where account_id = $1', [COACH_A]);
    try {
      const refused = await projectsGet(request('GET', fullToken, 'http://localhost/api/pilot/calibration/projects'));
      expect(refused.status).toBe(403);
      expect((await refused.json()).error).toMatch(/PIN change required/);
      const workspace = await annotationSetGet(
        request('GET', fullToken, `http://localhost/api/pilot/calibration/annotation-set?calibration_clip_id=${NO_SUCH_ID}`),
      );
      expect(workspace.status).toBe(403);
    } finally {
      await client.query('update pilot.accounts set must_change_pin = false where account_id = $1', [COACH_A]);
    }
  });
});

describe('start', () => {
  test('revokes the caller\'s full token and mints a labelling row that ends 60 minutes after it was made', async () => {
    const fullToken = await fullSession(COACH_A);
    const response = await startModeRoute(request('POST', fullToken));
    expect(response.status).toBe(200);
    const cookie = response.cookies.get(PILOT_SESSION_COOKIE);
    expect(cookie?.maxAge).toBe(3600);

    expect((await row(fullToken)).revoked_at).not.toBeNull();
    const minted = await row(cookie!.value);
    expect(minted).toMatchObject({
      account_id: COACH_A,
      organization_id: ORG,
      sign_in_method: 'labelling_pin',
      revoked_at: null,
      exactly_an_hour: true,
    });
    expect(minted.labelling_mode_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(minted.seconds_left).toBeGreaterThan(3590);
    expect(minted.seconds_left).toBeLessThanOrEqual(3600);
    expect(await response.json()).toEqual({ ok: true, ends_at: minted.expires_at.toISOString() });
    expect((await auditRows('labelling_mode_start')).at(-1)).toEqual({
      event_type: 'login',
      actor_account_id: COACH_A,
      actor_role: 'coach',
      organization_id: ORG,
      entity_type: 'account',
      entity_id: COACH_A,
      details: { action: 'labelling_mode_start' },
    });
  });

  test('in a transaction already open a while, both times still come from its clock, so the hour check admits the row', async () => {
    // created_at defaults to the transaction's start (now()), and the 4a-m
    // check holds expires_at to created_at + 60 minutes. An end taken from the
    // app clock after this pause would be refused (4a-m review A, M3).
    const marks: { begun?: Date; paused?: Date } = {};
    (withTransaction as jest.Mock).mockImplementationOnce(async (fn: (c: unknown) => Promise<unknown>) => {
      await client.query('BEGIN');
      try {
        marks.begun = (await client.query('select now() as t')).rows[0].t;
        await client.query('select pg_sleep(0.25)');
        marks.paused = (await client.query('select clock_timestamp() as t')).rows[0].t;
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    });
    const fullToken = await fullSession(COACH_A);
    const response = await startModeRoute(request('POST', fullToken));
    expect(response.status).toBe(200);
    const minted = await row(response.cookies.get(PILOT_SESSION_COOKIE)!.value);
    expect(minted.created_at).toEqual(marks.begun);
    expect(marks.paused!.getTime() - minted.created_at.getTime()).toBeGreaterThanOrEqual(250);
    expect(minted.exactly_an_hour).toBe(true);
    expect((await row(fullToken)).revoked_at).not.toBeNull();
  });

  test('each start is a new mode', async () => {
    const first = await startMode(COACH_A);
    const second = await startMode(COACH_A);
    expect(second.modeId).not.toBe(first.modeId);
  });

  test('a labelling session cannot start a mode, so it cannot renew its hour', async () => {
    const { token, modeId } = await startMode(COACH_A);
    const count = async () => (await client.query('select count(*)::int as n from pilot.session_tokens')).rows[0].n;
    const before = await count();
    const response = await startModeRoute(request('POST', token));
    expect(response.status).toBe(401);
    expect(response.cookies.get(PILOT_SESSION_COOKIE)).toBeUndefined();
    expect(await count()).toBe(before);
    expect((await row(token))).toMatchObject({ labelling_mode_id: modeId, revoked_at: null });
  });
});

test('an admin here who coaches in another gym, on a Microsoft sign-in, starts a mode that opens', async () => {
  // The start ends the full session, so a labelling session that then opened nothing would sign them out.
  const VISITOR = 'admin-lm-visiting';
  await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ('org-lm-elsewhere', 'Elsewhere', 'active') on conflict do nothing`);
  await client.query(`insert into pilot.accounts (account_id, login_email, auth_provider, role, organization_id, active_flag) values ($1, 'visiting@example.org', 'microsoft', 'coach', 'org-lm-elsewhere', true)`, [VISITOR]);
  await client.query(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, 'org-lm-elsewhere', 'coach', true), ($1, $2, 'organization_admin', true)`, [VISITOR, ORG]);
  await setOwnLabellerCredential({ organizationId: ORG, accountId: VISITOR, displayName: 'Visiting admin', pin: '7391' });
  try {
    const started = await startModeRoute(request('POST', await fullSession(VISITOR, 'microsoft')));
    expect(started.status).toBe(200);
    const token = started.cookies.get(PILOT_SESSION_COOKIE)!.value;
    expect(await (await modeStateRoute(request('GET', token))).json()).toMatchObject({ mode: 'labelling', display_name: 'Visiting admin' });
  } finally {
    await client.query('delete from pilot.organization_memberships where account_id = $1', [VISITOR]);
  }
});

describe('state', () => {
  test('a labelling session sees its labeller, its end and the picker; a full session sees {mode: full}', async () => {
    const { token, fullToken } = await startMode(COACH_A);
    const state = await (await modeStateRoute(request('GET', token))).json();
    expect(state).toEqual({
      mode: 'labelling',
      display_name: 'Coach A',
      ends_at: (await row(token)).expires_at.toISOString(),
      picker: [
        { account_id: COACH_A, display_name: 'Coach A' },
        { account_id: COACH_B, display_name: 'Coach B' },
      ],
    });
    expect((await modeStateRoute(request('GET', fullToken))).status).toBe(401);
    const otherFull = await fullSession(COACH_B);
    expect(await (await modeStateRoute(request('GET', otherFull))).json()).toEqual({ mode: 'full' });
  });
});

describe('switch, and the clock', () => {
  test('the next labeller\'s row keeps the mode id and the end time to the microsecond, through two switches', async () => {
    const { token, modeId } = await startMode(COACH_A);
    const response = await switchRoute(request('PUT', token, MODE_URL, { account_id: COACH_B, pin: PIN_B }));
    expect(response.status).toBe(200);
    const next = response.cookies.get(PILOT_SESSION_COOKIE)!;

    const { rows } = await client.query(
      `select b.account_id, b.labelling_mode_id, a.revoked_at is not null as first_revoked,
              b.expires_at = a.expires_at as same_end, b.revoked_at
         from pilot.session_tokens a, pilot.session_tokens b
        where a.token_hash = $1 and b.token_hash = $2`,
      [labellingKey(token), labellingKey(next.value)],
    );
    expect(rows[0]).toEqual({ account_id: COACH_B, labelling_mode_id: modeId, first_revoked: true, same_end: true, revoked_at: null });
    const left = (await row(next.value)).seconds_left;
    expect(next.maxAge).toBeLessThanOrEqual(Math.ceil(left));
    expect(next.maxAge).toBeGreaterThan(3590);
    expect((await auditRows('labeller_switch')).at(-1)).toMatchObject({
      event_type: 'login',
      actor_account_id: COACH_B,
      actor_role: 'coach',
      entity_id: COACH_B,
    });
    expect(await resolveLabellingPrincipal(request('GET', next.value))).toMatchObject({ accountId: COACH_B, labellingModeId: modeId });

    // The station's one-second pause after every attempt is the limiter's (H6);
    // forget it so the second switch is about the clock, not the pause.
    await forgetLimiter([stationKey(modeId), labellerPinTargetKey(ORG, COACH_A)]);
    const back = await switchRoute(request('PUT', next.value, MODE_URL, { account_id: COACH_A, pin: PIN_A }));
    expect(back.status).toBe(200);
    const { rows: ends } = await client.query(
      `select count(distinct expires_at)::int as ends, count(*)::int as rows,
              count(*) filter (where revoked_at is null)::int as live
         from pilot.session_tokens where labelling_mode_id = $1`,
      [modeId],
    );
    expect(ends[0]).toEqual({ ends: 1, rows: 3, live: 1 });
  });

  test('a switch 45 minutes into the mode ends when the mode ends, 15 minutes later, not an hour after the switch', async () => {
    const { token, modeId } = await startMode(COACH_A);
    // The mode started 45 minutes ago: both times move back together, which
    // the hour check admits (expires_at - created_at stays 60 minutes).
    await client.query(
      `update pilot.session_tokens
          set created_at = created_at - interval '45 minutes', expires_at = expires_at - interval '45 minutes'
        where labelling_mode_id = $1`,
      [modeId],
    );
    const response = await switchRoute(request('PUT', token, MODE_URL, { account_id: COACH_B, pin: PIN_B }));
    expect(response.status).toBe(200);
    const next = response.cookies.get(PILOT_SESSION_COOKIE)!;
    const minted = await row(next.value);
    const first = await row(token);
    expect(minted.expires_at.getTime()).toBe(first.expires_at.getTime());
    expect(minted.seconds_left).toBeGreaterThan(15 * 60 - 10);
    expect(minted.seconds_left).toBeLessThanOrEqual(15 * 60);
    expect(minted.exactly_an_hour).toBe(false);
    expect(next.maxAge).toBeLessThanOrEqual(15 * 60);
    expect(next.maxAge).toBeGreaterThan(15 * 60 - 10);
  });

  test('an ended mode cannot switch', async () => {
    const { token, modeId } = await startMode(COACH_A);
    const before = await resolveLabellingPrincipal(request('GET', token));
    expect((await endModeRoute(request('DELETE', token))).status).toBe(200);

    expect((await switchRoute(request('PUT', token, MODE_URL, { account_id: COACH_B, pin: PIN_B }))).status).toBe(401);
    await expect(switchLabeller(before!, COACH_B)).rejects.toThrow(/^Unauthorized/);
    const { rows } = await client.query(`select count(*)::int as n from pilot.session_tokens where labelling_mode_id = $1`, [modeId]);
    expect(rows[0].n).toBe(1);
  });

  test('an expired mode cannot switch', async () => {
    const { token, modeId } = await startMode(COACH_A);
    const before = await resolveLabellingPrincipal(request('GET', token));
    await client.query(
      `update pilot.session_tokens set created_at = now() - interval '2 hours', expires_at = now() - interval '61 minutes'
        where labelling_mode_id = $1`,
      [modeId],
    );

    expect((await switchRoute(request('PUT', token, MODE_URL, { account_id: COACH_B, pin: PIN_B }))).status).toBe(401);
    await expect(switchLabeller(before!, COACH_B)).rejects.toThrow(/^Unauthorized/);
    const { rows } = await client.query(`select count(*)::int as n from pilot.session_tokens where labelling_mode_id = $1`, [modeId]);
    expect(rows[0].n).toBe(1);
  });

  test('a full session cannot switch', async () => {
    const fullToken = await fullSession(COACH_A);
    const response = await switchRoute(request('PUT', fullToken, MODE_URL, { account_id: COACH_B, pin: PIN_B }));
    expect(response.status).toBe(403);
    const { rows } = await client.query('select count(*)::int as n from pilot.auth_rate_limit_buckets');
    expect(rows[0].n).toBe(0);
  });
});

// Review of 4a-1, A3.
describe('the switch cookie and the clocks', () => {
  test('its maxAge is the seconds left by the database clock, whatever the app clock reads', async () => {
    const { token } = await startMode(COACH_A);
    const realNow = Date.now.bind(Date);
    const skew = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + 2 * 60 * 60 * 1000);
    const response = await (async () => {
      try {
        return await switchRoute(request('PUT', token, MODE_URL, { account_id: COACH_B, pin: PIN_B }));
      } finally {
        skew.mockRestore();
      }
    })();
    expect(response.status).toBe(200);
    const next = response.cookies.get(PILOT_SESSION_COOKIE)!;
    expect(next.maxAge).toBeGreaterThan(3590);
    expect(next.maxAge).toBeLessThanOrEqual(Math.ceil((await row(next.value)).seconds_left));
  });
});

describe('a failed PIN', () => {
  test('changes no table but the limiter\'s buckets, writes no audit row, and leaves the labeller signed in', async () => {
    const { token, modeId } = await startMode(COACH_A);
    const before = await everyTableExceptBuckets();

    const response = await switchRoute(request('PUT', token, MODE_URL, { account_id: COACH_B, pin: '0000' }));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'LABELLER_PIN_REFUSED' });
    expect(response.cookies.get(PILOT_SESSION_COOKIE)).toBeUndefined();

    expect(await everyTableExceptBuckets()).toEqual(before);
    const { rows } = await client.query('select bucket_key from pilot.auth_rate_limit_buckets order by bucket_key');
    expect(rows.map((r) => r.bucket_key).sort()).toEqual([labellerPinTargetKey(ORG, COACH_B), stationKey(modeId)].sort());
    expect(await resolveLabellingPrincipal(request('GET', token))).toMatchObject({ accountId: COACH_A });
  });

  test('slows that tablet down (the station key) and not another tablet', async () => {
    const tabletOne = await startMode(COACH_A);
    const tabletTwo = await startMode(COACH_A);
    expect((await switchRoute(request('PUT', tabletOne.token, MODE_URL, { account_id: COACH_A, pin: '0000' }))).status).toBe(403);

    // The right PIN for a different labeller, at once: only the station
    // bucket has been counted against, so it is the station that answers.
    const slowed = await switchRoute(request('PUT', tabletOne.token, MODE_URL, { account_id: COACH_B, pin: PIN_B }));
    expect(slowed.status).toBe(429);
    expect(await slowed.json()).toMatchObject({ code: 'LABELLER_PIN_SLOW_DOWN' });
    expect((await row(tabletOne.token)).revoked_at).toBeNull();

    const other = await switchRoute(request('PUT', tabletTwo.token, MODE_URL, { account_id: COACH_B, pin: PIN_B }));
    expect(other.status).toBe(200);
  });
});

describe('end', () => {
  test('revokes the row, clears the cookie and audits a logout; a full session cannot end a mode', async () => {
    const { token, fullToken } = await startMode(COACH_A);
    const otherFull = await fullSession(COACH_A);
    const refused = await endModeRoute(request('DELETE', otherFull));
    expect(refused.status).toBe(403);
    expect((await row(otherFull)).revoked_at).toBeNull();
    expect((await row(fullToken)).revoked_at).not.toBeNull();

    const response = await endModeRoute(request('DELETE', token));
    expect(response.status).toBe(200);
    expect(response.cookies.get(PILOT_SESSION_COOKIE)).toMatchObject({ value: '', maxAge: 0 });
    expect((await row(token)).revoked_at).not.toBeNull();
    expect(await resolveLabellingPrincipal(request('GET', token))).toBeNull();
    expect((await auditRows('labelling_mode_end')).at(-1)).toMatchObject({
      event_type: 'logout',
      actor_account_id: COACH_A,
      details: { action: 'labelling_mode_end' },
    });
  });
});

// Review of 4a-1, A1: an end ends the mode, not only the row its cookie named.
describe('an end that races a switch', () => {
  test('DELETE resolved before a switch commits still ends the mode, the next labeller\'s row included', async () => {
    const { token, modeId } = await startMode(COACH_A);
    const audits = (await auditRows('labelling_mode_end')).length;
    const held = holdNextTransaction();
    const end = endModeRoute(request('DELETE', token));
    await held.reached;
    const put = await switchRoute(request('PUT', token, MODE_URL, { account_id: COACH_B, pin: PIN_B }));
    expect(put.status).toBe(200);
    expect(await liveRowsOfMode(modeId)).toBe(1);
    held.release();

    const ended = await end;
    expect(ended.status).toBe(200);
    expect(ended.cookies.get(PILOT_SESSION_COOKIE)).toMatchObject({ value: '', maxAge: 0 });
    expect(await liveRowsOfMode(modeId)).toBe(0);
    expect(await resolveLabellingPrincipal(request('GET', put.cookies.get(PILOT_SESSION_COOKIE)!.value))).toBeNull();
    expect((await auditRows('labelling_mode_end')).length).toBe(audits + 1);
  });

  test('/auth/logout resolved before a switch commits ends the mode too, and says so in its audit row', async () => {
    const { token, modeId } = await startMode(COACH_A);
    const held = holdNextTransaction();
    const out = logoutPost(request('POST', token, 'http://localhost/api/pilot/auth/logout'));
    await held.reached;
    const put = await switchRoute(request('PUT', token, MODE_URL, { account_id: COACH_B, pin: PIN_B }));
    expect(put.status).toBe(200);
    held.release();

    const response = await out;
    expect(response.status).toBe(200);
    expect(response.cookies.get(PILOT_SESSION_COOKIE)).toMatchObject({ value: '', maxAge: 0 });
    expect(await liveRowsOfMode(modeId)).toBe(0);
    expect((await auditRows('labelling_mode_logout')).at(-1)).toMatchObject({ event_type: 'logout', actor_account_id: COACH_A });
  });

  test('a second end with nothing left to revoke answers 200 and clears the cookie, with no second audit row', async () => {
    const { token } = await startMode(COACH_A);
    const audits = (await auditRows('labelling_mode_end')).length;
    const held = holdNextTransaction();
    const late = endModeRoute(request('DELETE', token));
    await held.reached;
    expect((await endModeRoute(request('DELETE', token))).status).toBe(200);
    held.release();

    const response = await late;
    expect(response.status).toBe(200);
    expect(response.cookies.get(PILOT_SESSION_COOKIE)).toMatchObject({ value: '', maxAge: 0 });
    expect((await auditRows('labelling_mode_end')).length).toBe(audits + 1);
  });

  // Each transaction on its own connection, so the two really overlap: the
  // switch has minted but not committed when the end runs.
  test('an end that meets a switch still in flight waits on the mode\'s lock, then ends the row that switch minted', async () => {
    const { token, modeId } = await startMode(COACH_A);
    const mockTx = withTransaction as jest.Mock;
    const original = mockTx.getMockImplementation()!;
    let minted!: () => void;
    const switchMinted = new Promise<void>((resolve) => { minted = resolve; });
    let commit!: () => void;
    const mayCommit = new Promise<void>((resolve) => { commit = resolve; });
    mockTx.mockImplementation(async (fn: (c: unknown) => Promise<unknown>) => {
      const own = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
      await own.connect();
      try {
        await own.query('BEGIN');
        const result = await fn({
          query: async (text: string, params?: unknown[]) => {
            const out = await own.query(text, params);
            if (text.includes('with ended as')) {
              minted();
              await mayCommit;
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
    // Whatever fails, the held switch is let go and both requests settle in
    // finally, so no transaction stays open for the next test (PR #2968, round 5).
    let put: ReturnType<typeof switchRoute> | undefined;
    let end: ReturnType<typeof endModeRoute> | undefined;
    try {
      put = switchRoute(request('PUT', token, MODE_URL, { account_id: COACH_B, pin: PIN_B }));
      await Promise.race([switchMinted, put.then(() => undefined, () => undefined)]);
      end = endModeRoute(request('DELETE', token));
      await untilABackendWaits();
      commit();
      expect((await put).status).toBe(200);
      expect((await end).status).toBe(200);
    } finally {
      commit();
      await Promise.allSettled([put, end].filter((pending) => pending !== undefined));
      mockTx.mockImplementation(original);
    }
    expect(await liveRowsOfMode(modeId)).toBe(0);
  });
});

// Review of PR #2968, round 4: a master SHADOW grant ends every session of the
// account it is given to. A switch that mints a row for that account takes the
// account row FOR SHARE first, so the grant's update waits for the switch to
// commit and its revoke then sees the new row. Each transaction runs on its
// own connection, so the two really overlap.
describe('a master SHADOW grant that races a switch', () => {
  test('the grant for the next labeller waits on the switch, then revokes the row the switch minted for them', async () => {
    const { token, modeId } = await startMode(COACH_A);
    await forgetLimiter([stationKey(modeId), labellerPinTargetKey(ORG, COACH_B)]);
    const mockTx = withTransaction as jest.Mock;
    const original = mockTx.getMockImplementation()!;
    let minted!: () => void;
    const switchMinted = new Promise<void>((resolve) => { minted = resolve; });
    let commit!: () => void;
    const mayCommit = new Promise<void>((resolve) => { commit = resolve; });
    mockTx.mockImplementation(async (fn: (c: unknown) => Promise<unknown>) => {
      const own = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
      await own.connect();
      try {
        await own.query('BEGIN');
        const result = await fn({
          query: async (text: string, params?: unknown[]) => {
            const out = await own.query(text, params);
            if (text.includes('with ended as')) {
              minted();
              await mayCommit;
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
    let nextToken = '';
    // Whatever fails, the held switch is let go, both settle and the grant is
    // taken back in finally, so nothing leaks into the next test (round 5).
    let put: ReturnType<typeof switchRoute> | undefined;
    let grant: Promise<unknown> | undefined;
    try {
      put = switchRoute(request('PUT', token, MODE_URL, { account_id: COACH_B, pin: PIN_B }));
      await Promise.race([switchMinted, put.then(() => undefined, () => undefined)]);
      grant = setAccountMasterShadowAccess(COACH_B, true);
      await untilABackendWaits();
      commit();
      const response = await put;
      expect(response.status).toBe(200);
      nextToken = response.cookies.get(PILOT_SESSION_COOKIE)?.value ?? '';
      await grant;
      expect((await row(nextToken)).revoked_at).not.toBeNull();
      expect(await liveRowsOfMode(modeId)).toBe(0);
      expect(await resolveLabellingPrincipal(request('GET', nextToken))).toBeNull();
    } finally {
      commit();
      await Promise.allSettled([put, grant].filter((pending) => pending !== undefined));
      mockTx.mockImplementation(original);
      await setAccountMasterShadowAccess(COACH_B, false);
    }
  });
});

// Review of 4a-1, A2: the switch re-checks, in its own transaction, the same
// eligibility the PIN check used.
describe('the switch\'s own eligibility check', () => {
  test('an inactive account, a deleted account, another organization\'s account and an inactive membership each roll back and mint nothing', async () => {
    const OTHER_ORG = 'org-lm-other';
    await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [OTHER_ORG]);
    const cases: Array<[string, string, boolean, Date | null, boolean]> = [
      ['coach-lm-inactive', ORG, false, null, true],
      ['coach-lm-deleted', ORG, true, new Date(), true],
      ['coach-lm-elsewhere', OTHER_ORG, true, null, true],
      ['coach-lm-lapsed', ORG, true, null, false],
    ];
    for (const [accountId, organizationId, accountActive, deletedAt, membershipActive] of cases) {
      await client.query(
        `insert into pilot.accounts (account_id, role, organization_id, auth_provider, active_flag, deleted_at)
         values ($1, 'coach', $2, 'microsoft', $3, $4)`,
        [accountId, organizationId, accountActive, deletedAt],
      );
      await client.query(
        `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', $3)`,
        [accountId, organizationId, membershipActive],
      );
    }
    for (const [accountId] of cases) {
      const { token } = await startMode(COACH_A);
      const current = (await resolveLabellingPrincipal(request('GET', token)))!;
      await expect(switchLabeller(current, accountId)).rejects.toThrow(/^Forbidden/);
      expect({ accountId, revoked: (await row(token)).revoked_at }).toEqual({ accountId, revoked: null });
      const minted = await client.query('select count(*)::int as n from pilot.session_tokens where account_id = $1', [accountId]);
      expect({ accountId, minted: minted.rows[0].n }).toEqual({ accountId, minted: 0 });
    }
  });
});

describe('the existing ways to end every session end a labelling session too', () => {
  test('"sign out everywhere" from the labeller\'s own phone', async () => {
    const tablet = await startMode(COACH_A);
    const phone = await fullSession(COACH_A);
    const response = await logoutAllPost(request('POST', phone, 'http://localhost/api/pilot/auth/logout-all'));
    expect(response.status).toBe(200);
    expect(await resolveLabellingPrincipal(request('GET', tablet.token))).toBeNull();
    expect((await modeStateRoute(request('GET', tablet.token))).status).toBe(401);
  });

  // Labeller eligibility does not read auth_provider, so a ppbf_local coach can
  // be picked; outside the offline exception resolvePrincipal's privileged
  // local-PIN branch then refuses the row and revokes it, by its labelling key.
  test('the privileged local-PIN check, for a labeller on a ppbf_local account', async () => {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider, active_flag) values ($1, 'coach', $2, 'ppbf_local', true)`,
      [LOCAL_COACH, ORG],
    );
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`,
      [LOCAL_COACH, ORG],
    );
    await setOwnLabellerCredential({ organizationId: ORG, accountId: LOCAL_COACH, displayName: 'Coach L', pin: PIN_LOCAL });
    try {
      const { token } = await startMode(COACH_A);
      const response = await switchRoute(request('PUT', token, MODE_URL, { account_id: LOCAL_COACH, pin: PIN_LOCAL }));
      expect(response.status).toBe(200);
      const next = response.cookies.get(PILOT_SESSION_COOKIE)!.value;
      expect((await row(next)).revoked_at).toBeNull();
      expect(await resolveLabellingPrincipal(request('GET', next))).toBeNull();
      expect((await row(next)).revoked_at).not.toBeNull();
    } finally {
      await client.query('delete from pilot.labeller_credentials where account_id = $1', [LOCAL_COACH]);
    }
  });

  test('an organization admin\'s revoke of the labeller', async () => {
    const tablet = await startMode(COACH_B);
    const adminToken = await fullSession(ADMIN_C, 'microsoft');
    const response = await adminRevokePost(
      request('POST', adminToken, 'http://localhost/api/pilot/admin/accounts/revoke', { account_id: COACH_B }),
    );
    expect(response.status).toBe(200);
    expect(await resolveLabellingPrincipal(request('GET', tablet.token))).toBeNull();
    expect((await switchRoute(request('PUT', tablet.token, MODE_URL, { account_id: COACH_A, pin: PIN_A }))).status).toBe(401);
  });
});
