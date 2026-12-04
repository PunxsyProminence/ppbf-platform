// Real PostgreSQL-backed suite for
// infra/azure/pilot_slice_postgres_composite_set_null_scope_migration.sql
// (lane CAPDEL; plan docs/current/CAPDEL_PLAN.md rows 3-7, App Overwatch's GO
// on PR #2438, comment 7420963897, condition 1: the calibration deletions are
// the gate for keys 6-7; narrowed by comment 7421660737: rows 1-2, the two
// video keys, stay open).
//
// Five composite foreign keys were declared ON DELETE SET NULL with no column
// list, so a delete of the row they point at tried to null organization_id
// (NOT NULL) as well and failed with 23502. The migration re-adds each as ON
// DELETE SET NULL (<pointer column>). The two video keys have the same defect
// and are left as they are, because a null capture_take_id is what makes a
// video Film Study media (OD-2026-09-28-006 ruling 1).
//
// THE MIGRATION IS TESTED ON THE SCHEMA IT WILL MEET: BEFORE is the base
// schema plus every migration ahead of this one in the apply workflow's own
// order (scripts/lib/full-schema.mjs), seeded with one row behind each key.
// AFTER is a copy of BEFORE with the migration applied THROUGH ITS RUNNER, so
// the readiness gate runs too. FULL is built by applyFullSchema, the path every
// other pg suite takes, to show the `all` list carries the migration.
//
// What needs a real database to prove:
// 1. On BEFORE each of the five deletes is refused with 23502 on
//    organization_id; on AFTER it succeeds, and the row that pointed at it
//    survives with only its pointer NULL. The two video deletes still fail on
//    AFTER, and the video still names its take.
// 2. An athlete delete (the statement the retention purge issues) with an
//    intervention execution linked to that athlete's decision: observed on
//    BEFORE, and it succeeds on AFTER.
// 3. Condition 1: the four calibration deletions (footage, clip, set,
//    organization) still remove a submitted set's events, and a single event
//    in a submitted set is still refused by the freeze.
// 4. The keys still keep rows inside one gym (and one annotator's set).
// 5. A re-run changes nothing and takes no lock on a pilot table; re-running
//    the three migrations that created the keys does not undo them.
// 6. The runner refuses a database where a key is unscoped, a look-alike, or
//    where a NOT NULL column was loosened or a pointer tightened.
// 7. Which tables the first apply holds ACCESS EXCLUSIVE until COMMIT, and that
//    its lock_timeout and statement_timeout end with its transaction.
// 8. Below PostgreSQL 15 the named refusal runs before PostgreSQL reads any
//    column list (simulated: the bound raised, one list broken).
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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-composite-set-null-scope-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const SCRIPTS_DIR = path.resolve(__dirname, '../../../scripts');
const RUNNER_PATH = path.join(SCRIPTS_DIR, 'pilot-apply-composite-set-null-scope-migration.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_composite_set_null_scope_migration.sql';

/** The migrations that created the five keys, and their runners. */
const CREATING = [
  ['pilot_slice_postgres_intervention_executions_migration.sql', 'pilot-apply-intervention-executions-migration.mjs'],
  ['pilot_slice_postgres_behavior_standards_migration.sql', 'pilot-apply-behavior-standards-migration.mjs'],
  ['pilot_slice_postgres_calibration_annotations_migration.sql', 'pilot-apply-calibration-annotations-migration.mjs'],
] as const;

const BEFORE = 'ppbf_test_capdel_before';
const AFTER = 'ppbf_test_capdel_after';
const FULL = 'ppbf_test_capdel_full';

const ORG = 'org-capdel-a';
const OTHER_ORG = 'org-capdel-b';
const COACH = 'acct-capdel-coach';
const OTHER_COACH = 'acct-capdel-coach-b';
const SECOND_ANNOTATOR = 'acct-capdel-annotator-2';
const ATHLETE = 'ATH-CAPDEL-1';
const OTHER_ATHLETE = 'ATH-CAPDEL-2';
const SESSION = 'rs-capdel-1';
const TAKE = 'take-capdel-1';
const SESSION_2 = 'rs-capdel-2';
const TAKE_2 = 'take-capdel-2';
const VIDEO_TAKE = 'vid-capdel-take';
const VIDEO_SESSION = 'vid-capdel-session';
const STUDY_VIDEO = 'vid-capdel-study';
const PROTOCOL = 'proto-capdel';
const EXEC_DECISION = 'exec-capdel-decision';
const EXEC_RUN = 'exec-capdel-run';
const RUN = 'run-capdel-1';
const STANDARD = 'std-capdel-1';
const RECOGNITION = 'rec-capdel-1';
const PROJECT = 'proj-capdel-1';
const V01 = 'boxing-ontology-0.1';
const CLIP_START_MS = 60_000;
const CLIP_END_MS = 72_000;

/** The five keys: [table, constraint, the one column SET NULL may null]. */
const KEYS = [
  ['pilot.intervention_executions', 'pilot_intervention_executions_decision_fk', 'decision_id'],
  ['pilot.intervention_executions', 'pilot_intervention_executions_session_run_fk', 'session_run_id'],
  ['pilot.recognitions', 'pilot_recognitions_standard_fk', 'standard_id'],
  ['pilot.calibration_annotation_events', 'pilot_calibration_events_counter_fk', 'counter_against_event_id'],
  ['pilot.calibration_annotation_events', 'pilot_calibration_events_defends_fk', 'defends_against_event_id'],
] as const;

/** Plan rows 1-2, left whole-key on purpose (the ACTIVE_WORK row "CAPDEL rows 1-2"). */
const OPEN_KEYS = [
  ['pilot.video_sessions', 'video_sessions_recording_session_fk'],
  ['pilot.video_sessions', 'video_sessions_capture_take_fk'],
] as const;

type Apply = (client: Client, sql: string) => Promise<void>;
type Template = typeof BEFORE | typeof AFTER | typeof FULL;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let migrationFilesInOrder: string[];
let applyMigrationTransaction: Apply;
let DECISION: string;
let databaseCount = 0;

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
  const name = `ppbf_test_capdel_${databaseCount}`;
  await asAdmin(async (admin) => {
    await admin.query(`drop database if exists ${name}`);
    await admin.query(`create database ${name} template ${template}`);
  });
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

async function withClone<T>(template: Template, work: (client: Client) => Promise<T>): Promise<T> {
  const client = await cloneOf(template);
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** The runner's transaction with no SQL to apply: readiness alone decides. */
function readinessOnly(client: Client): Promise<void> {
  return applyMigrationTransaction(client, 'select 1');
}

// ---------------------------------------------------------------------------
// Seed: one row behind each key, in gym ORG, plus a second gym.
// ---------------------------------------------------------------------------

async function addSessionAndTake(client: Client, org: string, session: string, take: string, code: string) {
  await client.query(
    `insert into pilot.recording_sessions
       (recording_session_id, organization_id, created_by_account_id, training_context, join_code, state)
     values ($1, $2, $3, 'heavy_bag', $4, 'closed')`,
    [session, org, org === ORG ? COACH : OTHER_COACH, code],
  );
  await client.query(
    `insert into pilot.capture_takes (capture_take_id, recording_session_id, organization_id, take_number, state)
     values ($1, $2, $3, 1, 'closed')`,
    [take, session, org],
  );
}

async function addVideo(client: Client, org: string, video: string, session: string | null, take: string | null) {
  await client.query(
    `insert into pilot.video_sessions
       (video_session_id, organization_id, uploaded_by_account_id, athlete_id, title,
        blob_path, file_name, file_size_bytes, mime_type, status,
        recording_session_id, capture_take_id)
     values ($1, $2, $3, null, 'Bag work', $4, 'r.mp4', 2048, 'video/mp4', 'ready', $5, $6)`,
    [video, org, org === ORG ? COACH : OTHER_COACH, `p/${video}.mp4`, session, take],
  );
}

async function addDecision(client: Client, org: string, athlete: string, account: string): Promise<string> {
  const result = await client.query<{ decision_id: string }>(
    `insert into pilot.shadow_decisions
       (organization_id, athlete_id, decision_text, expected_outcome, decided_by_account_id, decided_by_role)
     values ($1, $2, 'run the endurance block', 'round-3 holds', $3, 'coach')
     returning decision_id`,
    [org, athlete, account],
  );
  return result.rows[0].decision_id;
}

async function addExecution(
  client: Client,
  execution: string,
  links: { decision?: string | null; run?: string | null; athlete?: string },
) {
  await client.query(
    `insert into pilot.intervention_executions
       (organization_id, execution_id, lineage_id, athlete_id, protocol_id, protocol_version,
        recorded_by_account_id, decision_id, session_run_id)
     values ($1, $2, $2, $3, $4, 1, $5, $6, $7)`,
    [ORG, execution, links.athlete ?? ATHLETE, PROTOCOL, COACH, links.decision ?? null, links.run ?? null],
  );
}

/** A clip with one in-progress 0.1 set per annotator, written straight to the tables. */
async function clipWithSets(client: Client, annotators: string[], org = ORG, video = STUDY_VIDEO, project = PROJECT) {
  const clipId = randomUUID();
  await client.query(
    `insert into pilot.calibration_clips
       (organization_id, calibration_clip_id, calibration_project_id, video_session_id,
        athlete_id, clip_code, start_ms, end_ms, primary_sampling_reason, created_by_account_id)
     values ($1, $2, $3, $4, null, $5, $6, $7, 'isolated_punch', $8)`,
    [org, clipId, project, video, `C-${clipId.slice(0, 8)}`, CLIP_START_MS, CLIP_END_MS, COACH],
  );
  const sets: Array<{ org: string; setId: string; clipId: string }> = [];
  for (const annotator of annotators) {
    const setId = randomUUID();
    await client.query(
      `insert into pilot.calibration_annotation_sets
         (organization_id, annotation_set_id, calibration_clip_id, annotator_account_id, ontology_version, status, submitted_at)
       values ($1, $2, $3, $4, $5, 'in_progress', null)`,
      [org, setId, clipId, annotator, V01],
    );
    sets.push({ org, setId, clipId });
  }
  return sets;
}

type SetRef = { org: string; setId: string; clipId: string };

/** An event written straight to the table. Default: a landed punch by red. */
async function insertEvent(client: Client, set: SetRef, fields: Record<string, unknown> = {}): Promise<string> {
  const row: Record<string, unknown> = {
    organization_id: set.org,
    event_id: randomUUID(),
    annotation_set_id: set.setId,
    calibration_clip_id: set.clipId,
    clip_start_ms: CLIP_START_MS,
    clip_end_ms: CLIP_END_MS,
    event_class: 'punch',
    actor_track: 'red',
    start_ms: CLIP_START_MS + 1_000,
    end_ms: CLIP_START_MS + 1_400,
    contact_ms: CLIP_START_MS + 1_250,
    physical_hand: 'left',
    hand_role: 'lead',
    punch_type: 'lead_straight',
    target_zone: 'head',
    contact_result: 'clean_target_contact',
    visibility: 'clear',
    certainty: 'clear',
    ...fields,
  };
  const columns = Object.keys(row);
  await client.query(
    `insert into pilot.calibration_annotation_events (${columns.join(', ')})
     values (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
    Object.values(row),
  );
  return row.event_id as string;
}

function defenceAgainst(client: Client, set: SetRef, punchId: string): Promise<string> {
  return insertEvent(client, set, {
    event_class: 'defense',
    actor_track: 'blue',
    contact_ms: null,
    physical_hand: null,
    hand_role: null,
    punch_type: null,
    target_zone: null,
    contact_result: null,
    defense_type: 'slip',
    defends_against_event_id: punchId,
  });
}

function counterAgainst(client: Client, set: SetRef, punchId: string): Promise<string> {
  return insertEvent(client, set, {
    actor_track: 'blue',
    start_ms: CLIP_START_MS + 1_500,
    end_ms: CLIP_START_MS + 1_900,
    contact_ms: CLIP_START_MS + 1_700,
    counter_against_event_id: punchId,
  });
}

async function submit(client: Client, set: SetRef) {
  await client.query(
    `update pilot.calibration_annotation_sets set status = 'submitted', submitted_at = now()
      where organization_id = $1 and annotation_set_id = $2`,
    [set.org, set.setId],
  );
}

async function eventCount(client: Client, set: SetRef): Promise<number> {
  const result = await client.query<{ n: number }>(
    `select count(*)::int as n from pilot.calibration_annotation_events
      where organization_id = $1 and annotation_set_id = $2`,
    [set.org, set.setId],
  );
  return result.rows[0].n;
}

async function seed(client: Client): Promise<void> {
  for (const org of [ORG, OTHER_ORG]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [org],
    );
  }
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'coach', $4, 'microsoft'), ($2, 'coach', $4, 'microsoft'), ($3, 'coach', $5, 'microsoft')`,
    [COACH, SECOND_ANNOTATOR, OTHER_COACH, ORG, OTHER_ORG],
  );
  const athlete = `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, $2, '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`;
  await client.query(athlete, [ORG, ATHLETE, COACH]);
  await client.query(athlete, [ORG, OTHER_ATHLETE, COACH]);
  await client.query(athlete, [OTHER_ORG, ATHLETE, OTHER_COACH]);

  // The two open video keys (plan rows 1-2): one take linked by a video; a
  // second session whose take and video link it. STUDY_VIDEO, also on a take,
  // is the footage keys 6-7's calibration clips are cut from.
  await addSessionAndTake(client, ORG, SESSION, TAKE, 'CAPDEL1');
  await addSessionAndTake(client, ORG, SESSION_2, TAKE_2, 'CAPDEL2');
  await addVideo(client, ORG, VIDEO_TAKE, SESSION, TAKE);
  await addVideo(client, ORG, VIDEO_SESSION, SESSION_2, TAKE_2);
  await addVideo(client, ORG, STUDY_VIDEO, SESSION, TAKE);

  // Keys 3-4: an execution linked to a decision, another to a session-script run.
  await client.query(
    `insert into pilot.intervention_protocols
       (organization_id, protocol_id, lineage_id, title, target_problem, hypothesis, intervention_description, expected_outcome, created_by_account_id)
     values ($1, $2, $2, 't', 'p', 'h', 'd', 'o', $3)`,
    [ORG, PROTOCOL, COACH],
  );
  DECISION = await addDecision(client, ORG, ATHLETE, COACH);
  await client.query(
    `insert into pilot.session_script_runs
       (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on, run_state, started_at, ended_at)
     values ($1, $2, null, null, $3, current_date, 'completed', now() - interval '1 hour', now())`,
    [ORG, RUN, COACH],
  );
  await addExecution(client, EXEC_DECISION, { decision: DECISION });
  await addExecution(client, EXEC_RUN, { run: RUN });

  // Key 5: a recognition naming a posted standard.
  await client.query(
    `insert into pilot.behavior_standards (organization_id, standard_id, standard_name, recognition_kind, created_by_account_id)
     values ($1, $2, 'Reset after frustration', 'took_the_correction', $3)`,
    [ORG, STANDARD, COACH],
  );
  await client.query(
    `insert into pilot.recognitions (organization_id, recognition_id, athlete_id, coach_account_id, coach_display_name, kind, standard_id)
     values ($1, $2, $3, $4, 'Coach', 'took_the_correction', $5)`,
    [ORG, RECOGNITION, ATHLETE, COACH, STANDARD],
  );

  // Keys 6-7: a calibration project on the study video.
  await client.query(
    `insert into pilot.calibration_projects
       (organization_id, calibration_project_id, name, ontology_version, status, created_by_account_id)
     values ($1, $2, 'CAPDEL study', $3, 'draft', $4)`,
    [ORG, PROJECT, V01, COACH],
  );
}

/** One row of `table` by its key column, every column as text. */
async function rowOf(client: Client, table: string, keyColumn: string, key: string) {
  const result = await client.query(`select * from ${table} where ${keyColumn} = $1`, [key]);
  return result.rows[0] ?? null;
}

/** The five keys and the two open ones as the catalog holds them: oid and full definition. */
async function keyShapes(client: Client) {
  const shapes: Record<string, { oid: number; def: string }> = {};
  for (const [table, name] of [...KEYS, ...OPEN_KEYS]) {
    const result = await client.query<{ oid: number; def: string }>(
      `select oid::int as oid, pg_get_constraintdef(oid) as def from pg_constraint
        where conname = $1 and conrelid = to_regclass($2)`,
      [name, table],
    );
    shapes[name] = result.rows[0];
  }
  return shapes;
}

// ---------------------------------------------------------------------------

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
    for (const name of [AFTER, BEFORE, FULL]) await admin.query(`drop database if exists ${name}`);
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
  test('after every migration that creates the five keys, and applyFullSchema carries it', async () => {
    const position = (file: string) => migrationFilesInOrder.indexOf(file);
    expect(position(MIGRATION_FILE)).toBeGreaterThan(-1);
    for (const [file] of CREATING) {
      expect(position(file)).toBeGreaterThan(-1);
      expect(position(file)).toBeLessThan(position(MIGRATION_FILE));
    }
    await withClone(FULL, async (full) => {
      await expect(readinessOnly(full)).resolves.toBeUndefined();
    });
  });

  test('BEFORE holds the five keys in the whole-key shape; AFTER, each scoped to its pointer alone, the two open ones untouched', async () => {
    const shapeOf = async (client: Client) => {
      const out: Record<string, string[] | null> = {};
      for (const [table, name] of [...KEYS, ...OPEN_KEYS]) {
        const result = await client.query<{ cols: string[] | null }>(
          `select (select array_agg(a.attname::text order by a.attnum) from pg_attribute a
                    where a.attrelid = c.conrelid and a.attnum = any(c.confdelsetcols)) as cols
             from pg_constraint c
            where c.conname = $1 and c.conrelid = to_regclass($2) and c.confdeltype = 'n'`,
          [name, table],
        );
        expect(result.rows).toHaveLength(1);
        out[name] = result.rows[0].cols;
      }
      return out;
    };
    const open = Object.fromEntries(OPEN_KEYS.map(([, name]) => [name, null]));
    await withClone(BEFORE, async (before) => {
      expect(await shapeOf(before)).toEqual({ ...Object.fromEntries(KEYS.map(([, name]) => [name, null])), ...open });
    });
    await withClone(AFTER, async (after) => {
      expect(await shapeOf(after)).toEqual({ ...Object.fromEntries(KEYS.map(([, name, pointer]) => [name, [pointer]])), ...open });
    });
  });
});

