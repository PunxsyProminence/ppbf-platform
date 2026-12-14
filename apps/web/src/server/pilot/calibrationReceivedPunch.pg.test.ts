// Real PostgreSQL-backed test for the received punch (plan PR #2350, RP-1b;
// OD-2026-12-02-005 item 5).
//
// Every claim here is database behaviour, because every rule lives in the
// database:
//
//   * only a boxing-ontology-0.5 set holds a received punch
//   * a received punch made contact: one of the four contact results, a zone
//     that is not 'none', a contact time, and no punch or defence fields
//   * the punch and defence shapes are calibration-annotations' own, plus "no
//     link"
//   * the link names a punch that made contact, by the other fighter, in the
//     same set; one received event per punch; the results need not match
//   * a linked punch keeps what made the link true; deleting it clears the
//     link and keeps the received event
//   * a received event takes body points under the 0.5 rules unchanged
//   * the freeze holds, and deleting footage, clip, set or organization still
//     removes everything
//   * two writers wait for each other instead of passing unseen
//   * every vocabulary in the SQL is exactly the ontology.ts array
//   * the runner refuses a database the migration has not reached, one whose
//     body-point guards do not know 0.5, and any one piece missing; re-running
//     this or any earlier calibration migration changes nothing
//
// Spins up the same disposable, local-only embedded Postgres the other
// migration suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

import { seedCaptureTake } from '../../testing/captureFixture';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-calib-received-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_calib_received';

const RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-calibration-received-punch-migration.mjs',
);

const ANNOTATIONS_SQL = 'pilot_slice_postgres_calibration_annotations_migration.sql';
const BODY_POINTS_SQL = 'pilot_slice_postgres_calibration_body_points_migration.sql';
const PREREQUISITE_SQL = [
  'pilot_slice_postgres.sql',
  'pilot_slice_postgres_data_retention_deletion_migration.sql',
  'pilot_slice_postgres_video_sessions_migration.sql',
  'pilot_slice_postgres_capture_sessions_migration.sql',
  'pilot_slice_postgres_calibration_projects_migration.sql',
  ANNOTATIONS_SQL,
  'pilot_slice_postgres_calibration_adjudication_migration.sql',
  'pilot_slice_postgres_calibration_adjudication_revisions_migration.sql',
  'pilot_slice_postgres_calibration_gold_migration.sql',
  BODY_POINTS_SQL,
  'pilot_slice_postgres_calibration_body_point_rules_migration.sql',
  'pilot_slice_postgres_calibration_events_freeze_old_parent_migration.sql',
  'pilot_slice_postgres_calibration_remark_pass_migration.sql',
];
const RECEIVED_SQL = 'pilot_slice_postgres_calibration_received_punch_migration.sql';

const ORG_ID = 'org-received';
const ANNOTATOR = 'acct-received-annotator';
const VIDEO_ID = 'vs-received-ready';
const V01 = 'boxing-ontology-0.1';
const V02 = 'boxing-ontology-0.2';
const V03 = 'boxing-ontology-0.3';
const V04 = 'boxing-ontology-0.4';
const V05 = 'boxing-ontology-0.5';

const CLIP_START_MS = 60_000;
const CLIP_END_MS = 72_000;
const EV_START = CLIP_START_MS + 1_000;
const EV_END = CLIP_START_MS + 1_400;
const EV_CONTACT = CLIP_START_MS + 1_250;

const CONTACT_RESULTS_WITH_CONTACT = [
  'clean_target_contact', 'glancing_target_contact', 'guard_contact', 'non_target_contact',
] as const;

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let annotations: typeof import('./calibration/annotations');
let projects: typeof import('./calibration/projects');
let ontology: typeof import('./calibration/ontology');
let db: Client;
let PROJECT_ID: string;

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

async function readMigration(name: string): Promise<string> {
  return fs.readFile(path.join(INFRA_DIR, name), 'utf8');
}

type ApplyFn = (client: Client, sql: string) => Promise<void>;

async function loadRunner(): Promise<{ applyMigrationTransaction: ApplyFn; run: () => Promise<void> }> {
  const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
  return runner as unknown as { applyMigrationTransaction: ApplyFn; run: () => Promise<void> };
}

/** A database with every prerequisite applied and this migration NOT applied. */
async function prerequisiteDatabase(name: string, prerequisites: readonly string[] = PREREQUISITE_SQL): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  for (const file of prerequisites) {
    await client.query(await readMigration(file));
  }
  return client;
}

/** The body-points migration as every database held it before 0.5 (main at
 * a5db88fcb): no 0.5 clause in the points guard, no 0.5 in the moments gate. */
function bodyPointsBefore05(sql: string): string {
  return sql
    .replace(/\n\s+or \(parent_version = 'boxing-ontology-0\.5'\n\s+and new\.point_code not in \([^)]*\)\)/, '')
    .replaceAll(", 'boxing-ontology-0.5'", '');
}

