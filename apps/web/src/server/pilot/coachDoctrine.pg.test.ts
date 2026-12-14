// Real PostgreSQL-backed test for the coach-doctrine-entries migration and
// coachDoctrine.ts (lane DOC-1, PR DOC-1a; plan
// docs/current/DOC1_COACH_DOCTRINE_PLAN.md section 6). './db' is mocked to
// route into the embedded server (the reachedOutMarks.pg.test.ts pattern), so
// the module's real SQL -- and achievements.ts's naming SQL -- runs against
// pilot.coach_doctrine_entries as the full schema builds it.
//
// What needs a real database to prove:
//   * the table refuses an empty or over-long title or text, and keeps the
//     "last changed" columns together and a retire recorded;
//   * area is held in code, not in the table (Overwatch Q2 on #2480): the
//     table takes any area, the data layer refuses one outside the list;
//   * one gym never reads, edits or retires another gym's entry;
//   * a reader gets writers by name, never an account id or an email;
//   * the migration re-applies as a no-op, and the real runner's readiness
//     refuses a database where it never ran.
//
// Disposable, local-only embedded Postgres. It NEVER connects to production
// or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

let activeClient: Client | null = null;

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows[0] ?? null;
  }),
}));

import {
  COACH_DOCTRINE_AREAS,
  createDoctrineEntry,
  type DoctrineWriter,
  editDoctrineEntry,
  listDoctrine,
  retireDoctrineEntry,
} from './coachDoctrine';
import { coachDisplayNameFor, staffDisplayNameFor } from '../../shared/coachDisplayName';
import { STAFF_AUTHOR_NAME_FLOOR } from './achievements';
import { ForbiddenError, ValidationError } from './errors';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-coach-doctrine-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-coach-doctrine-entries-migration.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_coach_doctrine_entries_migration.sql';
const DATABASE_NAME = 'ppbf_test_coach_doctrine';
const T = 'pilot.coach_doctrine_entries';

// A bare import() is rewritten to require() by jest's CJS transform; this keeps
// a real dynamic import for the ESM helpers (same pattern as activityLog.pg.test.ts).
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const GYM_A = 'org-doctrine-a';
const GYM_B = 'org-doctrine-b';
const COACH_A = 'acct-doctrine-coach-a';
const ADMIN_A = 'acct-doctrine-admin-a';
const COACH_B = 'acct-doctrine-coach-b';

const coachA: DoctrineWriter = { organizationId: GYM_A, accountId: COACH_A, role: 'coach' };
const adminA: DoctrineWriter = { organizationId: GYM_A, accountId: ADMIN_A, role: 'organization_admin' };
const coachB: DoctrineWriter = { organizationId: GYM_B, accountId: COACH_B, role: 'coach' };

// The names the gym's own naming rule gives these accounts (no typed staff
// name, so derived from the login), and the phrase for someone it cannot name.
const COACH_A_NAME = coachDisplayNameFor(null, 'doctrine.coach.a@example.test');
const ADMIN_A_NAME = staffDisplayNameFor(null, 'doctrine.admin.a@example.test');
const UNNAMED_COACH = coachDisplayNameFor(null, null);

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let client: Client;
let migrationSql: string;

const connectionStringFor = (database: string) => `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;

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

async function recreateDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const c = new Client({ connectionString: connectionStringFor(name) });
  await c.connect();
  return c;
}

async function rowOf(entryId: string) {
  return (await client.query(`select * from ${T} where entry_id = $1`, [entryId])).rows[0];
}

/** A raw insert, bypassing the module, to reach the table's own checks. */
async function rawInsert(overrides: Record<string, unknown> = {}) {
  const row = {
    organization_id: GYM_A, entry_id: `raw-${Math.random()}`, title: 'Raw', body: 'Raw text', area: null,
    active: true, created_by_account_id: COACH_A, created_by_role: 'coach',
    updated_by_account_id: null, updated_by_role: null, updated_at: null, ...overrides,
  };
  const keys = Object.keys(row);
  // Autocommit: a refused insert leaves the connection usable.
  await client.query(
    `insert into ${T} (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')})`,
    Object.values(row),
  );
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
      reject(new Error(`Embedded Postgres process exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
  client = await recreateDatabase(DATABASE_NAME);
  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  await (fullSchema.applyFullSchema as (c: Client, o: { infraDir: string }) => Promise<unknown>)(client, { infraDir: INFRA_DIR });

  for (const org of [GYM_A, GYM_B]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [org],
    );
  }
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, login_email, auth_provider) values
       ($1, 'coach', $2, 'doctrine.coach.a@example.test', 'microsoft'),
       ($3, 'organization_admin', $2, 'doctrine.admin.a@example.test', 'microsoft'),
       ($4, 'coach', $5, 'doctrine.coach.b@example.test', 'microsoft')`,
    [COACH_A, GYM_A, ADMIN_A, COACH_B, GYM_B],
  );
  activeClient = client;
});