describe('the five deletes: refused before, allowed after with only the pointer cleared', () => {
  const notNull = { code: '23502', column: 'organization_id' };

  test('rows 1-2, left open: a take or a filming session a video links is still refused, and the video still names its take', async () => {
    // Clearing only the pointer would make this teaching footage Film Study
    // media (a null capture_take_id; OD-2026-09-28-006 ruling 1), so the
    // delete keeps failing until the ACTIVE_WORK row "CAPDEL rows 1-2" is built.
    for (const template of [BEFORE, AFTER] as const) {
      await withClone(template, async (client) => {
        const videos = async () => [
          await rowOf(client, 'pilot.video_sessions', 'video_session_id', VIDEO_TAKE),
          await rowOf(client, 'pilot.video_sessions', 'video_session_id', VIDEO_SESSION),
        ];
        const was = await videos();
        expect(was.map((v) => v.capture_take_id)).toEqual([TAKE, TAKE_2]);
        await expect(client.query('delete from pilot.capture_takes where capture_take_id = $1', [TAKE]))
          .rejects.toMatchObject(notNull);
        await expect(client.query('delete from pilot.recording_sessions where recording_session_id = $1', [SESSION_2]))
          .rejects.toMatchObject(notNull);
        expect(await videos()).toEqual(was);
      });
    }
  });

  test('3. a decision an execution links', async () => {
    const remove = (c: Client) => c.query('delete from pilot.shadow_decisions where decision_id = $1', [DECISION]);
    await withClone(BEFORE, async (before) => {
      await expect(remove(before)).rejects.toMatchObject(notNull);
    });
    await withClone(AFTER, async (after) => {
      const was = await rowOf(after, 'pilot.intervention_executions', 'execution_id', EXEC_DECISION);
      await remove(after);
      expect(await rowOf(after, 'pilot.intervention_executions', 'execution_id', EXEC_DECISION)).toEqual({ ...was, decision_id: null });
    });
  });

  test('4. a session-script run an execution links', async () => {
    const remove = (c: Client) => c.query('delete from pilot.session_script_runs where run_id = $1', [RUN]);
    await withClone(BEFORE, async (before) => {
      await expect(remove(before)).rejects.toMatchObject(notNull);
    });
    await withClone(AFTER, async (after) => {
      const was = await rowOf(after, 'pilot.intervention_executions', 'execution_id', EXEC_RUN);
      await remove(after);
      expect(await rowOf(after, 'pilot.intervention_executions', 'execution_id', EXEC_RUN)).toEqual({ ...was, session_run_id: null });
    });
  });

  test('5. a standard a recognition names', async () => {
    const remove = (c: Client) => c.query('delete from pilot.behavior_standards where standard_id = $1', [STANDARD]);
    await withClone(BEFORE, async (before) => {
      await expect(remove(before)).rejects.toMatchObject(notNull);
    });
    await withClone(AFTER, async (after) => {
      const was = await rowOf(after, 'pilot.recognitions', 'recognition_id', RECOGNITION);
      await remove(after);
      expect(await rowOf(after, 'pilot.recognitions', 'recognition_id', RECOGNITION)).toEqual({ ...was, standard_id: null });
    });
  });

  test.each([
    ['6. a punch another event counters', counterAgainst, 'counter_against_event_id'],
    ['7. a punch a defence defends', defenceAgainst, 'defends_against_event_id'],
  ] as const)('%s, in an in-progress set', async (_label, relate, pointer) => {
    const attempt = async (client: Client) => {
      const [set] = await clipWithSets(client, [COACH]);
      const punch = await insertEvent(client, set);
      const related = await relate(client, set, punch);
      const was = await rowOf(client, 'pilot.calibration_annotation_events', 'event_id', related);
      // The statement deleteAnnotationEvent issues (calibration/annotations.ts).
      await client.query(
        `delete from pilot.calibration_annotation_events
          where organization_id = $1 and annotation_set_id = $2 and event_id = $3 returning event_id`,
        [set.org, set.setId, punch],
      );
      return { was, now: await rowOf(client, 'pilot.calibration_annotation_events', 'event_id', related) };
    };
    await withClone(BEFORE, async (before) => {
      await expect(attempt(before)).rejects.toMatchObject(notNull);
    });
    await withClone(AFTER, async (after) => {
      const { was, now } = await attempt(after);
      expect(was[pointer]).not.toBeNull();
      expect(now).toEqual({ ...was, [pointer]: null });
    });
  });
});

