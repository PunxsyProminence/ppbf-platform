// Real PostgreSQL-backed suite for
// infra/azure/pilot_slice_postgres_session_run_contact_level_migration.sql
// (SP-14; lane SP14, PR SP14-1; plan docs/current/SP14_SESSION_CONTACT_PLAN.md):
// each member's contact level on the session's presence row
// (pilot.session_run_athletes.contact_level) and the session's own level on the
// run (pilot.session_script_runs.contact_level_reached).
//
// THE MIGRATION IS TESTED ON THE SCHEMA IT WILL MEET: `before` is the base
// schema plus every migration ahead of this one in the apply workflow's own
// order (scripts/lib/full-schema.mjs); the migration is then applied THROUGH
// ITS RUNNER, so the runner's readiness gate is exercised too. A third
// database is built by applyFullSchema itself, the path every other pg suite
// takes, to show the `all` list carries this migration.
//
// What needs a real database to prove:
//
// 1. Before it, neither column exists; after it, every existing row reads null
//    (not set, never 'none'), each of the five levels saves on both columns,
//    and anything else is refused by the named check.
// 2. It adds exactly two columns and two checks, changes no row and nothing
//    else in the schema (attendance and activity_log included), and a re-run
//    is a no-op that does not wait on a live session's write to either table.
// 3. The first apply gives up after the runner's 10 s lock_timeout rather than
//    queue behind a live session's write, and leaves nothing half-applied.
// 4. The `all` chain re-runs every runner ahead of this one on these tables
//    after it on every release: each still passes its own readiness, and the
//    levels are kept.
// 5. The runner refuses a database where it never ran, and one where either
//    table is missing, either column is missing, not null, another type or
//    given a default, or either check is missing, narrower, wider or not
//    validated.
//
// Spins up the same disposable, local-only embedded Postgres the other
// migration suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

import { VOCABULARIES } from './contentImport/vocabularies';