/** An organization with teaching footage and a project. */
async function seedOrganization(orgId: string, videoId: string): Promise<string> {
  await db.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, $1, 'active') on conflict do nothing`,
    [orgId],
  );
  await seedVideo(orgId, videoId);
  const projectId = crypto.randomUUID();
  await projects.createCalibrationProject({
    organizationId: orgId,
    calibrationProjectId: projectId,
    name: 'Received punch study',
    ontologyVersion: ontology.BOXING_ONTOLOGY_VERSION_0_1,
    createdByAccountId: ANNOTATOR,
  });
  return projectId;
}

/** Teaching footage: clips are only cut from a video with a capture take. */
async function seedVideo(orgId: string, videoId: string): Promise<void> {
  const take = await seedCaptureTake(db, { organizationId: orgId, createdByAccountId: ANNOTATOR });
  await db.query(
    `insert into pilot.video_sessions
       (video_session_id, organization_id, uploaded_by_account_id, athlete_id, title,
        blob_path, file_name, file_size_bytes, mime_type, status,
        recording_session_id, capture_take_id)
     values ($1, $2, $3, null, 'Sparring', $4, 'r.mp4', 2048, 'video/mp4', 'ready', $5, $6)
     on conflict do nothing`,
    [videoId, orgId, ANNOTATOR, `p/${videoId}.mp4`, take.recordingSessionId, take.captureTakeId],
  );
}

interface SetRef {
  orgId: string;
  setId: string;
  clipId: string;
  version: string;
}

/** A fresh clip and an in-progress set on it, under the given vocabulary. */
async function newSet(
  version: string = V05,
  { orgId = ORG_ID, videoId = VIDEO_ID, projectId = PROJECT_ID } = {},
): Promise<SetRef> {
  const clipId = crypto.randomUUID();
  await projects.createCalibrationClip({
    organizationId: orgId,
    calibrationClipId: clipId,
    calibrationProjectId: projectId,
    videoSessionId: videoId,
    clipCode: `C-${clipId.slice(0, 8)}`,
    startMs: CLIP_START_MS,
    endMs: CLIP_END_MS,
    primarySamplingReason: 'isolated_punch',
    createdByAccountId: ANNOTATOR,
  });
  const setId = crypto.randomUUID();
  await annotations.openAnnotationSet({
    organizationId: orgId,
    annotationSetId: setId,
    calibrationClipId: clipId,
    annotatorAccountId: ANNOTATOR,
    ontologyVersion: version,
  });
  return { orgId, setId, clipId, version };
}

/** An event written straight to the table, so only the database judges it.
 * Defaults: red's landed punch at EV_CONTACT. */
async function insertEvent(set: SetRef, fields: Record<string, unknown> = {}, client: Client = db): Promise<string> {
  const row: Record<string, unknown> = {
    organization_id: set.orgId,
    event_id: crypto.randomUUID(),
    annotation_set_id: set.setId,
    calibration_clip_id: set.clipId,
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
    ...fields,
  };
  const columns = Object.keys(row);
  await client.query(
    `insert into pilot.calibration_annotation_events (${columns.join(', ')})
     values (${columns.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
  return row.event_id as string;
}

/** Blue took a clean head shot, unlinked unless the fields say otherwise. */
const RECEIVED = {
  event_class: 'received_punch',
  actor_track: 'blue',
  physical_hand: null,
  hand_role: null,
  punch_type: null,
  target_zone: null,
  contact_result: 'clean_target_contact',
  contact_zone: 'head',
};

async function insertReceived(set: SetRef, fields: Record<string, unknown> = {}, client: Client = db): Promise<string> {
  return insertEvent(set, { ...RECEIVED, ...fields }, client);
}

async function updateEvent(set: SetRef, eventId: string, fields: Record<string, unknown>): Promise<void> {
  const columns = Object.keys(fields);
  await db.query(
    `update pilot.calibration_annotation_events
        set ${columns.map((column, index) => `${column} = $${index + 3}`).join(', ')}
      where organization_id = $1 and event_id = $2`,
    [set.orgId, eventId, ...Object.values(fields)],
  );
}

async function eventRow(set: SetRef, eventId: string): Promise<Record<string, unknown> | undefined> {
  const result = await db.query(
    'select * from pilot.calibration_annotation_events where organization_id = $1 and event_id = $2',
    [set.orgId, eventId],
  );
  return result.rows[0];
}

async function eventCount(set: SetRef): Promise<number> {
  const result = await db.query<{ n: string }>(
    `select count(*)::text as n from pilot.calibration_annotation_events
      where organization_id = $1 and annotation_set_id = $2`,
    [set.orgId, set.setId],
  );
  return Number(result.rows[0].n);
}

/** Stance label, three moments and 0.4's 23 points on each: everything a 0.5
 * submission requires of an event, received punches included. */
async function completeEvent(set: SetRef, eventId: string, middleKind = 'contact'): Promise<void> {
  await db.query(
    `insert into pilot.calibration_event_stance_labels
       (organization_id, annotation_set_id, event_id, stance_type)
     values ($1, $2, $3, 'usa_boxing__classic')`,
    [set.orgId, set.setId, eventId],
  );
  for (const [slot, kind, observationMs] of [
    ['start', 'start', EV_START],
    ['middle', middleKind, EV_CONTACT],
    ['end', 'end', EV_END],
  ] as Array<[string, string, number]>) {
    const momentId = crypto.randomUUID();
    await db.query(
      `insert into pilot.calibration_body_moments
         (organization_id, body_moment_id, annotation_set_id, calibration_clip_id, event_id,
          event_start_ms, event_end_ms, moment_slot, moment_kind, observation_ms, lead_side, guard_type)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'orthodox', 'usa_boxing__high_double_guard')`,
      [set.orgId, momentId, set.setId, set.clipId, eventId, EV_START, EV_END, slot, kind, observationMs],
    );
    await db.query(
      `insert into pilot.calibration_body_points
         (organization_id, body_point_id, annotation_set_id, body_moment_id, point_code, state, x_norm, y_norm)
       select $1, gen_random_uuid()::text, $2, $3, code, 'placed', 0.5, 0.5
         from unnest($4::text[]) as code`,
      [set.orgId, set.setId, momentId, [...ontology.BODY_POINTS_0_4]],
    );
  }
}

async function submit(set: SetRef): Promise<void> {
  await db.query(
    `update pilot.calibration_annotation_sets set status = 'submitted', submitted_at = now()
      where organization_id = $1 and annotation_set_id = $2`,
    [set.orgId, set.setId],
  );
}

async function statusOf(set: SetRef): Promise<string | undefined> {
  const result = await db.query<{ status: string }>(
    'select status from pilot.calibration_annotation_sets where organization_id = $1 and annotation_set_id = $2',
    [set.orgId, set.setId],
  );
  return result.rows[0]?.status;
}

/** A 0.5 set holding red's landed punch and blue's received event linked to it. */
async function linkedPair(set?: SetRef): Promise<{ set: SetRef; punchId: string; receivedId: string }> {
  const target = set ?? await newSet();
  const punchId = await insertEvent(target);
  const receivedId = await insertReceived(target, { received_from_event_id: punchId });
  return { set: target, punchId, receivedId };
}

/** The same, with both events complete and the set submitted. */
async function submittedPair(options: { orgId?: string; videoId?: string; projectId?: string } = {}) {
  const set = await newSet(V05, options);
  const pair = await linkedPair(set);
  await completeEvent(set, pair.punchId);
  await completeEvent(set, pair.receivedId);
  await submit(set);
  expect(await statusOf(set)).toBe('submitted');
  return pair;
}

function quotedValues(text: string): string[] {
  return [...text.matchAll(/'([^']*)'/g)].map((match) => match[1]);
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

  // The suite's database is built through the runner, so every test below
  // also runs against what the runner applied.
  db = await prerequisiteDatabase(TEST_DB_NAME);
  const runner = await loadRunner();
  await runner.applyMigrationTransaction(db, await readMigration(RECEIVED_SQL));

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';

  annotations = await import('./calibration/annotations');
  projects = await import('./calibration/projects');
  ontology = await import('./calibration/ontology');

  await db.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, $1, 'active')`,
    [ORG_ID],
  );
  await db.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'coach', $2, 'microsoft')`,
    [ANNOTATOR, ORG_ID],
  );
  PROJECT_ID = await seedOrganization(ORG_ID, VIDEO_ID);
});

