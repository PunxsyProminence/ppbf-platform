// Real PostgreSQL-backed test for annotation sets and events.
//
// The load-bearing claims here are all database behavior:
//
//   * a submitted set is frozen -- no insert, no update, no delete -- so
//     "independent" is a property of the system and not a claim about intent
//   * but deletion of the FOOTAGE still cascades through a submitted set, so
//     a research record can never block a minor's deletion request
//   * an event cannot lie outside the clip it belongs to, enforced by a
//     composite foreign key carrying the clip's real bounds
//   * a relationship cannot cross annotators -- annotator A's event
//     physically cannot reference annotator B's
//   * a punch cannot borrow a defense's fields and a defense cannot borrow a
//     punch's
//   * every controlled vocabulary rejects rather than coerces
//
// The freeze/deletion pair is the reason this file exists. A trigger that
// refuses every write to a submitted set's events looks correct and makes
// data deletion impossible; the test below is what tells those two apart.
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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-calib-annotations-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_calib_ann';

const MIGRATION_RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-calibration-annotations-migration.mjs',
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

const ORG_ID = 'org-ann';
const OTHER_ORG_ID = 'org-ann-other';
const ANNOTATOR_A = 'acct-annotator-a';
const ANNOTATOR_B = 'acct-annotator-b';
const VIDEO_ID = 'vs-ann-ready';

/** Clip bounds in VIDEO coordinates. Events use the same origin. */
const CLIP_START_MS = 60_000;
const CLIP_END_MS = 72_000;

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let annotations: typeof import('./calibration/annotations');
let projects: typeof import('./calibration/projects');
let ontology: typeof import('./calibration/ontology');