describe('an athlete delete with an execution linked to that athlete\'s decision', () => {
  // `delete from pilot.athletes`, the statement the retention purge issues
  // (scripts/pilot-cleanup-deleted-data.mjs). Both the decision and the
  // execution cascade from the athlete; whether the decision's SET NULL
  // reaches the execution before its own cascade removes it is decided by
  // PostgreSQL's trigger order, which the source does not show.
  async function purge(client: Client): Promise<{ ok: true } | { ok: false; code: string; column?: string }> {
    const decision = await addDecision(client, ORG, OTHER_ATHLETE, COACH);
    await addExecution(client, 'exec-capdel-purge', { decision, athlete: OTHER_ATHLETE });
    try {
      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, OTHER_ATHLETE]);
      return { ok: true };
    } catch (error) {
      const e = error as { code: string; column?: string };
      return { ok: false, code: e.code, column: e.column };
    }
  }

  test('on AFTER it succeeds and takes both rows with it; BEFORE is recorded, not asserted', async () => {
    const before = await withClone(BEFORE, purge);
    // Printed for the PR body (App Overwatch's condition 2: record it, whichever way it goes).
    process.stdout.write(`CAPDEL athlete delete on BEFORE: ${JSON.stringify(before)}
`);
    expect([true, false]).toContain(before.ok);
    await withClone(AFTER, async (after) => {
      await expect(purge(after)).resolves.toEqual({ ok: true });
      const left = await after.query(
        `select (select count(*)::int from pilot.intervention_executions where execution_id = 'exec-capdel-purge') as executions,
                (select count(*)::int from pilot.shadow_decisions where athlete_id = $1 and organization_id = $2) as decisions`,
        [OTHER_ATHLETE, ORG],
      );
      expect(left.rows[0]).toEqual({ executions: 0, decisions: 0 });
    });
  });
});