afterAll(async () => {
  await db?.end().catch(() => {});
  const { closePool } = await import('./db');
  await closePool();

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

// ---------------------------------------------------------------------------

describe('the runner', () => {
  test('refuses a database the migration has not reached', async () => {
    const client = await prerequisiteDatabase('ppbf_test_calib_received_unmigrated');
    try {
      const runner = await loadRunner();
      await expect(runner.applyMigrationTransaction(client, 'select 1')).rejects.toThrow(
        'CALIBRATION_RECEIVED_PUNCH_NOT_READY',
      );
      // The refusal names what is missing (RP-5).
      await expect(runner.applyMigrationTransaction(client, 'select 1')).rejects.toThrow(
        /CALIBRATION_RECEIVED_PUNCH_NOT_READY: .*received_from_column/,
      );
    } finally {
      await client.end();
    }
  });

  test('refuses a database whose body-point guards do not know 0.5 (RP-1a not re-applied)', async () => {
    const client = await prerequisiteDatabase('ppbf_test_calib_received_before_05');
    try {
      await client.query(bodyPointsBefore05(await readMigration(BODY_POINTS_SQL)));
      const runner = await loadRunner();
      await expect(runner.applyMigrationTransaction(client, await readMigration(RECEIVED_SQL))).rejects.toThrow(
        'CALIBRATION_RECEIVED_PUNCH_NOT_READY',
      );
      // Rolled back: nothing of this migration is left behind.
      const column = await client.query(
        `select 1 from information_schema.columns
          where table_schema = 'pilot' and table_name = 'calibration_annotation_events'
            and column_name = 'received_from_event_id'`,
      );
      expect(column.rowCount).toBe(0);
      await client.query(await readMigration(BODY_POINTS_SQL));
      await runner.applyMigrationTransaction(client, await readMigration(RECEIVED_SQL));
    } finally {
      await client.end();
    }
  });

  test('refuses a database whose body-point rules do not know 0.5 (RP-1a only half re-applied)', async () => {
    const client = await prerequisiteDatabase('ppbf_test_calib_received_rules_before_05');
    try {
      const rules = await readMigration('pilot_slice_postgres_calibration_body_point_rules_migration.sql');
      const before = rules.replaceAll(`, '${V05}'`, '').replace(`\n    when '${V05}' then 23`, '');
      expect(before).not.toContain(V05);
      await client.query(before);
      const runner = await loadRunner();
      await expect(runner.applyMigrationTransaction(client, await readMigration(RECEIVED_SQL))).rejects.toThrow(
        'CALIBRATION_RECEIVED_PUNCH_NOT_READY',
      );
      await client.query(rules);
      await runner.applyMigrationTransaction(client, await readMigration(RECEIVED_SQL));
    } finally {
      await client.end();
    }
  });

  test('another CHECK that mentions event_class is left alone', async () => {
    const client = await prerequisiteDatabase('ppbf_test_calib_received_other_check');
    try {
      const runner = await loadRunner();
      const sql = await readMigration(RECEIVED_SQL);
      await runner.applyMigrationTransaction(client, sql);
      await client.query(`alter table pilot.calibration_annotation_events
        add constraint later_rule check (event_class <> 'received_punch' or certainty is not null)`);
      await runner.applyMigrationTransaction(client, sql);
      const kept = await client.query(
        `select 1 from pg_constraint
          where conrelid = 'pilot.calibration_annotation_events'::regclass and conname = 'later_rule'`,
      );
      expect(kept.rowCount).toBe(1);
    } finally {
      await client.end();
    }
  });

  test.each([
    ['the guard trigger', 'drop trigger pilot_calibration_events_received_punch_guard on pilot.calibration_annotation_events'],
    ['an enabled guard trigger', 'alter table pilot.calibration_annotation_events disable trigger pilot_calibration_events_received_punch_guard'],
    ['the one-per-punch index', 'drop index pilot.idx_calibration_events_one_received_per_punch'],
    ['the link key', 'alter table pilot.calibration_annotation_events drop constraint pilot_calibration_events_received_from_fk'],
    ['a link key that clears the link', `alter table pilot.calibration_annotation_events
       drop constraint pilot_calibration_events_received_from_fk,
       add constraint pilot_calibration_events_received_from_fk
         foreign key (organization_id, annotation_set_id, received_from_event_id)
         references pilot.calibration_annotation_events(organization_id, annotation_set_id, event_id)
         on delete cascade`],
    ['the link column', `alter table pilot.calibration_annotation_events
       drop column received_from_event_id cascade`],
    ['only the 0.5 class CHECK', `alter table pilot.calibration_annotation_events
       add constraint stale_event_class_check check (event_class in ('punch', 'defense')) not valid`],
  ])('without %s it is not ready, and a re-run restores it', async (_label, statement) => {
    const client = await prerequisiteDatabase(`ppbf_test_calib_received_piece_${crypto.randomUUID().slice(0, 8)}`);
    try {
      const runner = await loadRunner();
      const sql = await readMigration(RECEIVED_SQL);
      await runner.applyMigrationTransaction(client, sql);
      await client.query(statement);
      await expect(runner.applyMigrationTransaction(client, 'select 1')).rejects.toThrow(
        'CALIBRATION_RECEIVED_PUNCH_NOT_READY',
      );
      if (_label === 'a link key that clears the link') {
        // The migration adds the key only when it is missing; a wrong one is
        // the operator's to remove, and readiness is what tells them.
        await client.query('alter table pilot.calibration_annotation_events drop constraint pilot_calibration_events_received_from_fk');
      }
      await runner.applyMigrationTransaction(client, sql);
      await runner.applyMigrationTransaction(client, 'select 1');
    } finally {
      await client.end();
    }
  });

  test('a second run, and a re-run of every calibration migration before it, changes nothing', async () => {
    const open = await linkedPair();
    const done = await submittedPair();
    const before = [await eventRow(open.set, open.receivedId), await eventRow(done.set, done.receivedId)];

    const runner = await loadRunner();
    await runner.applyMigrationTransaction(db, await readMigration(RECEIVED_SQL));
    // As the `all` dispatch does: each calibration migration through its own
    // runner, so its own readiness must still pass after this one.
    for (const file of PREREQUISITE_SQL.slice(1)) {
      const sql = await readMigration(file);
      const stem = /^pilot_slice_postgres_(calibration_.+)_migration\.sql$/.exec(file)?.[1];
      if (!stem) {
        await db.query(sql);
        continue;
      }
      const own = await nativeDynamicImport(
        pathToFileURL(path.resolve(__dirname, `../../../scripts/pilot-apply-${stem.replace(/_/g, '-')}-migration.mjs`)).href,
      ) as unknown as { applyMigrationTransaction: ApplyFn };
      await own.applyMigrationTransaction(db, sql);
    }
    // Still ready, so nothing those re-runs did undid this migration.
    await runner.applyMigrationTransaction(db, 'select 1');

    expect([await eventRow(open.set, open.receivedId), await eventRow(done.set, done.receivedId)]).toEqual(before);
    expect(await statusOf(done.set)).toBe('submitted');
    await expect(insertReceived(await newSet(V04))).rejects.toThrow('CALIBRATION_RECEIVED_PUNCH_NOT_IN_THIS_VERSION');
    await linkedPair();
  });

  test('refuses a target other than the one the operator named, before connecting', async () => {
    const saved = { ...process.env };
    try {
      process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
      process.env.PPBF_EXPECTED_POSTGRES_HOSTNAME = 'localhost';
      process.env.PPBF_EXPECTED_POSTGRES_DATABASE = 'some_other_database';
      const runner = await loadRunner();
      await expect(runner.run()).rejects.toThrow('POSTGRES_TARGET_MISMATCH');
    } finally {
      process.env = saved;
    }
  });
});

describe('the database agrees with ontology.ts', () => {
  test('the class CHECK holds exactly EVENT_CLASSES_0_5, and it is the only CHECK on event_class besides the shape', async () => {
    const result = await db.query<{ conname: string; def: string }>(
      `select conname, pg_get_constraintdef(oid) as def from pg_constraint
        where conrelid = 'pilot.calibration_annotation_events'::regclass and contype = 'c'
          and pg_get_constraintdef(oid) like '%event_class%'
        order by conname`,
    );
    expect(result.rows.map((row) => row.conname)).toEqual([
      'pilot_calibration_events_class_shape',
      'pilot_calibration_events_class_vocab',
    ]);
    const vocab = result.rows.find((row) => row.conname === 'pilot_calibration_events_class_vocab');
    expect([...(vocab?.def ?? '').matchAll(/'([^']*)'::text/g)].map((match) => match[1])).toEqual([
      ...ontology.EVENT_CLASSES_0_5,
    ]);
  });

  test('the received branch holds exactly RECEIVED_CONTACT_RESULTS and RECEIVED_CONTACT_ZONES', async () => {
    const sql = await readMigration(RECEIVED_SQL);
    const quoted = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');
    expect(sql).toContain(`and contact_result in (${quoted(ontology.RECEIVED_CONTACT_RESULTS)})`);
    expect(sql).toContain(`and contact_zone in (${quoted(ontology.RECEIVED_CONTACT_ZONES)})`);
    // The guard's own lists of results that made contact, twice.
    const guardLists = [...sql.matchAll(/not in \(([^)]*)\)/g)]
      .map((match) => quotedValues(match[1]))
      .filter((values) => values.some((value) => value.endsWith('_contact')));
    expect(guardLists).toEqual([
      [...ontology.CONTACT_RESULTS_WITH_CONTACT],
      [...ontology.CONTACT_RESULTS_WITH_CONTACT],
    ]);
    expect([...CONTACT_RESULTS_WITH_CONTACT]).toEqual([...ontology.CONTACT_RESULTS_WITH_CONTACT]);
  });

  test('the punch and defence shapes are calibration-annotations\' own, word for word, plus no link', async () => {
    const original = await readMigration(ANNOTATIONS_SQL);
    const sql = await readMigration(RECEIVED_SQL);
    for (const [head, tail] of [
      ["    (event_class = 'punch'", 'and defends_against_event_id is null)'],
      ["    or (event_class = 'defense'", 'and counter_against_event_id is null)'],
    ]) {
      const start = original.indexOf(head);
      expect(start).toBeGreaterThan(-1);
      const branch = original.slice(start, original.indexOf(tail, start) + tail.length);
      expect(sql).toContain(`${branch.slice(0, -1)}\n      and received_from_event_id is null)`);
    }
  });
});

