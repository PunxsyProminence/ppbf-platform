// Real PostgreSQL-backed suite for
// infra/azure/pilot_slice_postgres_teach_training_exports_migration.sql
// (lane PUNCH-1, PR 8a; item 8 design comment 7412497158, OVERWATCH GO comment
// 7412772776 with 8-Q1 A; 8a-Q1 A): the governed export's log and its items.
// Nothing writes either table until 8b.
//
// THE MIGRATION IS TESTED ON THE SCHEMA IT WILL MEET: `before` is the base
// schema plus every migration ahead of this one in the apply workflow's own
// order (scripts/lib/full-schema.mjs), seeded with takes and files. The
// migration is then applied THROUGH ITS RUNNER, so readiness runs too. A third
// database is built by applyFullSchema itself, the path every other pg suite
// takes, to show the `all` list carries it.
//
// What needs a real database to prove:
//
// 1. Each column rule: a UUID export id, a SHA-256 hash, versions 0.4 and 0.5
//    only and at least one, no frame preparation (8a-Q1 A), keys above 0, the
//    three splits, and every key carrying the gym.
// 2. An export is final: UPDATE is refused, and DELETE is refused while the
//    gym exists. An item is final but for the two set-nulls a take's or a
//    file's deletion makes, each admitted only once that row is gone; DELETE
//    is refused while the export exists.
// 3. Deleting a file or a take, or purging a person, clears the id and keeps
//    the item; deleting the gym removes its export and items; nothing here
//    blocks a deletion of footage, a take, a gym or a person.
// 4. A re-run is a no-op that takes no lock on any existing table, gives up at
//    the lock timeout behind a lock on its own tables, and puts back a piece
//    that went missing.
// 5. The runner refuses a database where any piece is missing or loosened,
//    naming the piece.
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

import { seedCaptureTake } from '../../testing/captureFixture';
import { BOXING_ONTOLOGY_VERSION_0_4, BOXING_ONTOLOGY_VERSION_0_5 } from './calibration/ontology';