describe('condition 1: the calibration freeze and the cascades are unchanged', () => {
  async function submittedPair(client: Client, options: { org?: string; video?: string; project?: string } = {}) {
    const [set] = await clipWithSets(client, [COACH], options.org, options.video, options.project);
    const punch = await insertEvent(client, set);
    await defenceAgainst(client, set, punch);
    await counterAgainst(client, set, punch);
    await submit(client, set);
    return set;
  }

  test.each([BEFORE, AFTER] as const)('%s: deleting the clip, the set, the footage or the organization removes a submitted set\'s events', async (template) => {
    await withClone(template, async (client) => {
      const byClip = await submittedPair(client);
      await client.query('delete from pilot.calibration_clips where organization_id = $1 and calibration_clip_id = $2', [ORG, byClip.clipId]);
      expect(await eventCount(client, byClip)).toBe(0);

      const bySet = await submittedPair(client);
      await client.query('delete from pilot.calibration_annotation_sets where organization_id = $1 and annotation_set_id = $2', [ORG, bySet.setId]);
      expect(await eventCount(client, bySet)).toBe(0);

      const doomedVideo = `vid-capdel-doomed-${randomUUID().slice(0, 8)}`;
      await addVideo(client, ORG, doomedVideo, SESSION, TAKE);
      const byFootage = await submittedPair(client, { video: doomedVideo });
      await client.query('delete from pilot.video_sessions where video_session_id = $1', [doomedVideo]);
      expect(await eventCount(client, byFootage)).toBe(0);

      // A gym of its own, so nothing else of the seed holds it. Accounts do
      // not cascade from organizations (base schema), so its study names
      // this suite's coach, as calibrationEventsFreezeOldParent.pg.test.ts does.
      const doomedOrg = `org-capdel-doomed-${randomUUID().slice(0, 8)}`;
      await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [doomedOrg]);
      await addVideo(client, doomedOrg, `vid-${doomedOrg}`, null, null);
      await client.query(
        `insert into pilot.calibration_projects (organization_id, calibration_project_id, name, ontology_version, status, created_by_account_id)
         values ($1, $2, 'Doomed study', $3, 'draft', $4)`,
        [doomedOrg, `proj-${doomedOrg}`, V01, COACH],
      );
      const byOrg = await submittedPair(client, { org: doomedOrg, video: `vid-${doomedOrg}`, project: `proj-${doomedOrg}` });
      await client.query('delete from pilot.organizations where organization_id = $1', [doomedOrg]);
      expect(await eventCount(client, byOrg)).toBe(0);
    });
  });

  test.each([BEFORE, AFTER] as const)('%s: a single event in a submitted set is still refused, and nothing moves', async (template) => {
    await withClone(template, async (client) => {
      const [set] = await clipWithSets(client, [COACH]);
      const punch = await insertEvent(client, set);
      const defence = await defenceAgainst(client, set, punch);
      await submit(client, set);
      await expect(
        client.query('delete from pilot.calibration_annotation_events where organization_id = $1 and event_id = $2', [ORG, punch]),
      ).rejects.toThrow(/CALIBRATION_ANNOTATION_SET_SUBMITTED/);
      expect(await eventCount(client, set)).toBe(2);
      expect((await rowOf(client, 'pilot.calibration_annotation_events', 'event_id', defence)).defends_against_event_id).toBe(punch);
    });
  });
});

