// Real PostgreSQL-backed suite for
// infra/azure/pilot_slice_postgres_calibration_gold_body_points_migration.sql
// (lane PUNCH-1, PR 7a; plan PR #2390, item 7 design comment 7412496660,
// OVERWATCH GO comment 7412772776, 7-Q1 to 7-Q4 all A): the held-out boxers,
// and whose body points a gold record took. Nothing writes either table until
// PR 7b-1.
//
// THE MIGRATION IS TESTED ON THE SCHEMA IT WILL MEET: `before` is the base
// schema plus every migration ahead of this one in the apply workflow's own
// order (scripts/lib/full-schema.mjs), seeded with gold candidates of every
// kind the trigger judges. The migration is then applied THROUGH ITS RUNNER,
// so readiness runs too. A third database is built by applyFullSchema itself,
// the path every other pg suite takes, to show the `all` list carries it.
//
// What needs a real database to prove:
//
// 1. A reading is admitted only as part of promotion (promoted_at = now()),
//    only from a side the resolution allows (7-Q1 A), only naming that side's
//    set and event, only from a set submitted at 0.4 or 0.5, and only from a
//    take confirmed adults-only (7-Q4 A, whose refusal says only that).
// 2. A reading and a held-out boxer are final (7-Q3 A): UPDATE is refused, and
//    DELETE is refused while every row its keys point at still exists.
// 3. Deleting the gym, the boxer, the source video, the set, the event or the
//    gold record removes the rows: no guard blocks a deletion.
// 4. A re-run is a no-op that takes no lock on any existing table, gives up at
//    the lock timeout behind a lock on its own tables, and puts back a piece
//    that went missing.
// 5. The runner refuses a database where any piece is missing or loosened,
//    naming the piece.
// 6. The capture-take-marks runner, re-run after this one in the `all` chain,
//    still passes with the held-out key pointing at its boxer table.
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
import { BODY_POINTS_BY_VERSION } from './calibration/ontology';

/* ts-jest compiles a plain `await import()` down to require(), which cannot
   load an ES module here. Building it through Function keeps a real dynamic
   import in the emitted code, honored under --experimental-vm-modules. */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-gold-body-points-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const VERIFY_SCHEMA_PATH = path.resolve(__dirname, '../../../scripts/pilot-verify-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-calibration-gold-body-points-migration.mjs');
const TAKE_MARKS_RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-capture-take-marks-migration.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_calibration_gold_body_points_migration.sql';
const GOLD_FILE = 'pilot_slice_postgres_calibration_gold_migration.sql';
const TAKE_MARKS_FILE = 'pilot_slice_postgres_capture_take_marks_migration.sql';
const BODY_POINT_RULES_FILE = 'pilot_slice_postgres_calibration_body_point_rules_migration.sql';

const BEFORE = 'ppbf_test_goldbody_before';
const AFTER = 'ppbf_test_goldbody_after';
const FULL = 'ppbf_test_goldbody_full';

const HELDOUT = 'pilot.teach_heldout_boxer_groups';
const READINGS = 'pilot.calibration_gold_body_readings';

// pilot.accounts does not cascade from pilot.organizations (base schema), so the
// accounts live in a second gym and ORG can be deleted whole.
const HOME = 'org-goldbody-home';
const ORG = 'org-goldbody-a';
const ANNOTATOR_A = 'acct-goldbody-a';
const ANNOTATOR_B = 'acct-goldbody-b';
const REVIEWER = 'acct-goldbody-reviewer';
const PROMOTER = 'acct-goldbody-promoter';
const PROJECT = 'proj-goldbody-a';
const GROUP = '7a7a7a7a-0000-4000-8000-000000000001';
const HOME_GROUP = '7a7a7a7a-0000-4000-8000-000000000002';
const VIDEOS = {
  adult: 'vs-goldbody-adult',
  unconfirmed: 'vs-goldbody-unconfirmed',
  noTake: 'vs-goldbody-no-take',
} as const;

const V03 = 'boxing-ontology-0.3';
const V04 = 'boxing-ontology-0.4';
const V05 = 'boxing-ontology-0.5';
const CLIP_START_MS = 60_000;
const CLIP_END_MS = 72_000;
const EV_START = CLIP_START_MS + 1_000;
const EV_END = CLIP_START_MS + 1_400;
const EV_CONTACT = CLIP_START_MS + 1_250;

interface Case {
  resolution: string;
  version: typeof V03 | typeof V04 | typeof V05;
  video: keyof typeof VIDEOS;
  /** Set a is left in progress; set b is always submitted. */
  aInProgress?: boolean;
}

// One clip, two sets, one adjudication and one gold candidate per case.
const CASES = {
  accept_a: { resolution: 'accept_a', version: V04, video: 'adult' },
  accept_b: { resolution: 'accept_b', version: V04, video: 'adult' },
  agreement: { resolution: 'agreement', version: V04, video: 'adult' },
  new_value: { resolution: 'new_adjudicated_value', version: V04, video: 'adult' },
  unresolvable: { resolution: 'unresolvable', version: V04, video: 'adult' },
  v05: { resolution: 'accept_a', version: V05, video: 'adult' },
  v03: { resolution: 'accept_a', version: V03, video: 'adult' },
  in_progress: { resolution: 'accept_a', version: V04, video: 'adult', aInProgress: true },
  unconfirmed: { resolution: 'accept_a', version: V04, video: 'unconfirmed' },
  no_take: { resolution: 'accept_a', version: V04, video: 'noTake' },
} satisfies Record<string, Case>;
type CaseKey = keyof typeof CASES;

const goldOf = (key: CaseKey) => `gold-goldbody-${key}`;
const setOf = (key: CaseKey, side: 'a' | 'b') => `set-goldbody-${key}-${side}`;
const eventOf = (key: CaseKey, side: 'a' | 'b') => `ev-goldbody-${key}-${side}`;

const ALL_KEYS = [
  'heldout_table_ready',
  'heldout_columns_ready',
  'heldout_constraints_ready',
  'heldout_organization_key_ready',
  'heldout_boxer_group_key_ready',
  'heldout_guard_function_ready',
  'heldout_guard_trigger_ready',
  'readings_table_ready',
  'readings_columns_ready',
  'readings_constraints_ready',
  'readings_organization_key_ready',
  'readings_record_key_ready',
  'readings_event_key_ready',
  'readings_event_index_ready',
  'readings_guard_function_ready',
  'readings_guard_trigger_ready',
];

type Apply = (client: Client, sql: string) => Promise<void>;
type Template = typeof BEFORE | typeof AFTER | typeof FULL;
type PgError = { code?: string; constraint?: string; message: string; detail?: string; hint?: string };

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let migrationFilesInOrder: string[];
let applyMigrationTransaction: Apply;
let applyTakeMarks: Apply;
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
  const name = `ppbf_test_goldbody_${databaseCount}`;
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

