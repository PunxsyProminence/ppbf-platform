// Real PostgreSQL-backed suite for
// infra/azure/pilot_slice_postgres_labelling_mode_sessions_migration.sql
// (lane PUNCH-1, PR 4a-m; plan PR #2390, item 4 design comment 7411059591,
// OVERWATCH GO comment 7411334502): storage for a labelling-only session on
// the shared tablet. Nothing writes one until PR 4a-1.
//
// THE MIGRATION IS TESTED ON THE SCHEMA IT WILL MEET: `before` is the base
// schema plus every migration ahead of this one in the apply workflow's own
// order (scripts/lib/full-schema.mjs), seeded with a session of every kind the
// sign-in paths make today. The migration is then applied THROUGH ITS RUNNER,
// so both readiness checks run too. A third database is built by
// applyFullSchema itself, the path every other pg suite takes, to show the
// `all` list carries this migration.
//
// What needs a real database to prove:
//
// 1. Existing sessions keep working: every row is unchanged, its mode id reads
//    NULL, and an insert in the form every sign-in path uses still works.
// 2. The method admits exactly the five methods, or none.
// 3. A mode id is set exactly on a labelling session.
// 4. A labelling row starts no later than now and ends at most 60 minutes
//    after its own start, cannot be stretched from either end, and a switch
//    that copies the mode's end time is admitted. The rule holds each row, not
//    the mode: holding a mode to its first hour is 4a-1's SQL (a switch copies
//    the live row's end time), and the limit is pinned here so the claim stays
//    true.
// 5. One unrevoked row per mode; a switch (revoke, then mint) in one
//    transaction is admitted.
// 6. A re-run is a no-op that takes no lock but ACCESS SHARE, and it puts back
//    a piece that went missing.
// 7. The runner refuses a database where any piece is missing or loosened,
//    including a stray check that would refuse a labelling session.
// 8. The parent-password runner, re-run after this one in the `all` chain,
//    still passes and leaves the wider check.
//
// Spins up the same disposable, local-only embedded Postgres the other
// migration suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

import { PILOT_SESSION_COOKIE } from './env';
import { hashToken } from './security';

/* ts-jest compiles a plain `await import()` down to require(), which cannot
   load an ES module here. Building it through Function keeps a real dynamic
   import in the emitted code, honored under --experimental-vm-modules. */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-labelling-mode-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const VERIFY_SCHEMA_PATH = path.resolve(__dirname, '../../../scripts/pilot-verify-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-labelling-mode-sessions-migration.mjs');
const PARENT_PASSWORD_RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-parent-password-migration.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_labelling_mode_sessions_migration.sql';
const PARENT_PASSWORD_FILE = 'pilot_slice_postgres_parent_password_migration.sql';
const SESSION_EXPIRY_FILE = 'pilot_slice_postgres_session_expiry_migration.sql';

const BEFORE = 'ppbf_test_labmode_before';
const AFTER = 'ppbf_test_labmode_after';
const FULL = 'ppbf_test_labmode_full';

const ORG = 'org-labmode-a';
const COACH = 'coach-labmode-a';
const ADMIN = 'admin-labmode-a';
// Every kind of session the sign-in paths make today: each method, a session
// with no method recorded, a revoked one and an expired one.
const SEEDED: Array<[string, string | null, string]> = [
  ['tok-labmode-link', 'magic_link', 'now() + interval \'24 hours\''],
  ['tok-labmode-password', 'password', 'now() + interval \'24 hours\''],
  ['tok-labmode-pin', 'pin', 'now() + interval \'24 hours\''],
  ['tok-labmode-microsoft', 'microsoft', 'now() + interval \'24 hours\''],
  ['tok-labmode-none', null, 'now() + interval \'24 hours\''],
  ['tok-labmode-expired', 'magic_link', 'now() - interval \'1 hour\''],
];
const REVOKED = 'tok-labmode-revoked';

const CHECKS = {
  pilot_session_tokens_sign_in_method_check:
    "CHECK (((sign_in_method IS NULL) OR (sign_in_method = ANY (ARRAY['magic_link'::text, 'password'::text, 'pin'::text, 'microsoft'::text, 'labelling_pin'::text]))))",
  pilot_session_tokens_labelling_mode_pair_check:
    "CHECK (((labelling_mode_id IS NOT NULL) = ((sign_in_method IS NOT NULL) AND (sign_in_method = 'labelling_pin'::text))))",
  pilot_session_tokens_labelling_hour_check:
    "CHECK (((labelling_mode_id IS NULL) OR ((created_at <= now()) AND (expires_at <= (created_at + '01:00:00'::interval)))))",
  pilot_session_tokens_labelling_token_key_check:
    "CHECK (((labelling_mode_id IS NULL) OR (token_hash ~~ 'labelling:%'::text)))",
} as const;
const INDEX_DEF =
  'CREATE UNIQUE INDEX idx_pilot_session_tokens_labelling_mode_live ON pilot.session_tokens USING btree (labelling_mode_id) WHERE ((labelling_mode_id IS NOT NULL) AND (revoked_at IS NULL))';
const OWN_NAMES = [...Object.keys(CHECKS), 'idx_pilot_session_tokens_labelling_mode_live', 'labelling_mode_id'];

type Apply = (client: Client, sql: string) => Promise<void>;
type Template = typeof BEFORE | typeof AFTER | typeof FULL;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let migrationFilesInOrder: string[];
let applyMigrationTransaction: Apply;
let applyParentPassword: Apply;
let databaseCount = 0;
let lastClone = '';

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

async function asAdmin<T>(work: (admin: Client) => Promise<T>): Promise<T> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  try {
    return await work(admin);
  } finally {
    await admin.end();
  }
}