describe('the keys still keep rows inside one gym and one set', () => {
  const foreignKey = (constraint: string) => ({ code: '23503', constraint });

  test('an execution naming another gym\'s decision or run, a recognition naming another gym\'s standard, a defence or counter naming another annotator\'s punch', async () => {
    await withClone(AFTER, async (after) => {
      const otherDecision = await addDecision(after, OTHER_ORG, ATHLETE, OTHER_COACH);
      await expect(addExecution(after, 'exec-capdel-cross', { decision: otherDecision }))
        .rejects.toMatchObject(foreignKey('pilot_intervention_executions_decision_fk'));
      // A run and a standard that exist, in the other gym.
      await after.query(
        `insert into pilot.session_script_runs
           (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on, run_state, started_at, ended_at)
         values ($1, 'run-capdel-other', null, null, $2, current_date, 'completed', now() - interval '1 hour', now())`,
        [OTHER_ORG, OTHER_COACH],
      );
      await after.query(
        `insert into pilot.behavior_standards (organization_id, standard_id, standard_name, recognition_kind, created_by_account_id)
         values ($1, 'std-capdel-other', 'Other gym standard', 'good_partner', $2)`,
        [OTHER_ORG, OTHER_COACH],
      );
      await expect(addExecution(after, 'exec-capdel-cross-2', { run: 'run-capdel-other' }))
        .rejects.toMatchObject(foreignKey('pilot_intervention_executions_session_run_fk'));
      await expect(after.query(
        `insert into pilot.recognitions (organization_id, recognition_id, athlete_id, coach_account_id, coach_display_name, kind, standard_id)
         values ($1, 'rec-capdel-cross', $2, $3, 'Coach', 'good_partner', 'std-capdel-other')`,
        [ORG, ATHLETE, COACH],
      )).rejects.toMatchObject(foreignKey('pilot_recognitions_standard_fk'));

      const [mine, theirs] = await clipWithSets(after, [COACH, SECOND_ANNOTATOR]);
      const theirPunch = await insertEvent(after, theirs);
      await expect(defenceAgainst(after, mine, theirPunch)).rejects.toMatchObject(foreignKey('pilot_calibration_events_defends_fk'));
      await expect(counterAgainst(after, mine, theirPunch)).rejects.toMatchObject(foreignKey('pilot_calibration_events_counter_fk'));
    });
  });
});

