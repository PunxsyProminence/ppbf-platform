// Real PostgreSQL-backed suite for
// infra/azure/pilot_slice_postgres_capture_take_marks_migration.sql
// (lane PUNCH-1, PR 1a; plan PR #2390, OVERWATCH GO comment 7397016946, Q1 A):
// the take marks. A gym's boxers as numbered groups that name nobody, who is
// in frame on a take (Fighter 1, Fighter 2), when a coach confirmed that
// everyone visible in a take is an adult, each file's camera angle from a
// fixed list of six, each file's frame size (App Overwatch comment
// 7398079840, R1's technical half; no frame rate), and each file's camera
// height and sync cue (comment 7398294454, Jason's "A: Add both now").
//
// THE MIGRATION IS TESTED ON THE SCHEMA IT WILL MEET: `before` is the base
// schema plus every migration ahead of this one in the apply workflow's own
// order (scripts/lib/full-schema.mjs), seeded with a take, files and a
// session made the way the capture screen makes them today. The migration is
// then applied THROUGH ITS RUNNER, so the runner's readiness gate is
// exercised too. A third database is built by applyFullSchema itself, the
// path every other pg suite takes, to show the `all` list carries this
// migration.
//
// What needs a real database to prove:
//
// 1. Existing takes keep working: every existing row is unchanged, its new
//    columns read NULL, and the real capture module (captureSessions.ts) runs
//    the same before and after.
// 2. The angle admits exactly the six angles, or none; the height exactly the
//    five heights, or none; the frame size is both or neither, and never 0;
//    the sync cue is a time above 0, or none.
// 3. Fighter 2 needs Fighter 1, and the two are different boxers.
// 4. A take cannot name another gym's boxer, or a boxer that does not exist.
// 5. The boxer table names nobody: its exact column list, and no foreign key
//    to a member or to any of the three restricted participant tables.
// 6. A boxer's number is unique within a gym and may repeat across gyms.
// 7. A re-run is a no-op that does not wait on an ordinary write, and it puts
//    back a piece that went missing.
// 8. The runner refuses a database where any piece is missing or loosened.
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

import { Client } from 'pg';