/* ts-jest compiles a plain `await import()` down to require(), which cannot
   load an ES module here. Building it through Function keeps a real dynamic
   import in the emitted code, honored under --experimental-vm-modules. */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-session-run-contact-level-pg-test-${process.pid}-${Date.now()}`);
const SCRIPTS_DIR = path.resolve(__dirname, '../../../scripts');
const SERVER_SCRIPT_PATH = path.join(SCRIPTS_DIR, 'test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.join(SCRIPTS_DIR, 'lib/full-schema.mjs');
const VERIFY_SCHEMA_PATH = path.join(SCRIPTS_DIR, 'pilot-verify-schema.mjs');
const RUNNER_PATH = path.join(SCRIPTS_DIR, 'pilot-apply-session-run-contact-level-migration.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_session_run_contact_level_migration.sql';

const BEFORE = 'ppbf_test_sp14cl_before';
const AFTER = 'ppbf_test_sp14cl_after';
const FULL = 'ppbf_test_sp14cl_full';

const ORG = 'org-sp14cl';
const COACH = 'coach-sp14cl';
const SECOND_COACH = 'coach-sp14cl-2';
const ATHLETE = 'ath-sp14cl';
const SECOND_ATHLETE = 'ath-sp14cl-2';
const DONE_RUN = 'ssrun-sp14cl-done';
const LIVE_RUN = 'ssrun-sp14cl-live';

const MARKS = 'pilot.session_run_athletes';
const RUNS = 'pilot.session_script_runs';
const MEMBER_CHECK = 'pilot_session_run_athletes_contact_level_check';
const SESSION_CHECK = 'pilot_ssrun_contact_level_reached_check';

// The contact ladder (vocabularies.ts contact_level), written out here rather than read from the
// runner, so a runner that drifted from the ladder fails this suite. vocabularies.ts does not list
// these two checks: a file the platform routes reach may not name a run table
// (floorCountNoRuns.convention.test.ts, sessionRunPresenceStaffOnly.convention.test.ts), so the
// ladder and both checks are held together here instead.
const LEVELS = ['none', 'light_technical', 'conditioned', 'controlled_sparring', 'open_sparring'];
const LADDER = "ARRAY['none'::text, 'light_technical'::text, 'conditioned'::text, 'controlled_sparring'::text, 'open_sparring'::text]";
const MEMBER_CHECK_DEFINITION = `CHECK ((contact_level = ANY (${LADDER})))`;
const SESSION_CHECK_DEFINITION = `CHECK ((contact_level_reached = ANY (${LADDER})))`;
const NOT_LEVELS = ['hard', 'sparring', 'None', 'open_sparring ', ' none', 'light', 'not_set', ''];

const RUNNER_KEYS = [
  'member_level_column_ready',
  'session_level_column_ready',
  'member_level_check_ready',
  'session_level_check_ready',
];

type Apply = (client: Client, sql: string) => Promise<void>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let migrationFilesInOrder: string[];
let applyMigrationTransaction: Apply;
let runnerExports: Record<string, unknown>;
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
async function cloneOf(template: typeof BEFORE | typeof AFTER | typeof FULL): Promise<Client> {
  databaseCount += 1;
  const name = `ppbf_test_sp14cl_${databaseCount}`;
  lastClone = name;
  await asAdmin(async (admin) => {
    await admin.query(`drop database if exists ${name}`);
    await admin.query(`create database ${name} template ${template}`);
  });
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

/** The runner's transaction with no SQL to apply: readiness alone decides. */
function readinessOnly(client: Client): Promise<void> {
  return applyMigrationTransaction(client, 'select 1');
}

/** The gate's refusal, naming exactly this key (not a longer key that ends with it). */
const refusalNaming = (key: string) => new RegExp(`SESSION_RUN_CONTACT_LEVEL_NOT_READY: (.*, )?${key}(, .*)?$`);

/**
 * One gym, two coaches, two members; a finished run with both members marked present, and a live
 * run (one per coach may be live) with one member present and one mark taken back.
 */
async function seed(client: Client): Promise<void> {
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [ORG],
  );
  for (const coach of [COACH, SECOND_COACH]) {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
      [coach, ORG],
    );
  }
  for (const athlete of [ATHLETE, SECOND_ATHLETE]) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
          coach_id, created_at, updated_at)
       values ($1, $2, 'SP14 Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
      [ORG, athlete, COACH],
    );
  }
  for (const [run, coach, state] of [
    [DONE_RUN, COACH, 'completed'],
    [LIVE_RUN, SECOND_COACH, 'in_progress'],
  ] as const) {
    await client.query(
      `insert into pilot.session_script_runs
         (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on,
          run_state, started_at, ended_at, paused_seconds)
       values ($1, $2, null, null, $3, current_date, $4, now() - interval '50 minutes',
               case when $4 = 'in_progress' then null else now() end, 0)`,
      [ORG, run, coach, state],
    );
  }
  for (const [run, athlete, coach] of [
    [DONE_RUN, ATHLETE, COACH],
    [DONE_RUN, SECOND_ATHLETE, COACH],
    [LIVE_RUN, ATHLETE, SECOND_COACH],
    [LIVE_RUN, SECOND_ATHLETE, SECOND_COACH],
  ] as const) {
    await client.query(
      `insert into pilot.session_run_athletes (organization_id, run_id, athlete_id, marked_by_account_id, marked_by_role)
       values ($1, $2, $3, $4, 'coach')`,
      [ORG, run, athlete, coach],
    );
  }
  await client.query(
    `update pilot.session_run_athletes set removed_at = clock_timestamp(), removed_by_account_id = $3
      where organization_id = $1 and run_id = $2 and athlete_id = $4`,
    [ORG, LIVE_RUN, SECOND_COACH, SECOND_ATHLETE],
  );
}

/** Every row of both tables, whole, in a fixed order. */
async function rows(client: Client) {
  const marks = await client.query(`select to_jsonb(t) as row from ${MARKS} t order by run_id, athlete_id`);
  const runs = await client.query(`select to_jsonb(t) as row from ${RUNS} t order by run_id`);
  return {
    marks: marks.rows.map(({ row }) => row as Record<string, unknown>),
    runs: runs.rows.map(({ row }) => row as Record<string, unknown>),
  };
}

/** Every row of both tables without the two new columns: what the migration must not change. */
async function rowsWithoutLevels(client: Client) {
  const all = await rows(client);
  const without = (row: Record<string, unknown>, column: string) =>
    Object.fromEntries(Object.entries(row).filter(([key]) => key !== column));
  return {
    marks: all.marks.map((row) => without(row, 'contact_level')),
    runs: all.runs.map((row) => without(row, 'contact_level_reached')),
  };
}

/**
 * The whole pilot schema as PostgreSQL holds it: every column (type, nullability, default), every
 * constraint but not-null ones (printed definition, validated), every index, trigger and view.
 * Not-null constraints (contype 'n') are left out: PostgreSQL 18 records each NOT NULL column as a
 * named constraint and earlier versions do not, and attnotnull carries the same fact.
 */
async function schema(client: Client) {
  const columns = await client.query(
    `select c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
            || case when a.attnotnull then ' not null' else '' end
            || coalesce(' default ' || pg_get_expr(d.adbin, d.adrelid), '') as col
       from pg_attribute a
       join pg_class c on c.oid = a.attrelid and c.relkind in ('r', 'p')
       join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'pilot'
       left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attnum > 0 and not a.attisdropped
      order by 1`,
  );
  const constraints = await client.query(
    `select c.conrelid::regclass::text || ' ' || c.conname || ' ' || pg_get_constraintdef(c.oid)
            || case when c.convalidated then '' else ' (not validated)' end as con
       from pg_constraint c join pg_namespace n on n.oid = c.connamespace and n.nspname = 'pilot'
      where c.contype <> 'n'
      order by 1`,
  );
  const indexes = await client.query(`select indexdef from pg_indexes where schemaname = 'pilot' order by indexname`);
  const triggers = await client.query(
    `select t.tgrelid::regclass::text || ' ' || t.tgname || ' ' || t.tgenabled::text as trg
       from pg_trigger t join pg_class c on c.oid = t.tgrelid
       join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'pilot'
      where not t.tgisinternal order by 1`,
  );
  const views = await client.query(
    `select c.relname || ' ' || pg_get_viewdef(c.oid, true) as view
       from pg_class c join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'pilot'
      where c.relkind in ('v', 'm') order by c.relname`,
  );
  return {
    columns: columns.rows.map((row) => row.col as string),
    constraints: constraints.rows.map((row) => row.con as string),
    indexes: indexes.rows.map((row) => row.indexdef as string),
    triggers: triggers.rows.map((row) => row.trg as string),
    views: views.rows.map((row) => row.view as string),
  };
}

/** This migration's two checks, as PostgreSQL prints them. */
async function levelChecks(client: Client) {
  const { rows: found } = await client.query(
    `select conrelid::regclass::text as on_table, conname, pg_get_constraintdef(oid) as def, convalidated
       from pg_constraint where conname = any($1::text[])`,
    [[MEMBER_CHECK, SESSION_CHECK]],
  );
  return found.sort((a, b) => (a.conname < b.conname ? -1 : 1));
}

const EXPECTED_CHECKS = [
  { on_table: MARKS, conname: MEMBER_CHECK, def: MEMBER_CHECK_DEFINITION, convalidated: true },
  { on_table: RUNS, conname: SESSION_CHECK, def: SESSION_CHECK_DEFINITION, convalidated: true },
];

function setMemberLevel(client: Client, level: string | null, run = DONE_RUN, athlete = ATHLETE) {
  return client.query(
    `update ${MARKS} set contact_level = $4 where organization_id = $1 and run_id = $2 and athlete_id = $3`,
    [ORG, run, athlete, level],
  );
}

function setSessionLevel(client: Client, level: string | null, run = DONE_RUN) {
  return client.query(
    `update ${RUNS} set contact_level_reached = $3 where organization_id = $1 and run_id = $2`,
    [ORG, run, level],
  );
}

async function hasColumn(client: Client, table: string, column: string): Promise<boolean> {
  const { rows: found } = await client.query(
    `select 1 from pg_attribute where attrelid = $1::regclass and attname = $2 and not attisdropped`,
    [table, column],
  );
  return found.length === 1;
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
  runnerExports = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
  applyMigrationTransaction = runnerExports.applyMigrationTransaction as Apply;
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
  test('it is applied after the migrations that create and widen both tables', () => {
    const position = (file: string) => migrationFilesInOrder.indexOf(file);
    expect(position(MIGRATION_FILE)).toBeGreaterThan(-1);
    for (const earlier of [
      'pilot_slice_postgres_session_scripts_migration.sql',
      'pilot_slice_postgres_session_run_state_migration.sql',
      'pilot_slice_postgres_session_run_athletes_migration.sql',
      'pilot_slice_postgres_session_run_class_migration.sql',
    ]) {
      expect(position(earlier)).toBeGreaterThan(-1);
      expect(position(earlier)).toBeLessThan(position(MIGRATION_FILE));
    }
  });

  test('the runner prints the ladder this suite writes out, which is the app\'s contact ladder', () => {
    expect([...VOCABULARIES.contact_level.values]).toEqual(LEVELS);
    expect(runnerExports.CONTACT_LEVELS).toEqual(LEVELS);
    expect(runnerExports.MEMBER_LEVEL_CHECK_DEFINITION).toBe(MEMBER_CHECK_DEFINITION);
    expect(runnerExports.SESSION_LEVEL_CHECK_DEFINITION).toBe(SESSION_CHECK_DEFINITION);
  });

  test('the full schema every pg suite builds holds both columns and both checks the runner leaves', async () => {
    const full = await cloneOf(FULL);
    const after = await cloneOf(AFTER);
    try {
      await expect(readinessOnly(full)).resolves.toBeUndefined();
      expect(await levelChecks(full)).toEqual(EXPECTED_CHECKS);
      expect(await levelChecks(full)).toEqual(await levelChecks(after));
      expect(await hasColumn(full, MARKS, 'contact_level')).toBe(true);
      expect(await hasColumn(full, RUNS, 'contact_level_reached')).toBe(true);
    } finally {
      await full.end();
      await after.end();
    }
  });

  test('the pre-deploy schema check (pilot-verify-schema.mjs) expects both checks after the walk', async () => {
    process.env.PPBF_SCHEMA_VERIFY_SKIP_MAIN = 'true';
    const verify = await nativeDynamicImport(pathToFileURL(VERIFY_SCHEMA_PATH).href);
    const expectedObjectsFrom = verify.expectedObjectsFrom as (files: string[]) => Record<string, Set<string>>;
    const walked = expectedObjectsFrom(migrationFilesInOrder.map((file) => path.join(INFRA_DIR, file)));
    expect(walked.constraints.has(MEMBER_CHECK)).toBe(true);
    expect(walked.constraints.has(SESSION_CHECK)).toBe(true);
    // The walk reads columns only from a statement that starts `alter table`; these are added inside
    // DO blocks, so it does not list them. Each check names its column, so a database holding the
    // check holds the column: the two checks are the floor for both.
    const own = expectedObjectsFrom([path.join(INFRA_DIR, MIGRATION_FILE)]);
    expect([...own.constraints].sort()).toEqual([MEMBER_CHECK, SESSION_CHECK].sort());
  });

  test('the file alters only the two tables, drops nothing, writes no row and sets no default', () => {
    // Comments and string literals (the error message, the column comments) are prose, not statements.
    const sql = migrationSql.toLowerCase().replace(/--.*$/gm, '').replace(/'(?:[^']|'')*'/g, "''");
    // The runs table first, then the marks table: the order the app locks them in (see the
    // deadlock test below).
    expect([...sql.matchAll(/\balter\s+table\s+([\w.]+)/g)].map((match) => match[1])).toEqual([
      'pilot.session_script_runs',
      'pilot.session_script_runs',
      'pilot.session_run_athletes',
      'pilot.session_run_athletes',
    ]);
    expect(sql).not.toMatch(/\bdrop\b/);
    expect(sql).not.toMatch(/\b(truncate|delete\s+from|insert\s+into|update\s+pilot\.)/);
    expect(sql).not.toMatch(/\bdefault\b/);
    expect(sql).not.toMatch(/\bnot\s+null\b/);
    expect(sql).not.toMatch(/\bnot\s+valid\b/);
    expect(sql).not.toMatch(/\b(create|alter)\s+(unique\s+)?(index|trigger|view|function)\b/);
    expect(sql).not.toMatch(/activity_log|attendance/);
    expect(sql).not.toMatch(/^\s*(begin|commit)\s*;/m);
  });
});

describe('the two levels, before and after', () => {
  test('before the migration neither column exists', async () => {
    const client = await cloneOf(BEFORE);
    try {
      expect(await hasColumn(client, MARKS, 'contact_level')).toBe(false);
      expect(await hasColumn(client, RUNS, 'contact_level_reached')).toBe(false);
      await expect(setMemberLevel(client, 'none')).rejects.toThrow(/column "contact_level" of relation "session_run_athletes" does not exist/);
      await expect(setSessionLevel(client, 'none')).rejects.toThrow(/column "contact_level_reached" of relation "session_script_runs" does not exist/);
    } finally {
      await client.end();
    }
  });

  test('after it every existing row reads not set (null), never none', async () => {
    const client = await cloneOf(AFTER);
    try {
      const all = await rows(client);
      expect(all.marks).toHaveLength(4);
      expect(all.runs).toHaveLength(2);
      expect(all.marks.map((row) => row.contact_level)).toEqual([null, null, null, null]);
      expect(all.runs.map((row) => row.contact_level_reached)).toEqual([null, null]);
    } finally {
      await client.end();
    }
  });

  test('both columns carry their comment: not set is null, and it is session detail, not attendance', async () => {
    const client = await cloneOf(AFTER);
    try {
      const { rows: comments } = await client.query(
        `select col_description($1::regclass, (select attnum from pg_attribute where attrelid = $1::regclass and attname = 'contact_level')) as member,
                col_description($2::regclass, (select attnum from pg_attribute where attrelid = $2::regclass and attname = 'contact_level_reached')) as session`,
        [MARKS, RUNS],
      );
      expect(comments[0].member).toMatch(/SP-14/);
      expect(comments[0].member).toMatch(/Null = not set, never none\./);
      expect(comments[0].member).toMatch(/Session detail, not attendance\./);
      expect(comments[0].session).toMatch(/SP-14/);
      expect(comments[0].session).toMatch(/Null = not set, never none\./);
    } finally {
      await client.end();
    }
  });

  test('each of the five levels saves on both columns, and a level can go back to not set', async () => {
    const client = await cloneOf(AFTER);
    try {
      for (const level of LEVELS) {
        await expect(setMemberLevel(client, level)).resolves.toMatchObject({ rowCount: 1 });
        await expect(setSessionLevel(client, level)).resolves.toMatchObject({ rowCount: 1 });
        const { rows: read } = await client.query(
          `select m.contact_level, r.contact_level_reached
             from ${MARKS} m join ${RUNS} r using (organization_id, run_id)
            where m.organization_id = $1 and m.run_id = $2 and m.athlete_id = $3`,
          [ORG, DONE_RUN, ATHLETE],
        );
        expect(read).toEqual([{ contact_level: level, contact_level_reached: level }]);
      }
      // The live run and a taken-back mark take a level too: the module decides who writes, not this file.
      await expect(setMemberLevel(client, 'light_technical', LIVE_RUN, SECOND_ATHLETE)).resolves.toMatchObject({ rowCount: 1 });
      await expect(setSessionLevel(client, 'conditioned', LIVE_RUN)).resolves.toMatchObject({ rowCount: 1 });
      await expect(setMemberLevel(client, null)).resolves.toMatchObject({ rowCount: 1 });
      await expect(setSessionLevel(client, null)).resolves.toMatchObject({ rowCount: 1 });
      // A new mark, written as sessionRunAthletes.ts writes one (no level named), reads not set.
      await client.query(`delete from ${MARKS} where organization_id = $1 and run_id = $2 and athlete_id = $3`, [ORG, DONE_RUN, SECOND_ATHLETE]);
      await client.query(
        `insert into ${MARKS} (organization_id, run_id, athlete_id, marked_by_account_id, marked_by_role)
         values ($1, $2, $3, $4, 'coach')`,
        [ORG, DONE_RUN, SECOND_ATHLETE, COACH],
      );
      const { rows: fresh } = await client.query(
        `select contact_level from ${MARKS} where organization_id = $1 and run_id = $2 and athlete_id = $3`,
        [ORG, DONE_RUN, SECOND_ATHLETE],
      );
      expect(fresh).toEqual([{ contact_level: null }]);
    } finally {
      await client.end();
    }
  });

  test('anything else is refused by the named check', async () => {
    const client = await cloneOf(AFTER);
    try {
      for (const bad of NOT_LEVELS) {
        await expect(setMemberLevel(client, bad)).rejects.toThrow(new RegExp(MEMBER_CHECK));
        await expect(setSessionLevel(client, bad)).rejects.toThrow(new RegExp(SESSION_CHECK));
      }
    } finally {
      await client.end();
    }
  });
});

describe('the migration changes only what it says', () => {
  test('two columns and two checks are added; every row and everything else in the schema is kept', async () => {
    const client = await cloneOf(BEFORE);
    try {
      const rowsBefore = await rows(client);
      const schemaBefore = await schema(client);
      await applyMigrationTransaction(client, migrationSql);
      expect(await rowsWithoutLevels(client)).toEqual(rowsBefore);
      const schemaAfter = await schema(client);

      const added = (key: keyof typeof schemaAfter) =>
        schemaAfter[key].filter((item) => !schemaBefore[key].includes(item)).sort();
      const removed = (key: keyof typeof schemaAfter) =>
        schemaBefore[key].filter((item) => !schemaAfter[key].includes(item)).sort();
      expect(added('columns')).toEqual(['session_run_athletes.contact_level text', 'session_script_runs.contact_level_reached text']);
      expect(added('constraints')).toEqual([
        `${MARKS} ${MEMBER_CHECK} ${MEMBER_CHECK_DEFINITION}`,
        `${RUNS} ${SESSION_CHECK} ${SESSION_CHECK_DEFINITION}`,
      ]);
      for (const key of ['columns', 'constraints', 'indexes', 'triggers', 'views'] as const) {
        expect(removed(key)).toEqual([]);
      }
      for (const key of ['indexes', 'triggers', 'views'] as const) {
        expect(added(key)).toEqual([]);
      }
    } finally {
      await client.end();
    }
  });

  test('a re-run is a no-op, and levels saved between the runs are kept', async () => {
    const client = await cloneOf(AFTER);
    try {
      await setMemberLevel(client, 'controlled_sparring');
      await setSessionLevel(client, 'conditioned');
      const beforeRerun = { rows: await rows(client), schema: await schema(client) };
      await applyMigrationTransaction(client, migrationSql);
      expect({ rows: await rows(client), schema: await schema(client) }).toEqual(beforeRerun);
    } finally {
      await client.end();
    }
  });

  test('a re-run does not wait on a live session writing to either table', async () => {
    const client = await cloneOf(AFTER);
    const writer = new Client({ connectionString: connectionStringFor(lastClone) });
    await writer.connect();
    try {
      // An open transaction holding ROW EXCLUSIVE on both tables, as a coach's finish does, and
      // SHARE UPDATE EXCLUSIVE, as a VACUUM or ANALYZE does. An unguarded add would wait here.
      await writer.query('BEGIN');
      await writer.query(`update ${MARKS} set contact_level = 'none' where organization_id = $1 and run_id = $2`, [ORG, DONE_RUN]);
      await writer.query(`update ${RUNS} set contact_level_reached = 'none' where organization_id = $1 and run_id = $2`, [ORG, DONE_RUN]);
      await writer.query(`lock table ${MARKS}, ${RUNS} in share update exclusive mode`);
      const started = Date.now();
      // The runner's lock_timeout is 10 s: a re-run that waited for the lock would be refused here.
      await expect(applyMigrationTransaction(client, migrationSql)).resolves.toBeUndefined();
      expect(Date.now() - started).toBeLessThan(5_000);
      await writer.query('ROLLBACK');
    } finally {
      await writer.end();
      await client.end();
    }
  });

  test('a dropped check is put back by a re-run', async () => {
    const client = await cloneOf(AFTER);
    try {
      await client.query(`alter table ${MARKS} drop constraint ${MEMBER_CHECK}`);
      await client.query(`alter table ${RUNS} drop constraint ${SESSION_CHECK}`);
      await applyMigrationTransaction(client, migrationSql);
      expect(await levelChecks(client)).toEqual(EXPECTED_CHECKS);
    } finally {
      await client.end();
    }
  });

  test('a database without session-run-class\'s columns is refused, so the marks never take an order the session-run-athletes runner refuses', async () => {
    const client = await cloneOf(BEFORE);
    try {
      await client.query(`alter table ${MARKS} drop column register_class_id cascade`);
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toThrow(
        /pilot\.session_run_athletes\.register_class_id is missing: apply the session-run-class migration first/,
      );
      const { rows: state } = await client.query(`select now() = statement_timestamp() as outside_transaction`);
      expect(state).toEqual([{ outside_transaction: true }]);
    } finally {
      await client.end();
    }
  });

  test('a database without the marks table is refused, and the transaction is rolled back', async () => {
    const client = await cloneOf(BEFORE);
    try {
      await client.query(`drop table ${MARKS} cascade`);
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toThrow(
        /pilot\.session_run_athletes is missing: apply the session-run-athletes migration first/,
      );
      // Rolled back, not left aborted: the connection takes the next statement outside any transaction.
      const { rows: state } = await client.query(`select now() = statement_timestamp() as outside_transaction`);
      expect(state).toEqual([{ outside_transaction: true }]);
    } finally {
      await client.end();
    }
  });
});

/** Until a backend in `database` other than the caller waits on a lock (at most 10 s). */
async function untilOneWaitsOnALock(database: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  await asAdmin(async (admin) => {
    for (;;) {
      const { rows: waiting } = await admin.query(
        `select count(*)::int as n from pg_stat_activity
          where datname = $1 and wait_event_type = 'Lock' and pid <> pg_backend_pid()`,
        [database],
      );
      if (waiting[0].n > 0) return;
      if (Date.now() > deadline) throw new Error('nothing waited on a lock');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });
}

describe('the first apply and a live session', () => {
  test('it waits behind a coach\'s tap that holds a run and then writes its mark, rather than deadlock with it', async () => {
    const client = await cloneOf(BEFORE);
    const database = lastClone;
    const tap = new Client({ connectionString: connectionStringFor(database) });
    await tap.connect();
    try {
      // A presence tap takes the run row first (sessionRunAthletes.ts, under its row lock) ...
      await tap.query('BEGIN');
      await tap.query(`select run_id from ${RUNS} where organization_id = $1 and run_id = $2 for update`, [ORG, LIVE_RUN]);
      // ... the first apply then waits for the runs table, holding nothing the tap needs ...
      const applying = applyMigrationTransaction(client, migrationSql).then(() => 'applied', (error: Error) => error.message);
      await untilOneWaitsOnALock(database);
      // ... so the tap's mark write goes through. Marks first, this write and the apply would each
      // hold what the other waits for, and PostgreSQL would refuse one of them as a deadlock.
      await expect(
        tap.query(`update ${MARKS} set marked_at = marked_at where organization_id = $1 and run_id = $2`, [ORG, LIVE_RUN]),
      ).resolves.toBeDefined();
      await tap.query('COMMIT');
      expect(await applying).toBe('applied');
      expect(await levelChecks(client)).toEqual(EXPECTED_CHECKS);
    } finally {
      await tap.end();
      await client.end();
    }
  });

  test('it gives up after the 10 s lock_timeout rather than queue behind a write, leaving nothing applied', async () => {
    const client = await cloneOf(BEFORE);
    const writer = new Client({ connectionString: connectionStringFor(lastClone) });
    await writer.connect();
    try {
      // A live session's write in progress: ROW EXCLUSIVE on the marks table, which the first
      // apply's add column must wait for (it needs ACCESS EXCLUSIVE).
      await writer.query('BEGIN');
      await writer.query(
        `update ${MARKS} set marked_at = marked_at where organization_id = $1 and run_id = $2`,
        [ORG, LIVE_RUN],
      );
      const started = Date.now();
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toThrow(/lock timeout/);
      const waited = Date.now() - started;
      expect(waited).toBeGreaterThanOrEqual(9_000);
      expect(waited).toBeLessThan(30_000);
      await writer.query('ROLLBACK');
      // One transaction: neither table was altered.
      expect(await hasColumn(client, MARKS, 'contact_level')).toBe(false);
      expect(await hasColumn(client, RUNS, 'contact_level_reached')).toBe(false);
      // Run again once the write has finished, it applies.
      await expect(applyMigrationTransaction(client, migrationSql)).resolves.toBeUndefined();
      expect(await levelChecks(client)).toEqual(EXPECTED_CHECKS);
    } finally {
      await writer.end();
      await client.end();
    }
  });
});

describe('the `all` chain re-runs the runners ahead of this one on these tables', () => {
  // Every runner whose migration creates or alters a table this one alters, or keys on one, in the
  // order the chain runs them.
  const EARLIER: ReadonlyArray<[string, string]> = [
    ['pilot_slice_postgres_session_scripts_migration.sql', 'pilot-apply-session-scripts-migration.mjs'],
    ['pilot_slice_postgres_session_run_state_migration.sql', 'pilot-apply-session-run-state-migration.mjs'],
    ['pilot_slice_postgres_session_block_link_migration.sql', 'pilot-apply-session-block-link-migration.mjs'],
    ['pilot_slice_postgres_session_run_show_on_wall_migration.sql', 'pilot-apply-session-run-show-on-wall-migration.mjs'],
    ['pilot_slice_postgres_session_staff_notes_migration.sql', 'pilot-apply-session-staff-notes-migration.mjs'],
    ['pilot_slice_postgres_session_run_plain_migration.sql', 'pilot-apply-session-run-plain-migration.mjs'],
    ['pilot_slice_postgres_round_timers_migration.sql', 'pilot-apply-round-timers-migration.mjs'],
    ['pilot_slice_postgres_session_run_athletes_migration.sql', 'pilot-apply-session-run-athletes-migration.mjs'],
    ['pilot_slice_postgres_session_run_class_migration.sql', 'pilot-apply-session-run-class-migration.mjs'],
    ['pilot_slice_postgres_app_note_events_migration.sql', 'pilot-apply-app-note-events-migration.mjs'],
  ];

  test('the list is in the chain\'s order and ahead of this one', () => {
    const positions = EARLIER.map(([file]) => migrationFilesInOrder.indexOf(file));
    expect(positions.every((position) => position > -1)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(Math.max(...positions)).toBeLessThan(migrationFilesInOrder.indexOf(MIGRATION_FILE));
  });

  test('each passes its own readiness on a database with the levels set, and the levels are kept', async () => {
    const client = await cloneOf(AFTER);
    try {
      await setMemberLevel(client, 'open_sparring');
      await setMemberLevel(client, 'none', DONE_RUN, SECOND_ATHLETE);
      await setSessionLevel(client, 'controlled_sparring');
      const rowsBefore = await rows(client);
      for (const [file, runner] of EARLIER) {
        const earlier = await nativeDynamicImport(pathToFileURL(path.join(SCRIPTS_DIR, runner)).href);
        const sql = await fs.readFile(path.join(INFRA_DIR, file), 'utf8');
        await expect((earlier.applyMigrationTransaction as Apply)(client, sql)).resolves.toBeUndefined();
      }
      expect(await rows(client)).toEqual(rowsBefore);
      // And this one after them: still a no-op, still ready.
      await expect(applyMigrationTransaction(client, migrationSql)).resolves.toBeUndefined();
      expect(await rows(client)).toEqual(rowsBefore);
      expect(await levelChecks(client)).toEqual(EXPECTED_CHECKS);
    } finally {
      await client.end();
    }
  });

  test('the session-run-athletes runner still refuses a column nobody added on purpose', async () => {
    const client = await cloneOf(AFTER);
    try {
      const earlier = await nativeDynamicImport(pathToFileURL(path.join(SCRIPTS_DIR, 'pilot-apply-session-run-athletes-migration.mjs')).href);
      await expect((earlier.applyMigrationTransaction as Apply)(client, 'select 1')).resolves.toBeUndefined();
      await client.query(`alter table ${MARKS} add column stray text`);
      await expect((earlier.applyMigrationTransaction as Apply)(client, 'select 1'))
        .rejects.toThrow(/SESSION_RUN_ATHLETES_NOT_READY: (.*, )?columns_ready/);
    } finally {
      await client.end();
    }
  });

  test('the session-run-athletes runner refuses the level column made not null or another type', async () => {
    const earlier = await nativeDynamicImport(pathToFileURL(path.join(SCRIPTS_DIR, 'pilot-apply-session-run-athletes-migration.mjs')).href);
    for (const loosen of [
      `update ${MARKS} set contact_level = 'none'; alter table ${MARKS} alter column contact_level set not null`,
      `alter table ${MARKS} alter column contact_level type varchar(40)`,
    ]) {
      const client = await cloneOf(AFTER);
      try {
        // Passes first, so the refusal below is the loosened column's and not the runner's alone.
        await expect((earlier.applyMigrationTransaction as Apply)(client, 'select 1')).resolves.toBeUndefined();
        await client.query(loosen);
        await expect((earlier.applyMigrationTransaction as Apply)(client, 'select 1'))
          .rejects.toThrow(/SESSION_RUN_ATHLETES_NOT_READY: (.*, )?columns_ready/);
      } finally {
        await client.end();
      }
    }
  });
});

describe('the runner refuses a database that does not hold both levels as written', () => {
  test('a database where it never ran, naming all four', async () => {
    const client = await cloneOf(BEFORE);
    try {
      await expect(readinessOnly(client)).rejects.toThrow(
        new RegExp(`^SESSION_RUN_CONTACT_LEVEL_NOT_READY: ${RUNNER_KEYS.join(', ')}$`),
      );
    } finally {
      await client.end();
    }
  });

  test('passes on a database where it ran', async () => {
    const client = await cloneOf(AFTER);
    try {
      await expect(readinessOnly(client)).resolves.toBeUndefined();
    } finally {
      await client.end();
    }
  });

  const narrower = LEVELS.filter((level) => level !== 'open_sparring').map((level) => `'${level}'`).join(', ');
  const wider = [...LEVELS, 'hard'].map((level) => `'${level}'`).join(', ');
  const all = LEVELS.map((level) => `'${level}'`).join(', ');

  // At least one case for EVERY key of the gate, on each table. Each is the migrated database with
  // one rule missing or looser and everything else right.
  const loosened: Array<[string, string, string]> = [
    ['the marks table dropped', 'tables_ready', `drop table ${MARKS} cascade`],
    ['the runs table dropped', 'tables_ready', `drop table ${RUNS} cascade`],
    ['the member column dropped', 'member_level_column_ready', `alter table ${MARKS} drop column contact_level`],
    ['the member column given a default of none', 'member_level_column_ready',
      `alter table ${MARKS} alter column contact_level set default 'none'`],
    ['the member column not null', 'member_level_column_ready',
      `update ${MARKS} set contact_level = 'none'; alter table ${MARKS} alter column contact_level set not null`],
    ['the member column as varchar', 'member_level_column_ready', `alter table ${MARKS} alter column contact_level type varchar(40)`],
    ['the session column dropped', 'session_level_column_ready', `alter table ${RUNS} drop column contact_level_reached`],
    ['the session column given a default of none', 'session_level_column_ready',
      `alter table ${RUNS} alter column contact_level_reached set default 'none'`],
    ['the session column not null', 'session_level_column_ready',
      `update ${RUNS} set contact_level_reached = 'none'; alter table ${RUNS} alter column contact_level_reached set not null`],
    ['the session column as varchar', 'session_level_column_ready',
      `alter table ${RUNS} alter column contact_level_reached type varchar(40)`],
    ['the member check dropped', 'member_level_check_ready', `alter table ${MARKS} drop constraint ${MEMBER_CHECK}`],
    ['the member check narrowed', 'member_level_check_ready',
      `alter table ${MARKS} drop constraint ${MEMBER_CHECK};
       alter table ${MARKS} add constraint ${MEMBER_CHECK} check (contact_level in (${narrower}))`],
    ['the member check widened', 'member_level_check_ready',
      `alter table ${MARKS} drop constraint ${MEMBER_CHECK};
       alter table ${MARKS} add constraint ${MEMBER_CHECK} check (contact_level in (${wider}))`],
    ['the member check left NOT VALID', 'member_level_check_ready',
      `alter table ${MARKS} drop constraint ${MEMBER_CHECK};
       alter table ${MARKS} add constraint ${MEMBER_CHECK} check (contact_level in (${all})) not valid`],
    ['the member check under another name', 'member_level_check_ready',
      `alter table ${MARKS} rename constraint ${MEMBER_CHECK} to ${MEMBER_CHECK}_v2`],
    ['the session check dropped', 'session_level_check_ready', `alter table ${RUNS} drop constraint ${SESSION_CHECK}`],
    ['the session check narrowed', 'session_level_check_ready',
      `alter table ${RUNS} drop constraint ${SESSION_CHECK};
       alter table ${RUNS} add constraint ${SESSION_CHECK} check (contact_level_reached in (${narrower}))`],
    ['the session check widened', 'session_level_check_ready',
      `alter table ${RUNS} drop constraint ${SESSION_CHECK};
       alter table ${RUNS} add constraint ${SESSION_CHECK} check (contact_level_reached in (${wider}))`],
    ['the session check left NOT VALID', 'session_level_check_ready',
      `alter table ${RUNS} drop constraint ${SESSION_CHECK};
       alter table ${RUNS} add constraint ${SESSION_CHECK} check (contact_level_reached in (${all})) not valid`],
    ['the session check under another name', 'session_level_check_ready',
      `alter table ${RUNS} rename constraint ${SESSION_CHECK} to ${SESSION_CHECK}_v2`],
  ];

  test('every key of the gate has a case', async () => {
    // The keys are read from the runner's own refusal on a database with neither table, where every
    // key is false, so a key added to the gate later without a case here fails this test.
    const client = await cloneOf(BEFORE);
    try {
      await client.query(`drop table ${MARKS}, ${RUNS} cascade`);
      const refusal = await readinessOnly(client).then(() => '', (error: Error) => error.message);
      const keys = refusal.replace(/^SESSION_RUN_CONTACT_LEVEL_NOT_READY: /, '').split(', ');
      expect(keys).toEqual(['tables_ready', ...RUNNER_KEYS]);
      expect([...new Set(loosened.map(([, key]) => key))].sort()).toEqual([...keys].sort());
    } finally {
      await client.end();
    }
  });

  test.each(loosened)('%s', async (_label, key, loosen) => {
    const client = await cloneOf(AFTER);
    try {
      await expect(readinessOnly(client)).resolves.toBeUndefined();
      await client.query(loosen);
      await expect(readinessOnly(client)).rejects.toThrow(refusalNaming(key));
    } finally {
      await client.end();
    }
  });

  test('a check narrowed under its own name is refused by a re-run, not kept quietly', async () => {
    // The guard adds a check only when none of that name exists, so a re-run does not repair a
    // narrowed one; readiness refuses it and the transaction rolls back for the operator to see.
    const client = await cloneOf(AFTER);
    try {
      await client.query(loosened.find(([label]) => label === 'the member check narrowed')![2]);
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toThrow(refusalNaming('member_level_check_ready'));
    } finally {
      await client.end();
    }
  });
});
