/*
 * CAPTURE SESSION JOINS ON A REAL DATABASE (lane VIDSTATE-1 PR b, 11E-F3;
 * plan PR #2676, OVERWATCH GO with three conditions).
 *
 * A coach who joined another coach's recording session by its code is put back
 * in it on reload (GET ?mine=1). The capture-session handlers run as they are
 * against embedded PostgreSQL; only the sign-in is stubbed.
 *
 * Two schemas: FULL (every migration, in the apply workflow's order, so the
 * `all` list is shown to carry this one) and BEFORE (every migration ahead of
 * capture-session-joins). On BEFORE the app must behave exactly as today
 * (condition 3), and the migration is then applied THROUGH ITS RUNNER, twice.
 *
 * Condition 1: a join row never blocks the deleted-data purge, which removes
 * an account with `delete from pilot.accounts where account_id = $1`
 * (pilot-cleanup-deleted-data.mjs). Condition 2: `?mine=1` keeps the role and
 * organization checks (the route suite covers the roles; here, the gym).
 *
 * Spins up the disposable, local-only embedded Postgres the other suites use.
 * It NEVER connects to production or staging.
 */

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

import type { PilotPrincipal } from './auth';
import { requirePrincipal } from '@/src/server/pilot/http';
import { GET as capGET, POST as capPOST } from '@/app/api/pilot/video/capture-session/route';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-capture-session-joins-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-capture-session-joins-migration.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_capture_session_joins_migration.sql';
const FULL = 'ppbf_joins_full';
const BEFORE = 'ppbf_joins_before';

const ORG_A = 'org-joins-a';
const ORG_B = 'org-joins-b';
const CODE_A = 'JNA234';

function coach(accountId: string, organizationId: string): PilotPrincipal {
  return { accountId, role: 'coach', organizationId, athleteId: null, sessionToken: 'token', authProvider: 'microsoft' };
}
const STARTER = coach('coach-joins-starter', ORG_A);
const JOINER = coach('coach-joins-joiner', ORG_A);
const OTHER_GYM = coach('coach-joins-other', ORG_B);

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let databaseCount = 0;
let migrationSql: string;
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
const mockRequirePrincipal = requirePrincipal as jest.Mock;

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
        server.close(() => reject(new Error('no port')));
      }
    });
  });
}

async function asAdmin<T>(work: (admin: Client) => Promise<T>): Promise<T> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  try {
    return await work(admin);
  } finally {
    await admin.end();
  }
}

async function freshDatabase(template: typeof FULL | typeof BEFORE): Promise<Client> {
  databaseCount += 1;
  const name = `ppbf_joins_${databaseCount}`;
  await asAdmin(async (admin) => {
    await admin.query(`drop database if exists ${name}`);
    await admin.query(`create database ${name} template ${template}`);
  });
  const db = await import('./db');
  await db.closePool();
  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(name);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

/** Two gyms, three coaches, and one open session started in gym A by STARTER. */
async function seed(client: Client): Promise<void> {
  for (const org of [ORG_A, ORG_B]) {
    await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
  }
  for (const who of [STARTER, JOINER, OTHER_GYM]) {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
      [who.accountId, who.organizationId],
    );
  }
  await client.query(
    `insert into pilot.recording_sessions (recording_session_id, organization_id, created_by_account_id, join_code, training_context, created_at)
     values ('rs-joins-a', $1, $2, $3, 'heavy_bag', now() - interval '1 hour')`,
    [ORG_A, STARTER.accountId, CODE_A],
  );
  await client.query(
    `insert into pilot.capture_takes (capture_take_id, recording_session_id, organization_id, take_number, state)
     values ('take-joins-a', 'rs-joins-a', $1, 1, 'open')`,
    [ORG_A],
  );
}