afterAll(async () => {
  activeClient = null;
  await client?.end().catch(() => {});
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
  await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

describe('the coach-doctrine-entries table', () => {
  test('refuses a blank (spaces, tabs or newlines only) or over-long title or text', async () => {
    for (const bad of [
      { title: '   ' }, { title: '\n\t' }, { title: 'x'.repeat(201) },
      { body: '' }, { body: ' \r\n ' }, { body: 'x'.repeat(8001) },
    ]) {
      await expect(rawInsert(bad)).rejects.toThrow(/coach_doctrine_entries_(title|body)_check/);
    }
    await expect(rawInsert({ title: 'x'.repeat(200), body: 'x'.repeat(8000) })).resolves.toBeUndefined();
  });

  test('keeps the three "last changed" columns together, and a retired entry carries its retire', async () => {
    await expect(rawInsert({ updated_by_account_id: COACH_A })).rejects.toThrow(/updated_together_check/);
    await expect(rawInsert({ updated_at: new Date().toISOString(), updated_by_account_id: COACH_A }))
      .rejects.toThrow(/updated_together_check/);
    await expect(rawInsert({ active: false })).rejects.toThrow(/retired_recorded_check/);
  });

  test('holds no CHECK on area: the list lives in code (Overwatch Q2 on #2480)', async () => {
    await expect(rawInsert({ area: 'not-a-listed-area' })).resolves.toBeUndefined();
  });

  test('the migration re-applies as a no-op and the real runner accepts the result', async () => {
    const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
    const apply = runner.applyMigrationTransaction as (c: Client, sql: string) => Promise<void>;
    const before = (await client.query(`select count(*)::int as n from ${T}`)).rows[0].n;
    await apply(client, migrationSql);
    await apply(client, migrationSql);
    expect((await client.query(`select count(*)::int as n from ${T}`)).rows[0].n).toBe(before);
  });

  test("the real runner's readiness refuses a database where the migration never ran", async () => {
    const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
    const apply = runner.applyMigrationTransaction as (c: Client, sql: string) => Promise<void>;
    const bare = await recreateDatabase(`${DATABASE_NAME}_bare`);
    try {
      await bare.query(await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8'));
      await expect(apply(bare, 'select 1')).rejects.toThrow(/^COACH_DOCTRINE_ENTRIES_NOT_READY:table_ready/);
    } finally {
      await bare.end();
    }
  });

  // Codex finding on #2480: printed under a search_path holding pilot,
  // pg_get_constraintdef drops the `pilot.` of a foreign key's target, so a
  // connection configured that way read a correct table as not ready.
  test("the real runner applies and re-applies when the connection's search_path holds pilot", async () => {
    const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
    const apply = runner.applyMigrationTransaction as (c: Client, sql: string) => Promise<void>;
    const scoped = await recreateDatabase(`${DATABASE_NAME}_search_path`);
    try {
      await scoped.query(await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8'));
      await scoped.query('set search_path = pilot, public');
      await expect(apply(scoped, migrationSql)).resolves.toBeUndefined();
      await expect(apply(scoped, migrationSql)).resolves.toBeUndefined();
      // set local ends with the transaction: the caller's search_path is left as it was.
      expect((await scoped.query('show search_path')).rows[0].search_path).toBe('pilot, public');
    } finally {
      await scoped.end();
    }
  });

  // A table of this name made some other way survives `create table if not
  // exists`; readiness must refuse it rather than report it migrated (reviewer
  // finding on #2480: name-only checks passed all of these).
  test.each([
    ['checks of the right names but loosened', (sql: string) => sql
      .replace(/title ~ '\[\^\[:space:\]\]' and length\(title\) <= 200/, 'true')
      .replace(/body ~ '\[\^\[:space:\]\]' and length\(body\) <= 8000/, 'true'), 'constraints_ready'],
    ['no area column', (sql: string) => sql.replace(/\n  area {18}text null,/, ''), 'columns_ready'],
    ['a nullable title and no foreign keys', (sql: string) => sql
      .replace('title                 text not null', 'title                 text null')
      .replace(/  constraint coach_doctrine_entries_(org|created_by|updated_by)_fk\n.*\n/g, ''), 'columns_ready'],
    ['the index on another table', (sql: string) => sql
      .replace('on pilot.coach_doctrine_entries(organization_id, active)', 'on pilot.organizations(organization_id)'), 'index_ready'],
  ])("the real runner's readiness refuses a table made with %s", async (_label, sabotage, failing) => {
    const sabotaged = sabotage(migrationSql);
    expect(sabotaged).not.toBe(migrationSql);
    const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
    const apply = runner.applyMigrationTransaction as (c: Client, sql: string) => Promise<void>;
    const bare = await recreateDatabase(`${DATABASE_NAME}_sabotaged`);
    try {
      await bare.query(await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8'));
      await bare.query(sabotaged);
      await expect(apply(bare, migrationSql)).rejects.toThrow(new RegExp(`^COACH_DOCTRINE_ENTRIES_NOT_READY:.*${failing}`));
    } finally {
      await bare.end();
    }
  });
});

describe('coachDoctrine.ts', () => {
  beforeEach(async () => {
    await client.query(`delete from ${T}`);
  });

  test('a coach adds an entry; a reader gets names and no account id or email', async () => {
    const item = await createDoctrineEntry(coachA, { title: '  Hands up  ', body: ' Always. ', area: 'boxing' });
    expect(item).toMatchObject({ title: 'Hands up', body: 'Always.', area: 'boxing', active: true, updated_at: null, updated_by_name: null });
    const [listed] = await listDoctrine(GYM_A);
    expect(Object.keys(listed).sort()).toEqual([
      'active', 'area', 'body', 'created_at', 'created_by_name', 'entry_id', 'title', 'updated_at', 'updated_by_name',
    ]);
    expect(listed.created_by_name).toBe(COACH_A_NAME);
    expect(COACH_A_NAME).not.toBe(UNNAMED_COACH);
    expect(JSON.stringify(listed)).not.toMatch(/@|acct-doctrine|example\.test/);
    expect(await rowOf(listed.entry_id)).toMatchObject({ created_by_account_id: COACH_A, created_by_role: 'coach' });
  });

  test('the data layer refuses an area outside the list and writes nothing', async () => {
    expect(COACH_DOCTRINE_AREAS).toEqual(['boxing', 'conditioning', 'safety', 'conduct']);
    await expect(createDoctrineEntry(coachA, { title: 'T', body: 'B', area: 'nutrition' })).rejects.toThrow(ValidationError);
    await expect(createDoctrineEntry(coachA, { title: '', body: 'B' })).rejects.toThrow(ValidationError);
    expect((await client.query(`select count(*)::int as n from ${T}`)).rows[0].n).toBe(0);
    const none = await createDoctrineEntry(coachA, { title: 'T', body: 'B', area: '' });
    expect(none?.area).toBeNull();
  });

  test('another gym never reads, edits or retires the entry', async () => {
    const item = (await createDoctrineEntry(coachA, { title: 'Gym A rule', body: 'Text', area: 'safety' }))!;
    const before = await rowOf(item.entry_id);

    expect(await listDoctrine(GYM_B, true)).toEqual([]);
    expect(await editDoctrineEntry(coachB, item.entry_id, { title: 'Taken over', body: 'By B' })).toBeNull();
    expect(await retireDoctrineEntry(coachB, item.entry_id)).toBeNull();

    expect(await rowOf(item.entry_id)).toEqual(before);
    expect((await listDoctrine(GYM_A)).map((e) => e.title)).toEqual(['Gym A rule']);
  });

  test('an edit records who and when; a retire hides the entry from the default list and ends edits', async () => {
    const item = (await createDoctrineEntry(coachA, { title: 'Old', body: 'Old text' }))!;

    const edited = await editDoctrineEntry(adminA, item.entry_id, { title: 'New', body: 'New text', area: 'conduct' });
    expect(edited).toMatchObject({ title: 'New', body: 'New text', area: 'conduct', active: true });
    expect(edited?.updated_at).not.toBeNull();
    expect(edited?.updated_by_name).toBe(ADMIN_A_NAME);
    expect(edited?.created_by_name).toBe(COACH_A_NAME);
    expect(await rowOf(item.entry_id)).toMatchObject({ updated_by_account_id: ADMIN_A, updated_by_role: 'organization_admin' });

    const retired = await retireDoctrineEntry(coachA, item.entry_id);
    expect(retired?.active).toBe(false);
    expect(await listDoctrine(GYM_A)).toEqual([]);
    expect((await listDoctrine(GYM_A, true)).map((e) => e.entry_id)).toEqual([item.entry_id]);

    expect(await editDoctrineEntry(coachA, item.entry_id, { title: 'Again', body: 'Again' })).toBeNull();
    expect(await retireDoctrineEntry(coachA, item.entry_id)).toBeNull();
    expect((await rowOf(item.entry_id)).title).toBe('New');
  });

  test("an author who is not of this gym is never named from another gym's records", async () => {
    // Written by hand: the route always passes the principal's own account, so
    // this only reaches a row that points at another gym's account.
    await rawInsert({ entry_id: 'cross-coach', created_by_account_id: COACH_B, created_by_role: 'coach' });
    await rawInsert({ entry_id: 'cross-admin', created_by_account_id: COACH_B, created_by_role: 'organization_admin' });
    const names = Object.fromEntries((await listDoctrine(GYM_A)).map((e) => [e.entry_id, e.created_by_name]));
    expect(names).toEqual({ 'cross-coach': UNNAMED_COACH, 'cross-admin': STAFF_AUTHOR_NAME_FLOOR });
    expect(Object.values(names)).not.toContain(coachDisplayNameFor(null, 'doctrine.coach.b@example.test'));
  });

  test('a caller with any role but coach or admin writes nothing', async () => {
    // Every PilotRole outside the three (contracts.ts), plus one that is no role
    // at all (reviewer finding on #2488: a partial list let a widened guard pass).
    for (const role of ['platform_owner', 'board', 'athlete', 'parent', 'volunteer', 'staff', 'guardian']) {
      const writer = { ...coachA, role };
      await expect(createDoctrineEntry(writer, { title: 'T', body: 'B' })).rejects.toThrow(ForbiddenError);
      await expect(editDoctrineEntry(writer, 'x', { title: 'T', body: 'B' })).rejects.toThrow(ForbiddenError);
      await expect(retireDoctrineEntry(writer, 'x')).rejects.toThrow(ForbiddenError);
    }
    expect((await client.query(`select count(*)::int as n from ${T}`)).rows[0].n).toBe(0);
  });

  test('lengths count characters as the table does; a NUL is a validation error, not a database one', async () => {
    const emoji = '\u{1F94A}';
    expect((await createDoctrineEntry(coachA, { title: emoji.repeat(200), body: 'B' }))?.title).toBe(emoji.repeat(200));
    await expect(createDoctrineEntry(coachA, { title: emoji.repeat(201), body: 'B' })).rejects.toThrow(ValidationError);
    await expect(createDoctrineEntry(coachA, { title: 'a\u0000b', body: 'B' })).rejects.toThrow(ValidationError);
  });

  test('an area outside the list, stored before it left the list or by hand, is shown as stored', async () => {
    await rawInsert({ entry_id: 'old-area', area: 'nutrition' });
    expect((await listDoctrine(GYM_A))[0].area).toBe('nutrition');
  });
});