/* ts-jest compiles a plain `await import()` down to require(), which cannot
   load an ES module here. Building it through Function keeps a real dynamic
   import in the emitted code, honored under --experimental-vm-modules. */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-teach-training-exports-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const VERIFY_SCHEMA_PATH = path.resolve(__dirname, '../../../scripts/pilot-verify-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-teach-training-exports-migration.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_teach_training_exports_migration.sql';
const CAPTURE_SESSIONS_FILE = 'pilot_slice_postgres_capture_sessions_migration.sql';
const CALIBRATION_PROJECTS_FILE = 'pilot_slice_postgres_calibration_projects_migration.sql';
// The migrations that create or reshape the two tables the items' keys point
// at. Each is re-run after this one on every `all` dispatch.
const EARLIER_RUNNERS: Array<[string, string]> = [
  ['pilot-apply-video-sessions-migration.mjs', 'pilot_slice_postgres_video_sessions_migration.sql'],
  ['pilot-apply-calibration-projects-migration.mjs', CALIBRATION_PROJECTS_FILE],
  ['pilot-apply-capture-sessions-migration.mjs', CAPTURE_SESSIONS_FILE],
  ['pilot-apply-capture-take-marks-migration.mjs', 'pilot_slice_postgres_capture_take_marks_migration.sql'],
];

const BEFORE = 'ppbf_test_teachexp_before';
const AFTER = 'ppbf_test_teachexp_after';
const FULL = 'ppbf_test_teachexp_full';

const EXPORTS = 'pilot.teach_training_exports';
const ITEMS = 'pilot.teach_training_export_items';

// pilot.accounts does not cascade from pilot.organizations (base schema), so the
// account lives in a second gym and ORG can be deleted whole.
const HOME = 'org-teachexp-home';
const ORG = 'org-teachexp-a';
const UPLOADER = 'acct-teachexp-uploader';
const ATHLETE = 'ath-teachexp-a';
const EXPORT = '8a8a8a8a-0000-4000-8000-000000000001';
const HOME_EXPORT = '8a8a8a8a-0000-4000-8000-000000000002';
const SHA = 'a'.repeat(64);
// Teaching footage: take t1 is named by file f1, take t2 by files f3 and f4
// (two cameras). File f2 is Film Study, with no take. A take a file names
// cannot be deleted (see the test "a take a file still names"), so a take
// goes after its files.
const TAKE_SUFFIXES = { t1: 'a', t2: 'b' } as const;
const FILES = {
  f1: 'vs-teachexp-f1',
  f2: 'vs-teachexp-f2',
  f3: 'vs-teachexp-f3',
  f4: 'vs-teachexp-f4',
  home: 'vs-teachexp-home',
} as const;

const ALL_KEYS = [
  'exports_table_ready',
  'exports_columns_ready',
  'exports_constraints_ready',
  'exports_no_frame_preparation_ready',
  'exports_organization_key_ready',
  'exports_indexes_ready',
  'exports_guard_function_ready',
  'exports_guard_trigger_ready',
  'items_table_ready',
  'items_columns_ready',
  'items_constraints_ready',
  'items_export_key_ready',
  'items_capture_take_key_ready',
  'items_video_session_key_ready',
  'items_indexes_ready',
  'items_capture_take_index_ready',
  'items_video_session_index_ready',
  'items_one_file_per_export_index_ready',
  'items_guard_function_ready',
  'items_guard_trigger_ready',
];

type Apply = (client: Client, sql: string) => Promise<void>;
type Template = typeof BEFORE | typeof AFTER | typeof FULL;
type PgError = { code?: string; constraint?: string; message: string };
type Takes = Record<keyof typeof TAKE_SUFFIXES, string>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let migrationFilesInOrder: string[];
let applyMigrationTransaction: Apply;
let takes: Takes;
let homeTake: string;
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
  const name = `ppbf_test_teachexp_${databaseCount}`;
  lastClone = name;
  await asAdmin(async (admin) => {
    await admin.query(`drop database if exists ${name}`);
    await admin.query(`create database ${name} template ${template}`);
  });
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

/** A second connection to the clone made last. The caller ends it. */
async function secondSession(): Promise<Client> {
  const other = new Client({ connectionString: connectionStringFor(lastClone) });
  await other.connect();
  return other;
}

/** The runner's transaction with no SQL to apply: readiness alone decides. */
function readinessOnly(client: Client): Promise<void> {
  return applyMigrationTransaction(client, 'select 1');
}

/** The error a statement raised, or null. */
async function errorOf(work: Promise<unknown>): Promise<PgError | null> {
  try {
    await work;
    return null;
  } catch (error) {
    return error as PgError;
  }
}

function insertRow(client: Client, table: string, row: Record<string, unknown>) {
  const columns = Object.keys(row);
  return client.query(
    `insert into ${table} (${columns.join(', ')}) values (${columns.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
}

async function insertFile(client: Client, organizationId: string, videoId: string, take: string | null, recordingSessionId: string | null, athleteId: string | null = null) {
  await client.query(
    `insert into pilot.video_sessions
       (video_session_id, organization_id, uploaded_by_account_id, athlete_id, title,
        blob_path, file_name, file_size_bytes, mime_type, status, recording_session_id, capture_take_id)
     values ($1, $2, $3, $7, 'Sparring', $4, 'e.mp4', 2048, 'video/mp4', 'ready', $5, $6)`,
    [videoId, organizationId, UPLOADER, `p/${videoId}.mp4`, recordingSessionId, take, athleteId],
  );
}

/** Two gyms; in ORG two takes, four files (f1 of take t1, f2 of none, f3 and f4 of take t2) and a boxer whose own file is f1, also on its participant link. */
async function seed(client: Client): Promise<void> {
  for (const org of [HOME, ORG]) {
    await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
  }
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
    [UPLOADER, HOME],
  );
  const t1 = await seedCaptureTake(client, { organizationId: ORG, createdByAccountId: UPLOADER, suffix: TAKE_SUFFIXES.t1 });
  const t2 = await seedCaptureTake(client, { organizationId: ORG, createdByAccountId: UPLOADER, suffix: TAKE_SUFFIXES.t2 });
  const home = await seedCaptureTake(client, { organizationId: HOME, createdByAccountId: UPLOADER, suffix: 'h' });
  await insertFile(client, ORG, FILES.f1, t1.captureTakeId, t1.recordingSessionId, ATHLETE);
  await insertFile(client, ORG, FILES.f2, null, null);
  await insertFile(client, ORG, FILES.f3, t2.captureTakeId, t2.recordingSessionId);
  await insertFile(client, ORG, FILES.f4, t2.captureTakeId, t2.recordingSessionId);
  await insertFile(client, HOME, FILES.home, home.captureTakeId, home.recordingSessionId);
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
       emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Synthetic Boxer', '1990-01-01', 'open', 'active', 'n/a', true, $3, now(), now())`,
    [ORG, ATHLETE, UPLOADER],
  );
  await insertRow(client, 'pilot.capture_participants', {
    capture_participant_id: 'cp-teachexp-a',
    organization_id: ORG,
    athlete_id: ATHLETE,
    created_by_account_id: UPLOADER,
  });
  await insertRow(client, 'pilot.video_capture_participants', {
    organization_id: ORG,
    video_session_id: FILES.f1,
    capture_participant_id: 'cp-teachexp-a',
  });
}

/** An export row, with any column overridden. */
function insertExport(client: Client, overrides: Record<string, unknown> = {}) {
  return insertRow(client, EXPORTS, {
    training_export_id: EXPORT,
    organization_id: ORG,
    manifest_sha256: SHA,
    ontology_versions: [BOXING_ONTOLOGY_VERSION_0_4, BOXING_ONTOLOGY_VERSION_0_5],
    ...overrides,
  });
}

/** An item row of EXPORT, with any column overridden. */
function insertItem(client: Client, overrides: Record<string, unknown> = {}) {
  return insertRow(client, ITEMS, {
    organization_id: ORG,
    training_export_id: EXPORT,
    file_key: 1,
    take_key: 1,
    capture_take_id: takes.t1,
    video_session_id: FILES.f1,
    split: 'train',
    ...overrides,
  });
}

/**
 * A committed export with three items, written with it in one transaction
 * (8a-Q2 A), each a file with its own take (8a-Q3 A): file 1 is f1 of take
 * t1; files 2 and 3 are f3 and f4, both of take t2.
 */
async function commitExport(client: Client): Promise<void> {
  await client.query('BEGIN');
  await insertExport(client);
  await insertItem(client);
  await insertItem(client, { file_key: 2, take_key: 2, capture_take_id: takes.t2, video_session_id: FILES.f3, split: 'test' });
  await insertItem(client, { file_key: 3, take_key: 2, capture_take_id: takes.t2, video_session_id: FILES.f4, split: 'validation' });
  await client.query('COMMIT');
}

/** The items commitExport writes, with any file's ids overridden. */
function committedItems(changes: Record<number, { capture_take_id?: string | null; video_session_id?: string | null }> = {}) {
  return [
    { file_key: 1, capture_take_id: takes.t1, video_session_id: FILES.f1 },
    { file_key: 2, capture_take_id: takes.t2, video_session_id: FILES.f3 },
    { file_key: 3, capture_take_id: takes.t2, video_session_id: FILES.f4 },
  ].map((item) => ({ ...item, ...changes[item.file_key] }));
}

async function counts(client: Client): Promise<{ exports: number; items: number }> {
  const { rows } = await client.query(
    `select (select count(*)::int from ${EXPORTS}) as exports, (select count(*)::int from ${ITEMS}) as items`,
  );
  return rows[0];
}

async function itemIds(client: Client): Promise<Array<{ file_key: number; capture_take_id: string | null; video_session_id: string | null }>> {
  const { rows } = await client.query(`select file_key, capture_take_id, video_session_id from ${ITEMS} order by file_key`);
  return rows;
}

/** Everything this migration owns, as PostgreSQL holds it: both tables whole, and the two functions. */
async function ownPieces(client: Client) {
  const tables = [EXPORTS, ITEMS];
  const columns = await client.query(
    `select a.attrelid::regclass::text as table_name, a.attname, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull,
            pg_get_expr(d.adbin, d.adrelid) as default_expr, a.attcollation::regcollation::text as collation
       from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = any($1::text[]::regclass[]) and a.attnum > 0 and not a.attisdropped order by 1, 2`,
    [tables],
  );
  // Not-null constraints (contype 'n') are left out: PostgreSQL 18 records each NOT NULL column as
  // a named constraint and earlier versions do not, and attnotnull above carries the same fact.
  const constraints = await client.query(
    `select conrelid::regclass::text as table_name, conname, pg_get_constraintdef(oid) as def, convalidated, condeferrable
       from pg_constraint where conrelid = any($1::text[]::regclass[]) and contype <> 'n' order by 1, 2`,
    [tables],
  );
  const indexes = await client.query(
    `select indexname, indexdef from pg_indexes where schemaname = 'pilot'
        and tablename in ('teach_training_exports', 'teach_training_export_items') order by 1`,
  );
  const triggers = await client.query(
    `select tgrelid::regclass::text as table_name, tgname, tgtype, tgenabled, tgfoid::regprocedure::text as fn
       from pg_trigger where tgrelid = any($1::text[]::regclass[]) and not tgisinternal order by 1, 2`,
    [tables],
  );
  const functions = await client.query(
    `select pg_get_functiondef(to_regprocedure(f)) as def
       from unnest(array['pilot.teach_training_exports_guard()', 'pilot.teach_training_export_items_guard()']) f`,
  );
  return {
    columns: columns.rows,
    constraints: constraints.rows,
    indexes: indexes.rows,
    triggers: triggers.rows,
    functions: functions.rows,
  };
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
    const { rows } = await before.query(
      `select organization_id, capture_take_id from pilot.capture_takes order by capture_take_id`,
    );
    const takeOf = (org: string, suffix: string) => rows.find((row) => row.organization_id === org && row.capture_take_id.endsWith(`-${suffix}`)).capture_take_id;
    takes = { t1: takeOf(ORG, TAKE_SUFFIXES.t1), t2: takeOf(ORG, TAKE_SUFFIXES.t2) };
    homeTake = takeOf(HOME, 'h');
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
  test('it is applied after capture-sessions and calibration-projects', () => {
    const position = (file: string) => migrationFilesInOrder.indexOf(file);
    expect(position(MIGRATION_FILE)).toBeGreaterThan(-1);
    for (const earlier of [CAPTURE_SESSIONS_FILE, CALIBRATION_PROJECTS_FILE]) {
      expect(position(earlier)).toBeGreaterThan(-1);
      expect(position(earlier)).toBeLessThan(position(MIGRATION_FILE));
    }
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

  test('the two tables hold exactly these columns: no account, athlete or free-text column (8-Q1 A)', async () => {
    const client = await cloneOf(AFTER);
    try {
      const { columns } = await ownPieces(client);
      expect(columns.map(({ table_name, attname, type, attnotnull, default_expr }) => [table_name, attname, type, attnotnull, default_expr]))
        .toEqual([
          [ITEMS, 'capture_take_id', 'text', false, null],
          [ITEMS, 'file_key', 'integer', true, null],
          [ITEMS, 'organization_id', 'text', true, null],
          [ITEMS, 'split', 'text', true, null],
          [ITEMS, 'take_key', 'integer', true, null],
          [ITEMS, 'training_export_id', 'text', true, null],
          [ITEMS, 'video_session_id', 'text', false, null],
          [EXPORTS, 'exported_at', 'timestamp with time zone', true, 'now()'],
          [EXPORTS, 'frame_preparation_version', 'text', false, null],
          [EXPORTS, 'manifest_sha256', 'text', true, null],
          [EXPORTS, 'ontology_versions', 'text[]', true, null],
          [EXPORTS, 'organization_id', 'text', true, null],
          [EXPORTS, 'training_export_id', 'text', true, null],
        ]);
    } finally {
      await client.end();
    }
  });

  test.each(EARLIER_RUNNERS)('%s, re-run after it in the `all` chain, still passes and changes nothing here', async (runner, file) => {
    const client = await cloneOf(AFTER);
    try {
      await commitExport(client);
      const whole = await ownPieces(client);
      const rows = await itemIds(client);
      const apply = (await nativeDynamicImport(pathToFileURL(path.resolve(__dirname, '../../../scripts', runner)).href))
        .applyMigrationTransaction as Apply;
      await apply(client, await fs.readFile(path.join(INFRA_DIR, file), 'utf8'));
      expect(await ownPieces(client)).toEqual(whole);
      expect(await itemIds(client)).toEqual(rows);
      await expect(readinessOnly(client)).resolves.toBeUndefined();
    } finally {
      await client.end();
    }
  });

  test('the pre-deploy schema check (pilot-verify-schema.mjs) expects the two tables and their named rules', async () => {
    process.env.PPBF_SCHEMA_VERIFY_SKIP_MAIN = 'true';
    const verify = await nativeDynamicImport(pathToFileURL(VERIFY_SCHEMA_PATH).href);
    const expectedObjectsFrom = verify.expectedObjectsFrom as (files: string[]) => Record<string, Set<string>>;
    const walked = expectedObjectsFrom(migrationFilesInOrder.map((file) => path.join(INFRA_DIR, file)));
    expect(walked.tables.has('teach_training_exports')).toBe(true);
    expect(walked.tables.has('teach_training_export_items')).toBe(true);
    for (const name of [
      'teach_training_exports_pkey',
      'teach_training_exports_id_is_uuid',
      'teach_training_exports_org_scoped_unique',
      'teach_training_exports_organization_fk',
      'teach_training_exports_manifest_sha256_check',
      'teach_training_exports_ontology_versions_check',
      'teach_training_exports_no_frame_preparation',
      'teach_training_export_items_pkey',
      'teach_training_export_items_file_key_positive',
      'teach_training_export_items_take_key_positive',
      'teach_training_export_items_split_check',
      'teach_training_export_items_export_fk',
      'teach_training_export_items_capture_take_fk',
      'teach_training_export_items_video_session_fk',
    ]) {
      expect(walked.constraints.has(name)).toBe(true);
    }
  });

  test('the file creates only its own two tables, alters only them, and writes no row', () => {
    // Comments and string literals (error messages) are prose, not statements.
    const sql = migrationSql.toLowerCase().replace(/--.*$/gm, '').replace(/'(?:[^']|'')*'/g, "''");
    expect([...new Set(sql.match(/create table if not exists\s+[a-z_.]+/g))]).toEqual([
      'create table if not exists pilot.teach_training_exports',
      'create table if not exists pilot.teach_training_export_items',
    ]);
    expect([...new Set(sql.match(/alter table\s+[a-z_.]+/g)?.map((m) => m.replace(/\s+/g, ' ')))]).toEqual([
      'alter table pilot.teach_training_exports',
      'alter table pilot.teach_training_export_items',
    ]);
    expect(sql).not.toMatch(/\b(insert\s+into|update\s+pilot|delete\s+from|truncate|drop|grant|revoke)\b/);
    expect(sql).not.toMatch(/\b(begin|commit|rollback)\s*;/);
  });
});

describe('what an export row may hold', () => {
  const check = (constraint: string) => ({ code: '23514', constraint });

  test('a full export, and its time defaulting to now', async () => {
    const client = await cloneOf(AFTER);
    try {
      await commitExport(client);
      const { rows } = await client.query(`select ontology_versions, frame_preparation_version, exported_at <= now() as stamped from ${EXPORTS}`);
      expect(rows).toEqual([{ ontology_versions: [BOXING_ONTOLOGY_VERSION_0_4, BOXING_ONTOLOGY_VERSION_0_5], frame_preparation_version: null, stamped: true }]);
      expect(await counts(client)).toEqual({ exports: 1, items: 3 });
    } finally {
      await client.end();
    }
  });

  test.each([
    ['an id that is not a UUID', { training_export_id: 'export-1' }, 'teach_training_exports_id_is_uuid'],
    ['an id in capitals', { training_export_id: EXPORT.toUpperCase() }, 'teach_training_exports_id_is_uuid'],
    ['a hash one character short', { manifest_sha256: 'a'.repeat(63) }, 'teach_training_exports_manifest_sha256_check'],
    ['a hash in capitals', { manifest_sha256: 'A'.repeat(64) }, 'teach_training_exports_manifest_sha256_check'],
    ['a hash with a trailing newline', { manifest_sha256: `${SHA}\n` }, 'teach_training_exports_manifest_sha256_check'],
    ['no ontology version', { ontology_versions: [] }, 'teach_training_exports_ontology_versions_check'],
    ['version 0.3', { ontology_versions: [BOXING_ONTOLOGY_VERSION_0_4, 'boxing-ontology-0.3'] }, 'teach_training_exports_ontology_versions_check'],
    ['a null version', { ontology_versions: [null] }, 'teach_training_exports_ontology_versions_check'],
    ['a two-dimensional list', { ontology_versions: [[BOXING_ONTOLOGY_VERSION_0_4], [BOXING_ONTOLOGY_VERSION_0_5]] }, 'teach_training_exports_ontology_versions_check'],
    ['a list counted from 0', { ontology_versions: `[0:0]={${BOXING_ONTOLOGY_VERSION_0_4}}` }, 'teach_training_exports_ontology_versions_check'],
    ['a frame preparation (8a-Q1 A)', { frame_preparation_version: 'frames-1' }, 'teach_training_exports_no_frame_preparation'],
  ])('%s is refused', async (_label, overrides, constraint) => {
    const client = await cloneOf(AFTER);
    try {
      expect(await errorOf(insertExport(client, overrides))).toMatchObject(check(constraint));
    } finally {
      await client.end();
    }
  });

  test('one version alone, 0.4 or 0.5, is admitted, and so is a repeated version', async () => {
    const client = await cloneOf(AFTER);
    try {
      await insertExport(client, { ontology_versions: [BOXING_ONTOLOGY_VERSION_0_5] });
      await insertExport(client, { training_export_id: HOME_EXPORT, ontology_versions: [BOXING_ONTOLOGY_VERSION_0_4] });
      const repeated = [BOXING_ONTOLOGY_VERSION_0_4, BOXING_ONTOLOGY_VERSION_0_4];
      await insertExport(client, { training_export_id: '8a8a8a8a-0000-4000-8000-000000000003', ontology_versions: repeated });
      expect((await client.query(`select ontology_versions from ${EXPORTS} where training_export_id like '%3'`)).rows).toEqual([{ ontology_versions: repeated }]);
      expect(await counts(client)).toEqual({ exports: 3, items: 0 });
    } finally {
      await client.end();
    }
  });

  test('an export of a gym that does not exist, and a repeated id, are refused', async () => {
    const client = await cloneOf(AFTER);
    try {
      expect(await errorOf(insertExport(client, { organization_id: 'org-teachexp-none' })))
        .toMatchObject({ code: '23503', constraint: 'teach_training_exports_organization_fk' });
      await insertExport(client);
      expect(await errorOf(insertExport(client, { organization_id: HOME })))
        .toMatchObject({ code: '23505', constraint: 'teach_training_exports_pkey' });
    } finally {
      await client.end();
    }
  });
});

const NOT_A_TEACHING_FILE = 'TEACH_TRAINING_EXPORT_ITEM_NOT_A_TEACHING_FILE';

describe('what an item may hold', () => {
  test.each([
    ['file number 0', { file_key: 0 }, '23514', 'teach_training_export_items_file_key_positive'],
    ['take number 0', { take_key: 0 }, '23514', 'teach_training_export_items_take_key_positive'],
    ['a fourth split', { split: 'holdout' }, '23514', 'teach_training_export_items_split_check'],
    // 8a-Q3 A: the guard admits only a file of this gym with its own take, and
    // that file's own key holds the take to this gym, so neither id key can
    // refuse an INSERT any more: the guard refuses these first.
    ['a take that does not exist', { capture_take_id: 'take-teachexp-none' }, '23514', NOT_A_TEACHING_FILE],
    ['another gym\'s take', { capture_take_id: 'HOME_TAKE' }, '23514', NOT_A_TEACHING_FILE],
    ['a file that does not exist', { video_session_id: 'vs-teachexp-none' }, '23514', NOT_A_TEACHING_FILE],
    ['another gym\'s file, with its own take', { capture_take_id: 'HOME_TAKE', video_session_id: FILES.home }, '23514', NOT_A_TEACHING_FILE],
    ['the same file number twice', { take_key: 2, capture_take_id: 'T2', video_session_id: FILES.f3 }, '23505', 'teach_training_export_items_pkey'],
  ])('%s is refused', async (_label, overrides, code, constraint) => {
    const client = await cloneOf(AFTER);
    try {
      // The exports and the item in one transaction (8a-Q2 A).
      await client.query('BEGIN');
      await insertExport(client);
      if (constraint === 'teach_training_export_items_pkey') await insertItem(client);
      const row = { ...overrides } as Record<string, unknown>;
      if (row.capture_take_id === 'HOME_TAKE') row.capture_take_id = homeTake;
      if (row.capture_take_id === 'T2') row.capture_take_id = takes.t2;
      const refusal = constraint === NOT_A_TEACHING_FILE ? { code, message: constraint } : { code, constraint };
      expect(await errorOf(insertItem(client, row))).toMatchObject(refusal);
    } finally {
      await client.end();
    }
  });
});

// 8a-Q2 A (OVERWATCH 7443487324): the log is the record of what went into
// training, so the database keeps it from growing or being back-dated after
// the fact, in 7a's "in this same transaction" form. Reviewer A's four probes
// (M1) first, each watched failing before the guard was added.
describe('what may be written, and only in the export\'s own transaction (8a-Q2 A)', () => {
  const exportNotNow = { code: '23514', message: 'TEACH_TRAINING_EXPORT_NOT_WRITTEN_NOW' };
  const itemNotNow = { code: '23514', message: 'TEACH_TRAINING_EXPORT_ITEM_EXPORT_NOT_WRITTEN_NOW' };
  const notATeachingFile = { code: '23514', message: NOT_A_TEACHING_FILE };
  const oneFilePerExport = { code: '23505', constraint: 'teach_training_export_items_one_file_per_export' };

  test('M1 probe 1: an item added to an export committed in an earlier transaction is refused', async () => {
    const client = await cloneOf(AFTER);
    try {
      await commitExport(client);
      await client.query('BEGIN');
      expect(await errorOf(insertItem(client, { file_key: 5, take_key: 5, capture_take_id: null, video_session_id: null })))
        .toMatchObject(itemNotNow);
      await client.query('ROLLBACK');
      await insertExport(client, { training_export_id: HOME_EXPORT });
      expect(await errorOf(insertItem(client, { training_export_id: HOME_EXPORT }))).toMatchObject(itemNotNow);
      expect(await counts(client)).toEqual({ exports: 2, items: 3 });
    } finally {
      await client.end();
    }
  });

  // The guard runs before the export key, so it is what refuses these.
  test('an item of an export that does not exist, or of another gym\'s export, is refused', async () => {
    const client = await cloneOf(AFTER);
    try {
      await client.query('BEGIN');
      await insertExport(client);
      for (const overrides of [{ training_export_id: HOME_EXPORT }, { organization_id: HOME, capture_take_id: homeTake, video_session_id: FILES.home }]) {
        await client.query('SAVEPOINT attempt');
        expect(await errorOf(insertItem(client, overrides))).toMatchObject(itemNotNow);
        await client.query('ROLLBACK TO SAVEPOINT attempt');
      }
    } finally {
      await client.end();
    }
  });

  test.each([
    ['M1 probe 2: back-dated', '2001-01-01T00:00:00Z'],
    ['dated ahead', '2999-01-01T00:00:00Z'],
  ])('an export %s is refused', async (_label, exportedAt) => {
    const client = await cloneOf(AFTER);
    try {
      expect(await errorOf(insertExport(client, { exported_at: exportedAt }))).toMatchObject(exportNotNow);
      expect(await counts(client)).toEqual({ exports: 0, items: 0 });
    } finally {
      await client.end();
    }
  });

  // 8a-Q3 A (OVERWATCH 7445156169): an item names its file and that file's
  // own take, so the log can say which takes went into training after the
  // file is deleted. The ids go null later only through the keys' set-null.
  test.each([
    ['M1 probe 3: a take with a Film Study file, which has no take', 't1', 'f2'],
    ['M1 probe 3: a take with another take\'s file', 't2', 'f1'],
    ['8a-Q3 A: a file without its take', null, 'f1'],
    ['8a-Q3 A: neither a take nor a file', null, null],
    ['8a-Q3 A: a take without a file', 't1', null],
    ['8a-Q3 A: a Film Study file without a take', null, 'f2'],
  ])('an item naming %s is refused', async (_label, take, file) => {
    const client = await cloneOf(AFTER);
    try {
      await client.query('BEGIN');
      await insertExport(client);
      const ids = {
        capture_take_id: take === null ? null : takes[take as keyof Takes],
        video_session_id: file === null ? null : FILES[file as keyof typeof FILES],
      };
      expect(await errorOf(insertItem(client, ids))).toMatchObject(notATeachingFile);
    } finally {
      await client.end();
    }
  });

  // Review L1: the guard's read of the file locks it FOR SHARE, so a file
  // moving to another take in an open transaction holds the item back until
  // that commits, and the guard then reads the take it moved to. Without the
  // lock the item went in at once, and both committed: item t1, file t2.
  test('an item waits on a file being moved to another take, and is refused once the move commits (review L1)', async () => {
    const client = await cloneOf(AFTER);
    const mover = await secondSession();
    let insert: Promise<PgError | null> | null = null;
    try {
      await client.query(`set statement_timeout = '20s'`);
      await mover.query(`set statement_timeout = '20s'`);
      const moverPid = (await mover.query('select pg_backend_pid() as pid')).rows[0].pid as number;
      await mover.query('BEGIN');
      await mover.query(
        'update pilot.video_sessions set capture_take_id = $1 where organization_id = $2 and video_session_id = $3',
        [takes.t2, ORG, FILES.f1],
      );
      await client.query('BEGIN');
      await insertExport(client);
      const pid = (await client.query('select pg_backend_pid() as pid')).rows[0].pid as number;
      insert = errorOf(insertItem(client));
      const settled = await Promise.race([
        insert.then((error) => `settled: ${error ? error.message : 'admitted'}`),
        new Promise<string>((resolve) => setTimeout(() => resolve('pending'), 500)),
      ]);
      expect(settled).toBe('pending');
      const blockers = await mover.query('select pg_blocking_pids($1) as pids', [pid]);
      expect(blockers.rows[0].pids).toEqual([moverPid]);
      await mover.query('COMMIT');
      expect(await insert).toMatchObject(notATeachingFile);
      await client.query('ROLLBACK');
      expect(await counts(client)).toEqual({ exports: 0, items: 0 });
    } finally {
      await mover.query('ROLLBACK').catch(() => undefined);
      if (insert) await insert;
      await client.query('ROLLBACK').catch(() => undefined);
      await mover.end();
      await client.end();
    }
  });

  test('M1 probe 4: the same file twice in one export, under another file number, is refused', async () => {
    const client = await cloneOf(AFTER);
    try {
      await client.query('BEGIN');
      await insertExport(client);
      await insertItem(client);
      expect(await errorOf(insertItem(client, { file_key: 2, take_key: 2 }))).toMatchObject(oneFilePerExport);
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      await insertExport(client);
      await insertItem(client, { capture_take_id: takes.t2, video_session_id: FILES.f3 });
      expect(await errorOf(insertItem(client, { file_key: 2, take_key: 2, capture_take_id: takes.t2, video_session_id: FILES.f3, split: 'test' })))
        .toMatchObject(oneFilePerExport);
    } finally {
      await client.end();
    }
  });

  test('an export and its items in one transaction are admitted: each a file with its own take, two files of one take', async () => {
    const client = await cloneOf(AFTER);
    try {
      await commitExport(client);
      expect(await itemIds(client)).toEqual(committedItems());
    } finally {
      await client.end();
    }
  });

  test('a later export may list a file again', async () => {
    const client = await cloneOf(AFTER);
    try {
      await commitExport(client);
      await client.query('BEGIN');
      await insertExport(client, { training_export_id: HOME_EXPORT });
      await insertItem(client, { training_export_id: HOME_EXPORT });
      await insertItem(client, { training_export_id: HOME_EXPORT, file_key: 2, capture_take_id: takes.t2, video_session_id: FILES.f3 });
      await client.query('COMMIT');
      expect(await counts(client)).toEqual({ exports: 2, items: 5 });
    } finally {
      await client.end();
    }
  });
});

describe('once stored, final', () => {
  const exportFinal = { code: '23001', message: 'TEACH_TRAINING_EXPORT_IS_FINAL' };
  const itemFinal = { code: '23001', message: 'TEACH_TRAINING_EXPORT_ITEM_IS_FINAL' };

  test('an export cannot be changed, nor deleted while its gym exists', async () => {
    const client = await cloneOf(AFTER);
    try {
      await commitExport(client);
      expect(await errorOf(client.query(`update ${EXPORTS} set exported_at = exported_at`))).toMatchObject(exportFinal);
      expect(await errorOf(client.query(`update ${EXPORTS} set manifest_sha256 = $1`, ['b'.repeat(64)]))).toMatchObject(exportFinal);
      expect(await errorOf(client.query(`update ${EXPORTS} set ontology_versions = array['boxing-ontology-0.5']`))).toMatchObject(exportFinal);
      expect(await errorOf(client.query(`delete from ${EXPORTS}`))).toMatchObject(exportFinal);
      expect(await counts(client)).toEqual({ exports: 1, items: 3 });
    } finally {
      await client.end();
    }
  });

  test('an item cannot be changed: its numbers, split, export or gym', async () => {
    const client = await cloneOf(AFTER);
    try {
      await commitExport(client);
      for (const change of ["split = 'test'", 'file_key = file_key + 10', 'take_key = 9', 'split = split']) {
        expect(await errorOf(client.query(`update ${ITEMS} set ${change} where file_key = 1`))).toMatchObject(itemFinal);
      }
      expect(await itemIds(client)).toEqual(committedItems());
    } finally {
      await client.end();
    }
  });

  test('an item\'s take or file id cannot be cleared, or pointed elsewhere, while the take or the file exists', async () => {
    const client = await cloneOf(AFTER);
    try {
      await commitExport(client);
      for (const change of [
        'capture_take_id = null',
        'video_session_id = null',
        'capture_take_id = null, video_session_id = null',
      ]) {
        expect(await errorOf(client.query(`update ${ITEMS} set ${change} where file_key = 1`))).toMatchObject(itemFinal);
      }
      expect(await errorOf(client.query(`update ${ITEMS} set capture_take_id = $1 where file_key = 1`, [takes.t2]))).toMatchObject(itemFinal);
      expect(await errorOf(client.query(`update ${ITEMS} set video_session_id = $1 where file_key = 3`, [FILES.f3]))).toMatchObject(itemFinal);
      expect(await errorOf(client.query(`update ${ITEMS} set capture_take_id = $1 where file_key = 3`, [takes.t1]))).toMatchObject(itemFinal);
      expect(await errorOf(client.query(`delete from ${ITEMS}`))).toMatchObject(itemFinal);
      expect(await counts(client)).toEqual({ exports: 1, items: 3 });
    } finally {
      await client.end();
    }
  });

  // Replica mode removes the one parent row alone, with no cascade, no
  // set-null and no trigger: what the guard then admits is what a deletion's
  // own key action needs, and no more.
  async function withParentGone(client: Client, removeParent: string, work: () => Promise<void>) {
    await commitExport(client);
    await client.query('BEGIN');
    try {
      await client.query(`set local session_replication_role = replica`);
      expect((await client.query(removeParent)).rowCount).toBe(1);
      await client.query(`set local session_replication_role = origin`);
      await work();
    } finally {
      await client.query('ROLLBACK');
    }
  }

  async function refusedThenRolledBack(client: Client, statement: string, refusal: object) {
    await client.query('SAVEPOINT attempt');
    expect(await errorOf(client.query(statement))).toMatchObject(refusal);
    await client.query('ROLLBACK TO SAVEPOINT attempt');
  }

  test('with the take gone, its id alone may be cleared: not the file\'s, not with another change', async () => {
    const client = await cloneOf(AFTER);
    try {
      await withParentGone(client, `delete from pilot.capture_takes where capture_take_id = '${takes.t1}'`, async () => {
        await refusedThenRolledBack(client, `update ${ITEMS} set capture_take_id = null, video_session_id = null where file_key = 1`, itemFinal);
        await refusedThenRolledBack(client, `update ${ITEMS} set capture_take_id = null, split = 'test' where file_key = 1`, itemFinal);
        await refusedThenRolledBack(client, `update ${ITEMS} set capture_take_id = '${takes.t2}' where file_key = 1`, itemFinal);
        expect((await client.query(`update ${ITEMS} set capture_take_id = null where file_key = 1`)).rowCount).toBe(1);
        await refusedThenRolledBack(client, `update ${ITEMS} set capture_take_id = null where file_key = 1`, itemFinal);
      });
    } finally {
      await client.end();
    }
  });

  test('with the file gone, its id alone may be cleared: not the take\'s', async () => {
    const client = await cloneOf(AFTER);
    try {
      await withParentGone(client, `delete from pilot.video_sessions where video_session_id = '${FILES.f1}'`, async () => {
        await refusedThenRolledBack(client, `update ${ITEMS} set capture_take_id = null, video_session_id = null where file_key = 1`, itemFinal);
        expect((await client.query(`update ${ITEMS} set video_session_id = null where file_key = 1`)).rowCount).toBe(1);
      });
    } finally {
      await client.end();
    }
  });

  test('with both gone, both may be cleared at once', async () => {
    const client = await cloneOf(AFTER);
    try {
      await withParentGone(client, `delete from pilot.capture_takes where capture_take_id = '${takes.t1}'`, async () => {
        await client.query(`set local session_replication_role = replica`);
        expect((await client.query(`delete from pilot.video_sessions where video_session_id = '${FILES.f1}'`)).rowCount).toBe(1);
        await client.query(`set local session_replication_role = origin`);
        expect((await client.query(`update ${ITEMS} set capture_take_id = null, video_session_id = null where file_key = 1`)).rowCount).toBe(1);
      });
    } finally {
      await client.end();
    }
  });

  test('with the export gone, its items may be deleted, and still not changed', async () => {
    const client = await cloneOf(AFTER);
    try {
      await withParentGone(client, `delete from ${EXPORTS} where training_export_id = '${EXPORT}'`, async () => {
        await refusedThenRolledBack(client, `update ${ITEMS} set split = split`, itemFinal);
        expect((await client.query(`delete from ${ITEMS}`)).rowCount).toBe(3);
      });
    } finally {
      await client.end();
    }
  });

  test('with the gym gone, its export may be deleted, and still not changed', async () => {
    const client = await cloneOf(AFTER);
    try {
      await withParentGone(client, `delete from pilot.organizations where organization_id = '${ORG}'`, async () => {
        await refusedThenRolledBack(client, `update ${EXPORTS} set exported_at = exported_at`, exportFinal);
        expect((await client.query(`delete from ${EXPORTS}`)).rowCount).toBe(1);
        expect(await counts(client)).toEqual({ exports: 0, items: 0 });
      });
    } finally {
      await client.end();
    }
  });
});

describe('no guard blocks a deletion', () => {
  test('deleting a file clears its id on the item and keeps the item', async () => {
    const client = await cloneOf(AFTER);
    try {
      await commitExport(client);
      expect((await client.query(`delete from pilot.video_sessions where video_session_id = $1`, [FILES.f1])).rowCount).toBe(1);
      expect(await itemIds(client)).toEqual(committedItems({ 1: { video_session_id: null } }));
      expect(await counts(client)).toEqual({ exports: 1, items: 3 });
    } finally {
      await client.end();
    }
  });

  // The one-file-per-export index holds nulls apart, so the ids a deletion clears never collide.
  test('deleting two files of one export clears both ids, beside the export\'s other cleared ids', async () => {
    const client = await cloneOf(AFTER);
    try {
      await commitExport(client);
      expect((await client.query(`delete from pilot.video_sessions where video_session_id = any($1::text[])`, [[FILES.f1, FILES.f3]])).rowCount).toBe(2);
      expect(await itemIds(client)).toEqual(committedItems({ 1: { video_session_id: null }, 2: { video_session_id: null } }));
      expect(await counts(client)).toEqual({ exports: 1, items: 3 });
    } finally {
      await client.end();
    }
  });

  test('deleting a take after its files clears its id on their items and keeps the items', async () => {
    const client = await cloneOf(AFTER);
    try {
      await commitExport(client);
      expect((await client.query(`delete from pilot.video_sessions where video_session_id = any($1::text[])`, [[FILES.f3, FILES.f4]])).rowCount).toBe(2);
      expect(await itemIds(client)).toEqual(committedItems({ 2: { video_session_id: null }, 3: { video_session_id: null } }));
      expect((await client.query(`delete from pilot.capture_takes where capture_take_id = $1`, [takes.t2])).rowCount).toBe(1);
      const cleared = { capture_take_id: null, video_session_id: null };
      expect(await itemIds(client)).toEqual(committedItems({ 2: cleared, 3: cleared }));
      expect(await counts(client)).toEqual({ exports: 1, items: 3 });
    } finally {
      await client.end();
    }
  });

  test('deleting a file and then its take clears both and keeps the item', async () => {
    const client = await cloneOf(AFTER);
    try {
      await commitExport(client);
      expect((await client.query(`delete from pilot.video_sessions where video_session_id = $1`, [FILES.f1])).rowCount).toBe(1);
      expect((await client.query(`delete from pilot.capture_takes where capture_take_id = $1`, [takes.t1])).rowCount).toBe(1);
      expect((await itemIds(client))[0]).toEqual({ file_key: 1, capture_take_id: null, video_session_id: null });
      expect(await counts(client)).toEqual({ exports: 1, items: 3 });
    } finally {
      await client.end();
    }
  });

  // pilot.video_sessions' own key to the take nulls its whole key, gym
  // included (composite-set-null-scope, "NOT HERE"), so a take a file names
  // cannot be deleted. That fails the same way with and without this
  // migration: it is not this migration's key.
  test('a take a file still names: its deletion fails as it does without this migration', async () => {
    const before = await cloneOf(BEFORE);
    const after = await cloneOf(AFTER);
    try {
      await commitExport(after);
      const remove = `delete from pilot.capture_takes where capture_take_id = '${takes.t1}'`;
      const without = await errorOf(before.query(remove));
      const withIt = await errorOf(after.query(remove));
      expect(without).toMatchObject({ code: '23502' });
      expect(withIt).toMatchObject({ code: without?.code, message: without?.message });
    } finally {
      await before.end();
      await after.end();
    }
  });

  // The files and takes have no key to the gym, so they do not cascade from it
  // and no set-null runs here: this proves only the export's and items' cascade.
  test('deleting the gym removes its export and the export\'s items', async () => {
    const client = await cloneOf(AFTER);
    try {
      await commitExport(client);
      // pilot.athletes does not cascade from pilot.organizations (base schema): its people go first.
      expect((await client.query(`delete from pilot.athletes where organization_id = $1`, [ORG])).rowCount).toBe(1);
      expect((await client.query(`delete from pilot.organizations where organization_id = $1`, [ORG])).rowCount).toBe(1);
      expect(await counts(client)).toEqual({ exports: 0, items: 0 });
      expect((await client.query(`select count(*)::int as n from pilot.video_sessions where organization_id = $1`, [ORG])).rows).toEqual([{ n: 4 }]);
    } finally {
      await client.end();
    }
  });

  // The athlete purge of pilot-cleanup-deleted-data.mjs, in its order: the
  // violations' pointer to the person's own files cleared, the files deleted,
  // then the person.
  test('purging a person deletes their file, which clears its id on the item and keeps the item in its gym', async () => {
    const client = await cloneOf(AFTER);
    try {
      await commitExport(client);
      const key = [ORG, ATHLETE];
      await client.query('BEGIN');
      const { rows: files } = await client.query(
        'select video_session_id from pilot.video_sessions where organization_id = $1 and athlete_id = $2 for update',
        key,
      );
      const ids = files.map((row) => row.video_session_id);
      expect(ids).toEqual([FILES.f1]);
      await client.query('update pilot.compliance_violations set video_session_id = null where video_session_id = any($1::text[])', [ids]);
      expect((await client.query('delete from pilot.video_sessions where video_session_id = any($1::text[])', [ids])).rowCount).toBe(1);
      expect((await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', key)).rowCount).toBe(1);
      await client.query('COMMIT');
      expect(await itemIds(client)).toEqual(committedItems({ 1: { video_session_id: null } }));
      expect((await client.query(`select organization_id from ${ITEMS} where file_key = 1`)).rows).toEqual([{ organization_id: ORG }]);
      expect(await counts(client)).toEqual({ exports: 1, items: 3 });
    } finally {
      await client.end();
    }
  });

  test('no key of either table points at a person', async () => {
    const client = await cloneOf(AFTER);
    try {
      const { rows } = await client.query(
        `select conrelid::regclass::text as table_name, confrelid::regclass::text as target, conindid::regclass::text as target_key
           from pg_constraint where conrelid = any(array[$1, $2]::text[]::regclass[]) and contype = 'f' order by 1, 2`,
        [EXPORTS, ITEMS],
      );
      expect(rows).toEqual([
        { table_name: ITEMS, target: 'pilot.capture_takes', target_key: 'pilot.capture_takes_org_scoped_unique' },
        { table_name: ITEMS, target: EXPORTS, target_key: 'pilot.teach_training_exports_org_scoped_unique' },
        { table_name: ITEMS, target: 'pilot.video_sessions', target_key: 'pilot.pilot_video_sessions_org_video_uq' },
        { table_name: EXPORTS, target: 'pilot.organizations', target_key: 'pilot.organizations_pkey' },
      ]);
    } finally {
      await client.end();
    }
  });
});

describe('re-running the migration', () => {
  // Every table this migration's keys point at or its guards read.
  const EXISTING = ['pilot.organizations', 'pilot.capture_takes', 'pilot.video_sessions'];

  test('changes nothing: same rows, same shape', async () => {
    const client = await cloneOf(AFTER);
    try {
      await commitExport(client);
      const rows = await itemIds(client);
      const whole = await ownPieces(client);
      await applyMigrationTransaction(client, migrationSql);
      expect(await itemIds(client)).toEqual(rows);
      expect(await counts(client)).toEqual({ exports: 1, items: 3 });
      expect(await ownPieces(client)).toEqual(whole);
    } finally {
      await client.end();
    }
  });

  test('the SQL takes no lock on any pilot table, under a short lock timeout, while another session holds ACCESS EXCLUSIVE on every table it names', async () => {
    const client = await cloneOf(AFTER);
    const holder = await secondSession();
    try {
      await holder.query('BEGIN');
      await holder.query(`lock table ${EXISTING.join(', ')} in access exclusive mode`);
      await client.query('BEGIN');
      try {
        await client.query(`set local lock_timeout = '100ms'`);
        await client.query(migrationSql);
        const held = await client.query(
          `select c.relname, l.mode from pg_locks l join pg_class c on c.oid = l.relation
            where l.pid = pg_backend_pid() and c.relnamespace = 'pilot'::regnamespace order by 1, 2`,
        );
        expect(held.rows).toEqual([]);
      } finally {
        await client.query('ROLLBACK');
      }
      // Through the runner, readiness included: it reads the catalog, and prints only its own tables' rules.
      await expect(applyMigrationTransaction(client, migrationSql)).resolves.toBeUndefined();
      await holder.query('ROLLBACK');
    } finally {
      await holder.end();
      await client.end();
    }
  });

  test.each([EXPORTS, ITEMS])('behind ACCESS EXCLUSIVE on %s it gives up at the lock timeout and changes nothing', async (table) => {
    const client = await cloneOf(AFTER);
    const holder = await secondSession();
    try {
      await holder.query('BEGIN');
      await holder.query(`lock table ${table} in access exclusive mode`);
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toMatchObject({ code: '55P03' });
      await holder.query('ROLLBACK');
      await expect(readinessOnly(client)).resolves.toBeUndefined();
    } finally {
      await holder.end();
      await client.end();
    }
  });

  test('the first apply gives up at the lock timeout behind a lock on the takes', async () => {
    const client = await cloneOf(BEFORE);
    const holder = await secondSession();
    try {
      await holder.query('BEGIN');
      await holder.query('lock table pilot.capture_takes in access exclusive mode');
      const started = Date.now();
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toMatchObject({ code: '55P03' });
      expect(Date.now() - started).toBeGreaterThanOrEqual(9_000);
      await holder.query('ROLLBACK');
      expect((await client.query(`select to_regclass('${EXPORTS}') as t`)).rows).toEqual([{ t: null }]);
    } finally {
      await holder.end();
      await client.end();
    }
  });

  const removals: Array<[string, string, string]> = [
    ['the exports table', `drop table ${EXPORTS} cascade`, 'exports_table_ready, exports_columns_ready, exports_constraints_ready, exports_no_frame_preparation_ready, exports_organization_key_ready, exports_indexes_ready, exports_guard_trigger_ready, items_constraints_ready, items_export_key_ready'],
    ['the export primary key', `alter table ${EXPORTS} drop constraint teach_training_exports_pkey`, 'exports_constraints_ready, exports_indexes_ready'],
    ['the UUID check', `alter table ${EXPORTS} drop constraint teach_training_exports_id_is_uuid`, 'exports_constraints_ready'],
    ['the hash check', `alter table ${EXPORTS} drop constraint teach_training_exports_manifest_sha256_check`, 'exports_constraints_ready'],
    ['the versions check', `alter table ${EXPORTS} drop constraint teach_training_exports_ontology_versions_check`, 'exports_constraints_ready'],
    ['the frame preparation check (8a-Q1 A)', `alter table ${EXPORTS} drop constraint teach_training_exports_no_frame_preparation`, 'exports_constraints_ready, exports_no_frame_preparation_ready'],
    ['the export gym key', `alter table ${EXPORTS} drop constraint teach_training_exports_organization_fk`, 'exports_constraints_ready, exports_organization_key_ready'],
    ['the export trigger', `drop trigger teach_training_exports_guard on ${EXPORTS}`, 'exports_guard_trigger_ready'],
    ['the export guard', 'drop function pilot.teach_training_exports_guard() cascade', 'exports_guard_function_ready, exports_guard_trigger_ready'],
    ['the items table', `drop table ${ITEMS}`, 'items_table_ready, items_columns_ready, items_constraints_ready, items_export_key_ready, items_capture_take_key_ready, items_video_session_key_ready, items_indexes_ready, items_capture_take_index_ready, items_video_session_index_ready, items_one_file_per_export_index_ready, items_guard_trigger_ready'],
    ['the item primary key', `alter table ${ITEMS} drop constraint teach_training_export_items_pkey`, 'items_constraints_ready, items_indexes_ready'],
    ['the file number check', `alter table ${ITEMS} drop constraint teach_training_export_items_file_key_positive`, 'items_constraints_ready'],
    ['the take number check', `alter table ${ITEMS} drop constraint teach_training_export_items_take_key_positive`, 'items_constraints_ready'],
    ['the split check', `alter table ${ITEMS} drop constraint teach_training_export_items_split_check`, 'items_constraints_ready'],
    ['the export key', `alter table ${ITEMS} drop constraint teach_training_export_items_export_fk`, 'items_constraints_ready, items_export_key_ready'],
    ['the take key', `alter table ${ITEMS} drop constraint teach_training_export_items_capture_take_fk`, 'items_constraints_ready, items_capture_take_key_ready'],
    ['the file key', `alter table ${ITEMS} drop constraint teach_training_export_items_video_session_fk`, 'items_constraints_ready, items_video_session_key_ready'],
    ['the take index', 'drop index pilot.idx_teach_training_export_items_capture_take', 'items_indexes_ready, items_capture_take_index_ready'],
    ['the file index', 'drop index pilot.idx_teach_training_export_items_video_session', 'items_indexes_ready, items_video_session_index_ready'],
    ['the one-file-per-export index', 'drop index pilot.teach_training_export_items_one_file_per_export', 'items_indexes_ready, items_one_file_per_export_index_ready'],
    ['the item trigger', `drop trigger teach_training_export_items_guard on ${ITEMS}`, 'items_guard_trigger_ready'],
    ['the item guard', 'drop function pilot.teach_training_export_items_guard() cascade', 'items_guard_function_ready, items_guard_trigger_ready'],
  ];

  test.each(removals)('puts back %s that went missing, which readiness names', async (_label, remove, named) => {
    const client = await cloneOf(AFTER);
    try {
      const whole = await ownPieces(client);
      await client.query(remove);
      await expect(readinessOnly(client)).rejects.toThrow(`TEACH_TRAINING_EXPORTS_NOT_READY: ${named}`);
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
      await expect(readinessOnly(client)).rejects.toThrow(`TEACH_TRAINING_EXPORTS_NOT_READY: ${ALL_KEYS.join(', ')}`);
    } finally {
      await client.end();
    }
  });

  test.each([
    ['without the takes', 'alter table pilot.capture_takes rename to capture_takes_gone'],
    ['without the files\' gym-scoped key', 'alter table pilot.video_sessions drop constraint pilot_video_sessions_org_video_uq cascade'],
  ])('a database %s is refused, and the transaction is rolled back', async (_label, remove) => {
    const client = await cloneOf(BEFORE);
    try {
      await client.query(remove);
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toThrow(/gym-scoped keys are missing/);
      expect((await client.query(`select to_regclass('${EXPORTS}') as t`)).rows).toEqual([{ t: null }]);
    } finally {
      await client.end();
    }
  });

  const E = EXPORTS;
  const I = ITEMS;
  const replaceConstraint = (table: string, name: string, definition: string) =>
    `alter table ${table} drop constraint ${name}; alter table ${table} add constraint ${name} ${definition}`;
  const replaceIndex = (name: string, definition: string) => `drop index pilot.${name}; create ${definition}`;
  const itemsTrigger = (spec: string, tail = 'execute function pilot.teach_training_export_items_guard()') =>
    `drop trigger teach_training_export_items_guard on ${I};
     create trigger teach_training_export_items_guard ${spec} on ${I} for each row ${tail}`;
  const TAKE_FK = 'teach_training_export_items_capture_take_fk';
  const FILE_FK = 'teach_training_export_items_video_session_fk';
  const TAKE_REF = 'foreign key (organization_id, capture_take_id) references pilot.capture_takes(organization_id, capture_take_id)';
  const FILE_REF = 'foreign key (organization_id, video_session_id) references pilot.video_sessions(organization_id, video_session_id)';
  const ONE_FILE = 'teach_training_export_items_one_file_per_export';
  const ONE_FILE_COLUMNS = 'organization_id, training_export_id, video_session_id';

  const loosened: Array<[string, string, string]> = [
    // The tables themselves.
    ['the exports table unlogged', `alter table ${I} drop constraint teach_training_export_items_export_fk; alter table ${E} set unlogged`, 'exports_table_ready, items_constraints_ready, items_export_key_ready'],
    ['row-level security on the items', `alter table ${I} enable row level security`, 'items_table_ready'],
    ['a rule doing nothing instead of an item update', `create rule teachexp_keep as on update to ${I} do instead nothing`, 'items_table_ready'],
    ['a table inheriting from the exports table', `create table pilot.teachexp_child () inherits (${E})`, 'exports_table_ready'],
    ['the item key triggers disabled, the guard left on', `alter table ${I} disable trigger all; alter table ${I} enable trigger teach_training_export_items_guard`, 'items_table_ready'],
    // Columns: exactly these, typed, nullable where named, defaulted, under the default collation.
    ['an account column on the exports table (8-Q1 A)', `alter table ${E} add column exported_by_account_id text`, 'exports_columns_ready'],
    ['an athlete column on the items', `alter table ${I} add column athlete_id text`, 'items_columns_ready'],
    ['the export time made optional', `alter table ${E} alter column exported_at drop not null`, 'exports_columns_ready'],
    ['the export time without its default', `alter table ${E} alter column exported_at drop default`, 'exports_columns_ready'],
    [
      'the versions made one text',
      `alter table ${E} drop constraint teach_training_exports_ontology_versions_check;
       alter table ${E} alter column ontology_versions type text using ontology_versions[1]`,
      'exports_columns_ready, exports_constraints_ready',
    ],
    ['the versions under another collation', `alter table ${E} alter column ontology_versions type text[] collate "C"`, 'exports_columns_ready'],
    ['the take id made required', `alter table ${I} alter column capture_take_id set not null`, 'items_columns_ready'],
    ['the file number made bigint', `alter table ${I} alter column file_key type bigint`, 'items_columns_ready'],
    ['the file number made an identity column', `alter table ${I} alter column file_key add generated always as identity`, 'items_columns_ready'],
    // A generated column's expression is held as its default: a shadowing now() makes it print as the expected one.
    [
      'the export time made a generated column',
      `create function public.now() returns timestamptz language sql immutable as $$select timestamptz '2026-01-01'$$;
       set search_path = public, pg_catalog; alter table ${E} drop column exported_at;
       alter table ${E} add column exported_at timestamptz not null generated always as (now()) stored`,
      'exports_columns_ready',
    ],
    // Constraints: exactly these, each check as printed and validated.
    ['a check added to the items', `alter table ${I} add constraint teachexp_extra check (file_key < 100000)`, 'items_constraints_ready'],
    ['the hash check loosened to any 64 characters', replaceConstraint(E, 'teach_training_exports_manifest_sha256_check', `check (length(manifest_sha256) = 64)`), 'exports_constraints_ready'],
    ['the versions check admitting none', replaceConstraint(E, 'teach_training_exports_ontology_versions_check', `check (ontology_versions <@ array['boxing-ontology-0.4', 'boxing-ontology-0.5']::text[])`), 'exports_constraints_ready'],
    ['the versions check admitting any shape of list', replaceConstraint(E, 'teach_training_exports_ontology_versions_check', `check (cardinality(ontology_versions) > 0 and ontology_versions <@ array['boxing-ontology-0.4', 'boxing-ontology-0.5']::text[])`), 'exports_constraints_ready'],
    ['the versions check admitting 0.3', replaceConstraint(E, 'teach_training_exports_ontology_versions_check', `check (cardinality(ontology_versions) > 0 and ontology_versions <@ array['boxing-ontology-0.3', 'boxing-ontology-0.4', 'boxing-ontology-0.5']::text[])`), 'exports_constraints_ready'],
    ['the frame preparation check renamed', `alter table ${E} rename constraint teach_training_exports_no_frame_preparation to teachexp_frames`, 'exports_constraints_ready, exports_no_frame_preparation_ready'],
    ['the frame preparation check left NOT VALID', replaceConstraint(E, 'teach_training_exports_no_frame_preparation', 'check (frame_preparation_version is null) not valid'), 'exports_no_frame_preparation_ready'],
    ['the UUID check admitting capitals', replaceConstraint(E, 'teach_training_exports_id_is_uuid', `check (training_export_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')`), 'exports_constraints_ready'],
    ['the split check admitting a fourth', replaceConstraint(I, 'teach_training_export_items_split_check', `check (split in ('train', 'validation', 'test', 'holdout'))`), 'items_constraints_ready'],
    ['the take number check admitting 0', replaceConstraint(I, 'teach_training_export_items_take_key_positive', 'check (take_key >= 0)'), 'items_constraints_ready'],
    ['the export unique made deferrable', `alter table ${I} drop constraint teach_training_export_items_export_fk; ${replaceConstraint(E, 'teach_training_exports_org_scoped_unique', 'unique (organization_id, training_export_id) deferrable')}`, 'exports_constraints_ready, items_constraints_ready, items_export_key_ready'],
    ['the item primary key without the file number', replaceConstraint(I, 'teach_training_export_items_pkey', 'primary key (organization_id, training_export_id, take_key)'), 'items_constraints_ready'],
    // Keys: these columns to the target's, the delete action and its columns, MATCH SIMPLE, validated.
    ['the export gym key with no delete rule', replaceConstraint(E, 'teach_training_exports_organization_fk', 'foreign key (organization_id) references pilot.organizations(organization_id)'), 'exports_organization_key_ready'],
    ['the item export key restricting', replaceConstraint(I, 'teach_training_export_items_export_fk', `foreign key (organization_id, training_export_id) references ${E}(organization_id, training_export_id) on delete restrict`), 'items_export_key_ready'],
    ['the take key cascading (8-Q1 C)', replaceConstraint(I, TAKE_FK, `${TAKE_REF} on delete cascade`), 'items_capture_take_key_ready'],
    ['the take key nulling the whole key', replaceConstraint(I, TAKE_FK, `${TAKE_REF} on delete set null`), 'items_capture_take_key_ready'],
    ['the take key restricting', replaceConstraint(I, TAKE_FK, `${TAKE_REF} on delete restrict`), 'items_capture_take_key_ready'],
    ['the take key left NOT VALID', replaceConstraint(I, TAKE_FK, `${TAKE_REF} on delete set null (capture_take_id) not valid`), 'items_capture_take_key_ready'],
    ['the take key made deferrable', replaceConstraint(I, TAKE_FK, `${TAKE_REF} on delete set null (capture_take_id) deferrable`), 'items_capture_take_key_ready'],
    ['the file key cascading (8-Q1 C)', replaceConstraint(I, FILE_FK, `${FILE_REF} on delete cascade`), 'items_video_session_key_ready'],
    ['the file key setting its default', replaceConstraint(I, FILE_FK, `${FILE_REF} on delete set default (video_session_id)`), 'items_video_session_key_ready'],
    ['the file key matching full', replaceConstraint(I, FILE_FK, `${FILE_REF} match full on delete set null (video_session_id)`), 'items_video_session_key_ready'],
    [
      'the export key backed by another unique index on the exports',
      `alter table ${I} drop constraint teach_training_export_items_export_fk;
       alter table ${E} drop constraint teach_training_exports_org_scoped_unique;
       create unique index teachexp_other_uq on ${E}(organization_id, training_export_id);
       alter table ${E} add constraint teach_training_exports_org_scoped_unique unique (organization_id, training_export_id);
       alter table ${I} add constraint teach_training_export_items_export_fk foreign key (organization_id, training_export_id)
         references ${E}(organization_id, training_export_id) on delete cascade`,
      'exports_indexes_ready, items_export_key_ready',
    ],
    ['the file key without the gym', replaceConstraint(I, FILE_FK, 'foreign key (video_session_id) references pilot.video_sessions(video_session_id) on delete set null'), 'items_video_session_key_ready'],
    // Indexes: exactly these, each partial btree on the gym and its id.
    ['the take index whole-table', replaceIndex('idx_teach_training_export_items_capture_take', `index idx_teach_training_export_items_capture_take on ${I}(organization_id, capture_take_id)`), 'items_capture_take_index_ready'],
    ['the take index without the gym', replaceIndex('idx_teach_training_export_items_capture_take', `index idx_teach_training_export_items_capture_take on ${I}(capture_take_id) where capture_take_id is not null`), 'items_capture_take_index_ready'],
    ['the file index under another predicate', replaceIndex('idx_teach_training_export_items_video_session', `index idx_teach_training_export_items_video_session on ${I}(organization_id, video_session_id) where capture_take_id is not null`), 'items_video_session_index_ready'],
    ['the file index made unique', replaceIndex('idx_teach_training_export_items_video_session', `unique index idx_teach_training_export_items_video_session on ${I}(organization_id, video_session_id) where video_session_id is not null`), 'items_video_session_index_ready'],
    ['a hash file index', replaceIndex('idx_teach_training_export_items_video_session', `index idx_teach_training_export_items_video_session on ${I} using hash (video_session_id) where video_session_id is not null`), 'items_video_session_index_ready'],
    ['the take index under text_pattern_ops', replaceIndex('idx_teach_training_export_items_capture_take', `index idx_teach_training_export_items_capture_take on ${I}(organization_id, capture_take_id text_pattern_ops) where capture_take_id is not null`), 'items_capture_take_index_ready'],
    ['the file index descending', replaceIndex('idx_teach_training_export_items_video_session', `index idx_teach_training_export_items_video_session on ${I}(organization_id, video_session_id desc) where video_session_id is not null`), 'items_video_session_index_ready'],
    ['the one-file index not unique', replaceIndex(ONE_FILE, `index ${ONE_FILE} on ${I}(${ONE_FILE_COLUMNS})`), 'items_one_file_per_export_index_ready'],
    ['the one-file index holding nulls alike', replaceIndex(ONE_FILE, `unique index ${ONE_FILE} on ${I}(${ONE_FILE_COLUMNS}) nulls not distinct`), 'items_one_file_per_export_index_ready'],
    ['the one-file index partial', replaceIndex(ONE_FILE, `unique index ${ONE_FILE} on ${I}(${ONE_FILE_COLUMNS}) where video_session_id is not null`), 'items_one_file_per_export_index_ready'],
    ['the one-file index without the gym', replaceIndex(ONE_FILE, `unique index ${ONE_FILE} on ${I}(training_export_id, video_session_id)`), 'items_one_file_per_export_index_ready'],
    ['the one-file index columns in another order', replaceIndex(ONE_FILE, `unique index ${ONE_FILE} on ${I}(organization_id, video_session_id, training_export_id)`), 'items_one_file_per_export_index_ready'],
    ['the one-file index descending', replaceIndex(ONE_FILE, `unique index ${ONE_FILE} on ${I}(organization_id, training_export_id, video_session_id desc)`), 'items_one_file_per_export_index_ready'],
    ['the one-file index under text_pattern_ops', replaceIndex(ONE_FILE, `unique index ${ONE_FILE} on ${I}(organization_id, training_export_id, video_session_id text_pattern_ops)`), 'items_one_file_per_export_index_ready'],
    ['an extra index on the exports', `create index teachexp_extra_idx on ${E}(exported_at)`, 'exports_indexes_ready'],
    ['an extra index on the items', `create index teachexp_extra_idx on ${I}(split)`, 'items_indexes_ready'],
    // Functions and triggers.
    ['the item guard swapped for a built-in', `create or replace function pilot.teach_training_export_items_guard() returns trigger language internal as 'suppress_redundant_updates_trigger'`, 'items_guard_function_ready'],
    ['the export trigger disabled', `alter table ${E} disable trigger teach_training_exports_guard`, 'exports_guard_trigger_ready'],
    ['the item trigger on deletes only', itemsTrigger('before delete'), 'items_guard_trigger_ready'],
    ['the item trigger without inserts (8a-Q2 A)', itemsTrigger('before update or delete'), 'items_guard_trigger_ready'],
    [
      'the export trigger without inserts (8a-Q2 A)',
      `drop trigger teach_training_exports_guard on ${E};
       create trigger teach_training_exports_guard before update or delete on ${E} for each row execute function pilot.teach_training_exports_guard()`,
      'exports_guard_trigger_ready',
    ],
    ['the item trigger after the change', itemsTrigger('after insert or update or delete'), 'items_guard_trigger_ready'],
    ['the item trigger on one column\'s updates', itemsTrigger('before insert or update of split or delete'), 'items_guard_trigger_ready'],
    ['the item trigger with a WHEN', itemsTrigger('before insert or update or delete', 'when (pg_trigger_depth() < 5) execute function pilot.teach_training_export_items_guard()'), 'items_guard_trigger_ready'],
    ['the item trigger calling the export guard', itemsTrigger('before insert or update or delete', 'execute function pilot.teach_training_exports_guard()'), 'items_guard_trigger_ready'],
    ['a second trigger on the exports', `create trigger teachexp_extra before insert on ${E} for each row execute function pilot.teach_training_exports_guard()`, 'exports_guard_trigger_ready'],
  ];

  test.each(loosened)('%s', async (_label, loosen, named) => {
    const client = await cloneOf(AFTER);
    try {
      await client.query(loosen);
      await expect(readinessOnly(client)).rejects.toThrow(`TEACH_TRAINING_EXPORTS_NOT_READY: ${named}`);
    } finally {
      await client.end();
    }
  });

  test('a trigger set to fire always, replicas included, is still ready', async () => {
    const client = await cloneOf(AFTER);
    try {
      await client.query(`alter table ${E} enable always trigger teach_training_exports_guard`);
      await client.query(`alter table ${I} enable always trigger teach_training_export_items_guard`);
      await expect(readinessOnly(client)).resolves.toBeUndefined();
    } finally {
      await client.end();
    }
  });

  test('every check printed here is the one the runner pins', async () => {
    const client = await cloneOf(AFTER);
    try {
      const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
      const { rows } = await client.query(
        `select conname, pg_get_constraintdef(oid) as def from pg_constraint
          where conrelid = any(array[$1, $2]::text[]::regclass[]) and contype = 'c' order by 1`,
        [E, I],
      );
      expect(rows).toEqual([
        { conname: 'teach_training_export_items_file_key_positive', def: runner.FILE_KEY_POSITIVE_DEFINITION },
        { conname: 'teach_training_export_items_split_check', def: runner.SPLIT_DEFINITION },
        { conname: 'teach_training_export_items_take_key_positive', def: runner.TAKE_KEY_POSITIVE_DEFINITION },
        { conname: 'teach_training_exports_id_is_uuid', def: runner.EXPORT_ID_IS_UUID_DEFINITION },
        { conname: 'teach_training_exports_manifest_sha256_check', def: runner.MANIFEST_SHA256_DEFINITION },
        { conname: 'teach_training_exports_no_frame_preparation', def: runner.NO_FRAME_PREPARATION_DEFINITION },
        { conname: 'teach_training_exports_ontology_versions_check', def: runner.ONTOLOGY_VERSIONS_DEFINITION },
      ]);
      expect(runner.NO_FRAME_PREPARATION_DEFINITION).toBe('CHECK ((frame_preparation_version IS NULL))');
      expect(runner.ONTOLOGY_VERSIONS_DEFINITION).toContain(`'${BOXING_ONTOLOGY_VERSION_0_4}'::text, '${BOXING_ONTOLOGY_VERSION_0_5}'::text`);
    } finally {
      await client.end();
    }
  });
});