describe('re-running', () => {
  test('the migration again changes nothing, and holds no lock on any pilot table', async () => {
    await withClone(AFTER, async (client) => {
      const shapes = await keyShapes(client);
      await client.query('BEGIN');
      try {
        await client.query(migrationSql);
        const held = await client.query(
          `select c.relname, l.mode from pg_locks l join pg_class c on c.oid = l.relation
            where l.pid = pg_backend_pid() and c.relnamespace = 'pilot'::regnamespace
            order by 1, 2`,
        );
        expect(held.rows).toEqual([]);
      } finally {
        await client.query('ROLLBACK');
      }
      await applyMigrationTransaction(client, migrationSql);
      expect(await keyShapes(client)).toEqual(shapes);
      // Both timeouts were set local to the runner's transaction.
      expect((await client.query('show lock_timeout')).rows[0].lock_timeout).toBe('0');
      expect((await client.query('show statement_timeout')).rows[0].statement_timeout).toBe('0');
    });
  });

  test('the three migrations that created the keys, through their own runners, leave every key scoped', async () => {
    await withClone(AFTER, async (client) => {
      const shapes = await keyShapes(client);
      for (const [file, runner] of CREATING) {
        const apply = (await nativeDynamicImport(pathToFileURL(path.join(SCRIPTS_DIR, runner)).href))
          .applyMigrationTransaction as Apply;
        await apply(client, await fs.readFile(path.join(INFRA_DIR, file), 'utf8'));
      }
      expect(await keyShapes(client)).toEqual(shapes);
      await expect(readinessOnly(client)).resolves.toBeUndefined();
    });
  });
});

