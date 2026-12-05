// Real PostgreSQL-backed test for gold / reference-dataset governance.
//
// What needs proving here, and cannot be proved by a mock:
//
//   * NOTHING ARRIVES AS GOLD -- refused by a trigger, against a raw INSERT
//     that fills in a promoter and a timestamp and would satisfy the CHECK
//   * promotion is attributed, in both directions: a gold record cannot exist
//     without its promoter, and a candidate cannot carry one
//   * A LOCKED_TEST RECORD CANNOT BECOME TRAINING_ELIGIBLE. Asserted against
//     raw SQL UPDATEs issued straight at the table, because the whole point of
//     putting this in the database is that the writers who matter -- a
//     backfill, a cleanup, a future feeder's migration -- never call the
//     module. A test that only drove calibration/gold.ts would prove the door
//     is locked while leaving the wall untested.
//   * the same rule cannot be walked around in two hops, or flanked by a
//     second row about the same reading
//   * full provenance round-trips, including BOTH annotators' set ids, and
//     cannot be rewritten afterwards
//   * cross-organization references are refused structurally
//   * deleting the source video takes a 'gold' + LOCKED_TEST record with it --
//     the single hardest row in this schema to delete on purpose
//   * held-out boxers (item 7, PR 7b-1): a take naming one, as either fighter,
//     is held out whole -- nomination refuses anything looser than
//     LOCKED_TEST, promotion and holding a boxer out tighten -- and a promoter
//     names whose body points become gold, as the resolution allows (7-Q1 A),
//     only from a take confirmed adults-only (7-Q4 A)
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
import { BODY_POINTS_BY_VERSION } from './calibration/ontology';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-calib-gold-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_calib_gold';
const MIGRATION_RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-calibration-gold-migration.mjs',
);

const BASE_SQL = 'pilot_slice_postgres.sql';
// athletes.deleted_at. Deletion scope B makes the readers this suite drives
// leave a deleted athlete's rows out, and production has had the column since
// the data-retention migration; a database without it is one that never existed.
const RETENTION_SQL = 'pilot_slice_postgres_data_retention_deletion_migration.sql';
const VIDEO_SESSIONS_SQL = 'pilot_slice_postgres_video_sessions_migration.sql';
/* Applied because these suites now seed a recording session and a take: a
   study cuts its clips from teaching footage, and assertVideoClippable
   refuses anything else. It also adds capture_take_id to pilot.video_sessions,
   so it must run after the video-sessions migration, never before. */
const CAPTURE_SESSIONS_SQL = 'pilot_slice_postgres_capture_sessions_migration.sql';
const PROJECTS_SQL = 'pilot_slice_postgres_calibration_projects_migration.sql';
const ANNOTATIONS_SQL = 'pilot_slice_postgres_calibration_annotations_migration.sql';
const ADJUDICATION_SQL = 'pilot_slice_postgres_calibration_adjudication_migration.sql';
// recordAdjudication writes `revision` (OD-2026-08-29-005), so any database
// this suite adjudicates in needs the superseding migration too.
const REVISIONS_SQL = 'pilot_slice_postgres_calibration_adjudication_revisions_migration.sql';
const GOLD_SQL = 'pilot_slice_postgres_calibration_gold_migration.sql';
// Item 7 (PR 7b-1), in the workflow's order: the body-point tables after gold,
// so a 0.4 reading is submitted only with every point; the take marks, which
// give a take its boxers; then the held-out boxers and the gold body readings.
const BODY_POINTS_SQL = 'pilot_slice_postgres_calibration_body_points_migration.sql';
const BODY_POINT_RULES_SQL = 'pilot_slice_postgres_calibration_body_point_rules_migration.sql';
const TAKE_MARKS_SQL = 'pilot_slice_postgres_capture_take_marks_migration.sql';
const GOLD_BODY_POINTS_SQL = 'pilot_slice_postgres_calibration_gold_body_points_migration.sql';

const ORG_ID = 'org-gold';
const OTHER_ORG_ID = 'org-gold-other';
const ANNOTATOR_A = 'acct-gold-a';
const ANNOTATOR_B = 'acct-gold-b';
const ADJUDICATOR = 'acct-gold-reviewer';
const PROMOTER = 'acct-gold-promoter';
const OTHER_ANNOTATOR_A = 'acct-gold-other-a';
const OTHER_ANNOTATOR_B = 'acct-gold-other-b';
const OTHER_ADJUDICATOR = 'acct-gold-other-reviewer';
const VIDEO_ID = 'vs-gold-ready';
const OTHER_VIDEO_ID = 'vs-gold-other-ready';
const CLIP_START_MS = 0;
const CLIP_END_MS = 20_000;

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let gold: typeof import('./calibration/gold');
let adjudication: typeof import('./calibration/adjudication');
let annotations: typeof import('./calibration/annotations');
let projects: typeof import('./calibration/projects');
let ontology: typeof import('./calibration/ontology');
let PROJECT_ID: string;
let OTHER_PROJECT_ID: string;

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

async function freshClient(): Promise<Client> {
  const client = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await client.connect();
  return client;
}

async function runnerDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  for (const file of [BASE_SQL, RETENTION_SQL, VIDEO_SESSIONS_SQL, CAPTURE_SESSIONS_SQL, PROJECTS_SQL, ANNOTATIONS_SQL, ADJUDICATION_SQL]) {
    await client.query(await readMigration(file));
  }
  return client;
}

async function seedTenancy(client: Client): Promise<void> {
  for (const orgId of [ORG_ID, OTHER_ORG_ID]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [orgId],
    );
  }
  for (const accountId of [ANNOTATOR_A, ANNOTATOR_B, ADJUDICATOR, PROMOTER]) {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
       values ($1, 'coach', $2, 'microsoft') on conflict do nothing`,
      [accountId, ORG_ID],
    );
  }
  for (const accountId of [OTHER_ANNOTATOR_A, OTHER_ANNOTATOR_B, OTHER_ADJUDICATOR]) {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
       values ($1, 'coach', $2, 'microsoft') on conflict do nothing`,
      [accountId, OTHER_ORG_ID],
    );
  }
  for (const [videoId, orgId, uploader] of [
    [VIDEO_ID, ORG_ID, ANNOTATOR_A],
    [OTHER_VIDEO_ID, OTHER_ORG_ID, OTHER_ANNOTATOR_A],
  ] as const) {
    /* Teaching footage: assertVideoClippable refuses a video with no capture
       take, because only footage recorded to teach Shadow may become evidence
       a recognizer is taught from. These fixtures predate takes, and a study
       cuts its clips from teaching footage, so this is the accurate
       description rather than a way around the guard. Idempotent, and one
       session per organization is all these suites need. */
    const take = await seedCaptureTake(client, { organizationId: orgId, createdByAccountId: uploader });
    await client.query(
      `insert into pilot.video_sessions
         (video_session_id, organization_id, uploaded_by_account_id, athlete_id, title,
          blob_path, file_name, file_size_bytes, mime_type, status,
          recording_session_id, capture_take_id)
       values ($1, $2, $3, null, 'Sparring', 'p/gold.mp4', 'gold.mp4', 2048, 'video/mp4', 'ready', $4, $5)
       on conflict do nothing`,
      [videoId, orgId, uploader, take.recordingSessionId, take.captureTakeId],
    );
  }
}

interface StageOptions {
  clipCode: string;
  organizationId?: string;
  projectId?: string;
  videoId?: string;
  clipId?: string;
  annotatorA?: string;
  annotatorB?: string;
  adjudicator?: string;
}

interface Staged {
  organizationId: string;
  projectId: string;
  videoId: string;
  clipId: string;
  setA: string;
  setB: string;
  eventA: string;
  eventB: string;
  adjudicationId: string;
  adjudicator: string;
}

/**
 * A clip, two independently submitted readings that disagree, and a reviewer's
 * settled decision between them. Everything a gold record can legitimately be
 * made from, and nothing more.
 */
async function stage(options: StageOptions): Promise<Staged> {
  const organizationId = options.organizationId ?? ORG_ID;
  const projectId = options.projectId ?? PROJECT_ID;
  const videoId = options.videoId ?? VIDEO_ID;
  const clipId = options.clipId ?? crypto.randomUUID();
  const annotatorA = options.annotatorA ?? ANNOTATOR_A;
  const annotatorB = options.annotatorB ?? ANNOTATOR_B;
  const adjudicator = options.adjudicator ?? ADJUDICATOR;

  await projects.createCalibrationClip({
    organizationId,
    calibrationClipId: clipId,
    calibrationProjectId: projectId,
    videoSessionId: videoId,
    clipCode: options.clipCode,
    startMs: CLIP_START_MS,
    endMs: CLIP_END_MS,
    primarySamplingReason: 'isolated_punch',
    createdByAccountId: annotatorA,
  });

  const sets: Record<string, string> = {};
  const events: Record<string, string> = {};
  for (const [key, annotator, punchType] of [
    ['a', annotatorA, 'lead_straight'],
    ['b', annotatorB, 'lead_hook'],
  ] as const) {
    const setId = crypto.randomUUID();
    await annotations.openAnnotationSet({
      organizationId,
      annotationSetId: setId,
      calibrationClipId: clipId,
      annotatorAccountId: annotator,
      ontologyVersion: ontology.BOXING_ONTOLOGY_VERSION_0_1,
    });
    const event = await annotations.recordAnnotationEvent({
      organizationId,
      eventId: crypto.randomUUID(),
      annotationSetId: setId,
      eventClass: 'punch',
      actorTrack: 'red',
      startMs: 1_000,
      endMs: 1_400,
      physicalHand: 'left',
      handRole: 'lead',
      punchType,
      targetZone: 'head',
      contactResult: 'clean_target_contact',
      visibility: 'clear',
      certainty: 'clear',
    });
    await annotations.submitAnnotationSet(organizationId, setId);
    sets[key] = setId;
    events[key] = event.event_id;
  }

  const adjudicationId = crypto.randomUUID();
  await adjudication.recordAdjudication({
    organizationId,
    adjudicationId,
    calibrationClipId: clipId,
    annotationSetIdA: sets.a,
    annotationSetIdB: sets.b,
    sourceEventIdA: events.a,
    sourceEventIdB: events.b,
    resolutionType: 'accept_a',
    adjudicatorAccountId: adjudicator,
    ontologyVersion: ontology.BOXING_ONTOLOGY_VERSION_0_1,
    expectedCurrentRevision: 0,
    fields: [
      {
        adjudicatedFieldId: crypto.randomUUID(),
        fieldName: 'punch_type',
        disagreementCategory: 'PUNCH_TYPE',
        resolvedFrom: 'annotator_a',
        resolvedValue: 'lead_straight',
      },
    ],
  });

  return {
    organizationId,
    projectId,
    videoId,
    clipId,
    setA: sets.a,
    setB: sets.b,
    eventA: events.a,
    eventB: events.b,
    adjudicationId,
    adjudicator,
  };
}

/** The raw INSERT a backfill would write, with every column named. */
function rawInsert(client: Client, values: Record<string, unknown>): Promise<unknown> {
  const columns = Object.keys(values);
  const placeholders = columns.map((_, index) => `$${index + 1}`);
  return client.query(
    `insert into pilot.calibration_gold_records (${columns.join(', ')})
     values (${placeholders.join(', ')})`,
    Object.values(values),
  );
}