function post(as: PilotPrincipal, body: Record<string, unknown>) {
  mockRequirePrincipal.mockResolvedValueOnce(as);
  return capPOST(new NextRequest('https://ppbf.example/api/pilot/video/capture-session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
}

async function mineBody(as: PilotPrincipal): Promise<{ recording_session_id: string; joined: boolean } | null> {
  mockRequirePrincipal.mockResolvedValueOnce(as);
  const response = await capGET(new NextRequest('https://ppbf.example/api/pilot/video/capture-session?mine=1'));
  expect(response.status).toBe(200);
  const body = (await response.json()) as { session: { recording_session_id: string; joined: boolean } | null };
  return body.session;
}

async function mine(as: PilotPrincipal): Promise<string | null> {
  return (await mineBody(as))?.recording_session_id ?? null;
}

async function joinRows(client: Client): Promise<Array<{ recording_session_id: string; account_id: string }>> {
  const { rows } = await client.query(
    'select recording_session_id, account_id from pilot.recording_session_joins order by recording_session_id, account_id',
  );
  return rows;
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

  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
  const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
  applyMigrationTransaction = runner.applyMigrationTransaction as typeof applyMigrationTransaction;

  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  const listMigrationFiles = helper.listMigrationFiles as (infraDir?: string) => Promise<string[]>;
  const applyFullSchema = helper.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
  const baseSchemaFile = helper.BASE_SCHEMA_FILE as string;
  const files = await listMigrationFiles(INFRA_DIR);
  const ahead = files.slice(0, files.indexOf(MIGRATION_FILE));
  if (ahead.length === files.length) throw new Error(`${MIGRATION_FILE} is not in the apply order`);

  await asAdmin(async (admin) => {
    await admin.query(`drop database if exists ${FULL}`);
    await admin.query(`drop database if exists ${BEFORE}`);
    await admin.query(`create database ${FULL}`);
    await admin.query(`create database ${BEFORE}`);
  });
  const full = new Client({ connectionString: connectionStringFor(FULL) });
  await full.connect();
  try {
    await applyFullSchema(full, { infraDir: INFRA_DIR });
    await seed(full);
  } finally {
    await full.end();
  }
  const before = new Client({ connectionString: connectionStringFor(BEFORE) });
  await before.connect();
  try {
    await before.query(await fs.readFile(path.join(INFRA_DIR, baseSchemaFile), 'utf8'));
    for (const file of ahead) {
      await before.query('BEGIN');
      await before.query(await fs.readFile(path.join(INFRA_DIR, file), 'utf8'));
      await before.query('COMMIT');
    }
    await seed(before);
  } finally {
    await before.end();
  }
});

afterAll(async () => {
  const db = await import('./db');
  await db.closePool();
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

beforeEach(() => {
  mockRequirePrincipal.mockReset();
});

describe('with the capture-session-joins migration', () => {
  test('a coach who joined by code is put back in that session on reload', async () => {
    const client = await freshDatabase(FULL);
    try {
      expect(await mine(JOINER)).toBeNull();
      const joined = await post(JOINER, { action: 'join', join_code: CODE_A });
      expect(joined.status).toBe(200);
      expect(await joinRows(client)).toEqual([{ recording_session_id: 'rs-joins-a', account_id: JOINER.accountId }]);
      expect(await mineBody(JOINER)).toMatchObject({ recording_session_id: 'rs-joins-a', joined: true });
      // The starter is still put back as before, as their own session.
      expect(await mineBody(STARTER)).toMatchObject({ recording_session_id: 'rs-joins-a', joined: false });
    } finally {
      await client.end();
    }
  });

  test('a re-join keeps one row and refreshes its time', async () => {
    const client = await freshDatabase(FULL);
    try {
      await post(JOINER, { action: 'join', join_code: CODE_A });
      await client.query(`update pilot.recording_session_joins set joined_at = now() - interval '2 hours'`);
      await post(JOINER, { action: 'join', join_code: CODE_A });
      const { rows } = await client.query(
        `select count(*)::int as n, bool_and(joined_at > now() - interval '1 minute') as fresh from pilot.recording_session_joins`,
      );
      expect(rows[0]).toEqual({ n: 1, fresh: true });
    } finally {
      await client.end();
    }
  });

  test('a finished session is not put back, for the joiner or the starter', async () => {
    const client = await freshDatabase(FULL);
    try {
      await post(JOINER, { action: 'join', join_code: CODE_A });
      const closed = await post(JOINER, { action: 'close', recording_session_id: 'rs-joins-a' });
      expect(closed.status).toBe(200);
      expect(await mine(JOINER)).toBeNull();
      expect(await mine(STARTER)).toBeNull();
    } finally {
      await client.end();
    }
  });

  test('the newest session the coach started or joined wins', async () => {
    const client = await freshDatabase(FULL);
    try {
      await post(JOINER, { action: 'join', join_code: CODE_A });
      const started = await post(JOINER, { action: 'create', training_context: 'shadowboxing' });
      const own = ((await started.json()) as { session: { recording_session_id: string } }).session.recording_session_id;
      expect(await mine(JOINER)).toBe(own);
      // Joining the first one again makes it the newest.
      await client.query(`update pilot.recording_sessions set created_at = now() - interval '5 minutes' where recording_session_id = $1`, [own]);
      await post(JOINER, { action: 'join', join_code: CODE_A });
      expect(await mine(JOINER)).toBe('rs-joins-a');
    } finally {
      await client.end();
    }
  });

  test('another gym: the code is not found, nothing is recorded, and nothing comes back on reload (condition 2)', async () => {
    const client = await freshDatabase(FULL);
    try {
      const refused = await post(OTHER_GYM, { action: 'join', join_code: CODE_A });
      expect(refused.status).toBe(404);
      expect(await joinRows(client)).toEqual([]);
      expect(await mine(OTHER_GYM)).toBeNull();
      // A joiner later signed in to another gym is not put back in gym A's session.
      await post(JOINER, { action: 'join', join_code: CODE_A });
      expect(await mine({ ...JOINER, organizationId: ORG_B })).toBeNull();
    } finally {
      await client.end();
    }
  });

  test('a join row cannot name a session in another gym (composite key)', async () => {
    const client = await freshDatabase(FULL);
    try {
      await expect(client.query(
        `insert into pilot.recording_session_joins (organization_id, recording_session_id, account_id) values ($1, 'rs-joins-a', $2)`,
        [ORG_B, OTHER_GYM.accountId],
      )).rejects.toMatchObject({ code: '23503' });
    } finally {
      await client.end();
    }
  });

  test('the purge deletes an account that has a join row, and the row goes with it (condition 1)', async () => {
    const client = await freshDatabase(FULL);
    try {
      await post(JOINER, { action: 'join', join_code: CODE_A });
      expect(await joinRows(client)).toHaveLength(1);
      // The purge's own statement for an account (pilot-cleanup-deleted-data.mjs).
      await client.query('delete from pilot.accounts where account_id = $1', [JOINER.accountId]);
      expect(await joinRows(client)).toEqual([]);
      const { rows } = await client.query('select count(*)::int as n from pilot.accounts where account_id = $1', [JOINER.accountId]);
      expect(rows[0].n).toBe(0);
    } finally {
      await client.end();
    }
  });

  /*
   * VIDLIST-1 PR b (31C-F1): "Leave on this phone". The joiner's own row goes,
   * so a reload no longer puts them back; the session stays open with its
   * take, and the starter and every other joiner keep theirs.
   */
  test('leave forgets only the joiner\'s own row: the session stays open, the starter and another joiner are put back as before', async () => {
    const client = await freshDatabase(FULL);
    try {
      const SECOND = coach('coach-joins-second', ORG_A);
      await client.query(
        `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
        [SECOND.accountId, ORG_A],
      );
      await post(JOINER, { action: 'join', join_code: CODE_A });
      await post(SECOND, { action: 'join', join_code: CODE_A });

      const left = await post(JOINER, { action: 'leave', recording_session_id: 'rs-joins-a' });
      expect(left.status).toBe(200);
      await expect(left.json()).resolves.toEqual({ ok: true, recording_session_id: 'rs-joins-a', state: 'open', left: true });

      expect(await joinRows(client)).toEqual([{ recording_session_id: 'rs-joins-a', account_id: SECOND.accountId }]);
      expect(await mine(JOINER)).toBeNull();
      expect(await mineBody(SECOND)).toMatchObject({ recording_session_id: 'rs-joins-a', joined: true });
      expect(await mineBody(STARTER)).toMatchObject({ recording_session_id: 'rs-joins-a', joined: false });
      const { rows } = await client.query(
        `select s.state as session_state, t.state as take_state
           from pilot.recording_sessions s join pilot.capture_takes t on t.recording_session_id = s.recording_session_id
          where s.recording_session_id = 'rs-joins-a'`,
      );
      expect(rows).toEqual([{ session_state: 'open', take_state: 'open' }]);

      // Pressed again (a lost answer, retried): nothing left to forget, same answer.
      const again = await post(JOINER, { action: 'leave', recording_session_id: 'rs-joins-a' });
      expect(again.status).toBe(200);
    } finally {
      await client.end();
    }
  });

  test('the coach who started the session is refused leave and stays put back (Q1 A)', async () => {
    const client = await freshDatabase(FULL);
    try {
      // Joining their own session from a second phone answers joined: false.
      const own = await post(STARTER, { action: 'join', join_code: CODE_A });
      expect(((await own.json()) as { session: { joined: boolean } }).session.joined).toBe(false);
      await client.query(`delete from pilot.recording_session_joins where account_id = $1`, [STARTER.accountId]);
      await post(JOINER, { action: 'join', join_code: CODE_A });
      const refused = await post(STARTER, { action: 'leave', recording_session_id: 'rs-joins-a' });
      expect(refused.status).toBe(400);
      expect(await mine(STARTER)).toBe('rs-joins-a');
      expect(await joinRows(client)).toEqual([{ recording_session_id: 'rs-joins-a', account_id: JOINER.accountId }]);
    } finally {
      await client.end();
    }
  });

  test('another gym cannot leave this gym\'s session: the same 404, and no row is touched', async () => {
    const client = await freshDatabase(FULL);
    try {
      await post(JOINER, { action: 'join', join_code: CODE_A });
      const refused = await post(OTHER_GYM, { action: 'leave', recording_session_id: 'rs-joins-a' });
      expect(refused.status).toBe(404);
      expect(await joinRows(client)).toEqual([{ recording_session_id: 'rs-joins-a', account_id: JOINER.accountId }]);
    } finally {
      await client.end();
    }
  });

  test('the account and session keys cascade; neither restricts', async () => {
    const client = await freshDatabase(FULL);
    try {
      const { rows } = await client.query(
        `select conname, confdeltype from pg_constraint
          where conrelid = 'pilot.recording_session_joins'::regclass and contype = 'f' order by conname`,
      );
      expect(rows).toEqual([
        { conname: 'recording_session_joins_account_fk', confdeltype: 'c' },
        { conname: 'recording_session_joins_session_fk', confdeltype: 'c' },
      ]);
      await post(JOINER, { action: 'join', join_code: CODE_A });
      await client.query(`delete from pilot.capture_takes where recording_session_id = 'rs-joins-a'`);
      await client.query(`delete from pilot.recording_sessions where recording_session_id = 'rs-joins-a'`);
      expect(await joinRows(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });
});

describe('before the migration, then applied through its runner (condition 3)', () => {
  test('join and reload behave exactly as today: the join answers 200, the starter is put back, the joiner is not', async () => {
    const client = await freshDatabase(BEFORE);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const joined = await post(JOINER, { action: 'join', join_code: CODE_A });
      expect(joined.status).toBe(200);
      expect(await mine(STARTER)).toBe('rs-joins-a');
      expect(await mine(JOINER)).toBeNull();
      // A missing table is expected before the migration, so nothing is logged.
      expect(warn).not.toHaveBeenCalledWith('capture-session join not recorded', expect.anything());
    } finally {
      warn.mockRestore();
      await client.end();
    }
  });

  test('leave before the migration answers 200 and changes nothing (VIDLIST-1 PR b)', async () => {
    const client = await freshDatabase(BEFORE);
    try {
      const left = await post(JOINER, { action: 'leave', recording_session_id: 'rs-joins-a' });
      expect(left.status).toBe(200);
      expect(await mine(STARTER)).toBe('rs-joins-a');
    } finally {
      await client.end();
    }
  });

  test('the runner applies it, a re-run is a no-op, and then a join is put back', async () => {
    const client = await freshDatabase(BEFORE);
    try {
      await applyMigrationTransaction(client, migrationSql);
      await applyMigrationTransaction(client, migrationSql);
      const db = await import('./db');
      await db.closePool();
      await post(JOINER, { action: 'join', join_code: CODE_A });
      expect(await mine(JOINER)).toBe('rs-joins-a');
    } finally {
      await client.end();
    }
  });

  test('the runner refuses a table whose account key would block the purge', async () => {
    const client = await freshDatabase(BEFORE);
    try {
      await applyMigrationTransaction(client, migrationSql);
      await client.query(`alter table pilot.recording_session_joins drop constraint recording_session_joins_account_fk`);
      await client.query(
        `alter table pilot.recording_session_joins add constraint recording_session_joins_account_fk
           foreign key (account_id) references pilot.accounts(account_id)`,
      );
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toThrow(
        'CAPTURE_SESSION_JOINS_NOT_READY: constraints_ready',
      );
    } finally {
      await client.end();
    }
  });
});