describe('the first apply', () => {
  test('holds ACCESS EXCLUSIVE until COMMIT on each table that holds a key and each table a key points at', async () => {
    // Dropping a foreign key locks the table it points at as well (PostgreSQL's
    // RemoveTriggerById). The runner's comment and the PR body name this list.
    await withClone(BEFORE, async (client) => {
      await client.query('BEGIN');
      try {
        await client.query(migrationSql);
        const held = await client.query<{ relname: string }>(
          `select distinct c.relname from pg_locks l join pg_class c on c.oid = l.relation
            where l.pid = pg_backend_pid() and c.relnamespace = 'pilot'::regnamespace
              and c.relkind = 'r' and l.mode = 'AccessExclusiveLock'
            order by 1`,
        );
        expect(held.rows.map((r) => r.relname)).toEqual([
          'behavior_standards',
          'calibration_annotation_events',
          'intervention_executions',
          'recognitions',
          'session_script_runs',
          'shadow_decisions',
        ]);
      } finally {
        await client.query('ROLLBACK');
      }
    });
  });

  test('below PostgreSQL 15 the named refusal runs before PostgreSQL reads a column list', async () => {
    // Simulated on this server: the bound is raised past any real version and
    // one column list is broken, as `set null (` reads to an older parser.
    const swap = (text: string, from: string, to: string) => {
      expect(text.split(from)).toHaveLength(2);
      return text.replace(from, to);
    };
    const broken = swap(migrationSql, 'on delete set null (decision_id)', 'on delete set null (,)');
    const oldServer = swap(broken, "current_setting('server_version_num')::int < 150000", "current_setting('server_version_num')::int < 999999");
    await withClone(BEFORE, async (client) => {
      // Control: the broken list on its own is a syntax error.
      await expect(applyMigrationTransaction(client, broken)).rejects.toMatchObject({ code: '42601' });
      await expect(applyMigrationTransaction(client, oldServer))
        .rejects.toThrow(/^COMPOSITE_SET_NULL_SCOPE_REQUIRES_PG15: server_version_num is \d+, .*Nothing was changed\.$/);
      const scoped = await client.query<{ n: number }>(
        `select count(*)::int as n from pg_constraint where confdelsetcols is not null and conname = any($1::text[])`,
        [KEYS.map(([, name]) => name)],
      );
      expect(scoped.rows[0].n).toBe(0);
    });
  });
});