/* ts-jest compiles a plain `await import()` down to require(), which cannot
   load an ES module here. Building it through Function keeps a real dynamic
   import in the emitted code, honored under --experimental-vm-modules. */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-capture-take-marks-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const VERIFY_SCHEMA_PATH = path.resolve(__dirname, '../../../scripts/pilot-verify-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-capture-take-marks-migration.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_capture_take_marks_migration.sql';
const CAPTURE_SESSIONS_FILE = 'pilot_slice_postgres_capture_sessions_migration.sql';
const CAPTURE_PARTICIPANTS_FILE = 'pilot_slice_postgres_capture_participants_migration.sql';

const BEFORE = 'ppbf_test_takemarks_before';
const AFTER = 'ppbf_test_takemarks_after';
const FULL = 'ppbf_test_takemarks_full';

const ORG_A = 'org-takemarks-a';
const ORG_B = 'org-takemarks-b';
const COACH_A = 'coach-takemarks-a';
const COACH_B = 'coach-takemarks-b';
const SESSION_OLD = 'rs-takemarks-old';
const TAKE_OLD = 'take-takemarks-old';
const SESSION_B = 'rs-takemarks-b';
const TAKE_B = 'take-takemarks-b';
const VIDEO_OLD = 'vid-takemarks-old';
const VIDEO_LOOSE = 'vid-takemarks-loose';
// A released file on a second closed take (no marks, like every released file today), and one
// loose upload in each other status, so a rule that bites only on some status is seen.
const TAKE_READY = 'take-takemarks-ready';
const VIDEO_READY = 'vid-takemarks-ready';
const OTHER_STATUSES = ['uploaded', 'infected', 'processing', 'error', 'archived'] as const;

const ANGLES = ['front', 'front_45', 'side', 'rear_45', 'rear', 'overhead'];
const NEW_TAKE_COLUMNS = ['fighter_1_boxer_group_id', 'fighter_2_boxer_group_id', 'adults_only_confirmed_at'];
const NEW_FILE_COLUMNS = ['camera_angle', 'frame_width_px', 'frame_height_px', 'camera_height', 'sync_cue_ms'];
const HEIGHTS = ['floor', 'waist', 'chest', 'head', 'above_head'];
const RESTRICTED_PARTICIPANT_TABLES = [
  'pilot.capture_participants',
  'pilot.recording_session_participants',
  'pilot.video_capture_participants',
];

const CHECKS = {
  capture_takes_fighter_2_needs_fighter_1:
    'CHECK (((fighter_2_boxer_group_id IS NULL) OR (fighter_1_boxer_group_id IS NOT NULL)))',
  capture_takes_fighters_distinct:
    'CHECK (((fighter_2_boxer_group_id IS NULL) OR (fighter_2_boxer_group_id <> fighter_1_boxer_group_id)))',
  video_sessions_camera_angle_check:
    "CHECK (((camera_angle IS NULL) OR (camera_angle = ANY (ARRAY['front'::text, 'front_45'::text, 'side'::text, 'rear_45'::text, 'rear'::text, 'overhead'::text]))))",
  teach_boxer_groups_number_positive: 'CHECK ((group_number > 0))',
  teach_boxer_groups_id_is_uuid:
    "CHECK ((boxer_group_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text))",
  video_sessions_camera_height_check:
    "CHECK (((camera_height IS NULL) OR (camera_height = ANY (ARRAY['floor'::text, 'waist'::text, 'chest'::text, 'head'::text, 'above_head'::text]))))",
  video_sessions_sync_cue_check: 'CHECK (((sync_cue_ms IS NULL) OR (sync_cue_ms > 0)))',
  video_sessions_frame_size_check:
    'CHECK ((((frame_width_px IS NULL) AND (frame_height_px IS NULL)) OR ((frame_width_px IS NOT NULL) AND (frame_height_px IS NOT NULL) AND (frame_width_px >= 1) AND (frame_width_px <= 16384) AND (frame_height_px >= 1) AND (frame_height_px <= 16384))))',
} as const;

type Apply = (client: Client, sql: string) => Promise<void>;
type Template = typeof BEFORE | typeof AFTER | typeof FULL;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let migrationFilesInOrder: string[];
let applyMigrationTransaction: Apply;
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
  const name = `ppbf_test_takemarks_${databaseCount}`;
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

async function addSessionAndTake(client: Client, org: string, coach: string, session: string, take: string, takeNumber = 1) {
  await client.query(
    `insert into pilot.recording_sessions (recording_session_id, organization_id, created_by_account_id, join_code, training_context)
     values ($1, $2, $3, $4, 'sparring') on conflict do nothing`,
    [session, org, coach, session.slice(-6).toUpperCase()],
  );
  await client.query(
    `insert into pilot.capture_takes (capture_take_id, recording_session_id, organization_id, take_number)
     values ($1, $2, $3, $4)`,
    [take, session, org, takeNumber],
  );
}

/** A file, inserted with the upload route's own column list (app/api/pilot/video/upload/route.ts). */
async function addFile(
  client: Client,
  params: { id: string; org: string; coach: string; session: string | null; take: string | null; cameraView: string | null; status?: string },
) {
  await client.query(
    `insert into pilot.video_sessions
       (video_session_id, organization_id, uploaded_by_account_id, athlete_id, title, notes, blob_path, file_name, file_size_bytes, mime_type, status,
        recording_session_id, capture_take_id, camera_view_id, camera_view, recorded_at, capture_source, created_at, updated_at)
     values ($1, $2, $3, null, 'Take', '', $2 || '/' || $1 || '/t.webm', 't.webm', 1024, 'video/webm', $8,
             $4, $5, $6, $7, now(), 'in_app_recording', now(), now())`,
    [params.id, params.org, params.coach, params.session, params.take, randomUUID(), params.cameraView, params.status ?? 'quarantined'],
  );
}

/**
 * Two gyms. In gym A, a closed session with two closed takes: the first with its file, the angle
 * typed as free text the way the capture screen takes it today, the second with a released
 * ('ready') file. Plus one ungrouped upload in each other status. In gym B, a session with one
 * take.
 */
async function seed(client: Client): Promise<void> {
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active'), ($2, $2, 'active')`,
    [ORG_A, ORG_B],
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'coach', $2, 'microsoft'), ($3, 'coach', $4, 'microsoft')`,
    [COACH_A, ORG_A, COACH_B, ORG_B],
  );
  await addSessionAndTake(client, ORG_A, COACH_A, SESSION_OLD, TAKE_OLD);
  await addFile(client, { id: VIDEO_OLD, org: ORG_A, coach: COACH_A, session: SESSION_OLD, take: TAKE_OLD, cameraView: 'left corner, by the ropes' });
  await addFile(client, { id: VIDEO_LOOSE, org: ORG_A, coach: COACH_A, session: null, take: null, cameraView: null });
  for (const status of OTHER_STATUSES) {
    await addFile(client, { id: `vid-takemarks-${status}`, org: ORG_A, coach: COACH_A, session: null, take: null, cameraView: null, status });
  }
  await client.query(
    `update pilot.capture_takes set state = 'closed', closed_at = now() where capture_take_id = $1`,
    [TAKE_OLD],
  );
  await addSessionAndTake(client, ORG_A, COACH_A, SESSION_OLD, TAKE_READY, 2);
  await addFile(client, { id: VIDEO_READY, org: ORG_A, coach: COACH_A, session: SESSION_OLD, take: TAKE_READY, cameraView: 'front', status: 'ready' });
  await client.query(
    `update pilot.capture_takes set state = 'closed', closed_at = now() where capture_take_id = $1`,
    [TAKE_READY],
  );
  await client.query(
    `update pilot.recording_sessions set state = 'closed', closed_at = now() where recording_session_id = $1`,
    [SESSION_OLD],
  );
  await addSessionAndTake(client, ORG_B, COACH_B, SESSION_B, TAKE_B);
}

async function rowsOf(client: Client, table: string, key: string) {
  const { rows } = await client.query(`select to_jsonb(t) as row from ${table} t order by ${key}`);
  return rows.map(({ row }) => row as Record<string, unknown>);
}

async function allRows(client: Client) {
  return {
    sessions: await rowsOf(client, 'pilot.recording_sessions', 'recording_session_id'),
    takes: await rowsOf(client, 'pilot.capture_takes', 'capture_take_id'),
    files: await rowsOf(client, 'pilot.video_sessions', 'video_session_id'),
  };
}

function without(row: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)));
}

/** Columns, constraints (name, printed definition, validated), indexes and triggers, as PostgreSQL holds them. */
async function shape(client: Client, table: string) {
  const columns = await client.query(
    `select a.attname, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull,
            pg_get_expr(d.adbin, d.adrelid) as default_expr
       from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped order by a.attnum`,
    [table],
  );
  // Not-null constraints (contype 'n') are left out: PostgreSQL 18 records each NOT NULL column as
  // a named constraint and earlier versions do not, and attnotnull above carries the same fact.
  const constraints = await client.query(
    `select conname, pg_get_constraintdef(oid) as def, convalidated from pg_constraint
      where conrelid = $1::regclass and contype <> 'n' order by conname`,
    [table],
  );
  const indexes = await client.query(
    `select indexdef from pg_indexes where schemaname || '.' || tablename = $1 order by indexname`,
    [table],
  );
  const triggers = await client.query(
    `select tgname, tgenabled from pg_trigger where tgrelid = $1::regclass and not tgisinternal order by tgname`,
    [table],
  );
  return { columns: columns.rows, constraints: constraints.rows, indexes: indexes.rows, triggers: triggers.rows };
}

async function allShapes(client: Client) {
  return {
    groups: await shape(client, 'pilot.teach_boxer_groups'),
    takes: await shape(client, 'pilot.capture_takes'),
    files: await shape(client, 'pilot.video_sessions'),
  };
}

/** Only this migration's own pieces, so a later migration's additions to the two tables do not matter. */
async function ownPieces(client: Client) {
  const all = await allShapes(client);
  const mine = (names: string[]) => (c: { conname?: string; attname?: string; indexdef?: string }) =>
    names.some((name) => c.conname === name || c.attname === name || (c.indexdef ?? '').includes(` ${name} `));
  const takeNames = [
    ...NEW_TAKE_COLUMNS,
    'capture_takes_fighter_1_boxer_group_fk',
    'capture_takes_fighter_2_boxer_group_fk',
    'capture_takes_fighter_2_needs_fighter_1',
    'capture_takes_fighters_distinct',
    'idx_capture_takes_fighter_1_group',
    'idx_capture_takes_fighter_2_group',
  ];
  const fileNames = [
    ...NEW_FILE_COLUMNS,
    'video_sessions_camera_angle_check',
    'video_sessions_frame_size_check',
    'video_sessions_camera_height_check',
    'video_sessions_sync_cue_check',
  ];
  // Columns by name: a column put back by a re-run is added at the end, and position is not a rule.
  const byName = (a: { attname: string }, b: { attname: string }) => (a.attname < b.attname ? -1 : 1);
  return {
    groups: all.groups,
    takes: {
      columns: all.takes.columns.filter(mine(takeNames)).sort(byName),
      constraints: all.takes.constraints.filter(mine(takeNames)),
      indexes: all.takes.indexes.filter(mine(takeNames)),
    },
    files: {
      columns: all.files.columns.filter(mine(fileNames)).sort(byName),
      constraints: all.files.constraints.filter(mine(fileNames)),
    },
  };
}

async function addGroup(client: Client, org: string, groupNumber: number): Promise<string> {
  const id = randomUUID();
  await client.query(
    `insert into pilot.teach_boxer_groups (boxer_group_id, organization_id, group_number) values ($1, $2, $3)`,
    [id, org, groupNumber],
  );
  return id;
}

function setFighters(client: Client, take: string, fighter1: string | null, fighter2: string | null) {
  return client.query(
    `update pilot.capture_takes set fighter_1_boxer_group_id = $2, fighter_2_boxer_group_id = $3 where capture_take_id = $1`,
    [take, fighter1, fighter2],
  );
}

function setAngle(client: Client, video: string, angle: string | null) {
  return client.query(`update pilot.video_sessions set camera_angle = $2 where video_session_id = $1`, [video, angle]);
}

/** Runs the real capture module (captureSessions.ts, through db.ts's pool) against one database. */
async function withCaptureModule<T>(
  database: string,
  work: (capture: typeof import('./captureSessions')) => Promise<T>,
): Promise<T> {
  const db = await import('./db');
  await db.closePool();
  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(database);
  // db.ts only honors this when NODE_ENV is exactly 'test' (Jest sets it).
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  try {
    return await work(await import('./captureSessions'));
  } finally {
    await db.closePool();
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
  test('it is applied after the migrations that create the take and file tables and the participant tables', () => {
    const position = (file: string) => migrationFilesInOrder.indexOf(file);
    expect(position(MIGRATION_FILE)).toBeGreaterThan(-1);
    expect(position(CAPTURE_SESSIONS_FILE)).toBeGreaterThan(-1);
    expect(position(CAPTURE_SESSIONS_FILE)).toBeLessThan(position(MIGRATION_FILE));
    expect(position(CAPTURE_PARTICIPANTS_FILE)).toBeLessThan(position(MIGRATION_FILE));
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

  test('the pre-deploy schema check (pilot-verify-schema.mjs) expects the new table and the eight named rules', async () => {
    process.env.PPBF_SCHEMA_VERIFY_SKIP_MAIN = 'true';
    const verify = await nativeDynamicImport(pathToFileURL(VERIFY_SCHEMA_PATH).href);
    const expectedObjectsFrom = verify.expectedObjectsFrom as (files: string[]) => Record<string, Set<string>>;
    const walked = expectedObjectsFrom(migrationFilesInOrder.map((file) => path.join(INFRA_DIR, file)));
    expect(walked.tables.has('teach_boxer_groups')).toBe(true);
    for (const name of [
      'capture_takes_fighter_1_boxer_group_fk',
      'capture_takes_fighter_2_boxer_group_fk',
      'capture_takes_fighter_2_needs_fighter_1',
      'capture_takes_fighters_distinct',
      'video_sessions_camera_angle_check',
      'video_sessions_frame_size_check',
      'video_sessions_camera_height_check',
      'video_sessions_sync_cue_check',
    ]) {
      expect(walked.constraints.has(name)).toBe(true);
    }
    // The guarded columns and indexes sit inside a `do` block; the runner's readiness reads them
    // back (tested below), whether or not this walk sees them.
  });

  test('the file creates one table, alters only the take and file tables, drops nothing and writes no row', () => {
    // Comments and string literals (error messages) are prose, not statements.
    const sql = migrationSql.toLowerCase().replace(/--.*$/gm, '').replace(/'(?:[^']|'')*'/g, "''");
    expect([...sql.matchAll(/\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?([\w.]+)/g)].map((m) => m[1])).toEqual([
      'pilot.teach_boxer_groups',
    ]);
    expect([...new Set([...sql.matchAll(/\balter\s+table\s+([\w.]+)/g)].map((m) => m[1]))].sort()).toEqual([
      'pilot.capture_takes',
      'pilot.video_sessions',
    ]);
    expect(sql).not.toMatch(/\bdrop\b/);
    expect(sql).not.toMatch(/\b(truncate|delete\s+from|insert\s+into|update\s+pilot\.)/);
    expect(sql).not.toMatch(/\bnot\s+valid\b/);
    expect(sql).not.toMatch(/\bcascade\b/);
    expect(sql).not.toMatch(/^\s*(begin|commit)\s*;/m);
    // THESE MARKS GATE NOTHING: no trigger, rule, policy, function or view comes with them, and row
    // security is not switched on, so nothing can refuse a recording, an upload or a release.
    expect(sql).not.toMatch(/\bcreate\s+(or\s+replace\s+)?(function|procedure|trigger|rule|policy|view|materialized)\b/);
    expect(sql).not.toMatch(/\brow\s+level\s+security\b|\bgrant\b|\brevoke\b/);
    // Nothing here reads or names a member or a restricted participant table.
    expect(sql).not.toMatch(/\b(athletes|athlete_id|capture_participants|recording_session_participants|video_capture_participants)\b/);
  });
});

describe('existing takes keep working', () => {
  test('every existing row is unchanged, and its new columns read NULL', async () => {
    const before = await cloneOf(BEFORE);
    const after = await cloneOf(AFTER);
    try {
      const old = await allRows(before);
      const now = await allRows(after);
      expect(now.sessions).toEqual(old.sessions);
      expect(now.takes.map((row) => without(row, NEW_TAKE_COLUMNS))).toEqual(old.takes);
      expect(now.files.map((row) => without(row, NEW_FILE_COLUMNS))).toEqual(old.files);
      for (const take of now.takes) {
        for (const column of NEW_TAKE_COLUMNS) expect(take[column]).toBeNull();
      }
      for (const file of now.files) {
        for (const column of NEW_FILE_COLUMNS) expect(file[column]).toBeNull();
      }
      // The typed angle is kept exactly as written.
      expect(now.files.find((file) => file.video_session_id === VIDEO_OLD)?.camera_view).toBe('left corner, by the ropes');
      // Every take and file is still in the database.
      expect(now.takes).toHaveLength(3);
      expect(now.files).toHaveLength(3 + OTHER_STATUSES.length);
      expect(now.files.find((file) => file.video_session_id === VIDEO_READY)?.status).toBe('ready');
    } finally {
      await before.end();
      await after.end();
    }
  });

  test.each([
    ['before the migration', BEFORE],
    ['after the migration', AFTER],
  ] as const)('the capture module runs the same %s: start, upload, next take, list files, close', async (_label, template) => {
    const client = await cloneOf(template);
    const database = lastClone;
    try {
      const listed = await withCaptureModule(database, async (capture) => {
        const oldFiles = await capture.listTakeFiles(ORG_A, TAKE_OLD);
        const { session, take } = await capture.createRecordingSession({
          organizationId: ORG_A,
          createdByAccountId: COACH_A,
          trainingContext: 'heavy_bag',
        });
        await addFile(client, {
          id: `vid-${randomUUID()}`,
          org: ORG_A,
          coach: COACH_A,
          session: session.recordingSessionId,
          take: take.captureTakeId,
          cameraView: 'side',
        });
        const next = await capture.advanceTake({ organizationId: ORG_A, recordingSessionId: session.recordingSessionId });
        const firstTakeFiles = await capture.listTakeFiles(ORG_A, take.captureTakeId);
        await capture.closeRecordingSession({ organizationId: ORG_A, recordingSessionId: session.recordingSessionId });
        return { oldFiles, take, next, firstTakeFiles };
      });
      expect(listed.oldFiles.map((file) => [file.videoSessionId, file.cameraView])).toEqual([[VIDEO_OLD, 'left corner, by the ropes']]);
      expect(listed.take.takeNumber).toBe(1);
      expect(listed.next.takeNumber).toBe(2);
      expect(listed.firstTakeFiles.map((file) => file.cameraView)).toEqual(['side']);
      if (template === AFTER) {
        // A take started after the migration carries no marks until a coach sets them: nothing
        // defaults, and the next take copies nothing from the one before.
        const { rows } = await client.query(
          `select fighter_1_boxer_group_id, fighter_2_boxer_group_id, adults_only_confirmed_at
             from pilot.capture_takes where capture_take_id = any($1)`,
          [[listed.take.captureTakeId, listed.next.captureTakeId]],
        );
        expect(rows).toEqual([
          { fighter_1_boxer_group_id: null, fighter_2_boxer_group_id: null, adults_only_confirmed_at: null },
          { fighter_1_boxer_group_id: null, fighter_2_boxer_group_id: null, adults_only_confirmed_at: null },
        ]);
        const { rows: files } = await client.query(
          `select camera_angle, frame_width_px, frame_height_px, camera_height, sync_cue_ms
             from pilot.video_sessions where capture_take_id = $1`,
          [listed.take.captureTakeId],
        );
        expect(files).toEqual([
          { camera_angle: null, frame_width_px: null, frame_height_px: null, camera_height: null, sync_cue_ms: null },
        ]);
      }
    } finally {
      await client.end();
    }
  });
});

describe('the marks gate nothing', () => {
  /** The take and file tables as they are, less this migration's own pieces, plus rules, policies and row security. */
  async function othersOn(client: Client, table: string, ownNames: string[]) {
    const { columns, constraints, indexes, triggers } = await shape(client, table);
    const own = (text: string | undefined) => ownNames.some((name) => text === name || (text ?? '').includes(` ${name} `));
    const { rows: security } = await client.query(
      `select relrowsecurity, relforcerowsecurity from pg_class where oid = $1::regclass`,
      [table],
    );
    const { rows: rules } = await client.query(
      `select rulename from pg_rules where schemaname || '.' || tablename = $1 order by 1`,
      [table],
    );
    const { rows: policies } = await client.query(`select polname from pg_policy where polrelid = $1::regclass order by 1`, [table]);
    return {
      columns: columns.filter((c) => !own(c.attname)),
      constraints: constraints.filter((c) => !own(c.conname)),
      indexes: indexes.filter((c) => !own(c.indexdef)),
      triggers,
      security,
      rules,
      policies,
    };
  }

  const TAKE_PIECES = [
    ...NEW_TAKE_COLUMNS,
    'capture_takes_fighter_1_boxer_group_fk',
    'capture_takes_fighter_2_boxer_group_fk',
    'capture_takes_fighter_2_needs_fighter_1',
    'capture_takes_fighters_distinct',
    'idx_capture_takes_fighter_1_group',
    'idx_capture_takes_fighter_2_group',
  ];
  const FILE_PIECES = [
    ...NEW_FILE_COLUMNS,
    'video_sessions_camera_angle_check',
    'video_sessions_frame_size_check',
    'video_sessions_camera_height_check',
    'video_sessions_sync_cue_check',
  ];

  test('nothing else is added to the take and file tables: no trigger, rule, policy, other rule or index, and row security unchanged', async () => {
    const before = await cloneOf(BEFORE);
    const after = await cloneOf(AFTER);
    try {
      expect(await othersOn(after, 'pilot.capture_takes', TAKE_PIECES)).toEqual(await othersOn(before, 'pilot.capture_takes', TAKE_PIECES));
      expect(await othersOn(after, 'pilot.video_sessions', FILE_PIECES)).toEqual(await othersOn(before, 'pilot.video_sessions', FILE_PIECES));
      // And the boxer table carries none of these either.
      const groups = await othersOn(after, 'pilot.teach_boxer_groups', []);
      expect({ triggers: groups.triggers, rules: groups.rules, policies: groups.policies, security: groups.security }).toEqual({
        triggers: [],
        rules: [],
        policies: [],
        security: [{ relrowsecurity: false, relforcerowsecurity: false }],
      });
    } finally {
      await before.end();
      await after.end();
    }
  });

  test('a capture file with no marks is stored and released as today, in every status', async () => {
    const client = await cloneOf(AFTER);
    try {
      // The scanner's release: a quarantined capture file goes to ready with no angle, height,
      // size, sync cue, boxer or confirmation set.
      await expect(
        client.query(`update pilot.video_sessions set status = 'ready' where video_session_id = $1`, [VIDEO_OLD]),
      ).resolves.toMatchObject({ rowCount: 1 });
      for (const status of ['uploaded', 'quarantined', 'infected', 'processing', 'ready', 'error', 'archived']) {
        await expect(
          addFile(client, { id: `vid-${randomUUID()}`, org: ORG_B, coach: COACH_B, session: SESSION_B, take: TAKE_B, cameraView: null, status }),
        ).resolves.toBeUndefined();
      }
      const { rows } = await client.query(
        `select count(*)::int as n from pilot.video_sessions
          where status = 'ready' and camera_angle is null and frame_width_px is null and camera_height is null and sync_cue_ms is null`,
      );
      expect(rows).toEqual([{ n: 3 }]);
    } finally {
      await client.end();
    }
  });
});

describe('the camera angle', () => {
  test('admits exactly the six angles, or none', async () => {
    const client = await cloneOf(AFTER);
    try {
      for (const angle of ANGLES) {
        await expect(setAngle(client, VIDEO_OLD, angle)).resolves.toMatchObject({ rowCount: 1 });
      }
      await expect(setAngle(client, VIDEO_OLD, null)).resolves.toMatchObject({ rowCount: 1 });
      for (const bad of ['diagonal', 'Front', 'front ', 'front-45', '45', 'rear_45 ', '']) {
        await expect(setAngle(client, VIDEO_OLD, bad)).rejects.toMatchObject({
          code: '23514',
          constraint: 'video_sessions_camera_angle_check',
        });
      }
      // The typed angle stays free text beside it.
      await expect(
        client.query(`update pilot.video_sessions set camera_view = 'anything a coach types' where video_session_id = $1`, [VIDEO_OLD]),
      ).resolves.toMatchObject({ rowCount: 1 });
    } finally {
      await client.end();
    }
  });
});

describe('the frame size', () => {
  const setSize = (client: Client, width: number | null, height: number | null) =>
    client.query(`update pilot.video_sessions set frame_width_px = $2, frame_height_px = $3 where video_session_id = $1`, [
      VIDEO_OLD,
      width,
      height,
    ]);

  test('is both sizes or neither, each from 1 to 16384: never 0, never one without the other', async () => {
    const client = await cloneOf(AFTER);
    try {
      for (const [width, height] of [[1920, 1080], [1080, 1920], [640, 360], [1, 1], [16384, 16384], [null, null]] as const) {
        await expect(setSize(client, width, height)).resolves.toMatchObject({ rowCount: 1 });
      }
      for (const [width, height] of [[0, 0], [0, 1080], [1920, 0], [-1920, 1080], [1920, null], [null, 1080], [16385, 1080], [1920, 16385]] as const) {
        await expect(setSize(client, width, height)).rejects.toMatchObject({
          code: '23514',
          constraint: 'video_sessions_frame_size_check',
        });
      }
    } finally {
      await client.end();
    }
  });

  test('there is no frame-rate column: the browser cannot read one from the file', async () => {
    const client = await cloneOf(FULL);
    try {
      const { rows } = await client.query(
        `select attname from pg_attribute
          where attrelid = any(array['pilot.video_sessions'::regclass, 'pilot.capture_takes'::regclass])
            and not attisdropped and attname ~ '(frame_?rate|fps)'`,
      );
      expect(rows).toEqual([]);
    } finally {
      await client.end();
    }
  });
});

describe('the camera height and the sync cue', () => {
  test('the height admits exactly the five heights, or none', async () => {
    const client = await cloneOf(AFTER);
    try {
      const setHeight = (height: string | null) =>
        client.query(`update pilot.video_sessions set camera_height = $2 where video_session_id = $1`, [VIDEO_OLD, height]);
      for (const height of [...HEIGHTS, null]) await expect(setHeight(height)).resolves.toMatchObject({ rowCount: 1 });
      for (const bad of ['knee', 'Head', 'head ', 'overhead', 'eye', '150cm', '']) {
        await expect(setHeight(bad)).rejects.toMatchObject({ code: '23514', constraint: 'video_sessions_camera_height_check' });
      }
    } finally {
      await client.end();
    }
  });

  test('the sync cue is a time in milliseconds above 0, or none: 0 never stands in for not marked', async () => {
    const client = await cloneOf(AFTER);
    try {
      const setCue = (ms: number | null) =>
        client.query(`update pilot.video_sessions set sync_cue_ms = $2 where video_session_id = $1`, [VIDEO_OLD, ms]);
      for (const ms of [1, 33, 1500, 600_000, null]) await expect(setCue(ms)).resolves.toMatchObject({ rowCount: 1 });
      for (const bad of [0, -1, -1500]) {
        await expect(setCue(bad)).rejects.toMatchObject({ code: '23514', constraint: 'video_sessions_sync_cue_check' });
      }
      const { rows } = await client.query(
        `select format_type(atttypid, atttypmod) as type, attnotnull from pg_attribute
          where attrelid = 'pilot.video_sessions'::regclass and attname = 'sync_cue_ms'`,
      );
      expect(rows).toEqual([{ type: 'integer', attnotnull: false }]);
    } finally {
      await client.end();
    }
  });
});

describe('who is in frame', () => {
  test('Fighter 2 needs Fighter 1, and the two are different boxers', async () => {
    const client = await cloneOf(AFTER);
    try {
      const boxerA = await addGroup(client, ORG_A, 1);
      const boxerB = await addGroup(client, ORG_A, 2);
      await expect(setFighters(client, TAKE_OLD, null, boxerA)).rejects.toMatchObject({
        code: '23514',
        constraint: 'capture_takes_fighter_2_needs_fighter_1',
      });
      await expect(setFighters(client, TAKE_OLD, boxerA, boxerA)).rejects.toMatchObject({
        code: '23514',
        constraint: 'capture_takes_fighters_distinct',
      });
      await expect(setFighters(client, TAKE_OLD, boxerA, null)).resolves.toMatchObject({ rowCount: 1 });
      await expect(setFighters(client, TAKE_OLD, boxerA, boxerB)).resolves.toMatchObject({ rowCount: 1 });
      await expect(setFighters(client, TAKE_OLD, boxerB, boxerA)).resolves.toMatchObject({ rowCount: 1 });
      await expect(setFighters(client, TAKE_OLD, null, null)).resolves.toMatchObject({ rowCount: 1 });
    } finally {
      await client.end();
    }
  });

  test('the adults-only confirmation is a time or nothing, on its own column', async () => {
    const client = await cloneOf(AFTER);
    try {
      await expect(
        client.query(`update pilot.capture_takes set adults_only_confirmed_at = now() where capture_take_id = $1`, [TAKE_OLD]),
      ).resolves.toMatchObject({ rowCount: 1 });
      await expect(
        client.query(`update pilot.capture_takes set adults_only_confirmed_at = null where capture_take_id = $1`, [TAKE_OLD]),
      ).resolves.toMatchObject({ rowCount: 1 });
      const { rows } = await client.query(
        `select format_type(atttypid, atttypmod) as type, attnotnull from pg_attribute
          where attrelid = 'pilot.capture_takes'::regclass and attname = 'adults_only_confirmed_at'`,
      );
      expect(rows).toEqual([{ type: 'timestamp with time zone', attnotnull: false }]);
    } finally {
      await client.end();
    }
  });

  test("a take cannot name another gym's boxer, or a boxer that does not exist", async () => {
    const client = await cloneOf(AFTER);
    try {
      const boxerInA = await addGroup(client, ORG_A, 1);
      const boxerInB = await addGroup(client, ORG_B, 1);
      await expect(setFighters(client, TAKE_OLD, boxerInB, null)).rejects.toMatchObject({
        code: '23503',
        constraint: 'capture_takes_fighter_1_boxer_group_fk',
      });
      await expect(setFighters(client, TAKE_OLD, boxerInA, boxerInB)).rejects.toMatchObject({
        code: '23503',
        constraint: 'capture_takes_fighter_2_boxer_group_fk',
      });
      await expect(setFighters(client, TAKE_OLD, randomUUID(), null)).rejects.toMatchObject({
        code: '23503',
        constraint: 'capture_takes_fighter_1_boxer_group_fk',
      });
      await expect(setFighters(client, TAKE_B, boxerInB, null)).resolves.toMatchObject({ rowCount: 1 });
    } finally {
      await client.end();
    }
  });

  test('a boxer named on a take cannot be deleted; deleting the take leaves the boxer', async () => {
    const client = await cloneOf(AFTER);
    try {
      const boxer = await addGroup(client, ORG_B, 1);
      await setFighters(client, TAKE_B, boxer, null);
      await expect(
        client.query(`delete from pilot.teach_boxer_groups where boxer_group_id = $1`, [boxer]),
      ).rejects.toMatchObject({ code: '23001', constraint: 'capture_takes_fighter_1_boxer_group_fk' });
      // A take's own delete is not blocked by these keys (here through its session's ON DELETE
      // CASCADE, as the capture-sessions migration has it); the boxer stays.
      await client.query(`delete from pilot.recording_sessions where recording_session_id = $1`, [SESSION_B]);
      const { rows } = await client.query(`select count(*)::int as n from pilot.teach_boxer_groups where boxer_group_id = $1`, [boxer]);
      expect(rows).toEqual([{ n: 1 }]);
    } finally {
      await client.end();
    }
  });
});

describe('the boxer table names nobody', () => {
  test('its exact column list, in the full schema every pg suite builds', async () => {
    const client = await cloneOf(FULL);
    try {
      const { columns } = await shape(client, 'pilot.teach_boxer_groups');
      expect(columns).toEqual([
        { attname: 'boxer_group_id', type: 'text', attnotnull: true, default_expr: null },
        { attname: 'organization_id', type: 'text', attnotnull: true, default_expr: null },
        { attname: 'group_number', type: 'integer', attnotnull: true, default_expr: null },
        { attname: 'created_at', type: 'timestamp with time zone', attnotnull: true, default_expr: 'now()' },
      ]);
    } finally {
      await client.end();
    }
  });

  // A later migration that links to the boxer table (a hold-out set, an export) changes this test
  // and the runner's BOXER_GROUP_KEYS_IN by name, on purpose: the link is then reviewed. The held-out
  // key is calibration-gold-body-points' (7a), which names no person either.
  test('the only foreign keys touching it are the two from a take and the held-out one; none reaches a member or a participant table', async () => {
    const client = await cloneOf(FULL);
    try {
      const { rows } = await client.query(
        `select conname, conrelid::regclass::text as from_table, confrelid::regclass::text as to_table
           from pg_constraint
          where contype = 'f'
            and (conrelid = 'pilot.teach_boxer_groups'::regclass or confrelid = 'pilot.teach_boxer_groups'::regclass)
          order by conname`,
      );
      expect(rows).toEqual([
        { conname: 'capture_takes_fighter_1_boxer_group_fk', from_table: 'pilot.capture_takes', to_table: 'pilot.teach_boxer_groups' },
        { conname: 'capture_takes_fighter_2_boxer_group_fk', from_table: 'pilot.capture_takes', to_table: 'pilot.teach_boxer_groups' },
        { conname: 'teach_heldout_boxer_groups_boxer_group_fk', from_table: 'pilot.teach_heldout_boxer_groups', to_table: 'pilot.teach_boxer_groups' },
      ]);
      // Every foreign key on a take that uses a new column goes to the boxer table and nowhere else.
      const { rows: takeKeys } = await client.query(
        `select distinct c.confrelid::regclass::text as to_table
           from pg_constraint c
           join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
          where c.contype = 'f' and c.conrelid = 'pilot.capture_takes'::regclass and a.attname = any($1)`,
        [NEW_TAKE_COLUMNS],
      );
      expect(takeKeys).toEqual([{ to_table: 'pilot.teach_boxer_groups' }]);
      // And the restricted participant tables and the members table stay unlinked from it.
      const { rows: restricted } = await client.query(
        `select conname from pg_constraint
          where contype = 'f'
            and conrelid = any(array[${RESTRICTED_PARTICIPANT_TABLES.map((t) => `'${t}'::regclass`).join(', ')}, 'pilot.athletes'::regclass])
            and confrelid = 'pilot.teach_boxer_groups'::regclass`,
      );
      expect(restricted).toEqual([]);
    } finally {
      await client.end();
    }
  });
});

describe("a boxer's id", () => {
  test('is a lowercase UUID, so the key itself cannot carry a name or a member id', async () => {
    const client = await cloneOf(AFTER);
    try {
      for (const bad of ['Boxer A', 'athlete-123', 'g-1', randomUUID().toUpperCase(), `${randomUUID()} `, '']) {
        await expect(
          client.query(`insert into pilot.teach_boxer_groups (boxer_group_id, organization_id, group_number) values ($1, $2, 1)`, [bad, ORG_A]),
        ).rejects.toMatchObject({ code: '23514', constraint: 'teach_boxer_groups_id_is_uuid' });
      }
      await expect(addGroup(client, ORG_A, 1)).resolves.toMatch(/^[0-9a-f-]{36}$/);
    } finally {
      await client.end();
    }
  });
});

describe("a boxer's number", () => {
  test('is unique within a gym, may repeat across gyms, and is above zero', async () => {
    const client = await cloneOf(AFTER);
    try {
      await addGroup(client, ORG_A, 1);
      await expect(addGroup(client, ORG_A, 1)).rejects.toMatchObject({
        code: '23505',
        constraint: 'teach_boxer_groups_number_unique',
      });
      await expect(addGroup(client, ORG_B, 1)).resolves.toEqual(expect.any(String));
      await expect(addGroup(client, ORG_A, 2)).resolves.toEqual(expect.any(String));
      for (const bad of [0, -1]) {
        await expect(addGroup(client, ORG_A, bad)).rejects.toMatchObject({
          code: '23514',
          constraint: 'teach_boxer_groups_number_positive',
        });
      }
      await expect(
        client.query(`insert into pilot.teach_boxer_groups (boxer_group_id, organization_id) values ($1, $2)`, [randomUUID(), ORG_A]),
      ).rejects.toMatchObject({ code: '23502' });
    } finally {
      await client.end();
    }
  });
});

describe('re-running the migration', () => {
  test('changes nothing: same rows, same shape', async () => {
    const client = await cloneOf(AFTER);
    try {
      const boxer = await addGroup(client, ORG_A, 1);
      await setFighters(client, TAKE_OLD, boxer, null);
      await setAngle(client, VIDEO_OLD, 'front_45');
      const before = { rows: await allRows(client), shapes: await allShapes(client), groups: await rowsOf(client, 'pilot.teach_boxer_groups', 'boxer_group_id') };
      await applyMigrationTransaction(client, migrationSql);
      expect({ rows: await allRows(client), shapes: await allShapes(client), groups: await rowsOf(client, 'pilot.teach_boxer_groups', 'boxer_group_id') }).toEqual(before);
    } finally {
      await client.end();
    }
  });

  test('the earlier migrations, re-run after this one (the `all` chain), leave its pieces and rows as they are', async () => {
    const client = await cloneOf(AFTER);
    try {
      const boxer = await addGroup(client, ORG_A, 1);
      await setFighters(client, TAKE_OLD, boxer, null);
      await setAngle(client, VIDEO_OLD, 'side');
      const before = { rows: await allRows(client), pieces: await ownPieces(client) };
      for (const file of migrationFilesInOrder) {
        await client.query('BEGIN');
        await client.query(await fs.readFile(path.join(INFRA_DIR, file), 'utf8'));
        await client.query('COMMIT');
      }
      expect({ rows: await allRows(client), pieces: await ownPieces(client) }).toEqual(before);
      await expect(readinessOnly(client)).resolves.toBeUndefined();
    } finally {
      await client.end();
    }
  });

  const HELD_BOXER = '00000000-0000-4000-8000-000000000001';

  test('does not wait on a write in progress to any of the three tables', async () => {
    const client = await cloneOf(AFTER);
    const writer = new Client({ connectionString: connectionStringFor(lastClone) });
    await writer.connect();
    try {
      await client.query(`insert into pilot.teach_boxer_groups (boxer_group_id, organization_id, group_number) values ($1, $2, 1)`, [HELD_BOXER, ORG_A]);
      // An open transaction holding ROW EXCLUSIVE on each table, as a coach's save does, and SHARE
      // UPDATE EXCLUSIVE, as a VACUUM or ANALYZE does. An unguarded add column, add constraint or
      // create index would wait here.
      await writer.query('BEGIN');
      await writer.query(`update pilot.capture_takes set closed_at = closed_at where capture_take_id = $1`, [TAKE_OLD]);
      await writer.query(`update pilot.video_sessions set updated_at = updated_at where video_session_id = $1`, [VIDEO_OLD]);
      await writer.query(`update pilot.teach_boxer_groups set created_at = created_at where boxer_group_id = $1`, [HELD_BOXER]);
      await writer.query('lock table pilot.capture_takes, pilot.video_sessions, pilot.teach_boxer_groups in share update exclusive mode');
      // The runner's lock_timeout is 10 s: a re-run that waited for a lock would be refused here.
      await expect(applyMigrationTransaction(client, migrationSql)).resolves.toBeUndefined();
      await writer.query('ROLLBACK');
    } finally {
      await writer.end();
      await client.end();
    }
  });

  test('asks for nothing stronger than ACCESS SHARE: it runs while another session holds EXCLUSIVE on all three tables', async () => {
    const client = await cloneOf(AFTER);
    const holder = new Client({ connectionString: connectionStringFor(lastClone) });
    await holder.connect();
    try {
      // EXCLUSIVE conflicts with every lock mode but ACCESS SHARE, so a re-run that finishes while it
      // is held asked for ACCESS SHARE at most: printing the checks, defaults and index conditions
      // opens each table for it and lets go at once.
      await holder.query('BEGIN');
      await holder.query('lock table pilot.capture_takes, pilot.video_sessions, pilot.teach_boxer_groups in exclusive mode');
      await expect(applyMigrationTransaction(client, migrationSql)).resolves.toBeUndefined();
      await holder.query('ROLLBACK');
    } finally {
      await holder.end();
      await client.end();
    }
  });

  test.each(['capture_takes', 'video_sessions', 'teach_boxer_groups'])(
    'behind ACCESS EXCLUSIVE on pilot.%s it gives up at the lock timeout and changes nothing',
    async (table) => {
      const client = await cloneOf(AFTER);
      const holder = new Client({ connectionString: connectionStringFor(lastClone) });
      await holder.connect();
      try {
        // The one wait a re-run has: an ALTER TABLE, VACUUM FULL, CLUSTER or LOCK TABLE in progress.
        await holder.query('BEGIN');
        await holder.query(`lock table pilot.${table} in access exclusive mode`);
        await expect(applyMigrationTransaction(client, migrationSql)).rejects.toMatchObject({ code: '55P03' });
        await holder.query('ROLLBACK');
        await expect(readinessOnly(client)).resolves.toBeUndefined();
      } finally {
        await holder.end();
        await client.end();
      }
    },
  );

  const removals: Array<[string, string]> = [
    ['a fighter column', 'alter table pilot.capture_takes drop column fighter_2_boxer_group_id'],
    ['the adults-only column', 'alter table pilot.capture_takes drop column adults_only_confirmed_at'],
    ['the angle column', 'alter table pilot.video_sessions drop column camera_angle'],
    ['a check', 'alter table pilot.capture_takes drop constraint capture_takes_fighters_distinct'],
    ['a foreign key', 'alter table pilot.capture_takes drop constraint capture_takes_fighter_1_boxer_group_fk'],
    ['an index', 'drop index pilot.idx_capture_takes_fighter_2_group'],
    ['the angle check', 'alter table pilot.video_sessions drop constraint video_sessions_camera_angle_check'],
    ['a frame-size column', 'alter table pilot.video_sessions drop column frame_height_px'],
    ['the frame-size check', 'alter table pilot.video_sessions drop constraint video_sessions_frame_size_check'],
    ['the height column', 'alter table pilot.video_sessions drop column camera_height'],
    ['the height check', 'alter table pilot.video_sessions drop constraint video_sessions_camera_height_check'],
    ['the sync-cue column', 'alter table pilot.video_sessions drop column sync_cue_ms'],
    ['the sync-cue check', 'alter table pilot.video_sessions drop constraint video_sessions_sync_cue_check'],
  ];

  test.each(removals)('puts back %s that went missing', async (_label, remove) => {
    const client = await cloneOf(AFTER);
    try {
      const whole = await ownPieces(client);
      await client.query(remove);
      await expect(readinessOnly(client)).rejects.toThrow(/^CAPTURE_TAKE_MARKS_NOT_READY: /);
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
        /^CAPTURE_TAKE_MARKS_NOT_READY: boxer_groups_columns_ready, boxer_groups_keys_ready, boxer_groups_links_ready, take_columns_ready, take_checks_ready, take_foreign_keys_ready, take_indexes_ready, camera_angle_ready, frame_size_ready, camera_height_ready, sync_cue_ready$/,
      );
    } finally {
      await client.end();
    }
  });

  const loosened: Array<[string, string, string]> = [
    ['a boxer column retyped', 'alter table pilot.teach_boxer_groups alter column group_number type bigint', 'boxer_groups_columns_ready'],
    ['the created-at default dropped', 'alter table pilot.teach_boxer_groups alter column created_at drop default', 'boxer_groups_columns_ready'],
    ['the number unique dropped', 'alter table pilot.teach_boxer_groups drop constraint teach_boxer_groups_number_unique', 'boxer_groups_keys_ready'],
    [
      'the org-scoped unique dropped',
      'alter table pilot.capture_takes drop constraint capture_takes_fighter_1_boxer_group_fk, drop constraint capture_takes_fighter_2_boxer_group_fk; alter table pilot.teach_boxer_groups drop constraint teach_boxer_groups_org_scoped_unique',
      'boxer_groups_keys_ready, boxer_groups_links_ready, take_foreign_keys_ready',
    ],
    ['the number check dropped', 'alter table pilot.teach_boxer_groups drop constraint teach_boxer_groups_number_positive', 'boxer_groups_keys_ready'],
    // Cases only the named check can see (reviewer B on 1a: with these absent, removing that check
    // left the suite green, because a dropped column takes its checks and keys with it).
    ['the primary key dropped', 'alter table pilot.teach_boxer_groups drop constraint teach_boxer_groups_pkey', 'boxer_groups_keys_ready'],
    // Under its own name, so only the definition check can see it (mutation B-M2 stayed green without this).
    [
      'the primary key widened under its own name',
      'alter table pilot.teach_boxer_groups drop constraint teach_boxer_groups_pkey; alter table pilot.teach_boxer_groups add constraint teach_boxer_groups_pkey primary key (boxer_group_id, organization_id)',
      'boxer_groups_keys_ready',
    ],
    ['the gym made optional on the boxer table', 'alter table pilot.teach_boxer_groups alter column organization_id drop not null', 'boxer_groups_columns_ready'],
    ['the boxer id given a default', 'alter table pilot.teach_boxer_groups alter column boxer_group_id set default gen_random_uuid()::text', 'boxer_groups_columns_ready'],
    [
      'a fighter column given a default',
      `alter table pilot.capture_takes alter column fighter_2_boxer_group_id set default '00000000-0000-4000-8000-000000000002'`,
      'take_columns_ready',
    ],
    ['a frame-size column widened to bigint', 'alter table pilot.video_sessions alter column frame_height_px type bigint', 'frame_size_ready'],
    ['the sync-cue column widened to bigint', 'alter table pilot.video_sessions alter column sync_cue_ms type bigint', 'sync_cue_ready'],
    [
      'the height column made required',
      `update pilot.video_sessions set camera_height = 'chest'; alter table pilot.video_sessions alter column camera_height set not null`,
      'camera_height_ready',
    ],
    [
      'the sync-cue column made required',
      'update pilot.video_sessions set sync_cue_ms = 1; alter table pilot.video_sessions alter column sync_cue_ms set not null',
      'sync_cue_ready',
    ],
    // The whole shape of the boxer table, not only its expected pieces (reviewer A on 1a: a table
    // that already existed with a name column and a key to the members passed).
    ['a name column on the boxer table', 'alter table pilot.teach_boxer_groups add column boxer_name text', 'boxer_groups_columns_ready'],
    [
      'a key from the boxer table to the members',
      `alter table pilot.teach_boxer_groups add column athlete_id text,
         add constraint teach_boxer_groups_athlete_fk foreign key (organization_id, athlete_id)
           references pilot.athletes(organization_id, athlete_id)`,
      'boxer_groups_columns_ready, boxer_groups_keys_ready',
    ],
    [
      'another table pointing at the boxer table',
      `create table pilot.boxer_names_test (boxer_group_id text references pilot.teach_boxer_groups(boxer_group_id), name text)`,
      'boxer_groups_links_ready',
    ],
    [
      'a third key from a take',
      `alter table pilot.capture_takes add constraint capture_takes_extra_boxer_fk
         foreign key (organization_id, fighter_1_boxer_group_id) references pilot.teach_boxer_groups(organization_id, boxer_group_id)`,
      'boxer_groups_links_ready',
    ],
    // The held-out key's name is accepted only from the held-out table (calibration-gold-body-points).
    [
      'a take key under the held-out name',
      `alter table pilot.capture_takes add constraint teach_heldout_boxer_groups_boxer_group_fk
         foreign key (organization_id, fighter_1_boxer_group_id) references pilot.teach_boxer_groups(organization_id, boxer_group_id)`,
      'boxer_groups_links_ready',
    ],
    [
      'another table pointing at the boxer table under the held-out name',
      `create table pilot.boxer_names_test (organization_id text, boxer_group_id text, name text,
         constraint teach_heldout_boxer_groups_boxer_group_fk foreign key (organization_id, boxer_group_id)
           references pilot.teach_boxer_groups(organization_id, boxer_group_id))`,
      'boxer_groups_links_ready',
    ],
    [
      'a second key from the held-out table',
      `create table pilot.teach_heldout_boxer_groups (organization_id text, boxer_group_id text, other_id text,
         constraint teach_heldout_boxer_groups_boxer_group_fk foreign key (organization_id, boxer_group_id)
           references pilot.teach_boxer_groups(organization_id, boxer_group_id),
         constraint teach_heldout_boxer_groups_other_fk foreign key (organization_id, other_id)
           references pilot.teach_boxer_groups(organization_id, boxer_group_id))`,
      'boxer_groups_links_ready',
    ],
    ['the id check dropped', 'alter table pilot.teach_boxer_groups drop constraint teach_boxer_groups_id_is_uuid', 'boxer_groups_keys_ready'],
    [
      'the id check loosened to any text',
      `alter table pilot.teach_boxer_groups drop constraint teach_boxer_groups_id_is_uuid;
       alter table pilot.teach_boxer_groups add constraint teach_boxer_groups_id_is_uuid check (boxer_group_id <> '')`,
      'boxer_groups_keys_ready',
    ],
    ['the adults-only column made not null', `update pilot.capture_takes set adults_only_confirmed_at = now(); alter table pilot.capture_takes alter column adults_only_confirmed_at set not null`, 'take_columns_ready'],
    ['the adults-only column retyped', 'alter table pilot.capture_takes alter column adults_only_confirmed_at type timestamp', 'take_columns_ready'],
    [
      'Fighter 2 check loosened',
      `alter table pilot.capture_takes drop constraint capture_takes_fighter_2_needs_fighter_1;
       alter table pilot.capture_takes add constraint capture_takes_fighter_2_needs_fighter_1 check (true)`,
      'take_checks_ready',
    ],
    [
      'a check left NOT VALID',
      `alter table pilot.capture_takes drop constraint capture_takes_fighters_distinct;
       alter table pilot.capture_takes add constraint capture_takes_fighters_distinct
         check (fighter_2_boxer_group_id is null or fighter_2_boxer_group_id <> fighter_1_boxer_group_id) not valid`,
      'take_checks_ready',
    ],
    [
      'a foreign key that cascades',
      `alter table pilot.capture_takes drop constraint capture_takes_fighter_1_boxer_group_fk;
       alter table pilot.capture_takes add constraint capture_takes_fighter_1_boxer_group_fk
         foreign key (organization_id, fighter_1_boxer_group_id)
         references pilot.teach_boxer_groups(organization_id, boxer_group_id) on delete cascade`,
      'take_foreign_keys_ready',
    ],
    [
      'a foreign key without the gym',
      `alter table pilot.capture_takes drop constraint capture_takes_fighter_2_boxer_group_fk;
       alter table pilot.capture_takes add constraint capture_takes_fighter_2_boxer_group_fk
         foreign key (fighter_2_boxer_group_id) references pilot.teach_boxer_groups(boxer_group_id) on delete restrict`,
      'take_foreign_keys_ready',
    ],
    [
      'a foreign key left NOT VALID',
      `alter table pilot.capture_takes drop constraint capture_takes_fighter_1_boxer_group_fk;
       alter table pilot.capture_takes add constraint capture_takes_fighter_1_boxer_group_fk
         foreign key (organization_id, fighter_1_boxer_group_id)
         references pilot.teach_boxer_groups(organization_id, boxer_group_id) on delete restrict not valid`,
      'take_foreign_keys_ready',
    ],
    [
      'a foreign key that cascades on update',
      `alter table pilot.capture_takes drop constraint capture_takes_fighter_1_boxer_group_fk;
       alter table pilot.capture_takes add constraint capture_takes_fighter_1_boxer_group_fk
         foreign key (organization_id, fighter_1_boxer_group_id)
         references pilot.teach_boxer_groups(organization_id, boxer_group_id) on delete restrict on update cascade`,
      'take_foreign_keys_ready',
    ],
    [
      'a deferrable foreign key',
      `alter table pilot.capture_takes drop constraint capture_takes_fighter_2_boxer_group_fk;
       alter table pilot.capture_takes add constraint capture_takes_fighter_2_boxer_group_fk
         foreign key (organization_id, fighter_2_boxer_group_id)
         references pilot.teach_boxer_groups(organization_id, boxer_group_id) on delete restrict deferrable initially deferred`,
      'take_foreign_keys_ready',
    ],
    [
      'a foreign key with no delete rule',
      `alter table pilot.capture_takes drop constraint capture_takes_fighter_1_boxer_group_fk;
       alter table pilot.capture_takes add constraint capture_takes_fighter_1_boxer_group_fk
         foreign key (organization_id, fighter_1_boxer_group_id)
         references pilot.teach_boxer_groups(organization_id, boxer_group_id)`,
      'take_foreign_keys_ready',
    ],
    [
      // MATCH FULL refuses a take with a gym and no boxer, which is every existing take, so the
      // takes (and their files) are removed first: only on an empty table can it be added at all.
      'a foreign key that matches full',
      `delete from pilot.video_sessions; delete from pilot.capture_takes;
       alter table pilot.capture_takes drop constraint capture_takes_fighter_2_boxer_group_fk;
       alter table pilot.capture_takes add constraint capture_takes_fighter_2_boxer_group_fk
         foreign key (organization_id, fighter_2_boxer_group_id)
         references pilot.teach_boxer_groups(organization_id, boxer_group_id) match full on delete restrict`,
      'take_foreign_keys_ready',
    ],
    [
      'an index without its condition',
      `drop index pilot.idx_capture_takes_fighter_1_group;
       create index idx_capture_takes_fighter_1_group on pilot.capture_takes(organization_id, fighter_1_boxer_group_id)`,
      'take_indexes_ready',
    ],
    [
      'an index on the wrong column',
      `drop index pilot.idx_capture_takes_fighter_2_group;
       create index idx_capture_takes_fighter_2_group on pilot.capture_takes(organization_id, fighter_1_boxer_group_id)
         where fighter_2_boxer_group_id is not null`,
      'take_indexes_ready',
    ],
    [
      'a BRIN index in place of the btree',
      `drop index pilot.idx_capture_takes_fighter_2_group;
       create index idx_capture_takes_fighter_2_group on pilot.capture_takes using brin (organization_id, fighter_2_boxer_group_id)
         where fighter_2_boxer_group_id is not null`,
      'take_indexes_ready',
    ],
    [
      'an index under another collation',
      `drop index pilot.idx_capture_takes_fighter_1_group;
       create index idx_capture_takes_fighter_1_group on pilot.capture_takes(organization_id collate "C", fighter_1_boxer_group_id)
         where fighter_1_boxer_group_id is not null`,
      'take_indexes_ready',
    ],
    // A default stamps every file with a value nobody picked; the checks alone would not notice.
    ['the angle column given a default', `alter table pilot.video_sessions alter column camera_angle set default 'front'`, 'camera_angle_ready'],
    ['the angle column under another collation', 'alter table pilot.video_sessions alter column camera_angle type text collate "C"', 'camera_angle_ready'],
    ['a frame-size column given a default', 'alter table pilot.video_sessions alter column frame_width_px set default 1920', 'frame_size_ready'],
    ['the height column given a default', `alter table pilot.video_sessions alter column camera_height set default 'chest'`, 'camera_height_ready'],
    ['the sync-cue column given a default', 'alter table pilot.video_sessions alter column sync_cue_ms set default 1', 'sync_cue_ready'],
    [
      'the angle check widened',
      `alter table pilot.video_sessions drop constraint video_sessions_camera_angle_check;
       alter table pilot.video_sessions add constraint video_sessions_camera_angle_check
         check (camera_angle is null or camera_angle in ('front', 'front_45', 'side', 'rear_45', 'rear', 'overhead', 'diagonal'))`,
      'camera_angle_ready',
    ],
    ['the angle column retyped', 'alter table pilot.video_sessions alter column camera_angle type varchar(20)', 'camera_angle_ready'],
    ['a frame-size column retyped', 'alter table pilot.video_sessions alter column frame_width_px type bigint', 'frame_size_ready'],
    [
      'the frame-size check allowing 0',
      `alter table pilot.video_sessions drop constraint video_sessions_frame_size_check;
       alter table pilot.video_sessions add constraint video_sessions_frame_size_check
         check ((frame_width_px is null and frame_height_px is null)
             or (frame_width_px >= 0 and frame_width_px <= 16384 and frame_height_px >= 0 and frame_height_px <= 16384))`,
      'frame_size_ready',
    ],
    [
      // The first form this file had: a NULL size makes the second branch NULL, which a CHECK passes.
      'the frame-size check allowing one size alone',
      `alter table pilot.video_sessions drop constraint video_sessions_frame_size_check;
       alter table pilot.video_sessions add constraint video_sessions_frame_size_check
         check ((frame_width_px is null and frame_height_px is null)
             or (frame_width_px >= 1 and frame_width_px <= 16384 and frame_height_px >= 1 and frame_height_px <= 16384))`,
      'frame_size_ready',
    ],
    [
      'the height check widened',
      `alter table pilot.video_sessions drop constraint video_sessions_camera_height_check;
       alter table pilot.video_sessions add constraint video_sessions_camera_height_check
         check (camera_height is null or camera_height in ('floor', 'waist', 'chest', 'head', 'above_head', 'knee'))`,
      'camera_height_ready',
    ],
    ['the height column retyped', 'alter table pilot.video_sessions alter column camera_height type varchar(20)', 'camera_height_ready'],
    [
      'the sync-cue check allowing 0',
      `alter table pilot.video_sessions drop constraint video_sessions_sync_cue_check;
       alter table pilot.video_sessions add constraint video_sessions_sync_cue_check check (sync_cue_ms is null or sync_cue_ms >= 0)`,
      'sync_cue_ready',
    ],
    ['the sync-cue column retyped', 'alter table pilot.video_sessions alter column sync_cue_ms type numeric', 'sync_cue_ready'],
    [
      'the angle check renamed',
      'alter table pilot.video_sessions rename constraint video_sessions_camera_angle_check to video_sessions_camera_angle_check_v2',
      'camera_angle_ready',
    ],
  ];

  test.each(loosened)('%s', async (_label, loosen, named) => {
    const client = await cloneOf(AFTER);
    try {
      await expect(readinessOnly(client)).resolves.toBeUndefined();
      await client.query(loosen);
      await expect(readinessOnly(client)).rejects.toThrow(new RegExp(`^CAPTURE_TAKE_MARKS_NOT_READY: ${named}$`));
    } finally {
      await client.end();
    }
  });

  test('a database without the take table is refused, and the transaction is rolled back', async () => {
    const client = await cloneOf(BEFORE);
    try {
      await client.query('drop table pilot.capture_takes cascade');
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toThrow(
        /pilot\.capture_takes or pilot\.video_sessions is missing: apply the capture-sessions migration first/,
      );
      // Rolled back, not left aborted: the connection takes the next statement outside any
      // transaction, and nothing this file creates was left behind.
      const { rows: state } = await client.query(
        `select now() = statement_timestamp() as outside_transaction, to_regclass('pilot.teach_boxer_groups') is null as no_table`,
      );
      expect(state).toEqual([{ outside_transaction: true, no_table: true }]);
    } finally {
      await client.end();
    }
  });

  test('the printed rules are the ones pinned here', async () => {
    const client = await cloneOf(AFTER);
    try {
      const { rows } = await client.query(
        `select conname, pg_get_constraintdef(oid) as def, convalidated from pg_constraint
          where conname = any($1) order by conname`,
        [Object.keys(CHECKS)],
      );
      expect(rows).toEqual(
        Object.entries(CHECKS)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([conname, def]) => ({ conname, def, convalidated: true })),
      );
    } finally {
      await client.end();
    }
  });
});