function goldColumnsFor(staged: Staged, overrides: Record<string, unknown> = {}) {
  return {
    organization_id: staged.organizationId,
    gold_record_id: crypto.randomUUID(),
    calibration_project_id: staged.projectId,
    calibration_clip_id: staged.clipId,
    video_session_id: staged.videoId,
    ontology_version: 'boxing-ontology-0.1',
    adjudication_id: staged.adjudicationId,
    adjudicator_account_id: staged.adjudicator,
    annotation_set_id_a: staged.setA,
    annotation_set_id_b: staged.setB,
    eligibility: 'TRAINING_ELIGIBLE',
    ...overrides,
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
      reject(new Error(`Embedded Postgres process exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${TEST_DB_NAME}`);
  await admin.query(`create database ${TEST_DB_NAME}`);
  await admin.end();

  const migrateClient = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await migrateClient.connect();
  for (const file of [
    BASE_SQL,
    RETENTION_SQL,
    VIDEO_SESSIONS_SQL,
    CAPTURE_SESSIONS_SQL,
    PROJECTS_SQL,
    ANNOTATIONS_SQL,
    ADJUDICATION_SQL,
    REVISIONS_SQL,
    GOLD_SQL,
    BODY_POINTS_SQL,
    BODY_POINT_RULES_SQL,
    'pilot_slice_postgres_calibration_remark_pass_migration.sql',
    // annotations.ts reads received_from_event_id (plan PR #2350, RP-2).
    'pilot_slice_postgres_calibration_received_punch_migration.sql',
    TAKE_MARKS_SQL,
    GOLD_BODY_POINTS_SQL,
  ]) {
    await migrateClient.query(await readMigration(file));
  }
  await seedTenancy(migrateClient);
  await migrateClient.end();

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';

  gold = await import('./calibration/gold');
  adjudication = await import('./calibration/adjudication');
  annotations = await import('./calibration/annotations');
  projects = await import('./calibration/projects');
  ontology = await import('./calibration/ontology');

  PROJECT_ID = crypto.randomUUID();
  await projects.createCalibrationProject({
    organizationId: ORG_ID,
    calibrationProjectId: PROJECT_ID,
    name: 'Gold slice study',
    ontologyVersion: ontology.BOXING_ONTOLOGY_VERSION_0_1,
    createdByAccountId: ANNOTATOR_A,
  });

  OTHER_PROJECT_ID = crypto.randomUUID();
  await projects.createCalibrationProject({
    organizationId: OTHER_ORG_ID,
    calibrationProjectId: OTHER_PROJECT_ID,
    name: 'Another gym study',
    ontologyVersion: ontology.BOXING_ONTOLOGY_VERSION_0_1,
    createdByAccountId: OTHER_ANNOTATOR_A,
  });
});

afterAll(async () => {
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

describe('nothing arrives as gold', () => {
  test('a nomination lands as a candidate, unpromoted and unattributed', async () => {
    const staged = await stage({ clipCode: 'G-NOM' });
    const record = await gold.nominateGoldCandidate({
      organizationId: ORG_ID,
      goldRecordId: crypto.randomUUID(),
      adjudicationId: staged.adjudicationId,
      eligibility: 'TRAINING_ELIGIBLE',
    });

    expect(record.governance_state).toBe('candidate');
    expect(record.promoted_by_account_id).toBeNull();
    expect(record.promoted_at).toBeNull();
  });

  test('a superseded adjudication cannot be nominated; the current answer can', async () => {
    // OD-2026-08-29-004, -005: a second adjudication of the same disagreement
    // is a correction. The first is kept as history, and history is the
    // reading somebody went back and replaced -- not reference data.
    const staged = await stage({ clipCode: 'G-SUPERSEDED' });
    const correctionId = crypto.randomUUID();
    await adjudication.recordAdjudication({
      organizationId: ORG_ID,
      adjudicationId: correctionId,
      calibrationClipId: staged.clipId,
      annotationSetIdA: staged.setA,
      annotationSetIdB: staged.setB,
      sourceEventIdA: staged.eventA,
      sourceEventIdB: staged.eventB,
      resolutionType: 'accept_b',
      adjudicatorAccountId: staged.adjudicator,
      ontologyVersion: ontology.BOXING_ONTOLOGY_VERSION_0_1,
      expectedCurrentRevision: 1,
    });

    const refusedId = crypto.randomUUID();
    const refused = await gold.nominateGoldCandidate({
      organizationId: ORG_ID,
      goldRecordId: refusedId,
      adjudicationId: staged.adjudicationId,
      eligibility: 'TRAINING_ELIGIBLE',
    }).then(() => null, (error: unknown) => error as { message?: string; code?: string; status?: number });
    expect(refused?.message).toMatch(/has been corrected by a later one/);
    expect(refused?.code).toBe('CALIBRATION_GOLD_SOURCE_SUPERSEDED');
    expect(refused?.status).toBe(409);

    const client = await freshClient();
    try {
      const written = await client.query(
        `select 1 from pilot.calibration_gold_records
          where organization_id = $1 and gold_record_id = $2`,
        [ORG_ID, refusedId],
      );
      expect(written.rowCount).toBe(0);
    } finally {
      await client.end();
    }

    const record = await gold.nominateGoldCandidate({
      organizationId: ORG_ID,
      goldRecordId: crypto.randomUUID(),
      adjudicationId: correctionId,
      eligibility: 'TRAINING_ELIGIBLE',
    });
    expect(record.governance_state).toBe('candidate');
  });

  test('Teach Shadow coverage counts one settled disagreement once, however often it was corrected', async () => {
    // "Adjudications settled" is a count of answers. A correction is a later
    // revision of the same disagreement, not a second thing settled.
    const { coverageForVersion, readTeachShadowCoverage } = await import('./teachShadow/coverage');
    const before = coverageForVersion(await readTeachShadowCoverage(ORG_ID), ontology.BOXING_ONTOLOGY_VERSION_0_1)!.adjudications;

    // stage() settles (A's mark, B's mark) once.
    const staged = await stage({ clipCode: 'G-COVERAGE' });
    const base = {
      organizationId: ORG_ID,
      calibrationClipId: staged.clipId,
      annotationSetIdA: staged.setA,
      annotationSetIdB: staged.setB,
      adjudicatorAccountId: staged.adjudicator,
      ontologyVersion: ontology.BOXING_ONTOLOGY_VERSION_0_1,
    };
    // Corrected twice more ...
    for (const expected of [1, 2]) {
      await adjudication.recordAdjudication({
        ...base,
        sourceEventIdA: staged.eventA,
        sourceEventIdB: staged.eventB,
        adjudicationId: crypto.randomUUID(),
        resolutionType: 'accept_b',
        expectedCurrentRevision: expected,
      });
    }
    // ... and a second disagreement (A's mark against nothing), settled twice.
    for (const expected of [0, 1]) {
      await adjudication.recordAdjudication({
        ...base,
        sourceEventIdA: staged.eventA,
        sourceEventIdB: null,
        adjudicationId: crypto.randomUUID(),
        resolutionType: 'accept_a',
        expectedCurrentRevision: expected,
      });
    }

    // Five rows, two things settled.
    const after = coverageForVersion(await readTeachShadowCoverage(ORG_ID), ontology.BOXING_ONTOLOGY_VERSION_0_1)!.adjudications;
    expect(after - before).toBe(2);
  });

  test('a raw INSERT that arrives as gold is refused by the trigger, attribution and all', async () => {
    // THE CASE THE CHECK CANNOT HOLD. This row satisfies the promotion
    // attestation completely -- it names a promoter and a time. What makes it
    // wrong is that promotion never happened as a separate, deliberate act,
    // and only a trigger can see the difference between an INSERT and an
    // UPDATE. This is the shape a bulk import produces.
    const staged = await stage({ clipCode: 'G-BORN' });
    const client = await freshClient();
    try {
      await expect(
        rawInsert(
          client,
          goldColumnsFor(staged, {
            governance_state: 'gold',
            promoted_by_account_id: PROMOTER,
            promoted_at: new Date().toISOString(),
          }),
        ),
      ).rejects.toThrow(/CALIBRATION_GOLD_PROMOTION_MUST_BE_A_SEPARATE_ACT/);
    } finally {
      await client.end();
    }
  });

  test('arriving excluded IS permitted -- the asymmetry is deliberate', async () => {
    // Arriving excluded adds nothing to the reference dataset. Arriving gold
    // adds something, and everything added must be chosen.
    const staged = await stage({ clipCode: 'G-BORN-EXCLUDED' });
    const client = await freshClient();
    try {
      await expect(
        rawInsert(client, goldColumnsFor(staged, { governance_state: 'excluded' })),
      ).resolves.toBeDefined();
    } finally {
      await client.end();
    }
  });
});

describe('promotion is a deliberate, attributed act', () => {
  test('promoting names the human and the moment, and only that record', async () => {
    const staged = await stage({ clipCode: 'G-PROMOTE' });
    const candidate = await gold.nominateGoldCandidate({
      organizationId: ORG_ID,
      goldRecordId: crypto.randomUUID(),
      adjudicationId: staged.adjudicationId,
      eligibility: 'TRAINING_ELIGIBLE',
    });

    const promoted = await gold.promoteGoldRecord({
      organizationId: ORG_ID,
      goldRecordId: candidate.gold_record_id,
      promotedByAccountId: PROMOTER,
    });

    expect(promoted.governance_state).toBe('gold');
    expect(promoted.promoted_by_account_id).toBe(PROMOTER);
    expect(promoted.promoted_at).not.toBeNull();
    // Eligibility is untouched by promotion: "is this reference data" and
    // "what may it be used for" are two questions.
    expect(promoted.eligibility).toBe('TRAINING_ELIGIBLE');
  });

  test('an unattributed promotion is refused by the CHECK, not by this module', async () => {
    const staged = await stage({ clipCode: 'G-UNATTRIBUTED' });
    const candidate = await gold.nominateGoldCandidate({
      organizationId: ORG_ID,
      goldRecordId: crypto.randomUUID(),
      adjudicationId: staged.adjudicationId,
      eligibility: 'VALIDATION_ONLY',
    });

    const client = await freshClient();
    try {
      await expect(
        client.query(
          `update pilot.calibration_gold_records
              set governance_state = 'gold'
            where organization_id = $1 and gold_record_id = $2`,
          [ORG_ID, candidate.gold_record_id],
        ),
      ).rejects.toThrow(/pilot_calibration_gold_promotion_attested/);
    } finally {
      await client.end();
    }
  });

  test('a record that is NOT gold cannot carry promotion attribution either', async () => {
    // The backwards half of the attestation, the half that is easy to leave
    // out. Without it a candidate could name a promoter who promoted nothing.
    const staged = await stage({ clipCode: 'G-FALSE-PROMOTER' });
    const candidate = await gold.nominateGoldCandidate({
      organizationId: ORG_ID,
      goldRecordId: crypto.randomUUID(),
      adjudicationId: staged.adjudicationId,
      eligibility: 'VALIDATION_ONLY',
    });

    const client = await freshClient();
    try {
      await expect(
        client.query(
          `update pilot.calibration_gold_records
              set promoted_by_account_id = $3, promoted_at = now()
            where organization_id = $1 and gold_record_id = $2`,
          [ORG_ID, candidate.gold_record_id, PROMOTER],
        ),
      ).rejects.toThrow(/pilot_calibration_gold_promotion_attested/);
    } finally {
      await client.end();
    }
  });

  test('promoting a record that is already gold is refused rather than re-stamped', async () => {
    const staged = await stage({ clipCode: 'G-REPROMOTE' });
    const candidate = await gold.nominateGoldCandidate({
      organizationId: ORG_ID,
      goldRecordId: crypto.randomUUID(),
      adjudicationId: staged.adjudicationId,
      eligibility: 'TRAINING_ELIGIBLE',
    });
    await gold.promoteGoldRecord({
      organizationId: ORG_ID,
      goldRecordId: candidate.gold_record_id,
      promotedByAccountId: PROMOTER,
    });

    await expect(
      gold.promoteGoldRecord({
        organizationId: ORG_ID,
        goldRecordId: candidate.gold_record_id,
        promotedByAccountId: ADJUDICATOR,
      }),
    ).rejects.toThrow(/only a candidate can be promoted/);
  });

  test('there is no bulk promotion path in the module', () => {
    // "Promote everything adjudicated in this project" is the act the order
    // forbids, and it arrives wearing a reasonable name. Pinned as a test so
    // adding one is a deliberate, visible act rather than a convenience.
    const exported = Object.keys(gold).filter((name) => /promot/i.test(name));
    expect(exported).toEqual(['promoteGoldRecord']);
  });
});

describe('a LOCKED_TEST record cannot become training data', () => {
  /** A promoted, held-out record: the row this whole slice exists to protect. */
  async function lockedTestGoldRecord(clipCode: string): Promise<string> {
    const staged = await stage({ clipCode });
    const candidate = await gold.nominateGoldCandidate({
      organizationId: ORG_ID,
      goldRecordId: crypto.randomUUID(),
      adjudicationId: staged.adjudicationId,
      eligibility: 'LOCKED_TEST',
    });
    const promoted = await gold.promoteGoldRecord({
      organizationId: ORG_ID,
      goldRecordId: candidate.gold_record_id,
      promotedByAccountId: PROMOTER,
    });
    expect(promoted.eligibility).toBe('LOCKED_TEST');
    expect(promoted.governance_state).toBe('gold');
    return promoted.gold_record_id;
  }

  test('a raw SQL UPDATE straight at the table is refused by the trigger', async () => {
    // THE CORE CLAIM, and it is deliberately asserted with raw SQL rather than
    // through calibration/gold.ts. A backfill, a cleanup script, or a psql
    // session at 2am all look exactly like this statement, and none of them
    // call the module. If this only worked through the module, the rule would
    // be a promise rather than a property.
    const goldRecordId = await lockedTestGoldRecord('G-LOCKED-RAW');
    const client = await freshClient();
    try {
      await expect(
        client.query(
          `update pilot.calibration_gold_records
              set eligibility = 'TRAINING_ELIGIBLE'
            where organization_id = $1 and gold_record_id = $2`,
          [ORG_ID, goldRecordId],
        ),
      ).rejects.toThrow(/CALIBRATION_GOLD_LOCKED_TEST_IS_TERMINAL/);

      const after = await gold.getGoldRecord(ORG_ID, goldRecordId);
      expect(after?.eligibility).toBe('LOCKED_TEST');
    } finally {
      await client.end();
    }
  });

  test('a blanket UPDATE over the whole table is refused too, and changes nothing', async () => {
    // The realistic shape of the accident: not a targeted statement, but one
    // that sweeps a column across every row. It must fail loudly rather than
    // updating everything except the held-out rows.
    //
    // Either refusal is the correct outcome and which one fires depends on the
    // scan order over rows this suite has already left behind -- a
    // VALIDATION_ONLY record trips the loosening rule, a LOCKED_TEST one trips
    // the terminal rule. What is asserted precisely is the consequence: the
    // whole statement fails, so the held-out record is untouched.
    const goldRecordId = await lockedTestGoldRecord('G-LOCKED-SWEEP');
    const client = await freshClient();
    try {
      await expect(
        client.query(`update pilot.calibration_gold_records set eligibility = 'TRAINING_ELIGIBLE'`),
      ).rejects.toThrow(/CALIBRATION_GOLD_(LOCKED_TEST_IS_TERMINAL|ELIGIBILITY_LOOSENED)/);

      const after = await gold.getGoldRecord(ORG_ID, goldRecordId);
      expect(after?.eligibility).toBe('LOCKED_TEST');
    } finally {
      await client.end();
    }
  });

  test('the two-hop launder through VALIDATION_ONLY is refused at the first hop', async () => {
    // LOCKED_TEST -> VALIDATION_ONLY -> TRAINING_ELIGIBLE would reach the
    // forbidden state through two individually-legal-looking updates. This is
    // why LOCKED_TEST is terminal rather than merely one-directional.
    const goldRecordId = await lockedTestGoldRecord('G-LOCKED-LAUNDER');
    const client = await freshClient();
    try {
      await expect(
        client.query(
          `update pilot.calibration_gold_records
              set eligibility = 'VALIDATION_ONLY'
            where organization_id = $1 and gold_record_id = $2`,
          [ORG_ID, goldRecordId],
        ),
      ).rejects.toThrow(/CALIBRATION_GOLD_LOCKED_TEST_IS_TERMINAL/);
    } finally {
      await client.end();
    }
  });

  test('VALIDATION_ONLY cannot be loosened to TRAINING_ELIGIBLE either', async () => {
    const staged = await stage({ clipCode: 'G-VALIDATION-LOOSEN' });
    const candidate = await gold.nominateGoldCandidate({
      organizationId: ORG_ID,
      goldRecordId: crypto.randomUUID(),
      adjudicationId: staged.adjudicationId,
      eligibility: 'VALIDATION_ONLY',
    });

    const client = await freshClient();
    try {
      await expect(
        client.query(
          `update pilot.calibration_gold_records
              set eligibility = 'TRAINING_ELIGIBLE'
            where organization_id = $1 and gold_record_id = $2`,
          [ORG_ID, candidate.gold_record_id],
        ),
      ).rejects.toThrow(/CALIBRATION_GOLD_ELIGIBILITY_LOOSENED/);
    } finally {
      await client.end();
    }
  });

  test('the ratchet still turns toward tighter, including after promotion', async () => {
    const staged = await stage({ clipCode: 'G-TIGHTEN' });
    const candidate = await gold.nominateGoldCandidate({
      organizationId: ORG_ID,
      goldRecordId: crypto.randomUUID(),
      adjudicationId: staged.adjudicationId,
      eligibility: 'TRAINING_ELIGIBLE',
    });
    await gold.promoteGoldRecord({
      organizationId: ORG_ID,
      goldRecordId: candidate.gold_record_id,
      promotedByAccountId: PROMOTER,
    });

    const validation = await gold.tightenGoldEligibility({
      organizationId: ORG_ID,
      goldRecordId: candidate.gold_record_id,
      eligibility: 'VALIDATION_ONLY',
    });
    expect(validation.eligibility).toBe('VALIDATION_ONLY');

    const locked = await gold.tightenGoldEligibility({
      organizationId: ORG_ID,
      goldRecordId: candidate.gold_record_id,
      eligibility: 'LOCKED_TEST',
    });
    expect(locked.eligibility).toBe('LOCKED_TEST');
    // Still gold, still attributed to the person who promoted it.
    expect(locked.governance_state).toBe('gold');
    expect(locked.promoted_by_account_id).toBe(PROMOTER);
  });

  test('the module refuses a loosening with a 400 before the trigger has to', async () => {
    const staged = await stage({ clipCode: 'G-TIGHTEN-REFUSE' });
    const candidate = await gold.nominateGoldCandidate({
      organizationId: ORG_ID,
      goldRecordId: crypto.randomUUID(),
      adjudicationId: staged.adjudicationId,
      eligibility: 'LOCKED_TEST',
    });

    await expect(
      gold.tightenGoldEligibility({
        organizationId: ORG_ID,
        goldRecordId: candidate.gold_record_id,
        eligibility: 'TRAINING_ELIGIBLE',
      }),
    ).rejects.toThrow(/LOCKED_TEST cannot be loosened to TRAINING_ELIGIBLE/);
  });

  test('a second, looser record for the same reading is refused -- the ratchet cannot be flanked', async () => {
    // Without one-record-per-adjudication, the rule above needs no UPDATE to
    // walk around: leave the LOCKED_TEST row alone and INSERT a
    // TRAINING_ELIGIBLE one about the same adjudicated reading. Two rows
    // disagreeing about whether one reading is held out is exactly the state
    // the ratchet exists to prevent.
    const staged = await stage({ clipCode: 'G-FLANK' });
    await gold.nominateGoldCandidate({
      organizationId: ORG_ID,
      goldRecordId: crypto.randomUUID(),
      adjudicationId: staged.adjudicationId,
      eligibility: 'LOCKED_TEST',
    });

    await expect(
      gold.nominateGoldCandidate({
        organizationId: ORG_ID,
        goldRecordId: crypto.randomUUID(),
        adjudicationId: staged.adjudicationId,
        eligibility: 'TRAINING_ELIGIBLE',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'CALIBRATION_GOLD_ALREADY_NOMINATED', message: 'This adjudication already has a gold record' });

    const client = await freshClient();
    try {
      await expect(
        rawInsert(client, goldColumnsFor(staged, { eligibility: 'TRAINING_ELIGIBLE' })),
      ).rejects.toThrow(/pilot_calibration_gold_one_per_adjudication/);
    } finally {
      await client.end();
    }
  });

  test('an eligibility outside the vocabulary is rejected, never coerced', async () => {
    const staged = await stage({ clipCode: 'G-VOCAB' });
    await expect(
      gold.nominateGoldCandidate({
        organizationId: ORG_ID,
        goldRecordId: crypto.randomUUID(),
        adjudicationId: staged.adjudicationId,
        eligibility: 'MAYBE_TRAINING' as never,
      }),
    ).rejects.toThrow(/eligibility/);

    const client = await freshClient();
    try {
      await expect(
        rawInsert(client, goldColumnsFor(staged, { eligibility: 'MAYBE_TRAINING' })),
      ).rejects.toThrow(/calibration_gold_records_eligibility_check/);
    } finally {
      await client.end();
    }
  });
});

describe('a gold record retains where it came from', () => {
  test('full provenance round-trips, including BOTH annotators', async () => {
    const staged = await stage({ clipCode: 'G-PROVENANCE' });
    const created = await gold.nominateGoldCandidate({
      organizationId: ORG_ID,
      goldRecordId: crypto.randomUUID(),
      adjudicationId: staged.adjudicationId,
      eligibility: 'VALIDATION_ONLY',
      notes: 'Clean isolated jab, both readings agreed on timing.',
    });

    const readBack = await gold.getGoldRecord(ORG_ID, created.gold_record_id);
    expect(readBack).not.toBeNull();
    expect({
      calibration_project_id: readBack?.calibration_project_id,
      calibration_clip_id: readBack?.calibration_clip_id,
      video_session_id: readBack?.video_session_id,
      ontology_version: readBack?.ontology_version,
      adjudication_id: readBack?.adjudication_id,
      adjudicator_account_id: readBack?.adjudicator_account_id,
      annotation_set_id_a: readBack?.annotation_set_id_a,
      annotation_set_id_b: readBack?.annotation_set_id_b,
    }).toEqual({
      calibration_project_id: PROJECT_ID,
      calibration_clip_id: staged.clipId,
      video_session_id: VIDEO_ID,
      ontology_version: 'boxing-ontology-0.1',
      adjudication_id: staged.adjudicationId,
      adjudicator_account_id: ADJUDICATOR,
      annotation_set_id_a: staged.setA,
      annotation_set_id_b: staged.setB,
    });

    // The two set ids lead back to two DIFFERENT people. A gold record that
    // cannot say which two produced the reading is not governed data.
    const setA = await annotations.getAnnotationSet(ORG_ID, staged.setA);
    const setB = await annotations.getAnnotationSet(ORG_ID, staged.setB);
    expect(setA?.annotator_account_id).toBe(ANNOTATOR_A);
    expect(setB?.annotator_account_id).toBe(ANNOTATOR_B);
    expect(setA?.annotator_account_id).not.toBe(setB?.annotator_account_id);
  });

  test('provenance cannot be rewritten after the fact', async () => {
    // The foreign keys stop an INCONSISTENT provenance. They do nothing about
    // repointing a promoted record at a different, perfectly consistent one --
    // which is how a record keeps its attribution while quietly changing what
    // it is a record OF.
    const staged = await stage({ clipCode: 'G-FREEZE' });
    const other = await stage({ clipCode: 'G-FREEZE-OTHER' });
    const candidate = await gold.nominateGoldCandidate({
      organizationId: ORG_ID,
      goldRecordId: crypto.randomUUID(),
      adjudicationId: staged.adjudicationId,
      eligibility: 'TRAINING_ELIGIBLE',
    });

    const client = await freshClient();
    try {
      for (const [column, value] of [
        ['adjudication_id', other.adjudicationId],
        ['annotation_set_id_a', other.setA],
        ['calibration_clip_id', other.clipId],
        ['ontology_version', 'boxing-ontology-0.2'],
        ['adjudicator_account_id', PROMOTER],
      ] as const) {
        await expect(
          client.query(
            `update pilot.calibration_gold_records
                set ${column} = $3
              where organization_id = $1 and gold_record_id = $2`,
            [ORG_ID, candidate.gold_record_id, value],
          ),
        ).rejects.toThrow(/CALIBRATION_GOLD_PROVENANCE_IMMUTABLE/);
      }
    } finally {
      await client.end();
    }
  });

  test('the two annotators cannot be swapped at insert time', async () => {
    // A and B are not interchangeable: the adjudication says which reading was
    // whose, and a gold record that reversed them would credit an observation
    // to the wrong person while looking entirely well-formed.
    const staged = await stage({ clipCode: 'G-SWAP' });
    const client = await freshClient();
    try {
      await expect(
        rawInsert(
          client,
          goldColumnsFor(staged, {
            annotation_set_id_a: staged.setB,
            annotation_set_id_b: staged.setA,
          }),
        ),
      ).rejects.toThrow(/pilot_calibration_gold_adjudication_fk/);
    } finally {
      await client.end();
    }
  });

  test('an unresolvable adjudication settled no reading to govern', async () => {
    // The adjudication migration's own words: a gold dataset built from forced
    // verdicts would carry a confidence nobody earned. One built from
    // UNRESOLVED ones would carry a verdict nobody reached.
    const staged = await stage({ clipCode: 'G-UNRESOLVABLE' });
    const unresolvableId = crypto.randomUUID();
    await adjudication.recordAdjudication({
      organizationId: ORG_ID,
      adjudicationId: unresolvableId,
      calibrationClipId: staged.clipId,
      annotationSetIdA: staged.setB,
      annotationSetIdB: staged.setA,
      sourceEventIdA: staged.eventB,
      sourceEventIdB: staged.eventA,
      resolutionType: 'unresolvable',
      adjudicatorAccountId: ADJUDICATOR,
      ontologyVersion: ontology.BOXING_ONTOLOGY_VERSION_0_1,
      expectedCurrentRevision: 0,
    });

    await expect(
      gold.nominateGoldCandidate({
        organizationId: ORG_ID,
        goldRecordId: crypto.randomUUID(),
        adjudicationId: unresolvableId,
        eligibility: 'TRAINING_ELIGIBLE',
      }),
    ).rejects.toThrow(/settled no reading to govern/);
  });

  test('an adjudication that does not exist here is a 404, not a half-written row', async () => {
    const missingId = crypto.randomUUID();
    await expect(
      gold.nominateGoldCandidate({
        organizationId: ORG_ID,
        goldRecordId: crypto.randomUUID(),
        adjudicationId: missingId,
        eligibility: 'TRAINING_ELIGIBLE',
      }),
    ).rejects.toThrow(/^Not found/);
  });
});

describe('a gold record cannot reach across organizations', () => {
  test("a clip id shared with another gym does not let a record borrow that gym's clip", async () => {
    // THE PRECISE TENANCY TEST. The other organization's clip is given the SAME
    // calibration_clip_id -- legal, because the primary key is (organization_id,
    // calibration_clip_id) -- and a different project and video. The gold row
    // below then names this organization, this organization's adjudication and
    // annotation sets, and the OTHER organization's project and video.
    //
    // Every foreign key except the clip's is satisfied. Only
    // organization_id's presence in pilot_calibration_gold_clip_fk refuses it:
    // strip organization_id from that key and this row becomes storable.
    const staged = await stage({ clipCode: 'G-TENANCY' });
    await stage({
      clipCode: 'G-TENANCY-MIRROR',
      organizationId: OTHER_ORG_ID,
      projectId: OTHER_PROJECT_ID,
      videoId: OTHER_VIDEO_ID,
      clipId: staged.clipId,
      annotatorA: OTHER_ANNOTATOR_A,
      annotatorB: OTHER_ANNOTATOR_B,
      adjudicator: OTHER_ADJUDICATOR,
    });

    const client = await freshClient();
    try {
      await expect(
        rawInsert(
          client,
          goldColumnsFor(staged, {
            calibration_project_id: OTHER_PROJECT_ID,
            video_session_id: OTHER_VIDEO_ID,
          }),
        ),
      ).rejects.toThrow(/pilot_calibration_gold_clip_fk/);
    } finally {
      await client.end();
    }
  });

  test("another organization's whole provenance is refused outright", async () => {
    const staged = await stage({ clipCode: 'G-TENANCY-WHOLE' });
    const client = await freshClient();
    try {
      await expect(
        rawInsert(client, goldColumnsFor(staged, { organization_id: OTHER_ORG_ID })),
      ).rejects.toThrow(/pilot_calibration_gold_/);
    } finally {
      await client.end();
    }
  });

  test('a gold record is invisible from another organization', async () => {
    const staged = await stage({ clipCode: 'G-TENANCY-READ' });
    const record = await gold.nominateGoldCandidate({
      organizationId: ORG_ID,
      goldRecordId: crypto.randomUUID(),
      adjudicationId: staged.adjudicationId,
      eligibility: 'TRAINING_ELIGIBLE',
    });

    expect(await gold.getGoldRecord(OTHER_ORG_ID, record.gold_record_id)).toBeNull();
    expect(await gold.listGoldRecordsForProject(OTHER_ORG_ID, PROJECT_ID)).toEqual([]);
    await expect(
      gold.promoteGoldRecord({
        organizationId: OTHER_ORG_ID,
        goldRecordId: record.gold_record_id,
        promotedByAccountId: PROMOTER,
      }),
    ).rejects.toThrow(/^Not found/);
  });
});

describe('a governed dataset never blocks a deletion request', () => {
  test('deleting the source video takes a gold + LOCKED_TEST record with it', async () => {
    // THE HARDEST ROW IN THIS SCHEMA TO DELETE ON PURPOSE: promoted into the
    // reference dataset AND held out of training. If any row could be given a
    // reason to survive a data-deletion request made on behalf of a minor, it
    // would be this one. It must not, and the naive form of the annotations
    // freeze trigger would have broken exactly this while looking correct.
    const client = await freshClient();
    try {
      // Teaching footage, like every other video these suites clip. See the
      // note in the seed.
      const doomedTake = await seedCaptureTake(client, { organizationId: ORG_ID, createdByAccountId: ANNOTATOR_A });
      await client.query(
        `insert into pilot.video_sessions
           (video_session_id, organization_id, uploaded_by_account_id, athlete_id, title,
            blob_path, file_name, file_size_bytes, mime_type, status,
            recording_session_id, capture_take_id)
         values ('vs-gold-doomed', $1, $2, null, 'Doomed', 'p/d.mp4', 'd.mp4', 10, 'video/mp4', 'ready', $3, $4)`,
        [ORG_ID, ANNOTATOR_A, doomedTake.recordingSessionId, doomedTake.captureTakeId],
      );
      const staged = await stage({ clipCode: 'G-DOOMED', videoId: 'vs-gold-doomed' });
      const candidate = await gold.nominateGoldCandidate({
        organizationId: ORG_ID,
        goldRecordId: crypto.randomUUID(),
        adjudicationId: staged.adjudicationId,
        eligibility: 'LOCKED_TEST',
      });
      const promoted = await gold.promoteGoldRecord({
        organizationId: ORG_ID,
        goldRecordId: candidate.gold_record_id,
        promotedByAccountId: PROMOTER,
      });
      expect(promoted.governance_state).toBe('gold');
      expect(promoted.eligibility).toBe('LOCKED_TEST');

      await client.query(`delete from pilot.video_sessions where video_session_id = 'vs-gold-doomed'`);

      expect(await gold.getGoldRecord(ORG_ID, promoted.gold_record_id)).toBeNull();
    } finally {
      await client.end();
    }
  });

  test('deleting the adjudication alone also removes the record built from it', async () => {
    const staged = await stage({ clipCode: 'G-ADJ-DELETED' });
    const record = await gold.nominateGoldCandidate({
      organizationId: ORG_ID,
      goldRecordId: crypto.randomUUID(),
      adjudicationId: staged.adjudicationId,
      eligibility: 'TRAINING_ELIGIBLE',
    });

    const client = await freshClient();
    try {
      await client.query(
        `delete from pilot.calibration_adjudications
          where organization_id = $1 and adjudication_id = $2`,
        [ORG_ID, staged.adjudicationId],
      );
      expect(await gold.getGoldRecord(ORG_ID, record.gold_record_id)).toBeNull();
    } finally {
      await client.end();
    }
  });
});

describe('the governance read-out', () => {
  test('lists candidates, gold and excluded alike for one study', async () => {
    // A read-out showing only the promoted rows would answer "what is in the
    // dataset" while hiding "what was considered and kept out", and the second
    // question is the one an audit is usually asking.
    const projectId = crypto.randomUUID();
    await projects.createCalibrationProject({
      organizationId: ORG_ID,
      calibrationProjectId: projectId,
      name: 'Gold read-out study',
      ontologyVersion: ontology.BOXING_ONTOLOGY_VERSION_0_1,
      createdByAccountId: ANNOTATOR_A,
    });

    const states: string[] = [];
    for (const [index, action] of ['leave', 'promote', 'exclude'].entries()) {
      const staged = await stage({ clipCode: `G-READOUT-${index}`, projectId });
      const candidate = await gold.nominateGoldCandidate({
        organizationId: ORG_ID,
        goldRecordId: crypto.randomUUID(),
        adjudicationId: staged.adjudicationId,
        eligibility: 'TRAINING_ELIGIBLE',
      });
      if (action === 'promote') {
        await gold.promoteGoldRecord({
          organizationId: ORG_ID,
          goldRecordId: candidate.gold_record_id,
          promotedByAccountId: PROMOTER,
        });
      }
      if (action === 'exclude') {
        const excluded = await gold.excludeGoldRecord({
          organizationId: ORG_ID,
          goldRecordId: candidate.gold_record_id,
          notes: 'Camera cut across the exchange.',
        });
        expect(excluded.promoted_by_account_id).toBeNull();
      }
      states.push(action);
    }

    const listed = await gold.listGoldRecordsForProject(ORG_ID, projectId);
    expect(listed).toHaveLength(states.length);
    expect(listed.map((row) => row.governance_state).sort()).toEqual([
      'candidate',
      'excluded',
      'gold',
    ]);
  });
});

describe('the shipped migration runner', () => {
  test('REFUSES a database where the gold migration never ran', async () => {
    const runnerModule = await nativeDynamicImport(pathToFileURL(MIGRATION_RUNNER_PATH).href);
    const applyMigrationTransaction = runnerModule.applyMigrationTransaction as (
      client: Client,
      sql: string,
    ) => Promise<void>;
    const client = await runnerDatabase('ppbf_test_calib_gold_no');
    try {
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(
        /CALIBRATION_GOLD_NOT_READY/,
      );
    } finally {
      await client.end();
    }
  });

  test('REFUSES a database whose triggers were dropped but whose table is intact', async () => {
    // The failure a table-existence check cannot see. Every constraint is in
    // place; the rules that stop a WELL-FORMED row are gone.
    const runnerModule = await nativeDynamicImport(pathToFileURL(MIGRATION_RUNNER_PATH).href);
    const applyMigrationTransaction = runnerModule.applyMigrationTransaction as (
      client: Client,
      sql: string,
    ) => Promise<void>;
    const client = await runnerDatabase('ppbf_test_calib_gold_notrigger');
    try {
      await client.query(await readMigration(GOLD_SQL));
      await client.query(
        `drop trigger pilot_calibration_gold_eligibility_ratchet
           on pilot.calibration_gold_records`,
      );
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(
        /CALIBRATION_GOLD_NOT_READY/,
      );
    } finally {
      await client.end();
    }
  });

  test('ACCEPTS a correctly migrated database, and a re-apply stays a no-op', async () => {
    const runnerModule = await nativeDynamicImport(pathToFileURL(MIGRATION_RUNNER_PATH).href);
    const applyMigrationTransaction = runnerModule.applyMigrationTransaction as (
      client: Client,
      sql: string,
    ) => Promise<void>;
    const client = await runnerDatabase('ppbf_test_calib_gold_ok');
    try {
      const migrationSql = await readMigration(GOLD_SQL);
      await applyMigrationTransaction(client, migrationSql);
      await applyMigrationTransaction(client, migrationSql);
    } finally {
      await client.end();
    }
  });
});

/*
 * ARCHIVING A SOURCE VIDEO IS HOW SOMEBODY SAYS IT SHOULD NOT BE IN THE
 * CORPUS, and a gold record is the most consequential teaching use there is:
 * the reference data a recognizer is scored against.
 *
 * NEITHER GATE IS REACHED BY assertVideoClippable. That refuses to cut a clip
 * or reopen one, and never runs on nomination or promotion -- so without these
 * two checks an adjudication that already existed when the footage was
 * withdrawn could still be turned into reference data afterwards, which is
 * strictly worse than reopening a clip.
 */
describe('withdrawn footage cannot become reference data', () => {
  async function setVideoStatus(videoId: string, status: string): Promise<void> {
    const client = await freshClient();
    try {
      await client.query(
        `update pilot.video_sessions set status = $2 where video_session_id = $1`,
        [videoId, status],
      );
    } finally {
      await client.end();
    }
  }

  /*
   * PUT THE SHARED VIDEO BACK. stage() reuses one video per organization, and
   * every clip is cut through assertVideoClippable, which refuses a source that
   * is not 'ready'. A test here that left the row archived would therefore
   * break every later test in the file -- by relying on exactly the property
   * these tests exist to assert.
   */
  afterEach(async () => { await setVideoStatus(VIDEO_ID, 'ready'); });

  test('an adjudication whose footage has been archived cannot be nominated', async () => {
    const staged = await stage({ clipCode: 'G-ARCHIVED-NOM' });
    await setVideoStatus(staged.videoId, 'archived');

    await expect(
      gold.nominateGoldCandidate({
        organizationId: ORG_ID,
        goldRecordId: crypto.randomUUID(),
        adjudicationId: staged.adjudicationId,
        eligibility: 'TRAINING_ELIGIBLE',
      }),
    ).rejects.toThrow(/Forbidden: the footage this reading came from has been archived/);
  });

  test('a candidate whose footage is archived afterwards cannot be promoted, and the refusal says why', async () => {
    const staged = await stage({ clipCode: 'G-ARCHIVED-PROMOTE' });
    const candidate = await gold.nominateGoldCandidate({
      organizationId: ORG_ID,
      goldRecordId: crypto.randomUUID(),
      adjudicationId: staged.adjudicationId,
      eligibility: 'TRAINING_ELIGIBLE',
    });

    await setVideoStatus(staged.videoId, 'archived');

    /*
     * THE MESSAGE MATTERS AS MUCH AS THE REFUSAL. The UPDATE's WHERE clause
     * now has three ways to miss, and the fallback used to report every miss
     * as a governance_state problem -- which on this path read "only a
     * candidate can be promoted, and this record is 'candidate'". A refusal
     * that contradicts itself sends the reader to the wrong field.
     */
    await expect(
      gold.promoteGoldRecord({
        organizationId: ORG_ID,
        goldRecordId: candidate.gold_record_id,
        promotedByAccountId: PROMOTER,
      }),
    ).rejects.toThrow(/Forbidden: the footage this candidate came from has been archived/);
  });

  test('restoring the footage makes promotion available again', async () => {
    // Archive is reversible, so every consequence of it has to be.
    const staged = await stage({ clipCode: 'G-ARCHIVED-RESTORED' });
    const candidate = await gold.nominateGoldCandidate({
      organizationId: ORG_ID,
      goldRecordId: crypto.randomUUID(),
      adjudicationId: staged.adjudicationId,
      eligibility: 'TRAINING_ELIGIBLE',
    });

    await setVideoStatus(staged.videoId, 'archived');
    await setVideoStatus(staged.videoId, 'ready');

    const promoted = await gold.promoteGoldRecord({
      organizationId: ORG_ID,
      goldRecordId: candidate.gold_record_id,
      promotedByAccountId: PROMOTER,
    });

    expect(promoted.governance_state).toBe('gold');
  });
});

/*
 * HELD-OUT BOXERS AND GOLD BODY POINTS (item 7, PR 7b-1; design comment
 * 7412496660, OVERWATCH GO 7412772776, 7-Q1 to 7-Q4 all A).
 *
 * Hold-out works by take: a take that names a held-out boxer, as Fighter 1 or
 * Fighter 2, is held out whole. Every test here films its own takes and adds
 * its own boxers, because a held-out boxer is never put back (7-Q3 A), and the
 * take seedTenancy shares must stay free of boxers for the rest of the file.
 */
describe('held-out boxers and gold body points (item 7)', () => {
  const V04 = 'boxing-ontology-0.4';
  const EV_START = 1_000;
  const EV_END = 1_400;
  const EV_CONTACT = 1_250;
  const BODY_PROJECT_ID = crypto.randomUUID();
  let boxerCount = 0;
  let footageCount = 0;

  type Refusal = { message?: string; status?: number; code?: string; detail?: unknown };
  const refusalOf = (work: Promise<unknown>): Promise<Refusal | null> =>
    work.then(() => null, (error: unknown) => error as Refusal);

  /** A refusal names no row: none of these ids is in its message, and it carries no `detail`. */
  function expectNoIds(refusal: Refusal | null, ids: string[]): void {
    expect(refusal).not.toBeNull();
    for (const id of ids) expect(refusal?.message).not.toContain(id);
    expect(refusal?.detail).toBeUndefined();
  }

  async function withClient<T>(work: (client: Client) => Promise<T>): Promise<T> {
    const client = await freshClient();
    try {
      return await work(client);
    } finally {
      await client.end();
    }
  }

  function insertRow(client: Client, table: string, row: Record<string, unknown>) {
    const columns = Object.keys(row);
    return client.query(
      `insert into ${table} (${columns.join(', ')}) values (${columns.map((_, index) => `$${index + 1}`).join(', ')})`,
      Object.values(row),
    );
  }

  /** A boxer: a numbered group in a gym, naming nobody. */
  async function newBoxer(organizationId = ORG_ID): Promise<string> {
    boxerCount += 1;
    const boxerGroupId = crypto.randomUUID();
    await withClient((client) =>
      insertRow(client, 'pilot.teach_boxer_groups', {
        boxer_group_id: boxerGroupId,
        organization_id: organizationId,
        group_number: boxerCount,
      }),
    );
    return boxerGroupId;
  }

  /** Holds a boxer out by the row alone, so a test of nominate or promote does not lean on holdOutBoxerGroup. */
  async function holdOutByRow(boxerGroupId: string): Promise<void> {
    await withClient((client) =>
      insertRow(client, 'pilot.teach_heldout_boxer_groups', { organization_id: ORG_ID, boxer_group_id: boxerGroupId }),
    );
  }

  /** Teaching footage on a take of its own, naming these boxers; confirmed adults-only unless told otherwise. */
  async function footage(
    { fighter1 = null, fighter2 = null, adultsOnly = true }: { fighter1?: string | null; fighter2?: string | null; adultsOnly?: boolean } = {},
  ): Promise<string> {
    footageCount += 1;
    const suffix = `i7n${footageCount}`;
    const videoId = `vs-gold-${suffix}`;
    await withClient(async (client) => {
      const take = await seedCaptureTake(client, { organizationId: ORG_ID, createdByAccountId: ANNOTATOR_A, suffix });
      await client.query(
        `update pilot.capture_takes
            set fighter_1_boxer_group_id = $2, fighter_2_boxer_group_id = $3,
                adults_only_confirmed_at = case when $4::boolean then now() end
          where organization_id = $1 and capture_take_id = $5`,
        [ORG_ID, fighter1, fighter2, adultsOnly, take.captureTakeId],
      );
      await client.query(
        `insert into pilot.video_sessions
           (video_session_id, organization_id, uploaded_by_account_id, athlete_id, title,
            blob_path, file_name, file_size_bytes, mime_type, status, recording_session_id, capture_take_id)
         values ($1, $2, $3, null, 'Sparring', $4, 'g.mp4', 2048, 'video/mp4', 'ready', $5, $6)`,
        [videoId, ORG_ID, ANNOTATOR_A, `p/${videoId}.mp4`, take.recordingSessionId, take.captureTakeId],
      );
    });
    return videoId;
  }

  function nominate(adjudicationId: string, eligibility: 'TRAINING_ELIGIBLE' | 'VALIDATION_ONLY' | 'LOCKED_TEST' = 'TRAINING_ELIGIBLE') {
    return gold.nominateGoldCandidate({ organizationId: ORG_ID, goldRecordId: crypto.randomUUID(), adjudicationId, eligibility });
  }

  function storedRecord(goldRecordId: string) {
    return withClient(async (client) => (await client.query(
      `select governance_state, eligibility, promoted_by_account_id, promoted_at
         from pilot.calibration_gold_records where organization_id = $1 and gold_record_id = $2`,
      [ORG_ID, goldRecordId],
    )).rows[0]);
  }

  function readingsOf(goldRecordId: string) {
    return withClient(async (client) => (await client.query(
      `select from_set, annotation_set_id, source_event_id
         from pilot.calibration_gold_body_readings where organization_id = $1 and gold_record_id = $2`,
      [ORG_ID, goldRecordId],
    )).rows);
  }

  /** A complete 0.4 event: a landed punch, its stance type, and three moments with every point placed. */
  async function seedBodyEvent(client: Client, clipId: string, setId: string, eventId: string): Promise<void> {
    await insertRow(client, 'pilot.calibration_annotation_events', {
      organization_id: ORG_ID,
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
      organization_id: ORG_ID,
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
        organization_id: ORG_ID,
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
        [ORG_ID, setId, momentId, BODY_POINTS_BY_VERSION[V04]],
      );
    }
  }

  /** Two coaches' complete 0.4 readings of a new clip of this footage, settled with this resolution. */
  async function stageWithBodyPoints(videoId: string, resolution: string, verdict: string | null = null) {
    const clipId = crypto.randomUUID();
    const ids = {
      setA: crypto.randomUUID(),
      setB: crypto.randomUUID(),
      eventA: crypto.randomUUID(),
      eventB: crypto.randomUUID(),
      adjudicationId: crypto.randomUUID(),
    };
    await withClient(async (client) => {
      await insertRow(client, 'pilot.calibration_clips', {
        organization_id: ORG_ID,
        calibration_clip_id: clipId,
        calibration_project_id: BODY_PROJECT_ID,
        video_session_id: videoId,
        clip_code: `GB-${clipId}`,
        start_ms: CLIP_START_MS,
        end_ms: CLIP_END_MS,
        primary_sampling_reason: 'isolated_punch',
        created_by_account_id: ANNOTATOR_A,
      });
      for (const [setId, eventId, annotator] of [
        [ids.setA, ids.eventA, ANNOTATOR_A],
        [ids.setB, ids.eventB, ANNOTATOR_B],
      ] as const) {
        await insertRow(client, 'pilot.calibration_annotation_sets', {
          organization_id: ORG_ID,
          annotation_set_id: setId,
          calibration_clip_id: clipId,
          annotator_account_id: annotator,
          ontology_version: V04,
          status: 'in_progress',
        });
        await seedBodyEvent(client, clipId, setId, eventId);
        await client.query(
          `update pilot.calibration_annotation_sets set status = 'submitted', submitted_at = now()
            where organization_id = $1 and annotation_set_id = $2`,
          [ORG_ID, setId],
        );
      }
      await insertRow(client, 'pilot.calibration_adjudications', {
        organization_id: ORG_ID,
        adjudication_id: ids.adjudicationId,
        calibration_clip_id: clipId,
        annotation_set_id_a: ids.setA,
        annotation_set_id_b: ids.setB,
        source_event_id_a: ids.eventA,
        source_event_id_b: ids.eventB,
        resolution_type: resolution,
        missed_event_verdict: verdict,
        adjudicator_account_id: ADJUDICATOR,
        ontology_version: V04,
      });
    });
    return { ...ids, clipId };
  }

  /** A later revision of the same disagreement (the revisions trigger numbers it), settled as `resolution`. */
  async function correctAdjudication(ids: Awaited<ReturnType<typeof stageWithBodyPoints>>, resolution: string) {
    await withClient((client) =>
      insertRow(client, 'pilot.calibration_adjudications', {
        organization_id: ORG_ID,
        adjudication_id: crypto.randomUUID(),
        calibration_clip_id: ids.clipId,
        annotation_set_id_a: ids.setA,
        annotation_set_id_b: ids.setB,
        source_event_id_a: ids.eventA,
        source_event_id_b: ids.eventB,
        resolution_type: resolution,
        adjudicator_account_id: ADJUDICATOR,
        ontology_version: V04,
      }),
    );
  }

  /**
   * Runs `work` while a temporary trigger pauses one statement for a second, the race technique of the review's
   * probes: `timing` and `level` place the trigger on `table`, and `when` (on new/old) says which statement pauses.
   */
  async function withPause<T>(
    { timing, table, level = 'row', when = 'true' }: { timing: string; table: string; level?: 'row' | 'statement'; when?: string },
    work: () => Promise<T>,
  ): Promise<T> {
    await withClient((client) => client.query(`
      create or replace function pilot.gold_test_pause() returns trigger language plpgsql as $f$
      begin if ${when} then perform pg_sleep(1); end if; return new; end $f$;
      create trigger gold_test_pause ${timing} on ${table} for each ${level} execute function pilot.gold_test_pause();`));
    try {
      return await work();
    } finally {
      await withClient((client) => client.query(`drop trigger gold_test_pause on ${table}; drop function pilot.gold_test_pause();`));
    }
  }

  /** Waits until another session in this database is inside pg_sleep: the paused side has reached its pause. */
  async function untilPaused(): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const paused = await withClient((client) => client.query(
        `select 1 from pg_stat_activity where datname = current_database() and wait_event = 'PgSleep' and pid <> pg_backend_pid()`,
      ));
      if (paused.rows.length > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('the paused side never reached its pause');
  }

  /** A promise whose rejection is reported where it is awaited, not as unhandled meanwhile. */
  function started<T>(work: Promise<T>): Promise<T> {
    work.catch(() => undefined);
    return work;
  }

  beforeAll(async () => {
    await withClient((client) =>
      insertRow(client, 'pilot.calibration_projects', {
        organization_id: ORG_ID,
        calibration_project_id: BODY_PROJECT_ID,
        name: 'Gold body points study',
        ontology_version: V04,
        created_by_account_id: ANNOTATOR_A,
      }),
    );
  });

  test('nomination refuses anything looser than LOCKED_TEST on a take naming a held-out boxer, as Fighter 1 or Fighter 2', async () => {
    const heldOut = await newBoxer();
    const other = await newBoxer();
    await holdOutByRow(heldOut);
    for (const [code, boxers] of [
      ['F1', { fighter1: heldOut }],
      ['F2', { fighter1: other, fighter2: heldOut }],
    ] as const) {
      const videoId = await footage(boxers);
      const staged = await stage({ clipCode: `G-HELD-NOM-${code}`, videoId });
      for (const eligibility of ['TRAINING_ELIGIBLE', 'VALIDATION_ONLY'] as const) {
        const goldRecordId = crypto.randomUUID();
        const refused = await refusalOf(
          gold.nominateGoldCandidate({ organizationId: ORG_ID, goldRecordId, adjudicationId: staged.adjudicationId, eligibility }),
        );
        expect(refused?.message).toMatch(/^Missing eligibility: .*held-out boxer.*LOCKED_TEST/);
        expectNoIds(refused, [heldOut, other, videoId, staged.adjudicationId, goldRecordId]);
        expect(await storedRecord(goldRecordId)).toBeUndefined();
      }
      expect((await nominate(staged.adjudicationId, 'LOCKED_TEST')).eligibility).toBe('LOCKED_TEST');
    }
  });

  test('a take naming only boxers who are not held out nominates at any eligibility', async () => {
    const staged = await stage({ clipCode: 'G-HELD-NONE', videoId: await footage({ fighter1: await newBoxer() }) });
    expect((await nominate(staged.adjudicationId, 'TRAINING_ELIGIBLE')).eligibility).toBe('TRAINING_ELIGIBLE');
  });

  test('promotion tightens a record whose take names a held-out boxer to LOCKED_TEST, says so, and touches no other record', async () => {
    const heldOut = await newBoxer();
    const other = await newBoxer();
    const heldVideo = await footage({ fighter1: other, fighter2: heldOut });
    const otherHeldVideo = await footage({ fighter1: heldOut });
    const plainVideo = await footage({ fighter1: other });
    // Nominated before the boxer was held out: the case promotion catches.
    const loose = await nominate((await stage({ clipCode: 'G-HELD-PRO-T', videoId: heldVideo })).adjudicationId, 'TRAINING_ELIGIBLE');
    const validation = await nominate((await stage({ clipCode: 'G-HELD-PRO-V', videoId: heldVideo })).adjudicationId, 'VALIDATION_ONLY');
    const locked = await nominate((await stage({ clipCode: 'G-HELD-PRO-L', videoId: heldVideo })).adjudicationId, 'LOCKED_TEST');
    const bystander = await nominate((await stage({ clipCode: 'G-HELD-PRO-B', videoId: otherHeldVideo })).adjudicationId, 'TRAINING_ELIGIBLE');
    const untouched = await nominate((await stage({ clipCode: 'G-HELD-PRO-P', videoId: plainVideo })).adjudicationId, 'VALIDATION_ONLY');
    await holdOutByRow(heldOut);

    for (const record of [loose, validation]) {
      const promoted = await gold.promoteGoldRecord({
        organizationId: ORG_ID,
        goldRecordId: record.gold_record_id,
        promotedByAccountId: PROMOTER,
      });
      expect(promoted).toMatchObject({ governance_state: 'gold', eligibility: 'LOCKED_TEST', promoted_by_account_id: PROMOTER, heldOutTightened: true });
      expect(await storedRecord(record.gold_record_id)).toMatchObject({ governance_state: 'gold', eligibility: 'LOCKED_TEST' });
    }
    // One record, one act: a loose record on another of the boxer's takes is left for its own promotion.
    expect(await storedRecord(bystander.gold_record_id)).toMatchObject({ governance_state: 'candidate', eligibility: 'TRAINING_ELIGIBLE' });
    // Already LOCKED_TEST, or on a take with no held-out boxer: nothing tightened, and it says so.
    const already = await gold.promoteGoldRecord({ organizationId: ORG_ID, goldRecordId: locked.gold_record_id, promotedByAccountId: PROMOTER });
    expect(already).toMatchObject({ governance_state: 'gold', eligibility: 'LOCKED_TEST', heldOutTightened: false });
    const plain = await gold.promoteGoldRecord({
      organizationId: ORG_ID,
      goldRecordId: untouched.gold_record_id,
      promotedByAccountId: PROMOTER,
    });
    expect(plain).toMatchObject({ governance_state: 'gold', eligibility: 'VALIDATION_ONLY', heldOutTightened: false });
  });

  test.each([
    ['accept_a', 'a', true],
    ['accept_a', 'b', false],
    ['accept_b', 'b', true],
    ['accept_b', 'a', false],
    ['agreement', 'a', true],
    ['agreement', 'b', true],
    ['new_adjudicated_value', 'a', false],
    ['new_adjudicated_value', 'b', false],
  ] as const)('a %s record promoted with body points from side %s: taken is %s (7-Q1 A)', async (resolution, side, taken) => {
    const ids = await stageWithBodyPoints(await footage(), resolution);
    const record = await nominate(ids.adjudicationId);
    const attempt = gold.promoteGoldRecord({
      organizationId: ORG_ID,
      goldRecordId: record.gold_record_id,
      promotedByAccountId: PROMOTER,
      bodyPointsFrom: side,
    });
    if (taken) {
      expect(await attempt).toMatchObject({ governance_state: 'gold', eligibility: 'TRAINING_ELIGIBLE' });
      expect(await readingsOf(record.gold_record_id)).toEqual([{
        from_set: side,
        annotation_set_id: side === 'a' ? ids.setA : ids.setB,
        source_event_id: side === 'a' ? ids.eventA : ids.eventB,
      }]);
      return;
    }
    const refused = await refusalOf(attempt);
    expect(refused?.message).toMatch(new RegExp(`^Missing body_points_from: .*${resolution}.*side ${side}`));
    expectNoIds(refused, [...Object.values(ids), record.gold_record_id]);
    // Refused inside the promotion's transaction, so nothing was kept.
    expect(await storedRecord(record.gold_record_id)).toMatchObject({ governance_state: 'candidate', promoted_at: null });
    expect(await readingsOf(record.gold_record_id)).toEqual([]);
  });

  test('7b-1-Q1 A: an adjudication a later revision corrected gives no body points; it still promotes without them', async () => {
    const ids = await stageWithBodyPoints(await footage(), 'accept_a');
    const record = await nominate(ids.adjudicationId);
    await correctAdjudication(ids, 'accept_b');
    const refused = await refusalOf(gold.promoteGoldRecord({
      organizationId: ORG_ID,
      goldRecordId: record.gold_record_id,
      promotedByAccountId: PROMOTER,
      bodyPointsFrom: 'a',
    }));
    expect(refused).toMatchObject({ status: 400 });
    expect(refused?.message).toMatch(/^Missing body_points_from: .*later revision/);
    expectNoIds(refused, [...Object.values(ids), record.gold_record_id]);
    expect(await storedRecord(record.gold_record_id)).toMatchObject({ governance_state: 'candidate', promoted_at: null });
    expect(await readingsOf(record.gold_record_id)).toEqual([]);

    // Unchanged without body points (the owner question on corrected records stays open).
    await expect(gold.promoteGoldRecord({
      organizationId: ORG_ID,
      goldRecordId: record.gold_record_id,
      promotedByAccountId: PROMOTER,
    })).resolves.toMatchObject({ governance_state: 'gold' });
    expect(await readingsOf(record.gold_record_id)).toEqual([]);
  });

  test.each([
    ['agreement', 'neither_valid', 'a'],
    ['agreement', 'neither_valid', 'b'],
    ['accept_a', 'b_event_real', 'a'],
    ['accept_b', 'a_event_real', 'b'],
    ['agreement', 'a_event_real', 'b'],
    ['agreement', 'b_event_real', 'a'],
  ] as const)('7b-1-Q2 A: %s with %s gives no body points from side %s', async (resolution, verdict, side) => {
    const ids = await stageWithBodyPoints(await footage(), resolution, verdict);
    const record = await nominate(ids.adjudicationId);
    const refused = await refusalOf(gold.promoteGoldRecord({
      organizationId: ORG_ID,
      goldRecordId: record.gold_record_id,
      promotedByAccountId: PROMOTER,
      bodyPointsFrom: side,
    }));
    expect(refused).toMatchObject({ status: 400 });
    expect(refused?.message).toMatch(/^Missing body_points_from: .*not real/);
    expectNoIds(refused, [...Object.values(ids), record.gold_record_id]);
    expect(await storedRecord(record.gold_record_id)).toMatchObject({ governance_state: 'candidate', promoted_at: null });
    expect(await readingsOf(record.gold_record_id)).toEqual([]);
  });

  test.each([
    ['accept_a', 'a_event_real', 'a'],
    ['accept_b', 'b_event_real', 'b'],
    ['agreement', 'both_distinct', 'a'],
    ['agreement', 'a_event_real', 'a'],
    // An 'unresolvable' verdict never reaches promotion: nomination refuses it (gold.ts, "settled no reading").
  ] as const)('7b-1-Q2 A: %s with %s still gives body points from side %s', async (resolution, verdict, side) => {
    const ids = await stageWithBodyPoints(await footage(), resolution, verdict);
    const record = await nominate(ids.adjudicationId);
    await gold.promoteGoldRecord({
      organizationId: ORG_ID,
      goldRecordId: record.gold_record_id,
      promotedByAccountId: PROMOTER,
      bodyPointsFrom: side,
    });
    expect(await readingsOf(record.gold_record_id)).toHaveLength(1);
  });

  test('on a held-out take, promotion tightens and takes the body points in the same act', async () => {
    const heldOut = await newBoxer();
    const ids = await stageWithBodyPoints(await footage({ fighter1: heldOut }), 'agreement');
    const record = await nominate(ids.adjudicationId);
    await holdOutByRow(heldOut);
    const promoted = await gold.promoteGoldRecord({
      organizationId: ORG_ID,
      goldRecordId: record.gold_record_id,
      promotedByAccountId: PROMOTER,
      bodyPointsFrom: 'b',
    });
    expect(promoted).toMatchObject({ governance_state: 'gold', eligibility: 'LOCKED_TEST' });
    expect(await readingsOf(record.gold_record_id)).toEqual([{ from_set: 'b', annotation_set_id: ids.setB, source_event_id: ids.eventB }]);
  });

  test('the gold list (7b-2) shows state, resolution and whose body points, for this gym and study only, and names no account', async () => {
    const promotedIds = await stageWithBodyPoints(await footage(), 'accept_a');
    const promoted = await nominate(promotedIds.adjudicationId, 'VALIDATION_ONLY');
    await gold.promoteGoldRecord({
      organizationId: ORG_ID,
      goldRecordId: promoted.gold_record_id,
      promotedByAccountId: PROMOTER,
      bodyPointsFrom: 'a',
    });
    const candidateIds = await stageWithBodyPoints(await footage(), 'agreement');
    const candidate = await nominate(candidateIds.adjudicationId);

    const listed = await gold.listGoldRecordSummaries(ORG_ID, BODY_PROJECT_ID);
    const mine = listed.filter((row) => [promoted.gold_record_id, candidate.gold_record_id].includes(row.gold_record_id));
    expect(mine).toEqual([
      {
        gold_record_id: promoted.gold_record_id,
        calibration_clip_id: promoted.calibration_clip_id,
        adjudication_id: promotedIds.adjudicationId,
        governance_state: 'gold',
        eligibility: 'VALIDATION_ONLY',
        resolution_type: 'accept_a',
        body_points_from: 'a',
        promoted_at: expect.any(Date),
        created_at: expect.any(Date),
      },
      {
        gold_record_id: candidate.gold_record_id,
        calibration_clip_id: candidate.calibration_clip_id,
        adjudication_id: candidateIds.adjudicationId,
        governance_state: 'candidate',
        eligibility: 'TRAINING_ELIGIBLE',
        resolution_type: 'agreement',
        body_points_from: null,
        promoted_at: null,
        created_at: expect.any(Date),
      },
    ]);
    const text = JSON.stringify(listed);
    for (const account of [PROMOTER, ADJUDICATOR, ANNOTATOR_A, ANNOTATOR_B]) expect(text).not.toContain(account);
    for (const set of [promotedIds.setA, promotedIds.setB, candidateIds.setA, candidateIds.setB]) expect(text).not.toContain(set);

    expect(await gold.listGoldRecordSummaries(OTHER_ORG_ID, BODY_PROJECT_ID)).toEqual([]);
    expect(await gold.listGoldRecordSummaries(ORG_ID, crypto.randomUUID())).toEqual([]);
  });

  test('a take not confirmed adults-only gives no body points (7-Q4 A), and still promotes without them', async () => {
    const ids = await stageWithBodyPoints(await footage({ adultsOnly: false }), 'accept_a');
    const record = await nominate(ids.adjudicationId);
    const refused = await refusalOf(gold.promoteGoldRecord({
      organizationId: ORG_ID,
      goldRecordId: record.gold_record_id,
      promotedByAccountId: PROMOTER,
      bodyPointsFrom: 'a',
    }));
    expect(refused).toMatchObject({ message: 'not confirmed adults-only', status: 400 });
    expectNoIds(refused, [...Object.values(ids), record.gold_record_id]);
    expect(await storedRecord(record.gold_record_id)).toMatchObject({ governance_state: 'candidate', promoted_at: null });

    const promoted = await gold.promoteGoldRecord({
      organizationId: ORG_ID,
      goldRecordId: record.gold_record_id,
      promotedByAccountId: PROMOTER,
    });
    expect(promoted).toMatchObject({ governance_state: 'gold', eligibility: 'TRAINING_ELIGIBLE', promoted_by_account_id: PROMOTER });
    expect(await readingsOf(record.gold_record_id)).toEqual([]);
  });

  test('a reading submitted without body points gives none, and a side that is not a or b is refused before any write', async () => {
    const staged = await stage({ clipCode: 'G-BODY-V01', videoId: await footage() });
    const record = await nominate(staged.adjudicationId);
    const noPoints = await refusalOf(gold.promoteGoldRecord({
      organizationId: ORG_ID,
      goldRecordId: record.gold_record_id,
      promotedByAccountId: PROMOTER,
      bodyPointsFrom: 'a',
    }));
    expect(noPoints?.message).toMatch(/^Missing body_points_from: .*not submitted with body points/);
    expectNoIds(noPoints, [staged.setA, staged.eventA, record.gold_record_id]);

    const notASide = await refusalOf(gold.promoteGoldRecord({
      organizationId: ORG_ID,
      goldRecordId: record.gold_record_id,
      promotedByAccountId: PROMOTER,
      bodyPointsFrom: 'c' as 'a',
    }));
    expect(notASide?.message).toBe('Missing body_points_from: must be a, b or none');
    expect(await storedRecord(record.gold_record_id)).toMatchObject({ governance_state: 'candidate', promoted_at: null });
  });

  test('holding a boxer out tightens every record of its takes to LOCKED_TEST, in any state, and changes nothing else', async () => {
    const boxer = await newBoxer();
    const other = await newBoxer();
    const asFighter1 = await footage({ fighter1: boxer });
    const asFighter2 = await footage({ fighter1: other, fighter2: boxer });
    const notTheirs = await footage({ fighter1: other });

    const candidate = await nominate((await stage({ clipCode: 'G-HOLD-CAND', videoId: asFighter1 })).adjudicationId, 'TRAINING_ELIGIBLE');
    const promoted = await nominate((await stage({ clipCode: 'G-HOLD-GOLD', videoId: asFighter2 })).adjudicationId, 'TRAINING_ELIGIBLE');
    await gold.promoteGoldRecord({ organizationId: ORG_ID, goldRecordId: promoted.gold_record_id, promotedByAccountId: PROMOTER });
    const excluded = await nominate((await stage({ clipCode: 'G-HOLD-EXCL', videoId: asFighter1 })).adjudicationId, 'VALIDATION_ONLY');
    await gold.excludeGoldRecord({ organizationId: ORG_ID, goldRecordId: excluded.gold_record_id });
    const alreadyLocked = await nominate((await stage({ clipCode: 'G-HOLD-LOCK', videoId: asFighter2 })).adjudicationId, 'LOCKED_TEST');
    const elsewhere = await nominate((await stage({ clipCode: 'G-HOLD-ELSE', videoId: notTheirs })).adjudicationId, 'TRAINING_ELIGIBLE');
    const records = [candidate, promoted, excluded, alreadyLocked, elsewhere];
    const governance = async () => Promise.all(records.map(async (record) => {
      const { governance_state, promoted_by_account_id, promoted_at } = await storedRecord(record.gold_record_id);
      return { governance_state, promoted_by_account_id, promoted_at };
    }));
    const before = await governance();

    expect(await gold.holdOutBoxerGroup({ organizationId: ORG_ID, boxerGroupId: boxer })).toEqual({ goldRecordsTightened: 3 });

    const eligibilities = await Promise.all(records.map(async (record) => (await storedRecord(record.gold_record_id)).eligibility));
    expect(eligibilities).toEqual(['LOCKED_TEST', 'LOCKED_TEST', 'LOCKED_TEST', 'LOCKED_TEST', 'TRAINING_ELIGIBLE']);
    // A bulk tighten, never a bulk promote: no state, promoter or promotion time moved.
    expect(await governance()).toEqual(before);
    expect(before.map((row) => row.governance_state)).toEqual(['candidate', 'gold', 'excluded', 'candidate', 'candidate']);
  });

  test('a boxer is held out once: a second hold-out, or a boxer this gym does not have, is a plain refusal naming no id', async () => {
    const boxer = await newBoxer();
    expect(await gold.holdOutBoxerGroup({ organizationId: ORG_ID, boxerGroupId: boxer })).toEqual({ goldRecordsTightened: 0 });
    const again = await refusalOf(gold.holdOutBoxerGroup({ organizationId: ORG_ID, boxerGroupId: boxer }));
    expect(again).toMatchObject({ status: 409, code: 'CALIBRATION_HELDOUT_BOXER_ALREADY_HELD_OUT' });
    expectNoIds(again, [boxer, ORG_ID]);

    const otherGymBoxer = await newBoxer(OTHER_ORG_ID);
    for (const boxerGroupId of [otherGymBoxer, crypto.randomUUID(), 'not-a-boxer-id']) {
      const refused = await refusalOf(gold.holdOutBoxerGroup({ organizationId: ORG_ID, boxerGroupId }));
      expect(refused?.message).toBe('Not found: no such boxer in this organization');
      expectNoIds(refused, [boxerGroupId, ORG_ID]);
    }
    // A gym that does not exist: its own key, the same plain refusal.
    const noGym = crypto.randomUUID();
    const refused = await refusalOf(gold.holdOutBoxerGroup({ organizationId: noGym, boxerGroupId: boxer }));
    expect(refused?.message).toBe('Not found: no such boxer in this organization');
    expectNoIds(refused, [boxer, noGym]);
    expect((await gold.listHeldOutBoxerGroups(ORG_ID)).map((row) => row.boxer_group_id)).not.toContain(otherGymBoxer);
  });

  test("the held-out list gives each boxer's id and when it was held out, nothing else, and only this gym's", async () => {
    const boxer = await newBoxer();
    await gold.holdOutBoxerGroup({ organizationId: ORG_ID, boxerGroupId: boxer });
    const listed = await gold.listHeldOutBoxerGroups(ORG_ID);
    expect(listed.map((row) => row.boxer_group_id)).toContain(boxer);
    for (const row of listed) expect(Object.keys(row).sort()).toEqual(['boxer_group_id', 'held_out_at']);
    expect((await gold.listHeldOutBoxerGroups(OTHER_ORG_ID)).map((row) => row.boxer_group_id)).not.toContain(boxer);
  });

  test('a reading or a hold-out that stores nothing is a failure, never a silent success', async () => {
    // A rule such as `do instead nothing` turns an INSERT into a no-op that raises nothing, so gold.ts
    // checks that each insert stored exactly one row.
    const boxer = await newBoxer();
    const ids = await stageWithBodyPoints(await footage(), 'accept_a');
    const record = await nominate(ids.adjudicationId);
    await withClient((client) => client.query(
      `create rule gold_readings_store_nothing as on insert to pilot.calibration_gold_body_readings do instead nothing;
       create rule heldout_store_nothing as on insert to pilot.teach_heldout_boxer_groups do instead nothing`,
    ));
    try {
      const reading = await refusalOf(gold.promoteGoldRecord({
        organizationId: ORG_ID,
        goldRecordId: record.gold_record_id,
        promotedByAccountId: PROMOTER,
        bodyPointsFrom: 'a',
      }));
      expect(reading?.message).toBe('CALIBRATION_GOLD_WRITE_FAILED');
      const heldOut = await refusalOf(gold.holdOutBoxerGroup({ organizationId: ORG_ID, boxerGroupId: boxer }));
      expect(heldOut?.message).toBe('CALIBRATION_GOLD_WRITE_FAILED');
    } finally {
      await withClient((client) => client.query(
        `drop rule gold_readings_store_nothing on pilot.calibration_gold_body_readings;
         drop rule heldout_store_nothing on pilot.teach_heldout_boxer_groups`,
      ));
    }
    expect(await storedRecord(record.gold_record_id)).toMatchObject({ governance_state: 'candidate', promoted_at: null });
    expect((await gold.listHeldOutBoxerGroups(ORG_ID)).map((row) => row.boxer_group_id)).not.toContain(boxer);
  });

  test('fails closed: with the held-out tables missing, nomination, promotion, holding out and both lists refuse', async () => {
    const boxer = await newBoxer();
    const record = await nominate((await stage({ clipCode: 'G-NOT-APPLIED-1', videoId: await footage() })).adjudicationId, 'LOCKED_TEST');
    const unnominated = await stage({ clipCode: 'G-NOT-APPLIED-2', videoId: await footage() });
    await withClient((client) => client.query(
      `alter table pilot.teach_heldout_boxer_groups rename to teach_heldout_boxer_groups_away;
       alter table pilot.calibration_gold_body_readings rename to calibration_gold_body_readings_away`,
    ));
    try {
      for (const attempt of [
        () => nominate(unnominated.adjudicationId, 'LOCKED_TEST'),
        () => gold.promoteGoldRecord({ organizationId: ORG_ID, goldRecordId: record.gold_record_id, promotedByAccountId: PROMOTER }),
        () => gold.holdOutBoxerGroup({ organizationId: ORG_ID, boxerGroupId: boxer }),
        () => gold.listHeldOutBoxerGroups(ORG_ID),
        () => gold.listGoldRecordSummaries(ORG_ID, PROJECT_ID),
      ]) {
        expect(await refusalOf(attempt())).toMatchObject({ status: 503, code: 'CALIBRATION_GOLD_HELD_OUT_NOT_APPLIED' });
      }
    } finally {
      await withClient((client) => client.query(
        `alter table pilot.teach_heldout_boxer_groups_away rename to teach_heldout_boxer_groups;
         alter table pilot.calibration_gold_body_readings_away rename to calibration_gold_body_readings`,
      ));
    }
    expect(await storedRecord(record.gold_record_id)).toMatchObject({ governance_state: 'candidate', promoted_at: null });
  });

  test("the caller's audit row is written in the hold-out's own transaction: if it fails, nothing is held out or tightened", async () => {
    const boxer = await newBoxer();
    const record = await nominate((await stage({ clipCode: 'G-HOLD-AUDIT', videoId: await footage({ fighter1: boxer }) })).adjudicationId);
    const seen: Array<{ goldRecordsTightened: number }> = [];
    const refused = await refusalOf(gold.holdOutBoxerGroup({
      organizationId: ORG_ID,
      boxerGroupId: boxer,
      recordWithin: async (client, result) => {
        seen.push(result);
        // On the transaction's own client: it sees the hold-out not yet committed.
        const inside = await client.query('select 1 from pilot.teach_heldout_boxer_groups where organization_id = $1 and boxer_group_id = $2', [ORG_ID, boxer]);
        expect(inside.rowCount).toBe(1);
        throw new Error('audit write failed');
      },
    }));
    expect(refused?.message).toBe('audit write failed');
    expect(seen).toEqual([{ goldRecordsTightened: 1 }]);
    expect(await gold.listHeldOutBoxerGroups(ORG_ID)).not.toContainEqual(expect.objectContaining({ boxer_group_id: boxer }));
    expect(await storedRecord(record.gold_record_id)).toMatchObject({ eligibility: 'TRAINING_ELIGIBLE' });

    // And with the row written, both commit.
    let wrote = false;
    await expect(gold.holdOutBoxerGroup({
      organizationId: ORG_ID,
      boxerGroupId: boxer,
      recordWithin: async () => {
        wrote = true;
      },
    })).resolves.toEqual({ goldRecordsTightened: 1 });
    expect(wrote).toBe(true);
    expect(await storedRecord(record.gold_record_id)).toMatchObject({ eligibility: 'LOCKED_TEST' });
  });

  test("fails closed on a missing column too: the held-out table's, or a take's fighter column", async () => {
    const boxer = await newBoxer();
    const record = await nominate((await stage({ clipCode: 'G-NOT-APPLIED-C1', videoId: await footage() })).adjudicationId, 'LOCKED_TEST');
    const unnominated = await stage({ clipCode: 'G-NOT-APPLIED-C2', videoId: await footage() });
    for (const [table, column] of [['teach_heldout_boxer_groups', 'boxer_group_id'], ['capture_takes', 'fighter_2_boxer_group_id']]) {
      await withClient((client) => client.query(`alter table pilot.${table} rename column ${column} to ${column}_away`));
      try {
        for (const attempt of [
          () => nominate(unnominated.adjudicationId, 'LOCKED_TEST'),
          () => gold.promoteGoldRecord({ organizationId: ORG_ID, goldRecordId: record.gold_record_id, promotedByAccountId: PROMOTER }),
          () => gold.holdOutBoxerGroup({ organizationId: ORG_ID, boxerGroupId: boxer }),
        ]) {
          expect(await refusalOf(attempt())).toMatchObject({ status: 503, code: 'CALIBRATION_GOLD_HELD_OUT_NOT_APPLIED' });
        }
      } finally {
        await withClient((client) => client.query(`alter table pilot.${table} rename column ${column}_away to ${column}`));
      }
    }
    expect(await storedRecord(record.gold_record_id)).toMatchObject({ governance_state: 'candidate', promoted_at: null });
    expect((await gold.listHeldOutBoxerGroups(ORG_ID)).map((row) => row.boxer_group_id)).not.toContain(boxer);
  });

  test('a refusal the translator does not know passes through as it came, and jsonError answers it as an opaque 500', async () => {
    const { jsonError } = await import('./http');
    const ids = await stageWithBodyPoints(await footage(), 'accept_a');
    const record = await nominate(ids.adjudicationId);
    // Re-stamps promoted_at, so the reading trigger raises NOT_PROMOTED_NOW, which gold.ts does not translate.
    await withClient((client) => client.query(`
      create function pilot.gold_test_restamp() returns trigger language plpgsql as $f$
      begin if new.governance_state = 'gold' then new.promoted_at := now() - interval '1 second'; end if; return new; end $f$;
      create trigger gold_test_restamp before update on pilot.calibration_gold_records for each row execute function pilot.gold_test_restamp();`));
    let refused: Refusal | null;
    try {
      refused = await refusalOf(gold.promoteGoldRecord({
        organizationId: ORG_ID,
        goldRecordId: record.gold_record_id,
        promotedByAccountId: PROMOTER,
        bodyPointsFrom: 'a',
      }));
    } finally {
      await withClient((client) => client.query(
        'drop trigger gold_test_restamp on pilot.calibration_gold_records; drop function pilot.gold_test_restamp();',
      ));
    }
    expect(refused).toMatchObject({ code: '23514', message: 'CALIBRATION_GOLD_BODY_READING_NOT_PROMOTED_NOW' });
    expect(refused?.constructor.name).toBe('DatabaseError');
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const response = jsonError(refused);
      const body = await response.json();
      expect({ status: response.status, body }).toEqual({ status: 500, body: { error: 'Internal server error' } });
      const said = JSON.stringify(body) + JSON.stringify(logged.mock.calls);
      for (const id of [...Object.values(ids), record.gold_record_id, ORG_ID]) expect(said).not.toContain(id);
    } finally {
      logged.mockRestore();
    }
    expect(await storedRecord(record.gold_record_id)).toMatchObject({ governance_state: 'candidate', promoted_at: null });
  });

  // RACES, each forced with a pause inside one side (the review's PR1, PR2 and PR2b probes). Every path locks the
  // take rows first and writes gold rows second, so the other side waits and then sees what was committed.
  test('a hold-out during a nomination of its take waits for it, then tightens what it nominated', async () => {
    const boxer = await newBoxer();
    const staged = await stage({ clipCode: 'G-RACE-NOM', videoId: await footage({ fighter1: boxer }) });
    const goldRecordId = crypto.randomUUID();
    const [nominated, held] = await withPause(
      { timing: 'before insert', table: 'pilot.calibration_gold_records', when: "new.notes = 'pause'" },
      async () => {
        const nominating = started(gold.nominateGoldCandidate({
          organizationId: ORG_ID, goldRecordId, adjudicationId: staged.adjudicationId, eligibility: 'TRAINING_ELIGIBLE', notes: 'pause',
        }));
        await untilPaused();
        return Promise.all([nominating, gold.holdOutBoxerGroup({ organizationId: ORG_ID, boxerGroupId: boxer })]);
      },
    );
    // The nomination committed loose, then the hold-out tightened it, and each says what it did.
    expect(nominated.eligibility).toBe('TRAINING_ELIGIBLE');
    expect(held).toEqual({ goldRecordsTightened: 1 });
    expect(await storedRecord(goldRecordId)).toMatchObject({ governance_state: 'candidate', eligibility: 'LOCKED_TEST' });
  });

  test('a nomination during a hold-out of its take waits for it, then refuses anything looser than LOCKED_TEST', async () => {
    const boxer = await newBoxer();
    const staged = await stage({ clipCode: 'G-RACE-HOLD', videoId: await footage({ fighter1: boxer }) });
    const goldRecordId = crypto.randomUUID();
    const [held, refused] = await withPause(
      { timing: 'before update', table: 'pilot.calibration_gold_records', level: 'statement' },
      async () => {
        const holding = started(gold.holdOutBoxerGroup({ organizationId: ORG_ID, boxerGroupId: boxer }));
        await untilPaused();
        return Promise.all([holding, refusalOf(gold.nominateGoldCandidate({
          organizationId: ORG_ID, goldRecordId, adjudicationId: staged.adjudicationId, eligibility: 'TRAINING_ELIGIBLE',
        }))]);
      },
    );
    expect(held).toEqual({ goldRecordsTightened: 0 });
    expect(refused?.message).toMatch(/^Missing eligibility: .*held-out boxer/);
    expect(await storedRecord(goldRecordId)).toBeUndefined();
  });

  test("an upload to a take a hold-out has locked does not wait for it (video_sessions_capture_take_fk's key share)", async () => {
    const boxer = await newBoxer();
    const videoId = await footage({ fighter1: boxer });
    const take = await withClient(async (client) => (await client.query(
      'select capture_take_id, recording_session_id from pilot.video_sessions where organization_id = $1 and video_session_id = $2',
      [ORG_ID, videoId],
    )).rows[0]);
    const [held, uploaded] = await withPause(
      // Paused in its tighten, so after its take lock.
      { timing: 'before update', table: 'pilot.calibration_gold_records', level: 'statement' },
      async () => {
        const holding = started(gold.holdOutBoxerGroup({ organizationId: ORG_ID, boxerGroupId: boxer }));
        await untilPaused();
        // A second file of the take. Its foreign-key check takes FOR KEY SHARE on the take; the short lock_timeout
        // makes a lock it would wait on fail in half a second, not hang until the hold-out commits.
        const upload = withClient(async (client) => {
          await client.query("set lock_timeout = '500ms'");
          await client.query(
            `insert into pilot.video_sessions
               (video_session_id, organization_id, uploaded_by_account_id, athlete_id, title,
                blob_path, file_name, file_size_bytes, mime_type, status, recording_session_id, capture_take_id)
             values ($1, $2, $3, null, 'Sparring', $4, 'g2.mp4', 2048, 'video/mp4', 'ready', $5, $6)`,
            [`${videoId}-2`, ORG_ID, ANNOTATOR_A, `p/${videoId}-2.mp4`, take.recording_session_id, take.capture_take_id],
          );
          return 'committed';
        });
        return Promise.all([holding, upload.catch((error: { code?: string }) => `refused ${error.code}`)]);
      },
    );
    expect(uploaded).toBe('committed');
    expect(held).toEqual({ goldRecordsTightened: 0 });
  });

  test.each([
    ['the hold-out pauses after its insert', { timing: 'after insert', table: 'pilot.teach_heldout_boxer_groups' }, 'holdOut'],
    [
      'the promotion pauses inside its update',
      { timing: 'before update', table: 'pilot.calibration_gold_records', when: "old.governance_state = 'candidate' and new.governance_state = 'gold'" },
      'promote',
    ],
  ] as const)('a promotion racing a hold-out of its take, when %s: one of them tightens, and each says which', async (_, pause, first) => {
    const boxer = await newBoxer();
    const record = await nominate((await stage({ clipCode: `G-RACE-PRO-${first}`, videoId: await footage({ fighter1: boxer }) })).adjudicationId);
    const promote = () => gold.promoteGoldRecord({ organizationId: ORG_ID, goldRecordId: record.gold_record_id, promotedByAccountId: PROMOTER });
    const holdOut = () => gold.holdOutBoxerGroup({ organizationId: ORG_ID, boxerGroupId: boxer });
    const [promoted, held] = await withPause(pause, async () => {
      if (first === 'promote') {
        const promoting = started(promote());
        await untilPaused();
        return Promise.all([promoting, holdOut()]);
      }
      const holding = started(holdOut());
      await untilPaused();
      return Promise.all([promote(), holding]);
    });
    // The promotion committed first, before the hold-out could be seen, and tightened nothing; the hold-out then
    // tightened the gold record. No deadlock either way, because both lock the take before any gold row.
    expect(promoted).toMatchObject({ governance_state: 'gold', eligibility: 'TRAINING_ELIGIBLE', heldOutTightened: false });
    expect(held).toEqual({ goldRecordsTightened: 1 });
    expect(await storedRecord(record.gold_record_id)).toMatchObject({ governance_state: 'gold', eligibility: 'LOCKED_TEST' });
  });
});