/** A complete event: a landed punch, its stance type, three moments and the version's points at each. */
async function seedEvent(client: Client, clipId: string, setId: string, eventId: string, version: Case['version']) {
  await insertRow(client, 'pilot.calibration_annotation_events', {
    organization_id: ORG,
    event_id: eventId,
    annotation_set_id: setId,
    calibration_clip_id: clipId,
    clip_start_ms: CLIP_START_MS,
    clip_end_ms: CLIP_END_MS,
    event_class: 'punch',
    actor_track: 'red',
    start_ms: EV_START,
    end_ms: EV_END,
    contact_ms: EV_CONTACT,
    physical_hand: 'left',
    hand_role: 'lead',
    punch_type: 'lead_straight',
    target_zone: 'head',
    contact_result: 'clean_target_contact',
    visibility: 'clear',
    certainty: 'clear',
  });
  await insertRow(client, 'pilot.calibration_event_stance_labels', {
    organization_id: ORG,
    annotation_set_id: setId,
    event_id: eventId,
    stance_type: 'usa_boxing__classic',
  });
  for (const [slot, kind, observationMs] of [
    ['start', 'start', EV_START],
    ['middle', 'contact', EV_CONTACT],
    ['end', 'end', EV_END],
  ] as const) {
    const momentId = `${eventId}-${slot}`;
    await insertRow(client, 'pilot.calibration_body_moments', {
      organization_id: ORG,
      body_moment_id: momentId,
      annotation_set_id: setId,
      calibration_clip_id: clipId,
      event_id: eventId,
      event_start_ms: EV_START,
      event_end_ms: EV_END,
      moment_slot: slot,
      moment_kind: kind,
      observation_ms: observationMs,
      lead_side: 'orthodox',
      guard_type: 'usa_boxing__high_double_guard',
    });
    await client.query(
      `insert into pilot.calibration_body_points
         (organization_id, body_point_id, annotation_set_id, body_moment_id, point_code, state, x_norm, y_norm)
       select $1, $3 || '-' || code, $2, $3, code, 'placed', 0.5, 0.5 from unnest($4::text[]) as code`,
      [ORG, setId, momentId, BODY_POINTS_BY_VERSION[version]],
    );
  }
}

/** A clip, two submitted readings of it (set a left in progress if asked), an adjudication and a gold candidate. */
async function seedCase(client: Client, key: CaseKey, spec: Case): Promise<void> {
  const clipId = `clip-goldbody-${key}`;
  await insertRow(client, 'pilot.calibration_clips', {
    organization_id: ORG,
    calibration_clip_id: clipId,
    calibration_project_id: PROJECT,
    video_session_id: VIDEOS[spec.video],
    clip_code: `GB-${key}`,
    start_ms: CLIP_START_MS,
    end_ms: CLIP_END_MS,
    primary_sampling_reason: 'isolated_punch',
    created_by_account_id: ANNOTATOR_A,
  });
  for (const side of ['a', 'b'] as const) {
    await insertRow(client, 'pilot.calibration_annotation_sets', {
      organization_id: ORG,
      annotation_set_id: setOf(key, side),
      calibration_clip_id: clipId,
      annotator_account_id: side === 'a' ? ANNOTATOR_A : ANNOTATOR_B,
      ontology_version: spec.version,
      status: 'in_progress',
    });
    await seedEvent(client, clipId, setOf(key, side), eventOf(key, side), spec.version);
    if (side === 'b' || !spec.aInProgress) {
      await client.query(
        `update pilot.calibration_annotation_sets set status = 'submitted', submitted_at = now()
          where organization_id = $1 and annotation_set_id = $2`,
        [ORG, setOf(key, side)],
      );
    }
  }
  await insertRow(client, 'pilot.calibration_adjudications', {
    organization_id: ORG,
    adjudication_id: `adj-goldbody-${key}`,
    calibration_clip_id: clipId,
    annotation_set_id_a: setOf(key, 'a'),
    annotation_set_id_b: setOf(key, 'b'),
    source_event_id_a: eventOf(key, 'a'),
    source_event_id_b: eventOf(key, 'b'),
    resolution_type: spec.resolution,
    adjudicator_account_id: REVIEWER,
    ontology_version: spec.version,
  });
  await insertRow(client, 'pilot.calibration_gold_records', {
    organization_id: ORG,
    gold_record_id: goldOf(key),
    calibration_project_id: PROJECT,
    calibration_clip_id: clipId,
    video_session_id: VIDEOS[spec.video],
    ontology_version: spec.version,
    adjudication_id: `adj-goldbody-${key}`,
    adjudicator_account_id: REVIEWER,
    annotation_set_id_a: setOf(key, 'a'),
    annotation_set_id_b: setOf(key, 'b'),
    eligibility: 'TRAINING_ELIGIBLE',
  });
}

async function seed(client: Client): Promise<void> {
  for (const org of [HOME, ORG]) {
    await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
  }
  for (const account of [ANNOTATOR_A, ANNOTATOR_B, REVIEWER, PROMOTER]) {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
      [account, HOME],
    );
  }
  for (const [org, group] of [[ORG, GROUP], [HOME, HOME_GROUP]]) {
    await client.query(
      `insert into pilot.teach_boxer_groups (boxer_group_id, organization_id, group_number) values ($1, $2, 1)`,
      [group, org],
    );
  }
  // Teaching footage: one take confirmed adults-only, one not, and a video with no take.
  const adult = await seedCaptureTake(client, { organizationId: ORG, createdByAccountId: ANNOTATOR_A, suffix: 'a' });
  const unconfirmed = await seedCaptureTake(client, { organizationId: ORG, createdByAccountId: ANNOTATOR_A, suffix: 'b' });
  await client.query(`update pilot.capture_takes set adults_only_confirmed_at = now() where capture_take_id = $1`, [adult.captureTakeId]);
  for (const [videoId, take] of [
    [VIDEOS.adult, adult],
    [VIDEOS.unconfirmed, unconfirmed],
    [VIDEOS.noTake, null],
  ] as const) {
    await client.query(
      `insert into pilot.video_sessions
         (video_session_id, organization_id, uploaded_by_account_id, athlete_id, title,
          blob_path, file_name, file_size_bytes, mime_type, status, recording_session_id, capture_take_id)
       values ($1, $2, $3, null, 'Sparring', $4, 'g.mp4', 2048, 'video/mp4', 'ready', $5, $6)`,
      [videoId, ORG, ANNOTATOR_A, `p/${videoId}.mp4`, take?.recordingSessionId ?? null, take?.captureTakeId ?? null],
    );
  }
  await insertRow(client, 'pilot.calibration_projects', {
    organization_id: ORG,
    calibration_project_id: PROJECT,
    name: 'Gold body points study',
    ontology_version: V04,
    created_by_account_id: ANNOTATOR_A,
  });
  for (const [key, spec] of Object.entries(CASES) as Array<[CaseKey, Case]>) {
    await seedCase(client, key, spec);
  }
}