describe('the runner refuses', () => {
  test('a database the migration has not reached, naming every unscoped key', async () => {
    await withClone(BEFORE, async (before) => {
      await expect(readinessOnly(before)).rejects.toThrow(
        'COMPOSITE_SET_NULL_SCOPE_NOT_READY: execution_decision_scoped, execution_session_run_scoped, '
        + 'recognition_standard_scoped, calibration_counter_scoped, calibration_defends_scoped',
      );
    });
  });

  test('a look-alike key under the same name, which the migration leaves alone', async () => {
    await withClone(BEFORE, async (client) => {
      await client.query('alter table pilot.recognitions drop constraint pilot_recognitions_standard_fk');
      await client.query(
        `alter table pilot.recognitions add constraint pilot_recognitions_standard_fk
           foreign key (organization_id, standard_id) references pilot.behavior_standards(organization_id, standard_id)
           on delete cascade`,
      );
      await expect(applyMigrationTransaction(client, migrationSql))
        .rejects.toThrow('COMPOSITE_SET_NULL_SCOPE_NOT_READY: recognition_standard_scoped');
      // Rolled back: the other four are still in the whole-key shape.
      const scoped = await client.query<{ n: number }>(
        `select count(*)::int as n from pg_constraint where confdelsetcols is not null
            and conname = any($1::text[])`,
        [KEYS.map(([, name]) => name)],
      );
      expect(scoped.rows[0].n).toBe(0);
    });
  });

  test('organization_id made nullable, the wrong fix for 23502', async () => {
    await withClone(AFTER, async (client) => {
      // organization_id is in each of the five tables' primary key, so it can
      // only lose NOT NULL once that key is gone; recognitions' key is the one
      // nothing points at.
      await client.query('alter table pilot.recognitions drop constraint pilot_recognitions_pkey');
      await client.query('alter table pilot.recognitions alter column organization_id drop not null');
      await expect(readinessOnly(client)).rejects.toThrow('COMPOSITE_SET_NULL_SCOPE_NOT_READY: recognition_standard_columns');
    });
  });

  test('annotation_set_id made nullable, or a pointer made NOT NULL', async () => {
    await withClone(AFTER, async (client) => {
      await client.query('alter table pilot.calibration_annotation_events alter column annotation_set_id drop not null');
      await expect(readinessOnly(client))
        .rejects.toThrow('COMPOSITE_SET_NULL_SCOPE_NOT_READY: calibration_counter_columns, calibration_defends_columns');
    });
    await withClone(AFTER, async (client) => {
      await client.query('alter table pilot.recognitions alter column standard_id set not null');
      await expect(readinessOnly(client)).rejects.toThrow('COMPOSITE_SET_NULL_SCOPE_NOT_READY: recognition_standard_columns');
    });
  });
});