describe('only a 0.5 set holds a received punch', () => {
  test.each([V01, V02, V03, V04])('a %s set refuses one', async (version) => {
    const set = await newSet(version);
    await expect(insertReceived(set)).rejects.toThrow('CALIBRATION_RECEIVED_PUNCH_NOT_IN_THIS_VERSION');
    expect(await eventCount(set)).toBe(0);
  });

  test('a punch in a 0.4 set cannot be turned into one', async () => {
    const set = await newSet(V04);
    const punchId = await insertEvent(set);
    await expect(updateEvent(set, punchId, { ...RECEIVED })).rejects.toThrow(
      'CALIBRATION_RECEIVED_PUNCH_NOT_IN_THIS_VERSION',
    );
  });

  test.each([V01, V04])('one cannot be moved into a %s set on the same clip', async (version) => {
    const set = await newSet();
    const receivedId = await insertReceived(set);
    const otherSetId = crypto.randomUUID();
    await db.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
       values ('acct-received-second', 'coach', $1, 'microsoft')
       on conflict do nothing`,
      [ORG_ID],
    );
    await db.query(
      `insert into pilot.calibration_annotation_sets
         (organization_id, annotation_set_id, calibration_clip_id, annotator_account_id, ontology_version,
          status, submitted_at, pass_number)
       values ($1, $2, $3, 'acct-received-second', $4, 'in_progress', null, 1)`,
      [ORG_ID, otherSetId, set.clipId, version],
    );
    await expect(updateEvent(set, receivedId, { annotation_set_id: otherSetId })).rejects.toThrow(
      'CALIBRATION_RECEIVED_PUNCH_NOT_IN_THIS_VERSION',
    );
  });

  test('a 0.5 set holding one cannot change vocabulary', async () => {
    const set = await newSet();
    await insertReceived(set);
    await expect(
      db.query(
        `update pilot.calibration_annotation_sets set ontology_version = $3
          where organization_id = $1 and annotation_set_id = $2`,
        [ORG_ID, set.setId, V04],
      ),
    ).rejects.toThrow('CALIBRATION_SET_HAS_EVENTS');
  });

  test('a class the vocabulary does not hold is refused', async () => {
    // Both CHECKs refuse it; PostgreSQL names whichever it tried first.
    await expect(insertEvent(await newSet(), { ...RECEIVED, event_class: 'received_defense' })).rejects.toThrow(
      /pilot_calibration_events_class_(vocab|shape)/,
    );
  });
});

describe('a received punch made contact', () => {
  test.each(CONTACT_RESULTS_WITH_CONTACT.flatMap((result) =>
    ['head', 'torso', 'glove', 'forearm', 'arm', 'non_target', 'unknown'].map((zone) => [result, zone])))(
    '%s on %s is kept',
    async (result, zone) => {
      const set = await newSet();
      const eventId = await insertReceived(set, { contact_result: result, contact_zone: zone });
      expect(await eventRow(set, eventId)).toMatchObject({
        event_class: 'received_punch', contact_result: result, contact_zone: zone, received_from_event_id: null,
      });
    },
  );

  test.each([
    ['a miss', { contact_result: 'no_contact', contact_ms: null }],
    ['an uncertain contact', { contact_result: 'uncertain_contact', contact_ms: null }],
    ['a miss, even with a contact time', { contact_result: 'no_contact' }],
    ['an uncertain contact, even with a contact time', { contact_result: 'uncertain_contact' }],
    ['no result', { contact_result: null }],
    ['the zone none', { contact_zone: 'none' }],
    ['no zone', { contact_zone: null }],
    ['no contact time', { contact_ms: null }],
    ['a hand', { physical_hand: 'left' }],
    ['a hand role', { hand_role: 'lead' }],
    ['a punch type', { punch_type: 'lead_hook' }],
    ['an aimed zone', { target_zone: 'head' }],
    ['a defence type', { defense_type: 'block' }],
    ['a combination', { combination_group: 'c1', sequence_order: 1 }],
  ])('one with %s is refused', async (_label, fields) => {
    const set = await newSet();
    await expect(insertReceived(set, fields)).rejects.toThrow('pilot_calibration_events_class_shape');
    expect(await eventCount(set)).toBe(0);
  });

  test('it follows the 0.2 rules for every 0.5 event: no 0.1 stance, no peak', async () => {
    const set = await newSet();
    await expect(insertReceived(set, { stance: 'orthodox' })).rejects.toThrow('CALIBRATION_EVENT_STANCE_NOT_IN_THIS_VERSION');
    await expect(insertReceived(set, { peak_ms: EV_CONTACT })).rejects.toThrow('CALIBRATION_EVENT_PEAK_NOT_IN_THIS_VERSION');
  });

  test('a counter or a defends link on it is refused', async () => {
    const set = await newSet();
    const punchId = await insertEvent(set);
    await expect(insertReceived(set, { counter_against_event_id: punchId })).rejects.toThrow('pilot_calibration_events_class_shape');
    await expect(insertReceived(set, { defends_against_event_id: punchId })).rejects.toThrow('pilot_calibration_events_class_shape');
  });

  test('a punch or a defence carries no received link', async () => {
    const set = await newSet();
    const punchId = await insertEvent(set);
    await expect(insertEvent(set, { actor_track: 'blue', received_from_event_id: punchId })).rejects.toThrow(
      'pilot_calibration_events_class_shape',
    );
    await expect(insertEvent(set, {
      event_class: 'defense', actor_track: 'blue', contact_ms: null, physical_hand: null, hand_role: null,
      punch_type: null, target_zone: null, contact_result: null, defense_type: 'slip',
      received_from_event_id: punchId,
    })).rejects.toThrow('pilot_calibration_events_class_shape');
  });
});

describe('the link', () => {
  test.each(CONTACT_RESULTS_WITH_CONTACT)('names the other fighter\'s punch that made contact: %s', async (result) => {
    const set = await newSet();
    const punchId = await insertEvent(set, { contact_result: result });
    const receivedId = await insertReceived(set, { received_from_event_id: punchId });
    expect((await eventRow(set, receivedId))?.received_from_event_id).toBe(punchId);
  });

  test('the two results need not match (#2350, answer A)', async () => {
    const set = await newSet();
    const punchId = await insertEvent(set, { contact_result: 'clean_target_contact' });
    const receivedId = await insertReceived(set, {
      received_from_event_id: punchId, contact_result: 'guard_contact', contact_zone: 'glove',
    });
    expect(await eventRow(set, receivedId)).toMatchObject({ contact_result: 'guard_contact', contact_zone: 'glove' });
  });

  test.each([
    ['a miss', { contact_result: 'no_contact', contact_ms: null }],
    ['an uncertain contact', { contact_result: 'uncertain_contact', contact_ms: null }],
  ])('a link to a punch that is %s is refused', async (_label, fields) => {
    const set = await newSet();
    const punchId = await insertEvent(set, fields);
    await expect(insertReceived(set, { received_from_event_id: punchId })).rejects.toThrow(
      'CALIBRATION_RECEIVED_FROM_NOT_A_CONTACT_PUNCH',
    );
  });

  test('a link to a defence or to another received event is refused', async () => {
    const set = await newSet();
    const defenseId = await insertEvent(set, {
      event_class: 'defense', contact_ms: null, physical_hand: null, hand_role: null, punch_type: null,
      target_zone: null, contact_result: null, defense_type: 'block',
    });
    await expect(insertReceived(set, { received_from_event_id: defenseId })).rejects.toThrow(
      'CALIBRATION_RECEIVED_FROM_NOT_A_CONTACT_PUNCH',
    );
    const otherReceived = await insertReceived(set, { actor_track: 'red' });
    await expect(insertReceived(set, { received_from_event_id: otherReceived })).rejects.toThrow(
      'CALIBRATION_RECEIVED_FROM_NOT_A_CONTACT_PUNCH',
    );
  });

  test('a link to the receiver\'s own punch is refused', async () => {
    const set = await newSet();
    const ownPunch = await insertEvent(set, { actor_track: 'blue' });
    await expect(insertReceived(set, { received_from_event_id: ownPunch })).rejects.toThrow(
      'CALIBRATION_RECEIVED_FROM_SAME_FIGHTER',
    );
  });

  test('the receiver cannot become the puncher', async () => {
    const { set, receivedId } = await linkedPair();
    await expect(updateEvent(set, receivedId, { actor_track: 'red' })).rejects.toThrow(
      'CALIBRATION_RECEIVED_FROM_SAME_FIGHTER',
    );
  });

  test('a link to another annotator\'s set, or to nothing, is refused', async () => {
    const other = await linkedPair();
    const set = await newSet();
    await expect(insertReceived(set, { received_from_event_id: other.punchId })).rejects.toThrow(
      'CALIBRATION_RECEIVED_FROM_NOT_IN_THIS_SET',
    );
    await expect(insertReceived(set, { received_from_event_id: crypto.randomUUID() })).rejects.toThrow(
      'CALIBRATION_RECEIVED_FROM_NOT_IN_THIS_SET',
    );
  });

  test('a link to itself is refused, on insert and on update', async () => {
    const set = await newSet();
    const selfId = crypto.randomUUID();
    await expect(insertReceived(set, { event_id: selfId, received_from_event_id: selfId })).rejects.toThrow(
      'CALIBRATION_RECEIVED_FROM_NOT_IN_THIS_SET',
    );
    const receivedId = await insertReceived(set);
    await expect(updateEvent(set, receivedId, { received_from_event_id: receivedId })).rejects.toThrow(
      'CALIBRATION_RECEIVED_FROM_NOT_A_CONTACT_PUNCH',
    );
  });

  test('a link to a row the same statement writes later is refused, so it is never left unjudged', async () => {
    const set = await newSet();
    const missId = crypto.randomUUID();
    const columns = `(organization_id, event_id, annotation_set_id, calibration_clip_id, clip_start_ms, clip_end_ms,
       event_class, actor_track, start_ms, end_ms, contact_ms, physical_hand, hand_role, punch_type, target_zone,
       contact_result, contact_zone, visibility, certainty, received_from_event_id)`;
    await expect(db.query(
      `insert into pilot.calibration_annotation_events ${columns} values
         ($1, $2, $3, $4, $5, $6, 'received_punch', 'blue', $7, $8, $9, null, null, null, null,
          'clean_target_contact', 'head', 'clear', 'clear', $10),
         ($1, $10, $3, $4, $5, $6, 'punch', 'red', $7, $8, null, 'left', 'lead', 'lead_straight', 'head',
          'no_contact', null, 'clear', 'clear', null)`,
      [ORG_ID, crypto.randomUUID(), set.setId, set.clipId, CLIP_START_MS, CLIP_END_MS, EV_START, EV_END, EV_CONTACT, missId],
    )).rejects.toThrow('CALIBRATION_RECEIVED_FROM_NOT_IN_THIS_SET');
    expect(await eventCount(set)).toBe(0);
  });

  test('one statement that links a punch and turns it into a miss is refused, in either row order', async () => {
    for (const order of ['received first', 'punch first']) {
      const set = await newSet();
      const punchId = await insertEvent(set);
      const receivedId = await insertReceived(set);
      const ids = order === 'received first' ? [receivedId, punchId] : [punchId, receivedId];
      await expect(db.query(
        `update pilot.calibration_annotation_events e
            set received_from_event_id = case when e.event_id = $3 then $4 else e.received_from_event_id end,
                contact_result = case when e.event_id = $4 then 'no_contact' else e.contact_result end,
                contact_ms = case when e.event_id = $4 then null else e.contact_ms end
           from unnest($2::text[]) with ordinality as o(id, n)
          where e.organization_id = $1 and e.event_id = o.id`,
        [ORG_ID, ids, receivedId, punchId],
      )).rejects.toThrow(/CALIBRATION_(PUNCH_HAS_RECEIVED_EVENT|RECEIVED_FROM_NOT_A_CONTACT_PUNCH)/);
      expect((await eventRow(set, punchId))?.contact_result).toBe('clean_target_contact');
    }
  });

  test('one received event per punch', async () => {
    const { set, punchId } = await linkedPair();
    await expect(insertReceived(set, { received_from_event_id: punchId, contact_zone: 'torso' })).rejects.toThrow(
      'idx_calibration_events_one_received_per_punch',
    );
    // Unlinked ones are not limited.
    await insertReceived(set);
    await insertReceived(set);
  });

  test.each([
    ['become a miss', { contact_result: 'no_contact', contact_ms: null }],
    ['become uncertain', { contact_result: 'uncertain_contact', contact_ms: null }],
    ['become the receiver\'s own punch', { actor_track: 'blue' }],
    ['become a defence', {
      event_class: 'defense', contact_ms: null, physical_hand: null, hand_role: null, punch_type: null,
      target_zone: null, contact_result: null, defense_type: 'block',
    }],
  ])('a linked punch cannot %s', async (_label, fields) => {
    const { set, punchId } = await linkedPair();
    await expect(updateEvent(set, punchId, fields)).rejects.toThrow('CALIBRATION_PUNCH_HAS_RECEIVED_EVENT');
  });

  test('a linked punch can change between contact results, and in any other field', async () => {
    const { set, punchId } = await linkedPair();
    await updateEvent(set, punchId, { contact_result: 'glancing_target_contact', punch_type: 'lead_hook' });
    expect(await eventRow(set, punchId)).toMatchObject({ contact_result: 'glancing_target_contact', punch_type: 'lead_hook' });
  });

  test('once unlinked, the punch can become a miss', async () => {
    const { set, punchId, receivedId } = await linkedPair();
    await updateEvent(set, receivedId, { received_from_event_id: null });
    await updateEvent(set, punchId, { contact_result: 'no_contact', contact_ms: null });
    expect((await eventRow(set, punchId))?.contact_result).toBe('no_contact');
  });

  test('deleting the punch clears the link and keeps the received event', async () => {
    const { set, punchId, receivedId } = await linkedPair();
    await annotations.deleteAnnotationEvent(ORG_ID, set.setId, punchId);
    expect(await eventRow(set, punchId)).toBeUndefined();
    expect(await eventRow(set, receivedId)).toMatchObject({
      organization_id: ORG_ID, annotation_set_id: set.setId, received_from_event_id: null,
    });
  });
});

describe('body points on a received punch', () => {
  test('a 0.5 set with a linked pair, both complete, submits', async () => {
    await submittedPair();
  });

  test('its middle moment is contact, never full extension or furthest point', async () => {
    const set = await newSet();
    const receivedId = await insertReceived(set);
    await expect(completeEvent(set, receivedId, 'full_extension')).rejects.toThrow('CALIBRATION_BODY_MOMENT_KIND_NOT_THIS_EVENT');
    const other = await newSet();
    await expect(completeEvent(other, await insertReceived(other), 'furthest_point')).rejects.toThrow(
      'CALIBRATION_BODY_MOMENT_KIND_NOT_THIS_EVENT',
    );
  });

  test('a received event left incomplete holds the set back', async () => {
    const set = await newSet();
    const { punchId, receivedId } = await linkedPair(set);
    await completeEvent(set, punchId);
    let detail: string | undefined;
    await submit(set).catch((error: { message: string; detail?: string }) => {
      expect(error.message).toBe('CALIBRATION_BODY_POINTS_INCOMPLETE');
      detail = error.detail;
    });
    expect(detail).toContain(receivedId);
    expect(await statusOf(set)).toBe('in_progress');
  });
});

describe('the freeze', () => {
  test('a submitted set takes no received event, no link change and no punch delete', async () => {
    const { set, punchId, receivedId } = await submittedPair();
    await expect(insertReceived(set)).rejects.toThrow('CALIBRATION_ANNOTATION_SET_SUBMITTED');
    await expect(updateEvent(set, receivedId, { received_from_event_id: null })).rejects.toThrow(
      'CALIBRATION_ANNOTATION_SET_SUBMITTED',
    );
    await expect(
      db.query('delete from pilot.calibration_annotation_events where organization_id = $1 and event_id = $2', [ORG_ID, punchId]),
    ).rejects.toThrow('CALIBRATION_ANNOTATION_SET_SUBMITTED');
    expect((await eventRow(set, receivedId))?.received_from_event_id).toBe(punchId);
  });

  test.each([
    ['the clip', 'delete from pilot.calibration_clips where organization_id = $1 and calibration_clip_id = $2', 'clipId'],
    ['the set', 'delete from pilot.calibration_annotation_sets where organization_id = $1 and annotation_set_id = $2', 'setId'],
  ] as const)('deleting %s removes a submitted set\'s linked pair', async (_label, statement, key) => {
    const { set } = await submittedPair();
    await db.query(statement, [ORG_ID, set[key]]);
    expect(await eventCount(set)).toBe(0);
  });

  test('deleting the footage removes a submitted set\'s linked pair', async () => {
    const videoId = `vs-received-doomed-${crypto.randomUUID().slice(0, 8)}`;
    await seedVideo(ORG_ID, videoId);
    const { set } = await submittedPair({ videoId });
    await db.query('delete from pilot.video_sessions where video_session_id = $1', [videoId]);
    expect(await eventCount(set)).toBe(0);
  });

  test('deleting a whole organization removes a submitted set\'s linked pair; the freeze does not block it', async () => {
    // pilot.accounts does not cascade from pilot.organizations (base schema),
    // so the doomed organization's study names this suite's annotator.
    const orgId = `org-received-doomed-${crypto.randomUUID().slice(0, 8)}`;
    const videoId = `vs-${orgId}`;
    const projectId = await seedOrganization(orgId, videoId);
    const { set } = await submittedPair({ orgId, videoId, projectId });
    await db.query('delete from pilot.organizations where organization_id = $1', [orgId]);
    expect(await eventCount(set)).toBe(0);
  });
});

describe('two writers at once', () => {
  // The writer holds its change uncommitted; the racing statement must wait
  // for it (and here, time out) rather than pass its check without seeing it.
  async function racing(sql: string, params: unknown[]): Promise<void> {
    const other = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
    await other.connect();
    try {
      await other.query("set lock_timeout = '2s'");
      await other.query(sql, params);
    } finally {
      await other.end();
    }
  }

  const TO_A_MISS = `update pilot.calibration_annotation_events set contact_result = 'no_contact', contact_ms = null
                      where organization_id = $1 and event_id = $2`;

  test('changing a punch waits for an uncommitted link to it, then is refused', async () => {
    const set = await newSet();
    const punchId = await insertEvent(set);
    const writer = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
    await writer.connect();
    try {
      await writer.query('begin');
      await insertReceived(set, { received_from_event_id: punchId }, writer);
      await expect(racing(TO_A_MISS, [ORG_ID, punchId])).rejects.toThrow(/lock timeout/);
      await writer.query('commit');
    } finally {
      await writer.query('rollback').catch(() => {});
      await writer.end();
    }
    await expect(racing(TO_A_MISS, [ORG_ID, punchId])).rejects.toThrow('CALIBRATION_PUNCH_HAS_RECEIVED_EVENT');
  });

  test('a link waits for an uncommitted change to its punch, then judges the punch as changed', async () => {
    const set = await newSet();
    const punchId = await insertEvent(set);
    const writer = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
    await writer.connect();
    try {
      await writer.query('begin');
      await writer.query(TO_A_MISS, [ORG_ID, punchId]);
      const link = `insert into pilot.calibration_annotation_events
          (organization_id, event_id, annotation_set_id, calibration_clip_id, clip_start_ms, clip_end_ms,
           event_class, actor_track, start_ms, end_ms, contact_ms, contact_result, contact_zone,
           visibility, certainty, received_from_event_id)
        values ($1, $2, $3, $4, $5, $6, 'received_punch', 'blue', $7, $8, $9,
                'clean_target_contact', 'head', 'clear', 'clear', $10)`;
      const params = [
        ORG_ID, crypto.randomUUID(), set.setId, set.clipId, CLIP_START_MS, CLIP_END_MS,
        EV_START, EV_END, EV_CONTACT, punchId,
      ];
      await expect(racing(link, params)).rejects.toThrow(/lock timeout/);
      await writer.query('commit');
      await expect(racing(link, params)).rejects.toThrow('CALIBRATION_RECEIVED_FROM_NOT_A_CONTACT_PUNCH');
    } finally {
      await writer.query('rollback').catch(() => {});
      await writer.end();
    }
  });

  test('a second link to the same punch waits for the first, then is refused', async () => {
    const set = await newSet();
    const punchId = await insertEvent(set);
    const writer = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
    await writer.connect();
    try {
      await writer.query('begin');
      await insertReceived(set, { received_from_event_id: punchId }, writer);
      const other = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
      await other.connect();
      try {
        await other.query("set lock_timeout = '2s'");
        await expect(insertReceived(set, { received_from_event_id: punchId }, other)).rejects.toThrow(/lock timeout/);
      } finally {
        await other.end();
      }
      await writer.query('commit');
    } finally {
      await writer.query('rollback').catch(() => {});
      await writer.end();
    }
    await expect(insertReceived(set, { received_from_event_id: punchId })).rejects.toThrow(
      'idx_calibration_events_one_received_per_punch',
    );
  });
});