/** Promotion as gold.ts writes it: the named human, at now(). */
function promote(client: Client, key: CaseKey) {
  return client.query(
    `update pilot.calibration_gold_records set governance_state = 'gold', promoted_by_account_id = $3, promoted_at = now()
      where organization_id = $1 and gold_record_id = $2`,
    [ORG, goldOf(key), PROMOTER],
  );
}

/** The reading of a case's record from one side, naming that side's set and event unless told otherwise. */
function insertReading(client: Client, key: CaseKey, fromSet: string | null, overrides: Record<string, unknown> = {}) {
  const side = fromSet === 'b' ? 'b' : 'a';
  return insertRow(client, READINGS, {
    organization_id: ORG,
    gold_record_id: goldOf(key),
    from_set: fromSet,
    annotation_set_id: setOf(key, side),
    source_event_id: eventOf(key, side),
    ...overrides,
  });
}

/**
 * Promotes the case's record (unless told not to) and inserts its reading, in
 * one transaction that is always rolled back. The error, or the stored side.
 */
async function tryReading(
  client: Client,
  key: CaseKey,
  fromSet: string | null,
  { overrides = {}, promoteFirst = true }: { overrides?: Record<string, unknown>; promoteFirst?: boolean } = {},
): Promise<{ error: PgError | null; stored: string[] }> {
  await client.query('BEGIN');
  try {
    if (promoteFirst) await promote(client, key);
    const error = await errorOf(insertReading(client, key, fromSet, overrides));
    if (error) return { error, stored: [] };
    const { rows } = await client.query(`select from_set from ${READINGS} where organization_id = $1 and gold_record_id = $2`, [ORG, goldOf(key)]);
    return { error: null, stored: rows.map((row) => row.from_set as string) };
  } finally {
    await client.query('ROLLBACK');
  }
}

/** A committed reading of the accept_a record from side a, and a committed held-out boxer. */
async function commitReadingAndHeldOut(client: Client): Promise<void> {
  await client.query('BEGIN');
  await promote(client, 'accept_a');
  await insertReading(client, 'accept_a', 'a');
  await client.query('COMMIT');
  await client.query(`insert into ${HELDOUT} (organization_id, boxer_group_id) values ($1, $2)`, [ORG, GROUP]);
}

async function counts(client: Client): Promise<{ readings: number; heldout: number }> {
  const { rows } = await client.query(
    `select (select count(*)::int from ${READINGS}) as readings, (select count(*)::int from ${HELDOUT}) as heldout`,
  );
  return rows[0];
}