let CLIP_ID: string;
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
  await client.query(await readMigration(BASE_SQL));
  await client.query(await readMigration(RETENTION_SQL));
  await client.query(await readMigration(VIDEO_SESSIONS_SQL));
  await client.query(await readMigration(CAPTURE_SESSIONS_SQL));
  await client.query(await readMigration(PROJECTS_SQL));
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
  for (const accountId of [ANNOTATOR_A, ANNOTATOR_B]) {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
       values ($1, 'coach', $2, 'microsoft') on conflict do nothing`,
      [accountId, ORG_ID],
    );
  }
  /* Teaching footage: assertVideoClippable refuses a video with no capture
     take, because only footage recorded to teach Shadow may become evidence a
     recognizer is taught from. These fixtures predate takes; a study cuts its
     clips from teaching footage, so this is the accurate description, not a
     way around the guard. seedCaptureTake is idempotent. */
  const take = await seedCaptureTake(client, { organizationId: ORG_ID, createdByAccountId: ANNOTATOR_A });
  await client.query(
    `insert into pilot.video_sessions
       (video_session_id, organization_id, uploaded_by_account_id, athlete_id, title,
        blob_path, file_name, file_size_bytes, mime_type, status,
        recording_session_id, capture_take_id)
     values ($1, $2, $3, null, 'Sparring', 'p/ann.mp4', 'ann.mp4', 2048, 'video/mp4', 'ready', $4, $5)
     on conflict do nothing`,
    [VIDEO_ID, ORG_ID, ANNOTATOR_A, take.recordingSessionId, take.captureTakeId],
  );
}

/** A clip and a fresh in-progress set for the given annotator. */
async function newSetFor(annotatorAccountId: string, clipId = CLIP_ID): Promise<string> {
  const setId = crypto.randomUUID();
  await annotations.openAnnotationSet({
    organizationId: ORG_ID,
    annotationSetId: setId,
    calibrationClipId: clipId,
    annotatorAccountId,
    ontologyVersion: ontology.BOXING_ONTOLOGY_VERSION_0_1,
  });
  return setId;
}

async function newClip(code: string): Promise<string> {
  const clipId = crypto.randomUUID();
  await projects.createCalibrationClip({
    organizationId: ORG_ID,
    calibrationClipId: clipId,
    calibrationProjectId: PROJECT_ID,
    videoSessionId: VIDEO_ID,
    clipCode: code,
    startMs: CLIP_START_MS,
    endMs: CLIP_END_MS,
    primarySamplingReason: 'isolated_punch',
    createdByAccountId: ANNOTATOR_A,
  });
  return clipId;
}

function punchInput(setId: string, overrides: Record<string, unknown> = {}) {
  return {
    organizationId: ORG_ID,
    eventId: crypto.randomUUID(),
    annotationSetId: setId,
    eventClass: 'punch' as const,
    actorTrack: 'red',
    opponentTrack: 'blue',
    startMs: CLIP_START_MS + 1_000,
    endMs: CLIP_START_MS + 1_400,
    physicalHand: 'left' as const,
    handRole: 'lead' as const,
    punchType: 'lead_straight' as const,
    targetZone: 'head' as const,
    contactResult: 'clean_target_contact' as const,
    visibility: 'clear' as const,
    certainty: 'clear' as const,
    ...overrides,
  };
}

function defenseInput(setId: string, overrides: Record<string, unknown> = {}) {
  return {
    organizationId: ORG_ID,
    eventId: crypto.randomUUID(),
    annotationSetId: setId,
    eventClass: 'defense' as const,
    actorTrack: 'blue',
    startMs: CLIP_START_MS + 1_100,
    endMs: CLIP_START_MS + 1_500,
    defenseType: 'slip' as const,
    visibility: 'clear' as const,
    certainty: 'probable' as const,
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
  await migrateClient.query(await readMigration(BASE_SQL));
  await migrateClient.query(await readMigration(RETENTION_SQL));
  await migrateClient.query(await readMigration(VIDEO_SESSIONS_SQL));
  await migrateClient.query(await readMigration(CAPTURE_SESSIONS_SQL));
  await migrateClient.query(await readMigration(PROJECTS_SQL));
  await migrateClient.query(await readMigration(ANNOTATIONS_SQL));
  await migrateClient.query(await readMigration('pilot_slice_postgres_calibration_remark_pass_migration.sql'));
  // annotations.ts reads received_from_event_id (plan PR #2350, RP-2).
  await migrateClient.query(await readMigration('pilot_slice_postgres_calibration_received_punch_migration.sql'));
  await seedTenancy(migrateClient);
  await migrateClient.end();

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';

  annotations = await import('./calibration/annotations');
  projects = await import('./calibration/projects');
  ontology = await import('./calibration/ontology');

  PROJECT_ID = crypto.randomUUID();
  await projects.createCalibrationProject({
    organizationId: ORG_ID,
    calibrationProjectId: PROJECT_ID,
    name: 'Annotation slice study',
    ontologyVersion: ontology.BOXING_ONTOLOGY_VERSION_0_1,
    createdByAccountId: ANNOTATOR_A,
  });
  CLIP_ID = await newClip('C-MAIN');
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

describe('one annotator, one clip, one set', () => {
  test('a set opens in progress with no submission time', async () => {
    const clipId = await newClip('C-OPEN');
    const setId = await newSetFor(ANNOTATOR_A, clipId);
    const set = await annotations.getAnnotationSet(ORG_ID, setId);

    expect(set?.status).toBe('in_progress');
    expect(set?.submitted_at).toBeNull();
    expect(set?.ontology_version).toBe('boxing-ontology-0.1');
  });

  test('the same annotator cannot open a second set on the same clip', async () => {
    const clipId = await newClip('C-DUP');
    await newSetFor(ANNOTATOR_A, clipId);
    await expect(newSetFor(ANNOTATOR_A, clipId)).rejects.toThrow(
      /pilot_calibration_sets_one_per_annotator_pass_uq/,
    );
  });

  test('a different annotator opens their own independent set on the same clip', async () => {
    const clipId = await newClip('C-TWO');
    const a = await newSetFor(ANNOTATOR_A, clipId);
    const b = await newSetFor(ANNOTATOR_B, clipId);

    expect(a).not.toBe(b);
    const sets = await annotations.listAnnotationSetsForClip(ORG_ID, clipId);
    expect(sets.map((set) => set.annotator_account_id).sort()).toEqual(
      [ANNOTATOR_A, ANNOTATOR_B].sort(),
    );
  });

  test('a set cannot claim to be submitted without a submission time', async () => {
    // The status and its timestamp are one fact. A submitted set with no time
    // cannot be ordered against the other annotator's, which is the single
    // thing a blinding audit has to be able to do.
    const clipId = await newClip('C-ATTEST');
    const client = await freshClient();
    try {
      await expect(
        client.query(
          `insert into pilot.calibration_annotation_sets
             (organization_id, annotation_set_id, calibration_clip_id, annotator_account_id,
              ontology_version, status, submitted_at)
           values ($1, $2, $3, $4, $5, 'submitted', null)`,
          [ORG_ID, crypto.randomUUID(), clipId, ANNOTATOR_A, ontology.BOXING_ONTOLOGY_VERSION_0_1],
        ),
      ).rejects.toThrow(/pilot_calibration_sets_submission_attested/);
    } finally {
      await client.end();
    }
  });

  test('submitting twice does not re-stamp the submission time', async () => {
    const clipId = await newClip('C-RESUBMIT');
    const setId = await newSetFor(ANNOTATOR_A, clipId);

    const first = await annotations.submitAnnotationSet(ORG_ID, setId);
    expect(first?.status).toBe('submitted');
    expect(first?.submitted_at).not.toBeNull();

    // A second stamp would move this set's position in the submission order.
    const second = await annotations.submitAnnotationSet(ORG_ID, setId);
    expect(second).toBeNull();

    const after = await annotations.getAnnotationSet(ORG_ID, setId);
    // Compared by value: node-postgres parses timestamptz into a Date, so two
    // reads of the same instant are distinct objects. See the note on
    // AnnotationSetRow.
    expect(String(after?.submitted_at)).toBe(String(first?.submitted_at));
  });
});

describe('recording what was seen', () => {
  test('a punch round-trips every ratified field', async () => {
    const clipId = await newClip('C-PUNCH');
    const setId = await newSetFor(ANNOTATOR_A, clipId);

    const event = await annotations.recordAnnotationEvent(
      punchInput(setId, {
        startMs: CLIP_START_MS + 2_000,
        endMs: CLIP_START_MS + 2_500,
        contactMs: CLIP_START_MS + 2_300,
        peakMs: CLIP_START_MS + 2_200,
        stance: 'orthodox',
        punchType: 'rear_uppercut',
        physicalHand: 'right',
        handRole: 'rear',
        targetZone: 'torso',
        contactResult: 'glancing_target_contact',
        contactZone: 'torso',
        combinationGroup: 'exchange-1',
        sequenceOrder: 2,
        visibility: 'partially_occluded',
        certainty: 'probable',
      }),
    );

    expect(event.punch_type).toBe('rear_uppercut');
    expect(event.target_zone).toBe('torso');
    expect(event.contact_zone).toBe('torso');
    expect(event.contact_result).toBe('glancing_target_contact');
    expect(event.visibility).toBe('partially_occluded');
    expect(event.certainty).toBe('probable');
    expect(event.sequence_order).toBe(2);
    expect(event.defense_type).toBeNull();

    // Video coordinates, not clip-relative.
    expect(event.start_ms).toBe(CLIP_START_MS + 2_000);
    expect(event.clip_start_ms).toBe(CLIP_START_MS);
  });

  test('a defense round-trips, carrying no punch fields', async () => {
    const clipId = await newClip('C-DEF');
    const setId = await newSetFor(ANNOTATOR_A, clipId);

    const event = await annotations.recordAnnotationEvent(
      defenseInput(setId, { defenseType: 'roll_weave', stance: 'southpaw', physicalHand: 'left' }),
    );

    expect(event.defense_type).toBe('roll_weave');
    expect(event.punch_type).toBeNull();
    expect(event.target_zone).toBeNull();
    expect(event.contact_result).toBeNull();
    // The actor's body IS recordable on a defense -- a block has a hand.
    expect(event.physical_hand).toBe('left');
    expect(event.stance).toBe('southpaw');
  });

  test('contact and peak are independent -- either may exist without the other', async () => {
    const clipId = await newClip('C-INDEP');
    const setId = await newSetFor(ANNOTATOR_A, clipId);

    const contactOnly = await annotations.recordAnnotationEvent(
      punchInput(setId, { contactMs: CLIP_START_MS + 1_200, peakMs: null }),
    );
    expect(contactOnly.contact_ms).toBe(CLIP_START_MS + 1_200);
    expect(contactOnly.peak_ms).toBeNull();

    const peakOnly = await annotations.recordAnnotationEvent(
      punchInput(setId, { contactMs: null, peakMs: CLIP_START_MS + 1_300 }),
    );
    expect(peakOnly.contact_ms).toBeNull();
    expect(peakOnly.peak_ms).toBe(CLIP_START_MS + 1_300);

    const neither = await annotations.recordAnnotationEvent(punchInput(setId));
    expect(neither.contact_ms).toBeNull();
    expect(neither.peak_ms).toBeNull();
  });

  test('contact and peak must fall inside the event, inclusive at both ends', async () => {
    const clipId = await newClip('C-WITHIN');
    const setId = await newSetFor(ANNOTATOR_A, clipId);
    const start = CLIP_START_MS + 3_000;
    const end = CLIP_START_MS + 3_400;

    // Inclusive: contact at the exact first millisecond is an observation.
    await expect(
      annotations.recordAnnotationEvent(punchInput(setId, { startMs: start, endMs: end, contactMs: start })),
    ).resolves.toBeDefined();
    await expect(
      annotations.recordAnnotationEvent(punchInput(setId, { startMs: start, endMs: end, peakMs: end })),
    ).resolves.toBeDefined();

    await expect(
      annotations.recordAnnotationEvent(
        punchInput(setId, { startMs: start, endMs: end, contactMs: start - 1 }),
      ),
    ).rejects.toThrow(/contact_ms/);
    await expect(
      annotations.recordAnnotationEvent(
        punchInput(setId, { startMs: start, endMs: end, peakMs: end + 1 }),
      ),
    ).rejects.toThrow(/peak_ms/);
  });

  test('an event must be a span', async () => {
    const clipId = await newClip('C-SPAN');
    const setId = await newSetFor(ANNOTATOR_A, clipId);
    await expect(
      annotations.recordAnnotationEvent(
        punchInput(setId, { startMs: CLIP_START_MS + 5_000, endMs: CLIP_START_MS + 5_000 }),
      ),
    ).rejects.toThrow(/end_ms/);
  });
});

describe('an event cannot lie outside its clip', () => {
  test('the module refuses an event past either clip boundary', async () => {
    const clipId = await newClip('C-BOUNDS');
    const setId = await newSetFor(ANNOTATOR_A, clipId);

    await expect(
      annotations.recordAnnotationEvent(
        punchInput(setId, { startMs: CLIP_START_MS - 500, endMs: CLIP_START_MS + 100 }),
      ),
    ).rejects.toThrow(/outside the clip/);

    await expect(
      annotations.recordAnnotationEvent(
        punchInput(setId, { startMs: CLIP_END_MS - 100, endMs: CLIP_END_MS + 500 }),
      ),
    ).rejects.toThrow(/outside the clip/);
  });

  test('the database refuses it too, against a writer that skips the module', async () => {
    const clipId = await newClip('C-BOUNDS-RAW');
    const setId = await newSetFor(ANNOTATOR_A, clipId);
    const client = await freshClient();
    try {
      await expect(
        client.query(
          `insert into pilot.calibration_annotation_events
             (organization_id, event_id, annotation_set_id, calibration_clip_id,
              clip_start_ms, clip_end_ms, event_class, actor_track,
              start_ms, end_ms, physical_hand, hand_role, punch_type, target_zone,
              contact_result, visibility, certainty)
           values ($1, $2, $3, $4, $5, $6, 'punch', 'red', $7, $8,
                   'left', 'lead', 'lead_straight', 'head', 'no_contact', 'clear', 'clear')`,
          [ORG_ID, crypto.randomUUID(), setId, clipId, CLIP_START_MS, CLIP_END_MS,
            CLIP_END_MS - 100, CLIP_END_MS + 1_000],
        ),
      ).rejects.toThrow(/pilot_calibration_events_within_clip/);
    } finally {
      await client.end();
    }
  });

  test('the carried clip bounds cannot lie about the clip', async () => {
    // THE POINT of the composite foreign key. Widening the copied bounds
    // would otherwise satisfy the containment CHECK and smuggle in an event
    // annotating footage outside the clip.
    const clipId = await newClip('C-BOUNDS-LIE');
    const setId = await newSetFor(ANNOTATOR_A, clipId);
    const client = await freshClient();
    try {
      await expect(
        client.query(
          `insert into pilot.calibration_annotation_events
             (organization_id, event_id, annotation_set_id, calibration_clip_id,
              clip_start_ms, clip_end_ms, event_class, actor_track,
              start_ms, end_ms, physical_hand, hand_role, punch_type, target_zone,
              contact_result, visibility, certainty)
           values ($1, $2, $3, $4, 0, 999999, 'punch', 'red', 10, 2000,
                   'left', 'lead', 'lead_straight', 'head', 'no_contact', 'clear', 'clear')`,
          [ORG_ID, crypto.randomUUID(), setId, clipId],
        ),
      ).rejects.toThrow(/pilot_calibration_events_clip_fk/);
    } finally {
      await client.end();
    }
  });
});

describe('a punch and a defense cannot borrow each other s fields', () => {
  test('a punch without its required fields is refused', async () => {
    const clipId = await newClip('C-SHAPE-P');
    const setId = await newSetFor(ANNOTATOR_A, clipId);

    for (const field of ['punchType', 'physicalHand', 'handRole', 'targetZone', 'contactResult']) {
      await expect(
        annotations.recordAnnotationEvent(punchInput(setId, { [field]: null })),
      ).rejects.toThrow(/Missing/);
    }
  });

  test('a defense carrying punch fields is refused', async () => {
    const clipId = await newClip('C-SHAPE-D');
    const setId = await newSetFor(ANNOTATOR_A, clipId);

    for (const field of ['punchType', 'targetZone', 'contactResult', 'contactZone', 'combinationGroup', 'sequenceOrder']) {
      await expect(
        annotations.recordAnnotationEvent(
          defenseInput(setId, { [field]: field === 'sequenceOrder' ? 1 : 'head' }),
        ),
      ).rejects.toThrow(/cannot carry it/);
    }
  });

  test('the database enforces the same shape, against a writer that skips the module', async () => {
    const clipId = await newClip('C-SHAPE-RAW');
    const setId = await newSetFor(ANNOTATOR_A, clipId);
    const client = await freshClient();
    try {
      // A defense wearing a punch type.
      await expect(
        client.query(
          `insert into pilot.calibration_annotation_events
             (organization_id, event_id, annotation_set_id, calibration_clip_id,
              clip_start_ms, clip_end_ms, event_class, actor_track, start_ms, end_ms,
              defense_type, punch_type, visibility, certainty)
           values ($1, $2, $3, $4, $5, $6, 'defense', 'blue', $7, $8,
                   'block', 'lead_hook', 'clear', 'clear')`,
          [ORG_ID, crypto.randomUUID(), setId, clipId, CLIP_START_MS, CLIP_END_MS,
            CLIP_START_MS + 10, CLIP_START_MS + 500],
        ),
      ).rejects.toThrow(/pilot_calibration_events_class_shape/);

      // A punch with no punch type.
      await expect(
        client.query(
          `insert into pilot.calibration_annotation_events
             (organization_id, event_id, annotation_set_id, calibration_clip_id,
              clip_start_ms, clip_end_ms, event_class, actor_track, start_ms, end_ms,
              visibility, certainty)
           values ($1, $2, $3, $4, $5, $6, 'punch', 'red', $7, $8, 'clear', 'clear')`,
          [ORG_ID, crypto.randomUUID(), setId, clipId, CLIP_START_MS, CLIP_END_MS,
            CLIP_START_MS + 10, CLIP_START_MS + 500],
        ),
      ).rejects.toThrow(/pilot_calibration_events_class_shape/);
    } finally {
      await client.end();
    }
  });
});

describe('every vocabulary rejects rather than coerces', () => {
  const CASES: Array<[string, Record<string, unknown>]> = [
    ['punch_type', { punchType: 'jab' }],
    ['physical_hand', { physicalHand: 'Left' }],
    ['hand_role', { handRole: 'front' }],
    ['stance', { stance: 'switch' }],
    ['target_zone', { targetZone: 'body' }],
    ['contact_result', { contactResult: 'landed' }],
    ['contact_zone', { contactZone: 'shoulder' }],
    ['visibility', { visibility: 'obscured' }],
    ['certainty', { certainty: 'maybe' }],
  ];

  test.each(CASES)('a near-miss %s is refused, not rewritten', async (field, overrides) => {
    const clipId = await newClip(`C-VOC-${field}`);
    const setId = await newSetFor(ANNOTATOR_A, clipId);

    await expect(
      annotations.recordAnnotationEvent(punchInput(setId, overrides)),
    ).rejects.toThrow(new RegExp(field));

    // Nothing was written under a substituted value.
    expect(await annotations.listAnnotationEvents(ORG_ID, setId)).toEqual([]);
  });

  test('an unratified defense type is refused', async () => {
    const clipId = await newClip('C-VOC-DEF');
    const setId = await newSetFor(ANNOTATOR_A, clipId);
    await expect(
      annotations.recordAnnotationEvent(defenseInput(setId, { defenseType: 'dodge' })),
    ).rejects.toThrow(/defense_type/);
  });
});

describe('a relationship cannot cross annotators', () => {
  test('a counter may reference an event in the same set', async () => {
    const clipId = await newClip('C-REL-OK');
    const setId = await newSetFor(ANNOTATOR_A, clipId);

    const first = await annotations.recordAnnotationEvent(punchInput(setId));
    const counter = await annotations.recordAnnotationEvent(
      punchInput(setId, {
        startMs: CLIP_START_MS + 1_500,
        endMs: CLIP_START_MS + 1_900,
        counterAgainstEventId: first.event_id,
      }),
    );
    expect(counter.counter_against_event_id).toBe(first.event_id);
  });

  test("annotator A's event cannot reference annotator B's", async () => {
    // THE BLINDING INVARIANT, held by a composite foreign key that includes
    // annotation_set_id. Not discouraged -- impossible.
    const clipId = await newClip('C-REL-XSET');
    const setA = await newSetFor(ANNOTATOR_A, clipId);
    const setB = await newSetFor(ANNOTATOR_B, clipId);

    const bEvent = await annotations.recordAnnotationEvent(punchInput(setB));

    // The store refuses it by name before the insert (RP-6 reads what a link
    // names in this set first; it was the key's raw refusal, a 500 at the route).
    await expect(
      annotations.recordAnnotationEvent(
        punchInput(setA, { counterAgainstEventId: bEvent.event_id }),
      ),
    ).rejects.toThrow('Missing counter_against_event_id: no such event in this annotation set');

    await expect(
      annotations.recordAnnotationEvent(
        defenseInput(setA, { defendsAgainstEventId: bEvent.event_id }),
      ),
    ).rejects.toThrow('Missing defends_against_event_id: no such event in this annotation set');

    // The key still holds it against a writer that skips the store.
    const aPunch = await annotations.recordAnnotationEvent(punchInput(setA));
    const aDefense = await annotations.recordAnnotationEvent(defenseInput(setA));
    const client = await freshClient();
    try {
      await expect(client.query(
        `update pilot.calibration_annotation_events set counter_against_event_id = $2 where event_id = $1`,
        [aPunch.event_id, bEvent.event_id],
      )).rejects.toThrow(/pilot_calibration_events_counter_fk/);
      await expect(client.query(
        `update pilot.calibration_annotation_events set defends_against_event_id = $2 where event_id = $1`,
        [aDefense.event_id, bEvent.event_id],
      )).rejects.toThrow(/pilot_calibration_events_defends_fk/);
    } finally {
      await client.end();
    }
  });

  test('a defense defends only against a punch, on a 0.1 set too (RP-6)', async () => {
    const setId = await newSetFor(ANNOTATOR_A, await newClip('C-REL-DEFENDS-01'));
    const thrown = await annotations.recordAnnotationEvent(punchInput(setId));
    const slip = await annotations.recordAnnotationEvent(defenseInput(setId));

    await expect(annotations.recordAnnotationEvent(defenseInput(setId, { defendsAgainstEventId: slip.event_id })))
      .rejects.toThrow('Missing defends_against_event_id: a defense defends against a punch');
    expect((await annotations.recordAnnotationEvent(defenseInput(setId, { defendsAgainstEventId: thrown.event_id })))
      .defends_against_event_id).toBe(thrown.event_id);
    // A counter may still answer a defense.
    expect((await annotations.recordAnnotationEvent(punchInput(setId, {
      startMs: CLIP_START_MS + 1_600, endMs: CLIP_START_MS + 1_900, counterAgainstEventId: slip.event_id,
    }))).counter_against_event_id).toBe(slip.event_id);
  });

  test('an event cannot counter or defend against itself', async () => {
    const clipId = await newClip('C-REL-SELF');
    const setId = await newSetFor(ANNOTATOR_A, clipId);
    const client = await freshClient();
    try {
      const eventId = crypto.randomUUID();
      await expect(
        client.query(
          `insert into pilot.calibration_annotation_events
             (organization_id, event_id, annotation_set_id, calibration_clip_id,
              clip_start_ms, clip_end_ms, event_class, actor_track, start_ms, end_ms,
              physical_hand, hand_role, punch_type, target_zone, contact_result,
              visibility, certainty, counter_against_event_id)
           values ($1, $2, $3, $4, $5, $6, 'punch', 'red', $7, $8,
                   'left', 'lead', 'lead_straight', 'head', 'no_contact', 'clear', 'clear', $2)`,
          [ORG_ID, eventId, setId, clipId, CLIP_START_MS, CLIP_END_MS,
            CLIP_START_MS + 10, CLIP_START_MS + 500],
        ),
      ).rejects.toThrow(/pilot_calibration_events_no_self_counter/);
    } finally {
      await client.end();
    }
  });
});

describe('a submitted set is frozen', () => {
  test('events cannot be added, changed or removed after submission', async () => {
    const clipId = await newClip('C-FREEZE');
    const setId = await newSetFor(ANNOTATOR_A, clipId);
    const event = await annotations.recordAnnotationEvent(punchInput(setId));
    await annotations.submitAnnotationSet(ORG_ID, setId);

    await expect(
      annotations.recordAnnotationEvent(punchInput(setId)),
    ).rejects.toThrow(/submitted/);

    await expect(
      annotations.deleteAnnotationEvent(ORG_ID, setId, event.event_id),
    ).rejects.toThrow(/submitted/);

    // And against a writer that skips the module entirely -- the trigger, not
    // the application, is what holds this.
    const client = await freshClient();
    try {
      await expect(
        client.query(
          `update pilot.calibration_annotation_events
              set punch_type = 'rear_hook'
            where organization_id = $1 and event_id = $2`,
          [ORG_ID, event.event_id],
        ),
      ).rejects.toThrow(/CALIBRATION_ANNOTATION_SET_SUBMITTED/);

      await expect(
        client.query(
          `delete from pilot.calibration_annotation_events
            where organization_id = $1 and event_id = $2`,
          [ORG_ID, event.event_id],
        ),
      ).rejects.toThrow(/CALIBRATION_ANNOTATION_SET_SUBMITTED/);

      await expect(
        client.query(
          `insert into pilot.calibration_annotation_events
             (organization_id, event_id, annotation_set_id, calibration_clip_id,
              clip_start_ms, clip_end_ms, event_class, actor_track, start_ms, end_ms,
              defense_type, visibility, certainty)
           values ($1, $2, $3, $4, $5, $6, 'defense', 'blue', $7, $8, 'slip', 'clear', 'clear')`,
          [ORG_ID, crypto.randomUUID(), setId, clipId, CLIP_START_MS, CLIP_END_MS,
            CLIP_START_MS + 20, CLIP_START_MS + 600],
        ),
      ).rejects.toThrow(/CALIBRATION_ANNOTATION_SET_SUBMITTED/);
    } finally {
      await client.end();
    }
  });

  test('a submitted set cannot be un-submitted or re-stamped', async () => {
    const clipId = await newClip('C-FREEZE-SET');
    const setId = await newSetFor(ANNOTATOR_A, clipId);
    await annotations.submitAnnotationSet(ORG_ID, setId);

    const client = await freshClient();
    try {
      await expect(
        client.query(
          `update pilot.calibration_annotation_sets set status = 'in_progress', submitted_at = null
            where organization_id = $1 and annotation_set_id = $2`,
          [ORG_ID, setId],
        ),
      ).rejects.toThrow(/CALIBRATION_ANNOTATION_SET_SUBMITTED/);

      // Re-stamping would move this set's place in the submission order.
      await expect(
        client.query(
          `update pilot.calibration_annotation_sets set submitted_at = now() + interval '1 day'
            where organization_id = $1 and annotation_set_id = $2`,
          [ORG_ID, setId],
        ),
      ).rejects.toThrow(/CALIBRATION_ANNOTATION_SET_SUBMITTED/);

      // Re-attributing it to the other annotator would be worse still.
      await expect(
        client.query(
          `update pilot.calibration_annotation_sets set annotator_account_id = $3
            where organization_id = $1 and annotation_set_id = $2`,
          [ORG_ID, setId, ANNOTATOR_B],
        ),
      ).rejects.toThrow(/CALIBRATION_ANNOTATION_SET_SUBMITTED/);
    } finally {
      await client.end();
    }
  });

  test('an in-progress set is still fully editable', async () => {
    // The freeze must not be so broad that it stops the annotator working.
    const clipId = await newClip('C-EDITABLE');
    const setId = await newSetFor(ANNOTATOR_A, clipId);
    const event = await annotations.recordAnnotationEvent(punchInput(setId));

    expect(await annotations.deleteAnnotationEvent(ORG_ID, setId, event.event_id)).toBe(true);
    expect(await annotations.listAnnotationEvents(ORG_ID, setId)).toEqual([]);
  });
});

describe('a submitted set never blocks a deletion request', () => {
  test('deleting the source footage cascades through a SUBMITTED set', async () => {
    // THE TEST THIS FILE EXISTS FOR. The obvious version of the freeze trigger
    // -- refuse every delete of a submitted set's events -- looks correct and
    // makes a minor's data-deletion request impossible to fulfil. This is what
    // tells the two implementations apart.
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
         values ('vs-ann-doomed', $1, $2, null, 'Doomed', 'p/d.mp4', 'd.mp4', 10, 'video/mp4', 'ready', $3, $4)`,
        [ORG_ID, ANNOTATOR_A, doomedTake.recordingSessionId, doomedTake.captureTakeId],
      );

      const clipId = crypto.randomUUID();
      await projects.createCalibrationClip({
        organizationId: ORG_ID,
        calibrationClipId: clipId,
        calibrationProjectId: PROJECT_ID,
        videoSessionId: 'vs-ann-doomed',
        clipCode: 'C-DOOMED',
        startMs: CLIP_START_MS,
        endMs: CLIP_END_MS,
        primarySamplingReason: 'other',
        createdByAccountId: ANNOTATOR_A,
      });

      const setId = await newSetFor(ANNOTATOR_A, clipId);
      await annotations.recordAnnotationEvent(punchInput(setId));
      await annotations.submitAnnotationSet(ORG_ID, setId);
      expect((await annotations.getAnnotationSet(ORG_ID, setId))?.status).toBe('submitted');

      await client.query(`delete from pilot.video_sessions where video_session_id = 'vs-ann-doomed'`);

      expect(await annotations.getAnnotationSet(ORG_ID, setId)).toBeNull();
      expect(await annotations.listAnnotationEvents(ORG_ID, setId)).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test('deleting the set itself cascades its events, submitted or not', async () => {
    const clipId = await newClip('C-SETDEL');
    const setId = await newSetFor(ANNOTATOR_A, clipId);
    await annotations.recordAnnotationEvent(punchInput(setId));
    await annotations.submitAnnotationSet(ORG_ID, setId);

    const client = await freshClient();
    try {
      await client.query(
        `delete from pilot.calibration_annotation_sets
          where organization_id = $1 and annotation_set_id = $2`,
        [ORG_ID, setId],
      );
      expect(await annotations.listAnnotationEvents(ORG_ID, setId)).toEqual([]);
    } finally {
      await client.end();
    }
  });
});