/** A fresh copy of one of the templates, connected. The caller ends it. */
async function cloneOf(template: Template): Promise<Client> {
  databaseCount += 1;
  const name = `ppbf_test_labmode_${databaseCount}`;
  lastClone = name;
  await asAdmin(async (admin) => {
    await admin.query(`drop database if exists ${name}`);
    await admin.query(`create database ${name} template ${template}`);
  });
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

/** The runner's transaction with no SQL to apply: the two readiness checks alone decide. */
function readinessOnly(client: Client): Promise<void> {
  return applyMigrationTransaction(client, 'select 1');
}

async function seed(client: Client): Promise<void> {
  await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [ORG]);
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'coach', $3, 'microsoft'), ($2, 'organization_admin', $3, 'microsoft')`,
    [COACH, ADMIN, ORG],
  );
  for (const [token, method, expires] of SEEDED) {
    await client.query(
      `insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method)
       values ($1, $2, $3, ${expires}, $4)`,
      [token, COACH, ORG, method],
    );
  }
  await client.query(
    `insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method, revoked_at)
     values ($1, $2, $3, now() + interval '24 hours', 'pin', now())`,
    [REVOKED, ADMIN, ORG],
  );
}

async function sessionRows(client: Client) {
  const { rows } = await client.query(`select to_jsonb(t) as row from pilot.session_tokens t order by token_hash`);
  return rows.map(({ row }) => row as Record<string, unknown>);
}

/** Columns, constraints (name, printed definition, validated) and indexes of the session table, as PostgreSQL holds them. */
async function shape(client: Client) {
  const columns = await client.query(
    `select a.attname, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull,
            pg_get_expr(d.adbin, d.adrelid) as default_expr, col_description(a.attrelid, a.attnum) as comment
       from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = 'pilot.session_tokens'::regclass and a.attnum > 0 and not a.attisdropped order by a.attname`,
  );
  // Not-null constraints (contype 'n') are left out: PostgreSQL 18 records each NOT NULL column as
  // a named constraint and earlier versions do not, and attnotnull above carries the same fact.
  const constraints = await client.query(
    `select conname, pg_get_constraintdef(oid) as def, convalidated from pg_constraint
      where conrelid = 'pilot.session_tokens'::regclass and contype <> 'n' order by conname`,
  );
  const indexes = await client.query(
    `select indexname, indexdef from pg_indexes where schemaname = 'pilot' and tablename = 'session_tokens' order by indexname`,
  );
  const triggers = await client.query(
    `select tgname from pg_trigger where tgrelid = 'pilot.session_tokens'::regclass and not tgisinternal order by tgname`,
  );
  return { columns: columns.rows, constraints: constraints.rows, indexes: indexes.rows, triggers: triggers.rows };
}

/** Only this migration's own pieces, so a later migration's additions to the table do not matter. */
async function ownPieces(client: Client) {
  const all = await shape(client);
  const mine = (row: { attname?: string; conname?: string; indexname?: string }) =>
    OWN_NAMES.includes(row.attname ?? row.conname ?? row.indexname ?? '');
  return {
    columns: all.columns.filter(mine),
    constraints: all.constraints.filter(mine),
    indexes: all.indexes.filter(mine),
  };
}

/** Inserts one session row; the caller says what is unusual about it. */
function insertSession(
  client: Client,
  params: { token: string; method: string | null; modeId?: string | null; createdAt?: string; expiresAt?: string; account?: string },
) {
  return client.query(
    `insert into pilot.session_tokens (token_hash, account_id, organization_id, created_at, expires_at, sign_in_method, labelling_mode_id)
     values ($1, $2, $3, coalesce($4::timestamptz, now()), coalesce($5::timestamptz, now() + interval '60 minutes'), $6, $7)`,
    [params.token, params.account ?? COACH, ORG, params.createdAt ?? null, params.expiresAt ?? null, params.method, params.modeId ?? null],
  );
}

/** The error a statement raised, or null. */
async function errorOf(work: Promise<unknown>): Promise<{ code?: string; constraint?: string } | null> {
  try {
    await work;
    return null;
  } catch (error) {
    return error as { code?: string; constraint?: string };
  }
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

  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  const listMigrationFiles = helper.listMigrationFiles as (infraDir?: string) => Promise<string[]>;
  const applyFullSchema = helper.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
  const baseSchemaFile = helper.BASE_SCHEMA_FILE as string;
  applyMigrationTransaction = (await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href)).applyMigrationTransaction as Apply;
  applyParentPassword = (await nativeDynamicImport(pathToFileURL(PARENT_PASSWORD_RUNNER_PATH).href)).applyMigrationTransaction as Apply;
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
  migrationFilesInOrder = await listMigrationFiles(INFRA_DIR);

  // BEFORE: the base schema, then every migration ahead of this one, in the
  // workflow's order, each in its own transaction (as applyFullSchema does).
  const ahead = migrationFilesInOrder.slice(0, migrationFilesInOrder.indexOf(MIGRATION_FILE));
  await asAdmin(async (admin) => {
    await admin.query(`drop database if exists ${AFTER}`);
    await admin.query(`drop database if exists ${BEFORE}`);
    await admin.query(`drop database if exists ${FULL}`);
    await admin.query(`create database ${BEFORE}`);
    await admin.query(`create database ${FULL}`);
  });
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

  // AFTER: a copy of BEFORE with the migration applied through its runner.
  await asAdmin((admin) => admin.query(`create database ${AFTER} template ${BEFORE}`));
  const after = new Client({ connectionString: connectionStringFor(AFTER) });
  await after.connect();
  try {
    await applyMigrationTransaction(after, migrationSql);
  } finally {
    await after.end();
  }

  // FULL: what every other pg suite builds, from nothing.
  const full = new Client({ connectionString: connectionStringFor(FULL) });
  await full.connect();
  try {
    await applyFullSchema(full, { infraDir: INFRA_DIR });
  } finally {
    await full.end();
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
  // On Windows kill() terminates the server script outright, so its own
  // cleanup never runs and Postgres may still hold files here for a moment.
  await fs.rm(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => {});
});

describe('where the migration sits', () => {
  test('it is applied after the migrations that made the session table what it is', () => {
    const position = (file: string) => migrationFilesInOrder.indexOf(file);
    expect(position(MIGRATION_FILE)).toBeGreaterThan(-1);
    expect(position(SESSION_EXPIRY_FILE)).toBeGreaterThan(-1);
    expect(position(SESSION_EXPIRY_FILE)).toBeLessThan(position(MIGRATION_FILE));
    expect(position(PARENT_PASSWORD_FILE)).toBeGreaterThan(-1);
    expect(position(PARENT_PASSWORD_FILE)).toBeLessThan(position(MIGRATION_FILE));
  });

  test('the full schema every pg suite builds holds the same pieces the runner leaves', async () => {
    const full = await cloneOf(FULL);
    const after = await cloneOf(AFTER);
    try {
      await expect(readinessOnly(full)).resolves.toBeUndefined();
      expect(await ownPieces(full)).toEqual(await ownPieces(after));
    } finally {
      await full.end();
      await after.end();
    }
  });

  test('the pre-deploy schema check (pilot-verify-schema.mjs) expects the two new named rules', async () => {
    process.env.PPBF_SCHEMA_VERIFY_SKIP_MAIN = 'true';
    const verify = await nativeDynamicImport(pathToFileURL(VERIFY_SCHEMA_PATH).href);
    const expectedObjectsFrom = verify.expectedObjectsFrom as (files: string[]) => Record<string, Set<string>>;
    const walked = expectedObjectsFrom(migrationFilesInOrder.map((file) => path.join(INFRA_DIR, file)));
    for (const name of Object.keys(CHECKS)) {
      expect(walked.constraints.has(name)).toBe(true);
    }
  });

  test('the file alters only the session table, drops only the method check it puts back, and writes no row', () => {
    // Comments and string literals (error messages, column comments) are prose, not statements.
    const sql = migrationSql.toLowerCase().replace(/--.*$/gm, '').replace(/'(?:[^']|'')*'/g, "''");
    expect(sql.match(/alter table\s+([a-z_.]+)/g)?.map((m) => m.replace(/\s+/g, ' '))).toEqual(
      Array(6).fill('alter table pilot.session_tokens'),
    );
    expect(sql.match(/drop\s+\w+(?:\s+if\s+exists)?\s+[a-z_.]+/g)).toEqual([
      'drop constraint if exists pilot_session_tokens_sign_in_method_check',
    ]);
    expect(sql).not.toMatch(/\b(insert|update|delete|truncate|create table|grant|revoke)\b/);
    expect(sql).not.toMatch(/\b(begin|commit|rollback)\s*;/);
  });
});

describe('existing sessions keep working', () => {
  test('every existing row is unchanged, and its mode id reads NULL', async () => {
    const before = await cloneOf(BEFORE);
    const after = await cloneOf(AFTER);
    try {
      const was = await sessionRows(before);
      const now = await sessionRows(after);
      expect(was).toHaveLength(SEEDED.length + 1);
      expect(now).toEqual(was.map((row) => ({ ...row, labelling_mode_id: null })));
    } finally {
      await before.end();
      await after.end();
    }
  });

  test.each(['magic_link', 'password', 'pin', 'microsoft'])(
    'a %s session minted in the form every sign-in path uses is stored as before',
    async (method) => {
      const client = await cloneOf(AFTER);
      try {
        // auth.ts, magicLinkStore.ts, parentPasswordSignIn.ts and gate-session.mjs all insert these five columns.
        await client.query(
          `insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method)
           values ($1, $2, $3, now() + interval '24 hours', $4)`,
          [`tok-new-${method}`, COACH, ORG, method],
        );
        const { rows } = await client.query(
          `select labelling_mode_id, expires_at - created_at as lasts from pilot.session_tokens where token_hash = $1`,
          [`tok-new-${method}`],
        );
        expect(rows).toEqual([{ labelling_mode_id: null, lasts: expect.anything() }]);
      } finally {
        await client.end();
      }
    },
  );

  test('nothing else is added to the session table: no other column, rule, index or trigger', async () => {
    const before = await cloneOf(BEFORE);
    const after = await cloneOf(AFTER);
    try {
      const was = await shape(before);
      const now = await shape(after);
      expect(now.columns.filter((c: { attname: string }) => c.attname !== 'labelling_mode_id').map(
        (c: { comment: string | null }) => ({ ...c, comment: null }),
      )).toEqual(was.columns.map((c: { comment: string | null }) => ({ ...c, comment: null })));
      expect(now.constraints.filter((c: { conname: string }) => !(c.conname in CHECKS))).toEqual(
        was.constraints.filter((c: { conname: string }) => c.conname !== 'pilot_session_tokens_sign_in_method_check'),
      );
      expect(now.indexes.filter((i: { indexname: string }) => i.indexname !== 'idx_pilot_session_tokens_labelling_mode_live')).toEqual(was.indexes);
      expect(now.triggers).toEqual(was.triggers);
    } finally {
      await before.end();
      await after.end();
    }
  });
});

describe('the sign-in method', () => {
  test('admits exactly the five methods, or none', async () => {
    const client = await cloneOf(AFTER);
    try {
      for (const method of ['magic_link', 'password', 'pin', 'microsoft', null]) {
        expect(await errorOf(insertSession(client, { token: `tok-m-${method}`, method, expiresAt: new Date(Date.now() + 86_400_000).toISOString() }))).toBeNull();
      }
      expect(await errorOf(insertSession(client, { token: 'labelling:tok-m-lab', method: 'labelling_pin', modeId: randomUUID() }))).toBeNull();
      for (const method of ['labelling', 'LABELLING_PIN', 'labelling-pin', 'emailed', '']) {
        expect(await errorOf(insertSession(client, { token: `tok-m-bad-${method}`, method, expiresAt: new Date(Date.now() + 86_400_000).toISOString() })))
          .toMatchObject({ code: '23514', constraint: 'pilot_session_tokens_sign_in_method_check' });
      }
    } finally {
      await client.end();
    }
  });
});

describe('the mode id', () => {
  test('is set exactly on a labelling session', async () => {
    const client = await cloneOf(AFTER);
    try {
      const pair = { code: '23514', constraint: 'pilot_session_tokens_labelling_mode_pair_check' };
      expect(await errorOf(insertSession(client, { token: 'tok-p-1', method: 'labelling_pin', modeId: null }))).toMatchObject(pair);
      expect(await errorOf(insertSession(client, { token: 'labelling:tok-p-2', method: 'pin', modeId: randomUUID() }))).toMatchObject(pair);
      // A null method is "not recorded", never a labelling session.
      expect(await errorOf(insertSession(client, { token: 'labelling:tok-p-3', method: null, modeId: randomUUID() }))).toMatchObject(pair);
      // An ordinary session of an hour or less, so only the pairing check can refuse the mode id.
      await insertSession(client, { token: 'tok-p-short', method: 'pin' });
      expect(await errorOf(client.query(`update pilot.session_tokens set labelling_mode_id = $1 where token_hash = 'tok-p-short'`, [randomUUID()])))
        .toMatchObject(pair);
      expect(await errorOf(insertSession(client, { token: 'labelling:tok-p-4', method: 'labelling_pin', modeId: randomUUID() }))).toBeNull();
      expect(await errorOf(client.query(`update pilot.session_tokens set labelling_mode_id = null where token_hash = 'labelling:tok-p-4'`))).toMatchObject(pair);
      expect(await errorOf(client.query(`update pilot.session_tokens set sign_in_method = 'pin' where token_hash = 'labelling:tok-p-4'`))).toMatchObject(pair);
    } finally {
      await client.end();
    }
  });
});

describe('the hour', () => {
  // Two hours ago, so every time below is in the past and only the length of a row is in question.
  const START = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const at = (minutes: number, seconds = 0) => new Date(Date.parse(START) + minutes * 60_000 + seconds * 1000).toISOString();
  const hour = { code: '23514', constraint: 'pilot_session_tokens_labelling_hour_check' };

  test('a labelling row ends at most 60 minutes after it was made', async () => {
    const client = await cloneOf(AFTER);
    try {
      expect(await errorOf(insertSession(client, { token: 'labelling:tok-h-60', method: 'labelling_pin', modeId: randomUUID(), createdAt: START, expiresAt: at(60) }))).toBeNull();
      expect(await errorOf(insertSession(client, { token: 'labelling:tok-h-61', method: 'labelling_pin', modeId: randomUUID(), createdAt: START, expiresAt: at(60, 1) })))
        .toMatchObject(hour);
      expect(await errorOf(insertSession(client, { token: 'labelling:tok-h-day', method: 'labelling_pin', modeId: randomUUID(), createdAt: START, expiresAt: at(1440) })))
        .toMatchObject(hour);
      // The column default (24 hours) is refused on a labelling row: a mint must name its end.
      expect(await errorOf(client.query(
        `insert into pilot.session_tokens (token_hash, account_id, organization_id, sign_in_method, labelling_mode_id)
         values ('labelling:tok-h-default', $1, $2, 'labelling_pin', $3)`,
        [COACH, ORG, randomUUID()],
      ))).toMatchObject(hour);
      // An ordinary session is untouched by the rule.
      expect(await errorOf(insertSession(client, { token: 'tok-h-pin', method: 'pin', createdAt: START, expiresAt: at(1440) }))).toBeNull();
    } finally {
      await client.end();
    }
  });

  test('starts no later than now: a row made, or moved, into the future is refused', async () => {
    const client = await cloneOf(AFTER);
    try {
      const soon = new Date(Date.now() + 5 * 60_000).toISOString();
      const soonEnd = new Date(Date.now() + 65 * 60_000).toISOString();
      expect(await errorOf(insertSession(client, { token: 'labelling:tok-h-future', method: 'labelling_pin', modeId: randomUUID(), createdAt: soon, expiresAt: soonEnd })))
        .toMatchObject(hour);
      await insertSession(client, { token: 'labelling:tok-h-now', method: 'labelling_pin', modeId: randomUUID() });
      expect(await errorOf(client.query(`update pilot.session_tokens set created_at = now() + interval '1 minute' where token_hash = 'labelling:tok-h-now'`)))
        .toMatchObject(hour);
      // An ordinary session is untouched by the rule.
      expect(await errorOf(insertSession(client, { token: 'tok-h-pin-future', method: 'pin', createdAt: soon, expiresAt: soonEnd }))).toBeNull();
    } finally {
      await client.end();
    }
  });

  test('a row cannot be stretched past an hour from its own start, from either end', async () => {
    const client = await cloneOf(AFTER);
    try {
      await insertSession(client, { token: 'labelling:tok-h-renew', method: 'labelling_pin', modeId: randomUUID(), createdAt: START, expiresAt: at(60) });
      expect(await errorOf(client.query(`update pilot.session_tokens set expires_at = expires_at + interval '1 minute' where token_hash = 'labelling:tok-h-renew'`)))
        .toMatchObject(hour);
      // Nor stretched from the other end.
      expect(await errorOf(client.query(`update pilot.session_tokens set created_at = created_at - interval '1 minute' where token_hash = 'labelling:tok-h-renew'`)))
        .toMatchObject(hour);
      // Ending it sooner is always admitted.
      expect(await errorOf(client.query(`update pilot.session_tokens set expires_at = expires_at - interval '1 minute' where token_hash = 'labelling:tok-h-renew'`)))
        .toBeNull();
    } finally {
      await client.end();
    }
  });

  test('a switch made later keeps the end time, and so ends sooner after it was made', async () => {
    const client = await cloneOf(AFTER);
    try {
      const mode = randomUUID();
      await insertSession(client, { token: 'labelling:tok-h-first', method: 'labelling_pin', modeId: mode, createdAt: START, expiresAt: at(60) });
      await client.query('BEGIN');
      await client.query(`update pilot.session_tokens set revoked_at = $1 where token_hash = 'labelling:tok-h-first'`, [at(45)]);
      expect(await errorOf(insertSession(client, { token: 'labelling:tok-h-second', method: 'labelling_pin', modeId: mode, createdAt: at(45), expiresAt: at(60), account: ADMIN })))
        .toBeNull();
      await client.query('COMMIT');
      const { rows } = await client.query(
        `select token_hash, expires_at - created_at as lasts from pilot.session_tokens where labelling_mode_id = $1 order by created_at`,
        [mode],
      );
      expect(rows.map((row: { token_hash: string; lasts: { minutes?: number; hours?: number } }) => [row.token_hash, row.lasts.hours ?? 0, row.lasts.minutes ?? 0]))
        .toEqual([['labelling:tok-h-first', 1, 0], ['labelling:tok-h-second', 0, 15]]);
    } finally {
      await client.end();
    }
  });

  test('the rule holds each row, not the mode: a later row given its own hour is admitted here, and 4a-1 copies the end time', async () => {
    // Pinned so the migration's claim stays the true one. If this ever goes red, the database has
    // started holding the mode itself and the claim in the migration's header should say so.
    const client = await cloneOf(AFTER);
    try {
      const mode = randomUUID();
      await insertSession(client, { token: 'labelling:tok-h-mode-1', method: 'labelling_pin', modeId: mode, createdAt: START, expiresAt: at(60) });
      await client.query('BEGIN');
      await client.query(`update pilot.session_tokens set revoked_at = $1 where token_hash = 'labelling:tok-h-mode-1'`, [at(45)]);
      expect(await errorOf(insertSession(client, { token: 'labelling:tok-h-mode-2', method: 'labelling_pin', modeId: mode, createdAt: at(45), expiresAt: at(105), account: ADMIN })))
        .toBeNull();
      await client.query('ROLLBACK');
    } finally {
      await client.end();
    }
  });
});

describe('one labeller at a time per mode', () => {
  const live = { code: '23505', constraint: 'idx_pilot_session_tokens_labelling_mode_live' };

  test('a second unrevoked row in the same mode is refused; a switch in one transaction is admitted', async () => {
    const client = await cloneOf(AFTER);
    try {
      const mode = randomUUID();
      await insertSession(client, { token: 'labelling:tok-u-1', method: 'labelling_pin', modeId: mode });
      expect(await errorOf(insertSession(client, { token: 'labelling:tok-u-2', method: 'labelling_pin', modeId: mode, account: ADMIN }))).toMatchObject(live);

      await client.query('BEGIN');
      await client.query(`update pilot.session_tokens set revoked_at = now() where token_hash = 'labelling:tok-u-1'`);
      expect(await errorOf(insertSession(client, { token: 'labelling:tok-u-3', method: 'labelling_pin', modeId: mode, account: ADMIN }))).toBeNull();
      await client.query('COMMIT');

      // A revoked row cannot come back while another is live.
      expect(await errorOf(client.query(`update pilot.session_tokens set revoked_at = null where token_hash = 'labelling:tok-u-1'`))).toMatchObject(live);
      // Another mode, on another tablet, is its own.
      expect(await errorOf(insertSession(client, { token: 'labelling:tok-u-4', method: 'labelling_pin', modeId: randomUUID() }))).toBeNull();
    } finally {
      await client.end();
    }
  });
});

describe('a build older than 4a-1 cannot find a labelling row (OVERWATCH 7412771225, 4a-m-Q2 A)', () => {
  test('the equality lookup on the plain hash finds a full session and never a labelling row', async () => {
    const client = await cloneOf(AFTER);
    const saved = {
      url: process.env.AZURE_POSTGRES_CONNECTION_STRING,
      ssl: process.env.PPBF_POSTGRES_DISABLE_SSL,
    };
    try {
      const fullToken = 'labmode-old-lookup-full';
      const labellingToken = 'labmode-old-lookup-labelling';
      // The membership today's resolvePrincipal joins on, so the full session
      // below resolves and a null for the labelling one means "not found".
      await client.query(
        `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`,
        [COACH, ORG],
      );
      await client.query(
        `insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method)
         values ($1, $2, $3, now() + interval '1 hour', 'microsoft')`,
        [hashToken(fullToken), COACH, ORG],
      );
      await insertSession(client, { token: `labelling:${hashToken(labellingToken)}`, method: 'labelling_pin', modeId: randomUUID() });
      // Under the plain hash, the one an older build would look for, the row is refused.
      expect(await errorOf(insertSession(client, { token: hashToken(labellingToken), method: 'labelling_pin', modeId: randomUUID() })))
        .toMatchObject({ code: '23514', constraint: 'pilot_session_tokens_labelling_token_key_check' });

      // The lookup itself, as every session read before 4a-1 makes it.
      const lookup = (token: string) =>
        client.query(`select count(*)::int as n from pilot.session_tokens where token_hash = $1 and revoked_at is null and expires_at > now()`, [hashToken(token)]);
      expect((await lookup(fullToken)).rows[0].n).toBe(1);
      expect((await lookup(labellingToken)).rows[0].n).toBe(0);

      // And the app's own resolvePrincipal at this commit, which is main's: it has no default deny.
      process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(lastClone);
      process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
      const { resolvePrincipal } = await import('./auth');
      const withCookie = (token: string) =>
        new NextRequest('http://localhost/api/pilot/auth/session', { headers: { cookie: `${PILOT_SESSION_COOKIE}=${token}` } });
      expect(await resolvePrincipal(withCookie(fullToken))).toMatchObject({ accountId: COACH });
      expect(await resolvePrincipal(withCookie(labellingToken))).toBeNull();
    } finally {
      for (const [name, value] of [['AZURE_POSTGRES_CONNECTION_STRING', saved.url], ['PPBF_POSTGRES_DISABLE_SSL', saved.ssl]] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await client.end();
    }
  });
});

describe('re-running the migration', () => {
  test('changes nothing: same rows, same shape', async () => {
    const client = await cloneOf(AFTER);
    try {
      await insertSession(client, { token: 'labelling:tok-r-1', method: 'labelling_pin', modeId: randomUUID() });
      const rows = await sessionRows(client);
      const whole = await shape(client);
      await applyMigrationTransaction(client, migrationSql);
      expect(await sessionRows(client)).toEqual(rows);
      expect(await shape(client)).toEqual(whole);
    } finally {
      await client.end();
    }
  });

  test('the parent-password runner, re-run after it in the `all` chain, still passes and leaves the wider check', async () => {
    const client = await cloneOf(AFTER);
    try {
      const whole = await ownPieces(client);
      await applyParentPassword(client, await fs.readFile(path.join(INFRA_DIR, PARENT_PASSWORD_FILE), 'utf8'));
      expect(await ownPieces(client)).toEqual(whole);
      await expect(readinessOnly(client)).resolves.toBeUndefined();
    } finally {
      await client.end();
    }
  });

  test('does not wait on a sign-in or a VACUUM in progress', async () => {
    const client = await cloneOf(AFTER);
    const writer = new Client({ connectionString: connectionStringFor(lastClone) });
    await writer.connect();
    try {
      // An open transaction holding ROW EXCLUSIVE, as a sign-in's insert does, and SHARE UPDATE
      // EXCLUSIVE, as a VACUUM or ANALYZE does. An unguarded add column, add constraint, comment or
      // create index would wait here.
      await writer.query('BEGIN');
      await writer.query(`update pilot.session_tokens set expires_at = expires_at where token_hash = 'tok-labmode-pin'`);
      await writer.query('lock table pilot.session_tokens in share update exclusive mode');
      // The runner's lock_timeout is 10 s: a re-run that waited for a lock would be refused here.
      await expect(applyMigrationTransaction(client, migrationSql)).resolves.toBeUndefined();
      await writer.query('ROLLBACK');
    } finally {
      await writer.end();
      await client.end();
    }
  });

  test('asks for nothing stronger than ACCESS SHARE: it runs while another session holds EXCLUSIVE on the table', async () => {
    const client = await cloneOf(AFTER);
    const holder = new Client({ connectionString: connectionStringFor(lastClone) });
    await holder.connect();
    try {
      // EXCLUSIVE conflicts with every lock mode but ACCESS SHARE.
      await holder.query('BEGIN');
      await holder.query('lock table pilot.session_tokens in exclusive mode');
      await expect(applyMigrationTransaction(client, migrationSql)).resolves.toBeUndefined();
      await holder.query('ROLLBACK');
    } finally {
      await holder.end();
      await client.end();
    }
  });

  test('behind ACCESS EXCLUSIVE it gives up at the lock timeout and changes nothing', async () => {
    const client = await cloneOf(AFTER);
    const holder = new Client({ connectionString: connectionStringFor(lastClone) });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('lock table pilot.session_tokens in access exclusive mode');
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toMatchObject({ code: '55P03' });
      await holder.query('ROLLBACK');
      await expect(readinessOnly(client)).resolves.toBeUndefined();
    } finally {
      await holder.end();
      await client.end();
    }
  });

  const removals: Array<[string, string]> = [
    ['the mode column (and the rules on it)', 'alter table pilot.session_tokens drop column labelling_mode_id cascade'],
    ['the pairing check', 'alter table pilot.session_tokens drop constraint pilot_session_tokens_labelling_mode_pair_check'],
    ['the hour check', 'alter table pilot.session_tokens drop constraint pilot_session_tokens_labelling_hour_check'],
    ['the labelling key check', 'alter table pilot.session_tokens drop constraint pilot_session_tokens_labelling_token_key_check'],
    ['the one-labeller index', 'drop index pilot.idx_pilot_session_tokens_labelling_mode_live'],
    ['the method check', 'alter table pilot.session_tokens drop constraint pilot_session_tokens_sign_in_method_check'],
    [
      'the fifth method (the check narrowed back to four)',
      `alter table pilot.session_tokens drop constraint pilot_session_tokens_sign_in_method_check;
       alter table pilot.session_tokens add constraint pilot_session_tokens_sign_in_method_check
         check (sign_in_method is null or sign_in_method in ('magic_link', 'password', 'pin', 'microsoft'))`,
    ],
  ];

  test.each(removals)('puts back %s that went missing', async (_label, remove) => {
    const client = await cloneOf(AFTER);
    try {
      const whole = await ownPieces(client);
      await client.query(remove);
      await expect(readinessOnly(client)).rejects.toThrow(/^LABELLING_MODE_SESSIONS_NOT_READY: /);
      await applyMigrationTransaction(client, migrationSql);
      expect(await ownPieces(client)).toEqual(whole);
    } finally {
      await client.end();
    }
  });
});

describe('the runner refuses a database that does not hold every piece', () => {
  test('a database where it never ran: every piece is named', async () => {
    const client = await cloneOf(BEFORE);
    try {
      await expect(readinessOnly(client)).rejects.toThrow(
        /^LABELLING_MODE_SESSIONS_NOT_READY: mode_column_ready, method_check_ready, pair_check_ready, hour_check_ready, token_key_check_ready, one_labeller_per_mode_ready$/,
      );
    } finally {
      await client.end();
    }
  });

  const loosened: Array<[string, string, RegExp]> = [
    ['the mode column given a default', `alter table pilot.session_tokens alter column labelling_mode_id set default '00000000-0000-4000-8000-000000000000'`, /: mode_column_ready$/],
    [
      'the method check admitting any method',
      `alter table pilot.session_tokens drop constraint pilot_session_tokens_sign_in_method_check;
       alter table pilot.session_tokens add constraint pilot_session_tokens_sign_in_method_check
         check (sign_in_method is null or sign_in_method <> '' or sign_in_method in ('magic_link', 'password', 'pin', 'microsoft', 'labelling_pin'))`,
      /: method_check_ready$/,
    ],
    [
      'the pairing check that lets a null method carry a mode id',
      `alter table pilot.session_tokens drop constraint pilot_session_tokens_labelling_mode_pair_check;
       alter table pilot.session_tokens add constraint pilot_session_tokens_labelling_mode_pair_check
         check ((labelling_mode_id is not null) = (sign_in_method = 'labelling_pin'))`,
      /: pair_check_ready$/,
    ],
    [
      'the hour check at two hours',
      `alter table pilot.session_tokens drop constraint pilot_session_tokens_labelling_hour_check;
       alter table pilot.session_tokens add constraint pilot_session_tokens_labelling_hour_check
         check (labelling_mode_id is null or expires_at <= created_at + interval '120 minutes')`,
      /: hour_check_ready$/,
    ],
    [
      'the hour check not validated',
      `alter table pilot.session_tokens drop constraint pilot_session_tokens_labelling_hour_check;
       alter table pilot.session_tokens add constraint pilot_session_tokens_labelling_hour_check
         check (labelling_mode_id is null or expires_at <= created_at + interval '60 minutes') not valid`,
      /: hour_check_ready$/,
    ],
    [
      'the hour check without its start rule',
      `alter table pilot.session_tokens drop constraint pilot_session_tokens_labelling_hour_check;
       alter table pilot.session_tokens add constraint pilot_session_tokens_labelling_hour_check
         check (labelling_mode_id is null or expires_at <= created_at + interval '60 minutes')`,
      /: hour_check_ready$/,
    ],
    [
      'the labelling key check admitting any key',
      `alter table pilot.session_tokens drop constraint pilot_session_tokens_labelling_token_key_check;
       alter table pilot.session_tokens add constraint pilot_session_tokens_labelling_token_key_check
         check (labelling_mode_id is null or token_hash like '%')`,
      /: token_key_check_ready$/,
    ],
    [
      'the start time retyped to timestamp without time zone',
      `alter table pilot.session_tokens alter column created_at type timestamp`,
      /: hour_check_ready$/,
    ],
    ['the start time made nullable (the hour check passes on a null)', `alter table pilot.session_tokens alter column created_at drop not null`, /: hour_check_ready$/],
    ['the end time made nullable (the hour check passes on a null)', `alter table pilot.session_tokens alter column expires_at drop not null`, /: hour_check_ready$/],
    [
      'the mode column retyped to text',
      `alter table pilot.session_tokens alter column labelling_mode_id type text using labelling_mode_id::text`,
      /: mode_column_ready$/,
    ],
    [
      'the index not unique',
      `drop index pilot.idx_pilot_session_tokens_labelling_mode_live;
       create index idx_pilot_session_tokens_labelling_mode_live on pilot.session_tokens (labelling_mode_id)
         where labelling_mode_id is not null and revoked_at is null`,
      /: one_labeller_per_mode_ready$/,
    ],
    [
      'the index counting revoked rows too',
      `drop index pilot.idx_pilot_session_tokens_labelling_mode_live;
       create unique index idx_pilot_session_tokens_labelling_mode_live on pilot.session_tokens (labelling_mode_id)
         where labelling_mode_id is not null`,
      /: one_labeller_per_mode_ready$/,
    ],
    [
      'the index on the mode and the account (one live row per labeller, not per mode)',
      `drop index pilot.idx_pilot_session_tokens_labelling_mode_live;
       create unique index idx_pilot_session_tokens_labelling_mode_live on pilot.session_tokens (labelling_mode_id, account_id)
         where labelling_mode_id is not null and revoked_at is null`,
      /: one_labeller_per_mode_ready$/,
    ],
    [
      'the index on an expression of the mode id',
      `drop index pilot.idx_pilot_session_tokens_labelling_mode_live;
       create unique index idx_pilot_session_tokens_labelling_mode_live on pilot.session_tokens ((labelling_mode_id::text))
         where labelling_mode_id is not null and revoked_at is null`,
      /: one_labeller_per_mode_ready$/,
    ],
    [
      'the index on the mode id and an expression (its column list alone still reads as the mode id)',
      `drop index pilot.idx_pilot_session_tokens_labelling_mode_live;
       create unique index idx_pilot_session_tokens_labelling_mode_live on pilot.session_tokens (labelling_mode_id, (account_id || ''))
         where labelling_mode_id is not null and revoked_at is null`,
      /: one_labeller_per_mode_ready$/,
    ],
    [
      'the index marked not valid (a failed concurrent build leaves one)',
      `update pg_index set indisvalid = false where indexrelid = 'pilot.idx_pilot_session_tokens_labelling_mode_live'::regclass`,
      /: one_labeller_per_mode_ready$/,
    ],
    [
      'a stray check under another name that refuses a labelling session',
      `alter table pilot.session_tokens add constraint pilot_session_tokens_no_labelling
         check (sign_in_method is distinct from 'labelling_pin')`,
      /^LABELLING_MODE_SESSIONS_NOT_READY:pilot_session_tokens_no_labelling refuses a labelling session of 60 minutes$/,
    ],
    [
      'a stray check the probe cannot evaluate',
      `alter table pilot.session_tokens add column station_note text null;
       alter table pilot.session_tokens add constraint pilot_session_tokens_station_note check (station_note is null)`,
      /^LABELLING_MODE_SESSIONS_NOT_READY:a check could not be evaluated: /,
    ],
  ];

  test.each(loosened)('%s', async (_label, loosen, named) => {
    const client = await cloneOf(AFTER);
    try {
      await client.query(loosen);
      await expect(readinessOnly(client)).rejects.toThrow(named);
    } finally {
      await client.end();
    }
  });

  test('a database without the session table is refused, and the transaction is rolled back', async () => {
    const client = await cloneOf(BEFORE);
    try {
      await client.query('alter table pilot.session_tokens rename to session_tokens_gone');
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toThrow(/pilot\.session_tokens is missing/);
      const { rows } = await client.query(`select count(*)::int as n from pg_attribute where attname = 'labelling_mode_id' and not attisdropped`);
      expect(rows[0].n).toBe(0);
    } finally {
      await client.end();
    }
  });

  // The probe on its own, for a rule readiness would already name by its text: the probe must
  // still catch it by behaviour (a check of another name, or one that prints differently).
  const probeCatches: Array<[string, string, RegExp]> = [
    [
      'no check refuses a labelling session of 61 minutes',
      'alter table pilot.session_tokens drop constraint pilot_session_tokens_labelling_hour_check',
      /^LABELLING_MODE_SESSIONS_NOT_READY:no check refuses a labelling session of 61 minutes$/,
    ],
    [
      'no check refuses a labelling session that starts in the future',
      `alter table pilot.session_tokens drop constraint pilot_session_tokens_labelling_hour_check;
       alter table pilot.session_tokens add constraint pilot_session_tokens_labelling_hour_check
         check (labelling_mode_id is null or expires_at <= created_at + interval '60 minutes')`,
      /^LABELLING_MODE_SESSIONS_NOT_READY:no check refuses a labelling session that starts in the future$/,
    ],
    [
      'no check refuses a labelling session with no mode id',
      'alter table pilot.session_tokens drop constraint pilot_session_tokens_labelling_mode_pair_check',
      /^LABELLING_MODE_SESSIONS_NOT_READY:no check refuses a labelling session with no mode id$/,
    ],
    [
      'no check refuses a labelling session under a plain token key',
      'alter table pilot.session_tokens drop constraint pilot_session_tokens_labelling_token_key_check',
      /^LABELLING_MODE_SESSIONS_NOT_READY:no check refuses a labelling session under a plain token key$/,
    ],
  ];

  test.each(probeCatches)('the behaviour probe alone: %s', async (_label, loosen, named) => {
    const client = await cloneOf(AFTER);
    try {
      const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
      await expect(client.query(runner.READINESS_PROBE as string)).resolves.toBeDefined();
      await client.query(loosen);
      await expect(client.query(runner.READINESS_PROBE as string)).rejects.toThrow(named);
    } finally {
      await client.end();
    }
  });

  test('passes on a server whose IntervalStyle is not the default: the runner pins it for its own transaction', async () => {
    const client = await cloneOf(AFTER);
    try {
      await client.query("set intervalstyle = 'iso_8601'");
      // Under this style the hour check prints its interval as 'PT1H', not '01:00:00'.
      const { rows } = await client.query(
        `select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'pilot_session_tokens_labelling_hour_check'`,
      );
      expect(rows[0].def).toContain("'PT1H'::interval");
      await expect(applyMigrationTransaction(client, migrationSql)).resolves.toBeUndefined();
      // set local: the session's own style is back once the transaction ends.
      expect((await client.query('show intervalstyle')).rows[0].IntervalStyle).toBe('iso_8601');
    } finally {
      await client.end();
    }
  });

  test('the printed rules are the ones pinned here and in the runner', async () => {
    const client = await cloneOf(AFTER);
    try {
      const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
      const { constraints, indexes } = await ownPieces(client);
      expect(Object.fromEntries(constraints.map((c: { conname: string; def: string; convalidated: boolean }) => [c.conname, [c.def, c.convalidated]])))
        .toEqual(Object.fromEntries(Object.entries(CHECKS).map(([name, def]) => [name, [def, true]])));
      expect(runner.SIGN_IN_METHOD_CHECK_DEFINITION).toBe(CHECKS.pilot_session_tokens_sign_in_method_check);
      expect(runner.LABELLING_MODE_PAIR_CHECK_DEFINITION).toBe(CHECKS.pilot_session_tokens_labelling_mode_pair_check);
      expect(runner.LABELLING_HOUR_CHECK_DEFINITION).toBe(CHECKS.pilot_session_tokens_labelling_hour_check);
      expect(runner.LABELLING_TOKEN_KEY_CHECK_DEFINITION).toBe(CHECKS.pilot_session_tokens_labelling_token_key_check);
      expect(indexes.map((i: { indexdef: string }) => i.indexdef)).toEqual([INDEX_DEF]);
    } finally {
      await client.end();
    }
  });
});