/** Everything this migration owns, as PostgreSQL holds it: both tables whole, and the two functions. */
async function ownPieces(client: Client) {
  const tables = [HELDOUT, READINGS];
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
        and tablename in ('teach_heldout_boxer_groups', 'calibration_gold_body_readings') order by 1`,
  );
  const triggers = await client.query(
    `select tgrelid::regclass::text as table_name, tgname, tgtype, tgenabled, tgfoid::regprocedure::text as fn
       from pg_trigger where tgrelid = any($1::text[]::regclass[]) and not tgisinternal order by 1, 2`,
    [tables],
  );
  const functions = await client.query(
    `select pg_get_functiondef(to_regprocedure(f)) as def
       from unnest(array['pilot.teach_heldout_boxer_groups_guard()', 'pilot.calibration_gold_body_readings_guard()']) f`,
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
  applyTakeMarks = (await nativeDynamicImport(pathToFileURL(TAKE_MARKS_RUNNER_PATH).href)).applyMigrationTransaction as Apply;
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
  test('it is applied after calibration-gold, the body-point rules and capture-take-marks', () => {
    const position = (file: string) => migrationFilesInOrder.indexOf(file);
    expect(position(MIGRATION_FILE)).toBeGreaterThan(-1);
    for (const earlier of [GOLD_FILE, BODY_POINT_RULES_FILE, TAKE_MARKS_FILE]) {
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

  test('the capture-take-marks runner, re-run after it in the `all` chain, still passes and changes nothing here', async () => {
    const client = await cloneOf(AFTER);
    try {
      const whole = await ownPieces(client);
      await applyTakeMarks(client, await fs.readFile(path.join(INFRA_DIR, TAKE_MARKS_FILE), 'utf8'));
      expect(await ownPieces(client)).toEqual(whole);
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
    expect(walked.tables.has('teach_heldout_boxer_groups')).toBe(true);
    expect(walked.tables.has('calibration_gold_body_readings')).toBe(true);
    for (const name of [
      'teach_heldout_boxer_groups_pkey',
      'teach_heldout_boxer_groups_organization_fk',
      'teach_heldout_boxer_groups_boxer_group_fk',
      'pilot_calibration_gold_body_readings_pkey',
      'pilot_calibration_gold_body_readings_from_set_check',
      'pilot_calibration_gold_body_readings_organization_fk',
      'pilot_calibration_gold_body_readings_record_fk',
      'pilot_calibration_gold_body_readings_event_fk',
    ]) {
      expect(walked.constraints.has(name)).toBe(true);
    }
  });

  test('the file creates only its own two tables, alters only them, and writes no row', () => {
    // Comments and string literals (error messages) are prose, not statements.
    const sql = migrationSql.toLowerCase().replace(/--.*$/gm, '').replace(/'(?:[^']|'')*'/g, "''");
    expect([...new Set(sql.match(/create table if not exists\s+[a-z_.]+/g))]).toEqual([
      'create table if not exists pilot.teach_heldout_boxer_groups',
      'create table if not exists pilot.calibration_gold_body_readings',
    ]);
    expect([...new Set(sql.match(/alter table\s+[a-z_.]+/g)?.map((m) => m.replace(/\s+/g, ' ')))]).toEqual([
      'alter table pilot.teach_heldout_boxer_groups',
      'alter table pilot.calibration_gold_body_readings',
    ]);
    expect(sql).not.toMatch(/\b(insert\s+into|update\s+pilot|delete\s+from|truncate|drop|grant|revoke)\b/);
    expect(sql).not.toMatch(/\b(begin|commit|rollback)\s*;/);
  });
});

describe('a gold reading is chosen as part of promotion', () => {
  const notNow = { code: '23514', message: 'CALIBRATION_GOLD_BODY_READING_NOT_PROMOTED_NOW' };

  test('promoted in the same transaction, it is admitted', async () => {
    const client = await cloneOf(AFTER);
    try {
      expect(await tryReading(client, 'accept_a', 'a')).toEqual({ error: null, stored: ['a'] });
    } finally {
      await client.end();
    }
  });

  test('a candidate, a record promoted in an earlier transaction and a record that does not exist are refused', async () => {
    const client = await cloneOf(AFTER);
    try {
      expect((await tryReading(client, 'accept_a', 'a', { promoteFirst: false })).error).toMatchObject(notNow);
      expect((await tryReading(client, 'accept_a', 'a', { promoteFirst: false, overrides: { gold_record_id: 'gold-goldbody-none' } })).error)
        .toMatchObject(notNow);
      await promote(client, 'accept_a');
      expect((await tryReading(client, 'accept_a', 'a', { promoteFirst: false })).error).toMatchObject(notNow);
    } finally {
      await client.end();
    }
  });
});

describe('the resolution names the side (7-Q1 A)', () => {
  const notAccepted = { code: '23514', message: 'CALIBRATION_GOLD_BODY_READING_SIDE_NOT_ACCEPTED' };

  test('accept_a allows a, accept_b allows b, and agreement allows either', async () => {
    const client = await cloneOf(AFTER);
    try {
      expect(await tryReading(client, 'accept_a', 'a')).toEqual({ error: null, stored: ['a'] });
      expect(await tryReading(client, 'accept_b', 'b')).toEqual({ error: null, stored: ['b'] });
      expect(await tryReading(client, 'agreement', 'a')).toEqual({ error: null, stored: ['a'] });
      expect(await tryReading(client, 'agreement', 'b')).toEqual({ error: null, stored: ['b'] });
    } finally {
      await client.end();
    }
  });

  test('the other side of an accept, and either side of a new value or an unresolvable, are refused', async () => {
    const client = await cloneOf(AFTER);
    try {
      expect((await tryReading(client, 'accept_a', 'b')).error).toMatchObject(notAccepted);
      expect((await tryReading(client, 'accept_b', 'a')).error).toMatchObject(notAccepted);
      for (const key of ['new_value', 'unresolvable'] as const) {
        for (const side of ['a', 'b']) {
          expect((await tryReading(client, key, side)).error).toMatchObject(notAccepted);
        }
      }
    } finally {
      await client.end();
    }
  });

  test('a reading that names no side, or a third one, is refused by the trigger before any column rule', async () => {
    const client = await cloneOf(AFTER);
    try {
      expect((await tryReading(client, 'agreement', null)).error).toMatchObject(notAccepted);
      expect((await tryReading(client, 'agreement', 'c')).error).toMatchObject(notAccepted);
    } finally {
      await client.end();
    }
  });
});

describe('the reading names that side, in the adjudication', () => {
  const notThatSide = { code: '23514', message: 'CALIBRATION_GOLD_BODY_READING_NOT_THAT_SIDE' };

  test('the other side\'s set, the other side\'s event, or both, are refused', async () => {
    const client = await cloneOf(AFTER);
    try {
      for (const overrides of [
        { annotation_set_id: setOf('accept_a', 'b'), source_event_id: eventOf('accept_a', 'b') },
        { annotation_set_id: setOf('accept_a', 'a'), source_event_id: eventOf('accept_a', 'b') },
        { annotation_set_id: setOf('accept_a', 'b'), source_event_id: eventOf('accept_a', 'a') },
        { annotation_set_id: setOf('accept_b', 'a'), source_event_id: eventOf('accept_b', 'a') },
      ]) {
        expect((await tryReading(client, 'accept_a', 'a', { overrides })).error).toMatchObject(notThatSide);
      }
      expect((await tryReading(client, 'agreement', 'b', { overrides: { annotation_set_id: setOf('agreement', 'a'), source_event_id: eventOf('agreement', 'a') } })).error)
        .toMatchObject(notThatSide);
    } finally {
      await client.end();
    }
  });
});

describe('the set holds body points: submitted at 0.4 or 0.5', () => {
  const notBodyPoints = { code: '23514', message: 'CALIBRATION_GOLD_BODY_READING_SET_NOT_SUBMITTED_WITH_BODY_POINTS' };

  test('a submitted 0.5 set is admitted', async () => {
    const client = await cloneOf(AFTER);
    try {
      expect(await tryReading(client, 'v05', 'a')).toEqual({ error: null, stored: ['a'] });
    } finally {
      await client.end();
    }
  });

  test('a submitted 0.3 set and a 0.4 set still in progress are refused', async () => {
    const client = await cloneOf(AFTER);
    try {
      expect((await tryReading(client, 'v03', 'a')).error).toMatchObject(notBodyPoints);
      expect((await tryReading(client, 'in_progress', 'a')).error).toMatchObject(notBodyPoints);
    } finally {
      await client.end();
    }
  });
});

describe('the take is confirmed adults-only (7-Q4 A)', () => {
  test('footage from an unconfirmed take, or from no take, is refused, and the refusal says only that', async () => {
    const client = await cloneOf(AFTER);
    try {
      for (const key of ['unconfirmed', 'no_take'] as const) {
        const { error } = await tryReading(client, key, 'a');
        expect(error).toMatchObject({ code: '23514', message: 'not confirmed adults-only' });
        expect(error?.detail).toBeUndefined();
        expect(error?.hint).toBeUndefined();
      }
    } finally {
      await client.end();
    }
  });
});

describe('once stored, final', () => {
  const final = { code: '23001', message: 'CALIBRATION_GOLD_BODY_READING_IS_FINAL' };
  const heldOutFinal = { code: '23001', message: 'TEACH_HELDOUT_BOXER_IS_FINAL' };

  test('a reading cannot be changed or deleted while its gym, record and event exist', async () => {
    const client = await cloneOf(AFTER);
    try {
      await commitReadingAndHeldOut(client);
      expect(await errorOf(client.query(`update ${READINGS} set from_set = 'b'`))).toMatchObject(final);
      expect(await errorOf(client.query(`update ${READINGS} set created_at = created_at`))).toMatchObject(final);
      expect(await errorOf(client.query(`delete from ${READINGS}`))).toMatchObject(final);
      expect(await counts(client)).toEqual({ readings: 1, heldout: 1 });
    } finally {
      await client.end();
    }
  });

  test('a held-out boxer is never put back (7-Q3 A): no change, no delete while the gym and the boxer exist', async () => {
    const client = await cloneOf(AFTER);
    try {
      await commitReadingAndHeldOut(client);
      expect(await errorOf(client.query(`update ${HELDOUT} set held_out_at = held_out_at`))).toMatchObject(heldOutFinal);
      expect(await errorOf(client.query(`delete from ${HELDOUT}`))).toMatchObject(heldOutFinal);
      expect(await errorOf(client.query(`insert into ${HELDOUT} (organization_id, boxer_group_id) values ($1, $2)`, [ORG, GROUP])))
        .toMatchObject({ code: '23505', constraint: 'teach_heldout_boxer_groups_pkey' });
      expect(await counts(client)).toEqual({ readings: 1, heldout: 1 });
    } finally {
      await client.end();
    }
  });

  test('a gym cannot hold out another gym\'s boxer', async () => {
    const client = await cloneOf(AFTER);
    try {
      expect(await errorOf(client.query(`insert into ${HELDOUT} (organization_id, boxer_group_id) values ($1, $2)`, [ORG, HOME_GROUP])))
        .toMatchObject({ code: '23503', constraint: 'teach_heldout_boxer_groups_boxer_group_fk' });
    } finally {
      await client.end();
    }
  });

  // Each guard admits a DELETE once any one row its keys point at is gone: the
  // form that lets every cascade through, in whatever order PostgreSQL runs it.
  // An UPDATE is refused whatever is gone: that rule does not wait on the
  // parents. Replica mode removes the one parent row alone, with no cascade and
  // no trigger.
  test.each([
    ['the gym', READINGS, `delete from pilot.organizations where organization_id = '${ORG}'`],
    ['the gold record', READINGS, `delete from pilot.calibration_gold_records where gold_record_id = 'gold-goldbody-accept_a'`],
    ['the event', READINGS, `delete from pilot.calibration_annotation_events where event_id = 'ev-goldbody-accept_a-a'`],
    ['the gym', HELDOUT, `delete from pilot.organizations where organization_id = '${ORG}'`],
    ['the boxer', HELDOUT, `delete from pilot.teach_boxer_groups where boxer_group_id = '${GROUP}'`],
  ])('with %s gone, a row of %s may be deleted, and still not changed', async (_parent, table, removeParent) => {
    const column = table === READINGS ? 'created_at' : 'held_out_at';
    const refusal = table === READINGS ? final : heldOutFinal;
    const client = await cloneOf(AFTER);
    try {
      await commitReadingAndHeldOut(client);
      await client.query('BEGIN');
      await client.query(`set local session_replication_role = replica`);
      expect((await client.query(removeParent)).rowCount).toBe(1);
      await client.query(`set local session_replication_role = origin`);
      await client.query('SAVEPOINT change');
      expect(await errorOf(client.query(`update ${table} set ${column} = ${column}`))).toMatchObject(refusal);
      await client.query('ROLLBACK TO SAVEPOINT change');
      expect((await client.query(`delete from ${table}`)).rowCount).toBe(1);
      await client.query('ROLLBACK');
    } finally {
      await client.end();
    }
  });
});

describe('no guard blocks a deletion', () => {
  test.each([
    ['the gym', `delete from pilot.organizations where organization_id = '${ORG}'`, { readings: 0, heldout: 0 }],
    ['the boxer', `delete from pilot.teach_boxer_groups where boxer_group_id = '${GROUP}'`, { readings: 1, heldout: 0 }],
    ['the source video', `delete from pilot.video_sessions where video_session_id = '${VIDEOS.adult}'`, { readings: 0, heldout: 1 }],
    ['the set', `delete from pilot.calibration_annotation_sets where annotation_set_id = 'set-goldbody-accept_a-a'`, { readings: 0, heldout: 1 }],
    ['the gold record', `delete from pilot.calibration_gold_records where gold_record_id = 'gold-goldbody-accept_a'`, { readings: 0, heldout: 1 }],
  ])('deleting %s removes its rows', async (_label, remove, left) => {
    const client = await cloneOf(AFTER);
    try {
      await commitReadingAndHeldOut(client);
      expect((await client.query(remove)).rowCount).toBe(1);
      expect(await counts(client)).toEqual(left);
    } finally {
      await client.end();
    }
  });

  // Hold-out works by take, so a held-out boxer is normally named by one. The
  // take's own key holds the boxer, as it does without this migration; once no
  // take names it, the boxer goes and its held-out row with it, and so does
  // everything with the gym.
  test('a held-out boxer a take names: the take\'s key holds it, not this guard, and with the gym everything goes', async () => {
    const client = await cloneOf(AFTER);
    try {
      await commitReadingAndHeldOut(client);
      const nameOnTake = (group: string | null) => client.query(
        `update pilot.capture_takes set fighter_1_boxer_group_id = $1
          where capture_take_id = (select capture_take_id from pilot.video_sessions where video_session_id = $2)`,
        [group, VIDEOS.adult],
      );
      expect((await nameOnTake(GROUP)).rowCount).toBe(1);
      const removeBoxer = `delete from pilot.teach_boxer_groups where boxer_group_id = '${GROUP}'`;
      expect(await errorOf(client.query(removeBoxer))).toMatchObject({ code: '23001', constraint: 'capture_takes_fighter_1_boxer_group_fk' });
      await client.query('BEGIN');
      await nameOnTake(null);
      expect((await client.query(removeBoxer)).rowCount).toBe(1);
      expect(await counts(client)).toEqual({ readings: 1, heldout: 0 });
      await client.query('ROLLBACK');
      expect((await client.query(`delete from pilot.organizations where organization_id = '${ORG}'`)).rowCount).toBe(1);
      expect(await counts(client)).toEqual({ readings: 0, heldout: 0 });
    } finally {
      await client.end();
    }
  });

  test('deleting the event removes the reading', async () => {
    const client = await cloneOf(AFTER);
    try {
      await commitReadingAndHeldOut(client);
      await client.query('BEGIN');
      // An event alone cannot be deleted while its set is submitted: the events
      // freeze and the stance-label, moment and point guards each refuse it, and
      // a reading's set is always submitted. It goes with its set (above). Set
      // those four tables' own triggers aside in this transaction, so the event
      // goes alone and it is this migration's guard and keys that are tried.
      for (const table of ['calibration_annotation_events', 'calibration_event_stance_labels', 'calibration_body_moments', 'calibration_body_points']) {
        await client.query(`alter table pilot.${table} disable trigger user`);
      }
      expect((await client.query(`delete from pilot.calibration_annotation_events where event_id = 'ev-goldbody-accept_a-a'`)).rowCount).toBe(1);
      expect(await counts(client)).toEqual({ readings: 0, heldout: 1 });
      await client.query('ROLLBACK');
    } finally {
      await client.end();
    }
  });
});

describe('re-running the migration', () => {
  // Every table this migration's keys point at or its guards read.
  const EXISTING = [
    'pilot.organizations',
    'pilot.teach_boxer_groups',
    'pilot.calibration_gold_records',
    'pilot.calibration_adjudications',
    'pilot.calibration_annotation_sets',
    'pilot.calibration_annotation_events',
    'pilot.video_sessions',
    'pilot.capture_takes',
  ];

  test('changes nothing: same rows, same shape', async () => {
    const client = await cloneOf(AFTER);
    try {
      await commitReadingAndHeldOut(client);
      const rows = await counts(client);
      const whole = await ownPieces(client);
      await applyMigrationTransaction(client, migrationSql);
      expect(await counts(client)).toEqual(rows);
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

  test.each([HELDOUT, READINGS])('behind ACCESS EXCLUSIVE on %s it gives up at the lock timeout and changes nothing', async (table) => {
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

  const removals: Array<[string, string, string]> = [
    ['the held-out table', `drop table ${HELDOUT}`, 'heldout_table_ready, heldout_columns_ready, heldout_constraints_ready, heldout_organization_key_ready, heldout_boxer_group_key_ready, heldout_guard_trigger_ready'],
    ['the held-out primary key', `alter table ${HELDOUT} drop constraint teach_heldout_boxer_groups_pkey`, 'heldout_constraints_ready'],
    ['the held-out gym key', `alter table ${HELDOUT} drop constraint teach_heldout_boxer_groups_organization_fk`, 'heldout_constraints_ready, heldout_organization_key_ready'],
    ['the held-out boxer key', `alter table ${HELDOUT} drop constraint teach_heldout_boxer_groups_boxer_group_fk`, 'heldout_constraints_ready, heldout_boxer_group_key_ready'],
    ['the held-out trigger', `drop trigger teach_heldout_boxer_groups_guard on ${HELDOUT}`, 'heldout_guard_trigger_ready'],
    ['the held-out guard', 'drop function pilot.teach_heldout_boxer_groups_guard() cascade', 'heldout_guard_function_ready, heldout_guard_trigger_ready'],
    ['the readings table', `drop table ${READINGS}`, 'readings_table_ready, readings_columns_ready, readings_constraints_ready, readings_organization_key_ready, readings_record_key_ready, readings_event_key_ready, readings_event_index_ready, readings_guard_trigger_ready'],
    ['the reading primary key', `alter table ${READINGS} drop constraint pilot_calibration_gold_body_readings_pkey`, 'readings_constraints_ready'],
    ['the side check', `alter table ${READINGS} drop constraint pilot_calibration_gold_body_readings_from_set_check`, 'readings_constraints_ready'],
    ['the reading gym key', `alter table ${READINGS} drop constraint pilot_calibration_gold_body_readings_organization_fk`, 'readings_constraints_ready, readings_organization_key_ready'],
    ['the record key', `alter table ${READINGS} drop constraint pilot_calibration_gold_body_readings_record_fk`, 'readings_constraints_ready, readings_record_key_ready'],
    ['the event key', `alter table ${READINGS} drop constraint pilot_calibration_gold_body_readings_event_fk`, 'readings_constraints_ready, readings_event_key_ready'],
    ['the event index', 'drop index pilot.idx_calibration_gold_body_readings_event', 'readings_event_index_ready'],
    ['the reading trigger', `drop trigger pilot_calibration_gold_body_readings_guard on ${READINGS}`, 'readings_guard_trigger_ready'],
    ['the reading guard', 'drop function pilot.calibration_gold_body_readings_guard() cascade', 'readings_guard_function_ready, readings_guard_trigger_ready'],
  ];

  test.each(removals)('puts back %s that went missing, which readiness names', async (_label, remove, named) => {
    const client = await cloneOf(AFTER);
    try {
      const whole = await ownPieces(client);
      await client.query(remove);
      await expect(readinessOnly(client)).rejects.toThrow(`CALIBRATION_GOLD_BODY_POINTS_NOT_READY: ${named}`);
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
      await expect(readinessOnly(client)).rejects.toThrow(`CALIBRATION_GOLD_BODY_POINTS_NOT_READY: ${ALL_KEYS.join(', ')}`);
    } finally {
      await client.end();
    }
  });

  test('a database without the gold records is refused, and the transaction is rolled back', async () => {
    const client = await cloneOf(BEFORE);
    try {
      await client.query('alter table pilot.calibration_gold_records rename to calibration_gold_records_gone');
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toThrow(/pilot\.calibration_gold_records, .* is missing/);
      expect((await client.query(`select to_regclass('${HELDOUT}') as t`)).rows).toEqual([{ t: null }]);
    } finally {
      await client.end();
    }
  });

  const H = HELDOUT;
  const R = READINGS;
  const readingsTrigger = (events: string, tail = 'execute function pilot.calibration_gold_body_readings_guard()') =>
    `drop trigger pilot_calibration_gold_body_readings_guard on ${R};
     create trigger pilot_calibration_gold_body_readings_guard before ${events} on ${R} for each row ${tail}`;
  const heldOutTrigger = (spec: string) =>
    `drop trigger teach_heldout_boxer_groups_guard on ${H};
     create trigger teach_heldout_boxer_groups_guard ${spec} on ${H} for each row execute function pilot.teach_heldout_boxer_groups_guard()`;
  const replaceKey = (table: string, name: string, definition: string) =>
    `alter table ${table} drop constraint ${name}; alter table ${table} add constraint ${name} ${definition}`;
  const replaceIndex = (definition: string) =>
    `drop index pilot.idx_calibration_gold_body_readings_event; create ${definition}`;
  const builtIn = (fn: string) =>
    `create or replace function ${fn}() returns trigger language internal as 'suppress_redundant_updates_trigger'`;

  // The boxer key's internal trigger on the boxer table: the one that cascades a boxer's deletion here.
  const disableBoxerKeyCascade = `do $disable$ begin
      execute (select format('alter table pilot.teach_boxer_groups disable trigger %I', g.tgname)
                 from pg_trigger g join pg_constraint k on k.oid = g.tgconstraint
                where k.conname = 'teach_heldout_boxer_groups_boxer_group_fk' and g.tgrelid = 'pilot.teach_boxer_groups'::regclass
                  and g.tgtype & 8 <> 0);
    end $disable$`;

  const loosened: Array<[string, string, string]> = [
    // The tables themselves: ordinary and logged, no row-level security, no rule, no inheritance, every key trigger on.
    [
      'the held-out table partitioned, with every piece in place',
      `drop table ${H};
       create table ${H} (organization_id text not null, boxer_group_id text not null, held_out_at timestamptz not null default now())
         partition by list (organization_id);
       alter table ${H} add constraint teach_heldout_boxer_groups_pkey primary key (organization_id, boxer_group_id),
         add constraint teach_heldout_boxer_groups_organization_fk foreign key (organization_id)
           references pilot.organizations(organization_id) on delete cascade,
         add constraint teach_heldout_boxer_groups_boxer_group_fk foreign key (organization_id, boxer_group_id)
           references pilot.teach_boxer_groups(organization_id, boxer_group_id) on delete cascade;
       create trigger teach_heldout_boxer_groups_guard before update or delete on ${H}
         for each row execute function pilot.teach_heldout_boxer_groups_guard()`,
      'heldout_table_ready',
    ],
    ['the readings table unlogged', `alter table ${R} set unlogged`, 'readings_table_ready'],
    ['row-level security on the held-out table', `alter table ${H} enable row level security`, 'heldout_table_ready'],
    ['a rule doing nothing instead of a held-out delete', `create rule goldbody_keep as on delete to ${H} do instead nothing`, 'heldout_table_ready'],
    ['a rule doing nothing instead of a reading insert', `create rule goldbody_keep as on insert to ${R} do instead nothing`, 'readings_table_ready'],
    ['a table inheriting from the readings table', `create table pilot.goldbody_readings_child () inherits (${R})`, 'readings_table_ready'],
    [
      'the held-out table inheriting from another',
      `create table pilot.goldbody_heldout_parent (organization_id text, boxer_group_id text); alter table ${H} inherit pilot.goldbody_heldout_parent`,
      'heldout_table_ready',
    ],
    [
      'the held-out key triggers disabled, the guard left on',
      `alter table ${H} disable trigger all; alter table ${H} enable trigger teach_heldout_boxer_groups_guard`,
      'heldout_table_ready',
    ],
    ['the boxer key\'s cascade on the boxer table disabled', disableBoxerKeyCascade, 'heldout_table_ready'],
    // Columns: exactly these, NOT NULL, typed, defaulted, under the default collation.
    ['a name column on the held-out table', `alter table ${H} add column boxer_name text`, 'heldout_columns_ready'],
    ['the held-out time made optional', `alter table ${H} alter column held_out_at drop not null`, 'heldout_columns_ready'],
    ['the held-out time without its default', `alter table ${H} alter column held_out_at drop default`, 'heldout_columns_ready'],
    ['the held-out time retyped', `alter table ${H} alter column held_out_at type timestamp`, 'heldout_columns_ready'],
    ['a reading column dropped', `alter table ${R} drop column created_at`, 'readings_columns_ready'],
    ['the side column under another collation', `alter table ${R} alter column from_set type text collate "C"`, 'readings_columns_ready'],
    // Constraints: exactly these, the primary key on its columns in order and not deferrable.
    ['a check added to the held-out table', `alter table ${H} add constraint teach_heldout_boxer_groups_extra check (held_out_at is not null)`, 'heldout_constraints_ready'],
    ['the held-out primary key made deferrable', replaceKey(H, 'teach_heldout_boxer_groups_pkey', 'primary key (organization_id, boxer_group_id) deferrable'), 'heldout_constraints_ready'],
    ['the held-out primary key in the other order', replaceKey(H, 'teach_heldout_boxer_groups_pkey', 'primary key (boxer_group_id, organization_id)'), 'heldout_constraints_ready'],
    ['the reading primary key made a plain unique', replaceKey(R, 'pilot_calibration_gold_body_readings_pkey', 'unique (organization_id, gold_record_id)'), 'readings_constraints_ready'],
    ['the side check admitting a third side', replaceKey(R, 'pilot_calibration_gold_body_readings_from_set_check', `check (from_set in ('a', 'b', 'c'))`), 'readings_constraints_ready'],
    ['the side check left NOT VALID', replaceKey(R, 'pilot_calibration_gold_body_readings_from_set_check', `check (from_set in ('a', 'b')) not valid`), 'readings_constraints_ready'],
    // Keys: these columns to the target's, cascading deletes and nothing else, MATCH SIMPLE, validated.
    ['the held-out gym key with no delete rule', replaceKey(H, 'teach_heldout_boxer_groups_organization_fk', 'foreign key (organization_id) references pilot.organizations(organization_id)'), 'heldout_organization_key_ready'],
    ['the held-out gym key made deferrable', replaceKey(H, 'teach_heldout_boxer_groups_organization_fk', 'foreign key (organization_id) references pilot.organizations(organization_id) on delete cascade deferrable'), 'heldout_organization_key_ready'],
    ['the held-out boxer key restricting', replaceKey(H, 'teach_heldout_boxer_groups_boxer_group_fk', 'foreign key (organization_id, boxer_group_id) references pilot.teach_boxer_groups(organization_id, boxer_group_id) on delete restrict'), 'heldout_boxer_group_key_ready'],
    ['the held-out boxer key left NOT VALID', replaceKey(H, 'teach_heldout_boxer_groups_boxer_group_fk', 'foreign key (organization_id, boxer_group_id) references pilot.teach_boxer_groups(organization_id, boxer_group_id) on delete cascade not valid'), 'heldout_boxer_group_key_ready'],
    [
      'the held-out boxer key pointing at another table',
      `create table pilot.goldbody_other_groups (organization_id text, boxer_group_id text, unique (organization_id, boxer_group_id));
       ${replaceKey(H, 'teach_heldout_boxer_groups_boxer_group_fk', 'foreign key (organization_id, boxer_group_id) references pilot.goldbody_other_groups(organization_id, boxer_group_id) on delete cascade')}`,
      'heldout_boxer_group_key_ready',
    ],
    [
      'the held-out boxer key from another column',
      `alter table ${H} add column other_group_id text;
       ${replaceKey(H, 'teach_heldout_boxer_groups_boxer_group_fk', 'foreign key (organization_id, other_group_id) references pilot.teach_boxer_groups(organization_id, boxer_group_id) on delete cascade')}`,
      'heldout_columns_ready, heldout_boxer_group_key_ready',
    ],
    [
      'the held-out boxer key to the target\'s columns crossed',
      `alter table pilot.teach_boxer_groups add constraint goldbody_crossed_unique unique (boxer_group_id, organization_id);
       ${replaceKey(H, 'teach_heldout_boxer_groups_boxer_group_fk', 'foreign key (organization_id, boxer_group_id) references pilot.teach_boxer_groups(boxer_group_id, organization_id) on delete cascade')}`,
      'heldout_boxer_group_key_ready',
    ],
    ['the reading gym key with no delete rule', replaceKey(R, 'pilot_calibration_gold_body_readings_organization_fk', 'foreign key (organization_id) references pilot.organizations(organization_id)'), 'readings_organization_key_ready'],
    ['the record key setting null', replaceKey(R, 'pilot_calibration_gold_body_readings_record_fk', 'foreign key (organization_id, gold_record_id) references pilot.calibration_gold_records(organization_id, gold_record_id) on delete set null'), 'readings_record_key_ready'],
    ['the record key cascading updates too', replaceKey(R, 'pilot_calibration_gold_body_readings_record_fk', 'foreign key (organization_id, gold_record_id) references pilot.calibration_gold_records(organization_id, gold_record_id) on delete cascade on update cascade'), 'readings_record_key_ready'],
    ['the event key restricting', replaceKey(R, 'pilot_calibration_gold_body_readings_event_fk', 'foreign key (organization_id, annotation_set_id, source_event_id) references pilot.calibration_annotation_events(organization_id, annotation_set_id, event_id) on delete restrict'), 'readings_event_key_ready'],
    ['the event key matching full', replaceKey(R, 'pilot_calibration_gold_body_readings_event_fk', 'foreign key (organization_id, annotation_set_id, source_event_id) references pilot.calibration_annotation_events(organization_id, annotation_set_id, event_id) match full on delete cascade'), 'readings_event_key_ready'],
    // The index the event key's cascade looks readings up by: plain btree, whole table, these columns.
    ['the event index made unique', replaceIndex(`unique index idx_calibration_gold_body_readings_event on ${R}(organization_id, annotation_set_id, source_event_id)`), 'readings_event_index_ready'],
    ['the event index partial', replaceIndex(`index idx_calibration_gold_body_readings_event on ${R}(organization_id, annotation_set_id, source_event_id) where from_set = 'a'`), 'readings_event_index_ready'],
    ['the event index in another order', replaceIndex(`index idx_calibration_gold_body_readings_event on ${R}(source_event_id, annotation_set_id, organization_id)`), 'readings_event_index_ready'],
    ['a BRIN event index', replaceIndex(`index idx_calibration_gold_body_readings_event on ${R} using brin (organization_id, annotation_set_id, source_event_id)`), 'readings_event_index_ready'],
    ['the event index under another collation', replaceIndex(`index idx_calibration_gold_body_readings_event on ${R}(organization_id collate "C", annotation_set_id, source_event_id)`), 'readings_event_index_ready'],
    ['an expression in the event index', replaceIndex(`index idx_calibration_gold_body_readings_event on ${R}(organization_id, annotation_set_id, lower(source_event_id))`), 'readings_event_index_ready'],
    // The same three names and three key collations as the real index, so only its expression gives it away.
    [
      'an expression in the event index, the column carried as INCLUDE',
      replaceIndex(`index idx_calibration_gold_body_readings_event on ${R}(organization_id, annotation_set_id, lower(source_event_id)) include (source_event_id)`),
      'readings_event_index_ready',
    ],
    // Functions: PL/pgSQL trigger functions.
    ['the held-out guard swapped for a built-in', builtIn('pilot.teach_heldout_boxer_groups_guard'), 'heldout_guard_function_ready'],
    ['the reading guard swapped for a built-in', builtIn('pilot.calibration_gold_body_readings_guard'), 'readings_guard_function_ready'],
    [
      'the reading guard made a plain function',
      `drop function pilot.calibration_gold_body_readings_guard() cascade;
       create function pilot.calibration_gold_body_readings_guard() returns void language plpgsql as $$ begin end $$`,
      'readings_guard_function_ready, readings_guard_trigger_ready',
    ],
    // Triggers: enabled, BEFORE, FOR EACH ROW, exactly these events, every column, no WHEN, no
    // argument, this function; and no other trigger on the table.
    ['the held-out trigger disabled', `alter table ${H} disable trigger teach_heldout_boxer_groups_guard`, 'heldout_guard_trigger_ready'],
    ['the held-out trigger on deletes only', heldOutTrigger('before delete'), 'heldout_guard_trigger_ready'],
    ['the held-out trigger after the change', heldOutTrigger('after update or delete'), 'heldout_guard_trigger_ready'],
    ['the held-out trigger on one column\'s updates', heldOutTrigger('before update of held_out_at or delete'), 'heldout_guard_trigger_ready'],
    ['the reading trigger firing on replicas only', `alter table ${R} enable replica trigger pilot_calibration_gold_body_readings_guard`, 'readings_guard_trigger_ready'],
    ['the reading trigger without INSERT', readingsTrigger('update or delete'), 'readings_guard_trigger_ready'],
    ['the reading trigger with a WHEN', readingsTrigger('insert or update or delete', 'when (pg_trigger_depth() < 5) execute function pilot.calibration_gold_body_readings_guard()'), 'readings_guard_trigger_ready'],
    ['the reading trigger passing an argument', readingsTrigger('insert or update or delete', `execute function pilot.calibration_gold_body_readings_guard('x')`), 'readings_guard_trigger_ready'],
    ['the reading trigger calling the held-out guard', readingsTrigger('insert or update or delete', 'execute function pilot.teach_heldout_boxer_groups_guard()'), 'readings_guard_trigger_ready'],
    [
      'a second trigger on the readings table',
      `create trigger goldbody_extra before insert on ${R} for each row execute function pilot.calibration_gold_body_readings_guard()`,
      'readings_guard_trigger_ready',
    ],
  ];

  test.each(loosened)('%s', async (_label, loosen, named) => {
    const client = await cloneOf(AFTER);
    try {
      await client.query(loosen);
      await expect(readinessOnly(client)).rejects.toThrow(`CALIBRATION_GOLD_BODY_POINTS_NOT_READY: ${named}`);
    } finally {
      await client.end();
    }
  });

  test('a trigger set to fire always, replicas included, is still ready', async () => {
    const client = await cloneOf(AFTER);
    try {
      await client.query(`alter table ${R} enable always trigger pilot_calibration_gold_body_readings_guard`);
      await client.query(`alter table ${H} enable always trigger teach_heldout_boxer_groups_guard`);
      await expect(readinessOnly(client)).resolves.toBeUndefined();
    } finally {
      await client.end();
    }
  });

  test('the side check printed here is the one the runner pins', async () => {
    const client = await cloneOf(AFTER);
    try {
      const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
      const { rows } = await client.query(
        `select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'pilot_calibration_gold_body_readings_from_set_check'`,
      );
      expect(rows).toEqual([{ def: runner.FROM_SET_CHECK_DEFINITION }]);
      expect(runner.FROM_SET_CHECK_DEFINITION).toBe("CHECK ((from_set = ANY (ARRAY['a'::text, 'b'::text])))");
    } finally {
      await client.end();
    }
  });
});