describe('tenancy', () => {
  test('a set in another organization is invisible', async () => {
    const clipId = await newClip('C-TENANCY');
    const setId = await newSetFor(ANNOTATOR_A, clipId);

    expect(await annotations.getAnnotationSet(OTHER_ORG_ID, setId)).toBeNull();
    expect(await annotations.listAnnotationEvents(OTHER_ORG_ID, setId)).toEqual([]);
    expect(await annotations.listAnnotationSetsForClip(OTHER_ORG_ID, clipId)).toEqual([]);
  });

  test('a set cannot be opened against another organization clip', async () => {
    const clipId = await newClip('C-TENANCY-2');
    await expect(
      annotations.openAnnotationSet({
        organizationId: OTHER_ORG_ID,
        annotationSetId: crypto.randomUUID(),
        calibrationClipId: clipId,
        annotatorAccountId: ANNOTATOR_A,
        ontologyVersion: ontology.BOXING_ONTOLOGY_VERSION_0_1,
      }),
    ).rejects.toThrow(/pilot_calibration_sets_clip_fk/);
  });
});

describe('the shipped migration runner', () => {
  test('REFUSES a database where the annotations migration never ran', async () => {
    const runnerModule = await nativeDynamicImport(pathToFileURL(MIGRATION_RUNNER_PATH).href);
    const applyMigrationTransaction = runnerModule.applyMigrationTransaction as (
      client: Client,
      sql: string,
    ) => Promise<void>;
    const client = await runnerDatabase('ppbf_test_calib_ann_no');
    try {
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(
        /CALIBRATION_ANNOTATIONS_NOT_READY/,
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
    const client = await runnerDatabase('ppbf_test_calib_ann_ok');
    try {
      const migrationSql = await readMigration(ANNOTATIONS_SQL);
      await applyMigrationTransaction(client, migrationSql);
      // Including the `create or replace function` / `drop trigger if exists`
      // pair, which the `all` chain re-runs on every dispatch (#489).
      await applyMigrationTransaction(client, migrationSql);
    } finally {
      await client.end();
    }
  });
});

/* ------------------------------------------------------------------ *
 * THE RECEIVED PUNCH (boxing-ontology-0.5; plan PR #2350, RP-2)
 *
 * Through the module, against the real database: the store refuses the rows
 * the calibration-received-punch migration refuses, and the database's own
 * refusals of a link reach the caller naming the field.
 * calibrationReceivedPunch.pg.test.ts holds the database's rules alone.
 * ------------------------------------------------------------------ */
describe('a received punch, through the store', () => {
  async function newSet05(annotatorAccountId: string, clipId: string): Promise<string> {
    const setId = crypto.randomUUID();
    await annotations.openAnnotationSet({
      organizationId: ORG_ID,
      annotationSetId: setId,
      calibrationClipId: clipId,
      annotatorAccountId,
      ontologyVersion: ontology.BOXING_ONTOLOGY_VERSION_0_5,
    });
    return setId;
  }

  /** Fighter 1's landed lead straight: a contact punch, with its time. */
  function punch05(setId: string, overrides: Record<string, unknown> = {}) {
    return punchInput(setId, {
      actorTrack: 'fighter_1',
      opponentTrack: 'fighter_2',
      contactMs: CLIP_START_MS + 1_200,
      ...overrides,
    });
  }

  /** Fighter 2 taking it on the head. */
  function received05(setId: string, overrides: Record<string, unknown> = {}) {
    return {
      organizationId: ORG_ID,
      eventId: crypto.randomUUID(),
      annotationSetId: setId,
      eventClass: 'received_punch' as const,
      actorTrack: 'fighter_2',
      opponentTrack: 'fighter_1',
      startMs: CLIP_START_MS + 1_100,
      endMs: CLIP_START_MS + 1_500,
      contactMs: CLIP_START_MS + 1_200,
      contactResult: 'clean_target_contact' as const,
      contactZone: 'head' as const,
      visibility: 'clear' as const,
      certainty: 'clear' as const,
      ...overrides,
    };
  }

  test('a linked received punch round-trips, and the list carries the link', async () => {
    const setId = await newSet05(ANNOTATOR_A, await newClip('C-RCV-RT'));
    const thrown = await annotations.recordAnnotationEvent(punch05(setId));
    const taken = await annotations.recordAnnotationEvent(
      received05(setId, { receivedFromEventId: thrown.event_id, contactResult: 'guard_contact' }),
    );

    expect(taken).toMatchObject({
      event_class: 'received_punch',
      actor_track: 'fighter_2',
      contact_result: 'guard_contact',
      contact_zone: 'head',
      received_from_event_id: thrown.event_id,
      punch_type: null,
      physical_hand: null,
    });
    // Answer A: the two results need not match.
    expect(thrown.contact_result).toBe('clean_target_contact');
    const listed = await annotations.listAnnotationEvents(ORG_ID, setId);
    expect(listed.find((event) => event.event_id === taken.event_id)?.received_from_event_id).toBe(thrown.event_id);
    expect(listed.find((event) => event.event_id === thrown.event_id)?.received_from_event_id).toBeNull();
  });

  test('an unlinked one is stored: the puncher may be out of frame', async () => {
    const setId = await newSet05(ANNOTATOR_A, await newClip('C-RCV-UNLINKED'));
    const taken = await annotations.recordAnnotationEvent(received05(setId));
    expect(taken.received_from_event_id).toBeNull();
  });

  test.each([
    ['a miss', { contactResult: 'no_contact' }, /^Missing contact_result/],
    ['an uncertain contact', { contactResult: 'uncertain_contact' }, /^Missing contact_result/],
    ['zone none', { contactZone: 'none' }, /^Missing contact_zone/],
    ['no contact time', { contactMs: null }, /^Missing contact_ms/],
    ['a punch type', { punchType: 'lead_straight' }, /^Missing punch_type: a received punch cannot carry it$/],
    ['a hand', { physicalHand: 'left' }, /^Missing physical_hand: a received punch cannot carry it$/],
  ] as const)('%s is refused by the store and by the database alike', async (_label, overrides, message) => {
    const clipId = await newClip(`C-RCV-BAD-${_label.replace(/\W+/g, '-')}`);
    const setId = await newSet05(ANNOTATOR_A, clipId);
    const input = received05(setId, overrides);
    await expect(annotations.recordAnnotationEvent(input)).rejects.toThrow(message);

    const columns: Record<string, string> = {
      contactResult: 'contact_result', contactZone: 'contact_zone', contactMs: 'contact_ms',
      punchType: 'punch_type', physicalHand: 'physical_hand',
    };
    const [field, value] = Object.entries(overrides)[0];
    const client = await freshClient();
    try {
      await expect(client.query(
        `insert into pilot.calibration_annotation_events
           (organization_id, event_id, annotation_set_id, calibration_clip_id, clip_start_ms, clip_end_ms,
            event_class, actor_track, start_ms, end_ms, contact_ms, contact_result, contact_zone,
            visibility, certainty)
         values ($1, $2, $3, $4, $5, $6, 'received_punch', 'fighter_2', $7, $8, $9, $10, $11, 'clear', 'clear')`,
        [ORG_ID, crypto.randomUUID(), setId, clipId, CLIP_START_MS, CLIP_END_MS,
          input.startMs, input.endMs, input.contactMs, input.contactResult, input.contactZone],
      ).then(async () => {
        // The row as the store would have written it was valid; the bad field
        // is added by an update, which the database must refuse.
        await client.query(
          `update pilot.calibration_annotation_events set ${columns[field]} = $2
            where annotation_set_id = $1`,
          [setId, value],
        );
      })).rejects.toThrow(/pilot_calibration_events_class_(shape|vocab)/);
    } finally {
      await client.end();
    }
  });

  test('a 0.1 set refuses one by name, before the database is asked', async () => {
    const setId = await newSetFor(ANNOTATOR_A, await newClip('C-RCV-V01'));
    await expect(
      annotations.recordAnnotationEvent(received05(setId, { actorTrack: 'blue', opponentTrack: 'red' })),
    ).rejects.toThrow(/^Missing event_class: a received punch is labelled only in a boxing-ontology-0\.5 set; this set is boxing-ontology-0\.1$/);
  });

  test("the database's link refusals reach the caller naming the field", async () => {
    const clipId = await newClip('C-RCV-LINKS');
    const setId = await newSet05(ANNOTATOR_A, clipId);
    const otherSetId = await newSet05(ANNOTATOR_B, clipId);
    const own = await annotations.recordAnnotationEvent(punch05(setId, { actorTrack: 'fighter_2', opponentTrack: 'fighter_1' }));
    const miss = await annotations.recordAnnotationEvent(punch05(setId, { contactResult: 'no_contact', contactMs: null }));
    const theirs = await annotations.recordAnnotationEvent(punch05(otherSetId));

    await expect(annotations.recordAnnotationEvent(received05(setId, { receivedFromEventId: own.event_id })))
      .rejects.toThrow("Missing received_from_event_id: it must name the other fighter's punch");
    await expect(annotations.recordAnnotationEvent(received05(setId, { receivedFromEventId: miss.event_id })))
      .rejects.toThrow('Missing received_from_event_id: it must name a punch that made contact');
    await expect(annotations.recordAnnotationEvent(received05(setId, { receivedFromEventId: theirs.event_id })))
      .rejects.toThrow('Missing received_from_event_id: no such event in this annotation set');
  });

  test('a second received punch for one punch is a 409 with its code', async () => {
    const setId = await newSet05(ANNOTATOR_A, await newClip('C-RCV-TWICE'));
    const thrown = await annotations.recordAnnotationEvent(punch05(setId));
    await annotations.recordAnnotationEvent(received05(setId, { receivedFromEventId: thrown.event_id }));

    const refusal = await annotations
      .recordAnnotationEvent(received05(setId, { receivedFromEventId: thrown.event_id }))
      .then(() => null, (error: { status?: number; code?: string; message?: string }) => error);
    expect(refusal).toMatchObject({ status: 409, code: 'CALIBRATION_PUNCH_ALREADY_RECEIVED' });
  });

  test('editing in place: link, relink, unlink; a linked punch stays a contact punch, a 409 that says why', async () => {
    const setId = await newSet05(ANNOTATOR_A, await newClip('C-RCV-EDIT'));
    const first = await annotations.recordAnnotationEvent(punch05(setId));
    const second = await annotations.recordAnnotationEvent(punch05(setId, {
      startMs: CLIP_START_MS + 2_000, endMs: CLIP_START_MS + 2_400, contactMs: CLIP_START_MS + 2_200,
    }));
    const taken = await annotations.recordAnnotationEvent(received05(setId));
    const edit = (eventId: string, changes: Record<string, unknown>) =>
      annotations.updateAnnotationEvent({
        organizationId: ORG_ID, annotationSetId: setId, eventId, ...changes,
      } as Parameters<typeof annotations.updateAnnotationEvent>[0]);

    expect((await edit(taken.event_id, { receivedFromEventId: first.event_id })).received_from_event_id).toBe(first.event_id);
    // Another field edited leaves the link as stored.
    expect((await edit(taken.event_id, { contactZone: 'torso' })).received_from_event_id).toBe(first.event_id);

    const refusal = await edit(first.event_id, { contactResult: 'no_contact', contactMs: null })
      .then(() => null, (error: { status?: number; code?: string; message?: string }) => error);
    expect(refusal).toMatchObject({ status: 409, code: 'CALIBRATION_PUNCH_HAS_RECEIVED_EVENT' });
    expect(refusal?.message).toMatch(/^Conflict: a received punch is linked to this punch/);
    // A change between contact results is allowed.
    expect((await edit(first.event_id, { contactResult: 'glancing_target_contact' })).contact_result).toBe('glancing_target_contact');

    expect((await edit(taken.event_id, { receivedFromEventId: second.event_id })).received_from_event_id).toBe(second.event_id);
    expect((await edit(taken.event_id, { receivedFromEventId: null })).received_from_event_id).toBeNull();
    // Unlinked, the first punch may now become a miss.
    expect((await edit(first.event_id, { contactResult: 'no_contact', contactMs: null })).contact_result).toBe('no_contact');
  });

  test('the replace path\'s question: an event is linked at either end, and nothing else is', async () => {
    const setId = await newSet05(ANNOTATOR_A, await newClip('C-RCV-ENDS'));
    const thrown = await annotations.recordAnnotationEvent(punch05(setId));
    const other = await annotations.recordAnnotationEvent(punch05(setId, {
      startMs: CLIP_START_MS + 2_000, endMs: CLIP_START_MS + 2_400, contactMs: CLIP_START_MS + 2_200,
    }));
    const taken = await annotations.recordAnnotationEvent(received05(setId, { receivedFromEventId: thrown.event_id }));
    const unlinked = await annotations.recordAnnotationEvent(received05(setId));
    const asked = (eventId: string) => annotations.eventHasReceivedLink(ORG_ID, setId, eventId);

    expect(await asked(thrown.event_id)).toBe(true);
    expect(await asked(taken.event_id)).toBe(true);
    expect(await asked(other.event_id)).toBe(false);
    expect(await asked(unlinked.event_id)).toBe(false);
    // Another set's link never answers for this one.
    expect(await annotations.eventHasReceivedLink(ORG_ID, crypto.randomUUID(), thrown.event_id)).toBe(false);
  });

  test('deleting the punch clears the link and keeps the received punch', async () => {
    const setId = await newSet05(ANNOTATOR_A, await newClip('C-RCV-DEL'));
    const thrown = await annotations.recordAnnotationEvent(punch05(setId));
    const taken = await annotations.recordAnnotationEvent(received05(setId, { receivedFromEventId: thrown.event_id }));

    expect(await annotations.deleteAnnotationEvent(ORG_ID, setId, thrown.event_id)).toBe(true);
    const listed = await annotations.listAnnotationEvents(ORG_ID, setId);
    expect(listed.map((event) => [event.event_id, event.received_from_event_id])).toEqual([[taken.event_id, null]]);
  });

  /* What a counter or a defense may name (plan #2350, RP-6). The database
   * holds only that the event named is in the set; the store holds its kind. */
  describe('what a counter or a defense may name (RP-6)', () => {
    const COUNTER_REFUSED = 'Missing counter_against_event_id: a counter answers a punch or a defense, never a received punch';
    const DEFENDS_REFUSED = 'Missing defends_against_event_id: a defense defends against a punch';
    const LATER = { startMs: CLIP_START_MS + 2_000, endMs: CLIP_START_MS + 2_400, contactMs: CLIP_START_MS + 2_200 };
    const record = (input: Parameters<typeof annotations.recordAnnotationEvent>[0]) =>
      annotations.recordAnnotationEvent(input);
    const editIn = (setId: string) => (eventId: string, changes: Record<string, unknown>) =>
      annotations.updateAnnotationEvent({
        organizationId: ORG_ID, annotationSetId: setId, eventId, ...changes,
      } as Parameters<typeof annotations.updateAnnotationEvent>[0]);
    /** Fighter 2's block. */
    const defense05 = (setId: string, overrides: Record<string, unknown> = {}) =>
      defenseInput(setId, { actorTrack: 'fighter_2', opponentTrack: 'fighter_1', ...overrides });
    const PUNCH_TO_RECEIVED = {
      eventClass: 'received_punch', physicalHand: null, handRole: null, punchType: null, targetZone: null, contactZone: 'head',
    };
    const PUNCH_TO_DEFENSE = {
      eventClass: 'defense', defenseType: 'block', punchType: null, targetZone: null,
      contactResult: null, contactZone: null, contactMs: null,
    };
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    /** Waits until another backend is waiting on a lock this connection holds;
     * fails if none does within 10 s. Proves the wait, where a fixed sleep
     * would pass a writer that simply had not got there yet. */
    async function waitUntilBlockedBy(holder: Client): Promise<void> {
      const { pid } = (await holder.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0];
      const watcher = await freshClient();
      try {
        for (let tries = 0; tries < 100; tries += 1) {
          const waiting = await watcher.query(
            'select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
            [pid],
          );
          if (waiting.rows.length > 0) return;
          await sleep(100);
        }
        throw new Error('nothing waited on the held lock within 10 s');
      } finally {
        await watcher.end();
      }
    }

    test('recording: a counter answers a punch or a defense, never a received punch; a defense defends only against a punch', async () => {
      const setId = await newSet05(ANNOTATOR_A, await newClip('C-RP6-RECORD'));
      const thrown = await record(punch05(setId));
      const taken = await record(received05(setId, { receivedFromEventId: thrown.event_id }));
      const block = await record(defense05(setId));
      const count = async () => (await annotations.listAnnotationEvents(ORG_ID, setId)).length;
      const before = await count();

      await expect(record(punch05(setId, { ...LATER, counterAgainstEventId: taken.event_id }))).rejects.toThrow(COUNTER_REFUSED);
      await expect(record(defense05(setId, { defendsAgainstEventId: taken.event_id }))).rejects.toThrow(DEFENDS_REFUSED);
      await expect(record(defense05(setId, { defendsAgainstEventId: block.event_id }))).rejects.toThrow(DEFENDS_REFUSED);
      expect(await count()).toBe(before);

      expect((await record(punch05(setId, { ...LATER, counterAgainstEventId: thrown.event_id }))).counter_against_event_id)
        .toBe(thrown.event_id);
      expect((await record(punch05(setId, { ...LATER, counterAgainstEventId: block.event_id }))).counter_against_event_id)
        .toBe(block.event_id);
      expect((await record(defense05(setId, { defendsAgainstEventId: thrown.event_id }))).defends_against_event_id)
        .toBe(thrown.event_id);
    });

    test('editing in place: the same line at the event that links and at the event it names', async () => {
      const setId = await newSet05(ANNOTATOR_A, await newClip('C-RP6-EDIT'));
      const edit = editIn(setId);
      const thrown = await record(punch05(setId));
      const taken = await record(received05(setId, { receivedFromEventId: thrown.event_id }));
      const block = await record(defense05(setId));
      const answer = await record(punch05(setId, { ...LATER, actorTrack: 'fighter_2', opponentTrack: 'fighter_1' }));

      // The end that links.
      await expect(edit(answer.event_id, { counterAgainstEventId: taken.event_id })).rejects.toThrow(COUNTER_REFUSED);
      await expect(edit(block.event_id, { defendsAgainstEventId: taken.event_id })).rejects.toThrow(DEFENDS_REFUSED);
      const second = await record(defense05(setId, { startMs: LATER.startMs, endMs: LATER.endMs }));
      await expect(edit(block.event_id, { defendsAgainstEventId: second.event_id })).rejects.toThrow(DEFENDS_REFUSED);

      // The end it names: a punch a counter answers.
      const countered = await record(punch05(setId, {
        startMs: CLIP_START_MS + 3_000, endMs: CLIP_START_MS + 3_400, contactMs: CLIP_START_MS + 3_200,
      }));
      await edit(answer.event_id, { counterAgainstEventId: countered.event_id });
      await expect(edit(countered.event_id, PUNCH_TO_RECEIVED)).rejects.toThrow(
        'Missing event_class: a counter in this set answers this event, so it cannot become a received punch. Clear that counter first.',
      );
      expect((await edit(countered.event_id, PUNCH_TO_DEFENSE)).event_class).toBe('defense');
      await expect(edit(countered.event_id, {
        eventClass: 'received_punch', defenseType: null, physicalHand: null, handRole: null,
        contactResult: 'clean_target_contact', contactZone: 'head', contactMs: CLIP_START_MS + 3_200,
      })).rejects.toThrow(/^Missing event_class: a counter in this set answers this event/);

      // A punch a defense defends against stays a punch.
      const defended = await record(punch05(setId, {
        startMs: CLIP_START_MS + 4_000, endMs: CLIP_START_MS + 4_400, contactMs: CLIP_START_MS + 4_200,
      }));
      await edit(block.event_id, { defendsAgainstEventId: defended.event_id });
      const stays = (becomes: string) => 'Missing event_class: a defense in this set defends against this event, '
        + `so it cannot become ${becomes}. Clear what that defense defends against first.`;
      await expect(edit(defended.event_id, PUNCH_TO_DEFENSE)).rejects.toThrow(stays('a defense'));
      await expect(edit(defended.event_id, PUNCH_TO_RECEIVED)).rejects.toThrow(stays('a received punch'));
      expect((await annotations.listAnnotationEvents(ORG_ID, setId)).find((e) => e.event_id === defended.event_id)?.event_class)
        .toBe('punch');

      // Unlinked, both may change class.
      await edit(block.event_id, { defendsAgainstEventId: null });
      expect((await edit(defended.event_id, PUNCH_TO_RECEIVED)).event_class).toBe('received_punch');
      await edit(answer.event_id, { counterAgainstEventId: null });
      expect((await edit(countered.event_id, {
        eventClass: 'received_punch', defenseType: null, physicalHand: null, handRole: null,
        contactResult: 'clean_target_contact', contactZone: 'head', contactMs: CLIP_START_MS + 3_200,
      })).event_class).toBe('received_punch');
    });

    test('a link already stored is not re-checked: an old row stays editable until its link is changed', async () => {
      const setId = await newSet05(ANNOTATOR_A, await newClip('C-RP6-OLD-ROW'));
      const edit = editIn(setId);
      const thrown = await record(punch05(setId));
      const slip = await record(defense05(setId));
      const block = await record(defense05(setId, { startMs: LATER.startMs, endMs: LATER.endMs }));
      // Only a direct write could have stored this: a defense against a defense.
      const client = await freshClient();
      try {
        await client.query(
          `update pilot.calibration_annotation_events set defends_against_event_id = $2
            where organization_id = $1 and event_id = $3`,
          [ORG_ID, slip.event_id, block.event_id],
        );
      } finally {
        await client.end();
      }

      expect((await edit(block.event_id, { certainty: 'probable' })).defends_against_event_id).toBe(slip.event_id);
      expect((await edit(block.event_id, { certainty: 'uncertain', defendsAgainstEventId: slip.event_id })).certainty)
        .toBe('uncertain');
      await expect(edit(block.event_id, { defendsAgainstEventId: crypto.randomUUID() }))
        .rejects.toThrow('Missing defends_against_event_id: no such event in this annotation set');
      const second = await record(defense05(setId, { startMs: CLIP_START_MS + 3_000, endMs: CLIP_START_MS + 3_400 }));
      await expect(edit(block.event_id, { defendsAgainstEventId: second.event_id })).rejects.toThrow(DEFENDS_REFUSED);
      expect((await edit(block.event_id, { defendsAgainstEventId: thrown.event_id })).defends_against_event_id)
        .toBe(thrown.event_id);
    });

    test('a new link waits for an edit that holds the event it names, then sees its new class', async () => {
      const setId = await newSet05(ANNOTATOR_A, await newClip('C-RP6-RACE-LINK'));
      const named = await record(punch05(setId));
      const editor = await freshClient();
      try {
        await editor.query('begin');
        // An edit in place's first step: the row locked FOR NO KEY UPDATE.
        await editor.query(
          `select 1 from pilot.calibration_annotation_events
            where organization_id = $1 and event_id = $2 for no key update`,
          [ORG_ID, named.event_id],
        );
        let settled = false;
        const linking = record(punch05(setId, {
          ...LATER, actorTrack: 'fighter_2', opponentTrack: 'fighter_1', counterAgainstEventId: named.event_id,
        })).then(
          (row) => { settled = true; return row; },
          (error: Error) => { settled = true; return error; },
        );
        await waitUntilBlockedBy(editor);
        expect(settled).toBe(false);
        await editor.query(
          `update pilot.calibration_annotation_events
              set event_class = 'received_punch', physical_hand = null, hand_role = null,
                  punch_type = null, target_zone = null, contact_zone = 'head'
            where organization_id = $1 and event_id = $2`,
          [ORG_ID, named.event_id],
        );
        await editor.query('commit');

        const outcome = await linking;
        expect(outcome).toBeInstanceOf(Error);
        expect((outcome as Error).message).toBe(COUNTER_REFUSED);
        expect((await annotations.listAnnotationEvents(ORG_ID, setId)).map((e) => e.event_class)).toEqual(['received_punch']);
      } finally {
        await editor.query('rollback').catch(() => undefined);
        await editor.end();
      }
    });

    test('a class change waits for a link being made to the event, then refuses', async () => {
      const clipId = await newClip('C-RP6-RACE-CLASS');
      const setId = await newSet05(ANNOTATOR_A, clipId);
      const named = await record(punch05(setId));
      const linker = await freshClient();
      try {
        await linker.query('begin');
        // A record's link check, then its insert, in one open transaction.
        await linker.query(
          `select event_class from pilot.calibration_annotation_events
            where organization_id = $1 and annotation_set_id = $2 and event_id = $3 for share`,
          [ORG_ID, setId, named.event_id],
        );
        await linker.query(
          `insert into pilot.calibration_annotation_events
             (organization_id, event_id, annotation_set_id, calibration_clip_id, clip_start_ms, clip_end_ms,
              event_class, actor_track, opponent_track, start_ms, end_ms, contact_ms,
              physical_hand, hand_role, punch_type, target_zone, contact_result,
              visibility, certainty, counter_against_event_id)
           values ($1, $2, $3, $4, $5, $6, 'punch', 'fighter_2', 'fighter_1', $7, $8, $9,
                   'left', 'lead', 'lead_straight', 'head', 'clean_target_contact', 'clear', 'clear', $10)`,
          [ORG_ID, crypto.randomUUID(), setId, clipId, CLIP_START_MS, CLIP_END_MS,
            LATER.startMs, LATER.endMs, LATER.contactMs, named.event_id],
        );
        let settled = false;
        const changing = editIn(setId)(named.event_id, PUNCH_TO_RECEIVED).then(
          (row) => { settled = true; return row; },
          (error: Error) => { settled = true; return error; },
        );
        await waitUntilBlockedBy(linker);
        expect(settled).toBe(false);
        await linker.query('commit');

        const outcome = await changing;
        expect(outcome).toBeInstanceOf(Error);
        expect((outcome as Error).message).toMatch(/^Missing event_class: a counter in this set answers this event/);
        expect((await annotations.listAnnotationEvents(ORG_ID, setId)).find((e) => e.event_id === named.event_id)?.event_class)
          .toBe('punch');
      } finally {
        await linker.query('rollback').catch(() => undefined);
        await linker.end();
      }
    });
  });
});
