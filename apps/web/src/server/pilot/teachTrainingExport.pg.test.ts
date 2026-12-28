// Real PostgreSQL-backed suite for teachShadow/trainingExport.ts (lane PUNCH-1,
// PR 8b-1; item 8 design comment 7412497158, OVERWATCH GO 7412772776 with
// 8-Q1 A and 8-Q2 A): the governed export, read and written against the schema
// production runs (scripts/lib/full-schema.mjs, every migration in the apply
// workflow's order, 8a's tables included).
//
// The plan's "7 and 8" list (PR #2390), each watched red first:
// - a held-out boxer's take never reaches a train split;
// - a LOCKED_TEST row cannot be loosened, and deleting a held-out row is
//   refused, so such a take stays in test;
// - an unconfirmed, ungrouped, archived or not-ready file is not exported;
// - the manifest has no account id, athlete id, name or free text, checked by
//   key list and by a value scan for every id in the fixture.
// 8b-2's route over this database: a gym whose export lock another process
// holds is refused (409) and nothing is written, while another gym is not.
// And the design's own: the split rules, the reading filters, coach numbering
// across re-marks, not_visible kept apart from missing, the left-out counts by
// reason, the log and items on the caller's transaction with the manifest's
// hash, and (carried from 7b-2's review) nothing of a take not confirmed
// adults-only reaches the manifest, an event-only gold record included. And
// 8b-1-Q1 A (OVERWATCH 7445156429): a VALIDATION_ONLY record in any state puts
// its take in validation, and a take an earlier export carried as validation
// never reaches train later (reviewer B's M2 sequence first).
//
// Every id, name and piece of text is synthetic. Spins up the disposable,
// local-only embedded Postgres the other suites use. It NEVER connects to
// production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

import { seedCaptureTake } from '../../testing/captureFixture';
import type { PilotPrincipal } from './auth';
import { BODY_POINTS_BY_VERSION } from './calibration/ontology';
import { requirePrincipal } from './http';

jest.mock('./http', () => ({ ...jest.requireActual('./http'), requirePrincipal: jest.fn() }));

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-teach-training-export-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DB_NAME = 'ppbf_test_teach_training_export';

const ORG = 'org-txpg';
const EMPTY_ORG = 'org-txpg-empty';
const OTHER_ORG = 'org-txpg-other';
const COACH_A = 'acct-txpg-coach-a';
const COACH_B = 'acct-txpg-coach-b';
const COACH_C = 'acct-txpg-coach-c';
const COACH_D = 'acct-txpg-coach-d';
const ADJUDICATOR = 'acct-txpg-adjudicator';
const PROMOTER = 'acct-txpg-promoter';
const ACCOUNTS = [COACH_A, COACH_B, COACH_C, COACH_D, ADJUDICATOR, PROMOTER];
const ATHLETE = 'ath-txpg-1';
const PROJECT = 'proj-txpg-04';
const V04 = 'boxing-ontology-0.4';
const V01 = 'boxing-ontology-0.1';
const EARLIER_EXPORT = '8b8b8b8b-0000-4000-8000-0000000000e1';
const ISOLATION_REFUSAL = 'trainingExport needs a REPEATABLE READ or SERIALIZABLE transaction';
/** A wall-clock time as ISO or Postgres text, or as epoch seconds or milliseconds (trainingExport.test.ts checks this pattern). */
const WALL_CLOCK = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}|(?<![\d.])\d{10}(?:\d{3})?(?!\d)/;
/** A random id (UUID) can hold ten digits in a row; take ids out before matching so only a real time can fail. */
const withoutUuids = (text: string) => text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, 'uuid');
// Text a person typed or named, none of which may leave.
const TYPED = {
  athleteName: 'Synthetic Boxer Name',
  project: 'Synthetic Study Name',
  clipCode: 'TYPED-CLIP-CODE',
  fileName: 'typed-private-file.mp4',
  blobPath: 'p/typed/private/blob',
  cameraView: 'TYPED-CAMERA-VIEW',
  combination: 'TYPED-COMBINATION',
  note: 'TYPED-GOLD-NOTE',
  adjudicationNote: 'TYPED-ADJUDICATION-NOTE',
  settled: 'TYPED-SETTLED-VALUE',
  fileTitle: 'TYPED-FILE-TITLE',
  fileNote: 'TYPED-FILE-NOTE',
};
// The unconfirmed take's own marks, so its absence can be seen in a manifest that carries no ids.
const UNCONFIRMED_START_MS = 7_777;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let exportModule: typeof import('./teachShadow/trainingExport');
const ids = new Set<string>(); // every database id the fixture makes
const takes: Record<string, string> = {};
const takeGroups: Record<string, Array<string | null>> = {};
const heldOut: Record<string, string> = {};
let boxerCount = 0;
let lockedRecord: string;
const clipStarts = new Map<string, number>();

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

function insertRow(table: string, row: Record<string, unknown>) {
  const columns = Object.keys(row);
  return db.query(
    `insert into ${table} (${columns.join(', ')}) values (${columns.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
}

function newId(prefix: string): string {
  const id = `${prefix}-${crypto.randomUUID()}`;
  ids.add(id);
  return id;
}

async function boxer(): Promise<string> {
  boxerCount += 1;
  const boxerGroupId = crypto.randomUUID();
  ids.add(boxerGroupId);
  await insertRow('pilot.teach_boxer_groups', { boxer_group_id: boxerGroupId, organization_id: ORG, group_number: boxerCount });
  return boxerGroupId;
}

/** A take with its marks and files, each file 'ready' unless told otherwise. Returns the file ids. */
async function take(
  name: string,
  { adults = true, f1 = null, f2 = null, statuses = ['ready'], organizationId = ORG }:
    { adults?: boolean; f1?: string | null; f2?: string | null; statuses?: string[]; organizationId?: string },
): Promise<string[]> {
  const fixture = await seedCaptureTake(db, { organizationId, createdByAccountId: COACH_A, suffix: name });
  takes[name] = fixture.captureTakeId;
  takeGroups[name] = [f1, f2];
  ids.add(fixture.captureTakeId).add(fixture.recordingSessionId);
  await db.query(
    `update pilot.capture_takes set fighter_1_boxer_group_id = $2, fighter_2_boxer_group_id = $3,
            adults_only_confirmed_at = case when $4::boolean then now() end
      where capture_take_id = $1`,
    [fixture.captureTakeId, f1, f2, adults],
  );
  const files: string[] = [];
  for (const status of statuses) {
    const videoId = newId('vs-txpg');
    await insertRow('pilot.video_sessions', {
      video_session_id: videoId,
      organization_id: organizationId,
      uploaded_by_account_id: COACH_A,
      athlete_id: null,
      title: TYPED.fileTitle,
      notes: TYPED.fileNote,
      blob_path: `${TYPED.blobPath}/${videoId}`,
      file_name: TYPED.fileName,
      file_size_bytes: 2048,
      mime_type: 'video/mp4',
      status,
      recording_session_id: fixture.recordingSessionId,
      capture_take_id: fixture.captureTakeId,
      camera_view: TYPED.cameraView,
      camera_angle: 'front_45',
      camera_height: 'chest',
      frame_width_px: 1920,
      frame_height_px: 1080,
      sync_cue_ms: 120,
    });
    files.push(videoId);
  }
  return files;
}

async function clip(videoId: string, organizationId = ORG, startMs = 0): Promise<string> {
  const clipId = newId('clip-txpg');
  await insertRow('pilot.calibration_clips', {
    organization_id: organizationId,
    calibration_clip_id: clipId,
    calibration_project_id: organizationId === ORG ? PROJECT : `${PROJECT}-${organizationId}`,
    video_session_id: videoId,
    athlete_id: organizationId === ORG ? ATHLETE : null,
    clip_code: `${TYPED.clipCode}-${clipId}`,
    start_ms: startMs,
    end_ms: startMs + 20_000,
    primary_sampling_reason: 'isolated_punch',
    created_by_account_id: COACH_A,
  });
  clipStarts.set(clipId, startMs);
  return clipId;
}

interface ReadingOptions {
  pass?: number;
  version?: string;
  actor?: string;
  submit?: boolean;
  notVisible?: string[];
  startMs?: number;
  organizationId?: string;
}

/** One coach's reading of a clip: one landed punch, its stance type and three moments with every point marked. */
async function reading(clipId: string, coach: string, options: ReadingOptions = {}): Promise<{ setId: string; eventId: string }> {
  const { pass = 1, version = V04, actor = 'fighter_1', submit = true, notVisible = [], startMs = 1_000, organizationId = ORG } = options;
  const setId = newId('set-txpg');
  const eventId = newId('ev-txpg');
  await insertRow('pilot.calibration_annotation_sets', {
    organization_id: organizationId,
    annotation_set_id: setId,
    calibration_clip_id: clipId,
    annotator_account_id: coach,
    ontology_version: version,
    pass_number: pass,
    status: 'in_progress',
  });
  const clipStart = clipStarts.get(clipId) ?? 0;
  const [start, contact, end] = [clipStart + startMs, clipStart + startMs + 250, clipStart + startMs + 400];
  await insertRow('pilot.calibration_annotation_events', {
    organization_id: organizationId,
    event_id: eventId,
    annotation_set_id: setId,
    calibration_clip_id: clipId,
    clip_start_ms: clipStart,
    clip_end_ms: clipStart + 20_000,
    event_class: 'punch',
    actor_track: actor,
    start_ms: start,
    end_ms: end,
    contact_ms: contact,
    physical_hand: 'left',
    hand_role: 'lead',
    punch_type: 'lead_straight',
    target_zone: 'head',
    contact_result: 'clean_target_contact',
    visibility: 'clear',
    certainty: 'clear',
    combination_group: TYPED.combination,
  });
  if (version !== V01) {
    await insertRow('pilot.calibration_event_stance_labels', {
      organization_id: organizationId,
      annotation_set_id: setId,
      event_id: eventId,
      stance_type: 'usa_boxing__classic',
    });
    for (const [slot, kind, observationMs] of [['start', 'start', start], ['middle', 'contact', contact], ['end', 'end', end]] as const) {
      const momentId = newId('mom-txpg');
      await insertRow('pilot.calibration_body_moments', {
        organization_id: organizationId,
        body_moment_id: momentId,
        annotation_set_id: setId,
        calibration_clip_id: clipId,
        event_id: eventId,
        event_start_ms: start,
        event_end_ms: end,
        moment_slot: slot,
        moment_kind: kind,
        observation_ms: observationMs,
        lead_side: 'orthodox',
        guard_type: 'usa_boxing__high_double_guard',
      });
      await db.query(
        `insert into pilot.calibration_body_points
           (organization_id, body_point_id, annotation_set_id, body_moment_id, point_code, state, x_norm, y_norm)
         select $1, $3 || '-' || code, $2, $3, code,
                case when code = any($5::text[]) then 'not_visible' else 'placed' end,
                case when code = any($5::text[]) then null else 0.25 end,
                case when code = any($5::text[]) then null else 0.75 end
           from unnest($4::text[]) as code`,
        [organizationId, setId, momentId, BODY_POINTS_BY_VERSION[V04], notVisible],
      );
    }
  }
  if (submit) {
    await db.query(
      `update pilot.calibration_annotation_sets set status = 'submitted', submitted_at = clock_timestamp()
        where organization_id = $1 and annotation_set_id = $2`,
      [organizationId, setId],
    );
  }
  return { setId, eventId };
}

interface GoldOptions {
  state: 'candidate' | 'gold' | 'excluded';
  eligibility: 'TRAINING_ELIGIBLE' | 'VALIDATION_ONLY' | 'LOCKED_TEST';
  bodyFrom?: 'a' | null;
  fields?: Array<{ name: string; value: string }>;
}

/** An adjudication between two first-pass readings (accept_a) and a gold record over it, promoted when `state` is gold. */
async function goldRecord(
  clipId: string,
  videoId: string,
  a: { setId: string; eventId: string },
  b: { setId: string; eventId: string },
  { state, eligibility, bodyFrom = null, fields = [] }: GoldOptions,
): Promise<string> {
  const adjudicationId = newId('adj-txpg');
  const goldRecordId = newId('gold-txpg');
  await insertRow('pilot.calibration_adjudications', {
    organization_id: ORG,
    adjudication_id: adjudicationId,
    calibration_clip_id: clipId,
    annotation_set_id_a: a.setId,
    annotation_set_id_b: b.setId,
    source_event_id_a: a.eventId,
    source_event_id_b: b.eventId,
    resolution_type: 'accept_a',
    adjudicator_account_id: ADJUDICATOR,
    ontology_version: V04,
    notes: TYPED.adjudicationNote,
  });
  for (const field of fields) {
    await insertRow('pilot.calibration_adjudicated_fields', {
      organization_id: ORG,
      adjudicated_field_id: newId('field-txpg'),
      adjudication_id: adjudicationId,
      field_name: field.name,
      disagreement_category: 'OTHER',
      resolved_from: 'adjudicator',
      resolved_value: field.value,
    });
  }
  await insertRow('pilot.calibration_gold_records', {
    organization_id: ORG,
    gold_record_id: goldRecordId,
    calibration_project_id: PROJECT,
    calibration_clip_id: clipId,
    video_session_id: videoId,
    ontology_version: V04,
    adjudication_id: adjudicationId,
    adjudicator_account_id: ADJUDICATOR,
    annotation_set_id_a: a.setId,
    annotation_set_id_b: b.setId,
    eligibility,
    notes: TYPED.note,
    ...(state === 'excluded' ? { governance_state: 'excluded' } : {}),
  });
  if (state === 'gold') {
    await db.query('begin');
    await promote(goldRecordId);
    if (bodyFrom) {
      await insertRow('pilot.calibration_gold_body_readings', {
        organization_id: ORG,
        gold_record_id: goldRecordId,
        from_set: bodyFrom,
        annotation_set_id: a.setId,
        source_event_id: a.eventId,
      });
    }
    await db.query('commit');
  }
  return goldRecordId;
}

/** Promotes a candidate record to gold, as a separate act. */
function promote(goldRecordId: string) {
  return db.query(
    `update pilot.calibration_gold_records set governance_state = 'gold', promoted_by_account_id = $2, promoted_at = now()
      where organization_id = $1 and gold_record_id = $3`,
    [ORG, PROMOTER, goldRecordId],
  );
}

/** Runs one export on `db` inside a REPEATABLE READ transaction the test holds, as the route will; commits unless told to roll back. */
async function runExport(organizationId = ORG, { rollback = false } = {}) {
  await db.query('begin isolation level repeatable read');
  try {
    const result = await exportModule.exportTrainingData(db, organizationId);
    await db.query(rollback ? 'rollback' : 'commit');
    return result;
  } catch (error) {
    await db.query('rollback');
    throw error;
  }
}

async function errorOf(work: Promise<unknown>): Promise<{ code?: string; status?: number; message: string } | null> {
  try {
    await work;
    return null;
  } catch (error) {
    return error as { code?: string; status?: number; message: string };
  }
}

/** The take each item names, with its split. */
async function itemsOf(exportId: string) {
  return (await db.query<{ capture_take_id: string; video_session_id: string; file_key: number; take_key: number; split: string }>(
    `select capture_take_id, video_session_id, file_key, take_key, split from pilot.teach_training_export_items
      where organization_id = $1 and training_export_id = $2 order by file_key`,
    [ORG, exportId],
  )).rows;
}

/** Each key's number: its rank by sha256(export id + ':' + key) among `keys`. */
function rank(exportId: string, keys: Array<string | null>): Map<string | null, number> {
  const hash = (key: string) => crypto.createHash('sha256').update(`${exportId}:${key}`).digest('hex');
  const distinct = [...new Set(keys.filter((key): key is string => key !== null))];
  return new Map(distinct.sort((a, b) => (hash(a) < hash(b) ? -1 : 1)).map((key, index) => [key, index + 1]));
}

async function exportCount(): Promise<number> {
  return (await db.query<{ n: number }>('select count(*)::int as n from pilot.teach_training_exports where organization_id = $1', [ORG])).rows[0].n;
}

function splitsByTake(items: Array<{ capture_take_id: string; split: string }>): Record<string, string> {
  const byId = Object.fromEntries(Object.entries(takes).map(([name, id]) => [id, name]));
  return Object.fromEntries(items.map((item) => [byId[item.capture_take_id], item.split]));
}

beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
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

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${DB_NAME}`);
  await admin.query(`create database ${DB_NAME}`);
  await admin.end();
  db = new Client({ connectionString: connectionStringFor(DB_NAME) });
  await db.connect();
  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  await (helper.applyFullSchema as (client: Client, opts: { infraDir: string }) => Promise<unknown>)(db, { infraDir: INFRA_DIR });

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  exportModule = await import('./teachShadow/trainingExport');

  for (const organizationId of [ORG, EMPTY_ORG, OTHER_ORG]) {
    await insertRow('pilot.organizations', { organization_id: organizationId, organization_name: organizationId, status: 'active' });
    ids.add(organizationId);
  }
  for (const accountId of ACCOUNTS) {
    await insertRow('pilot.accounts', { account_id: accountId, role: 'coach', organization_id: ORG, auth_provider: 'microsoft' });
  }
  await db.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
       emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, $3, '1990-01-01', 'open', 'active', 'n/a', true, $4, now(), now())`,
    [ORG, ATHLETE, TYPED.athleteName, COACH_A],
  );
  for (const [organizationId, projectId] of [[ORG, PROJECT], [OTHER_ORG, `${PROJECT}-${OTHER_ORG}`]]) {
    await insertRow('pilot.calibration_projects', {
      organization_id: organizationId,
      calibration_project_id: projectId,
      name: TYPED.project,
      ontology_version: V04,
      created_by_account_id: COACH_A,
    });
    ids.add(projectId);
  }

  // TRAIN: one file, two clips. Clip 1: coach A (pass 1, chin not visible), coach B, coach A's re-mark (pass 2),
  // coach C naming a fighter outside the two, coach D unsubmitted, and a 0.1 reading; gold over A and B with A's body
  // points. Clip 2: a TRAINING_ELIGIBLE record still a candidate, which does not leave. (A VALIDATION_ONLY record in
  // any state moves its take to validation, 8b-1-Q1 A: see the last tests.)
  const [trainFile] = await take('train', { f1: await boxer() });
  const trainClip = await clip(trainFile);
  const a1 = await reading(trainClip, COACH_A, { notVisible: ['chin'] });
  const b1 = await reading(trainClip, COACH_B);
  await reading(trainClip, COACH_A, { pass: 2 });
  await reading(trainClip, COACH_C, { actor: 'red corner' });
  await reading(trainClip, COACH_D, { submit: false });
  await reading(trainClip, PROMOTER, { version: V01 });
  await goldRecord(trainClip, trainFile, a1, b1, {
    state: 'gold',
    eligibility: 'TRAINING_ELIGIBLE',
    bodyFrom: 'a',
    fields: [{ name: 'punch_type', value: 'lead_straight' }, { name: 'free_text_field', value: TYPED.settled }, { name: 'contact_result', value: TYPED.settled }],
  });
  const trainClip2 = await clip(trainFile, ORG, 30_000);
  const c2a = await reading(trainClip2, COACH_A);
  const c2b = await reading(trainClip2, COACH_B);
  await goldRecord(trainClip2, trainFile, c2a, c2b, { state: 'candidate', eligibility: 'TRAINING_ELIGIBLE' });

  // VALIDATION: VALIDATION_ONLY gold, no body points.
  const [validFile] = await take('validation', { f1: await boxer() });
  const validClip = await clip(validFile);
  await goldRecord(validClip, validFile, await reading(validClip, COACH_A), await reading(validClip, COACH_B), {
    state: 'gold',
    eligibility: 'VALIDATION_ONLY',
  });

  // LOCKED: a ready file, and an archived one whose clip carries a candidate LOCKED_TEST record.
  const [lockedReady, lockedArchived] = await take('locked', { f1: await boxer(), statuses: ['ready', 'archived'] });
  await reading(await clip(lockedReady), COACH_A);
  const lockedClip = await clip(lockedArchived);
  lockedRecord = await goldRecord(lockedClip, lockedArchived, await reading(lockedClip, COACH_A), await reading(lockedClip, COACH_B), {
    state: 'candidate',
    eligibility: 'LOCKED_TEST',
  });

  // HELD OUT: as Fighter 1; and as Fighter 2 on a take whose events name Fighter 2.
  heldOut.fighter1 = await boxer();
  heldOut.fighter2 = await boxer();
  for (const group of Object.values(heldOut)) await insertRow('pilot.teach_heldout_boxer_groups', { organization_id: ORG, boxer_group_id: group });
  const [held1File] = await take('heldFighter1', { f1: heldOut.fighter1 });
  await reading(await clip(held1File), COACH_A);
  const [held2File] = await take('heldFighter2', { f1: await boxer(), f2: heldOut.fighter2 });
  await reading(await clip(held2File), COACH_B, { actor: 'fighter_2' });

  // EARLIER: an earlier export carried it as test. Written as the module writes one (8a-Q2 A): the export row with
  // exported_at left to its default, then its item, in one transaction; the item names the file's own take, once.
  // EARLIER GONE: the earlier export's file of this take is deleted since, so its item's file id is null.
  const [earlierFile] = await take('earlier', { f1: await boxer() });
  await reading(await clip(earlierFile), COACH_A);
  const [earlierGoneFile, earlierGoneDeleted] = await take('earlierGone', { f1: await boxer(), statuses: ['ready', 'ready'] });
  await reading(await clip(earlierGoneFile), COACH_B);
  await db.query('begin');
  await insertRow('pilot.teach_training_exports', {
    training_export_id: EARLIER_EXPORT,
    organization_id: ORG,
    manifest_sha256: 'e'.repeat(64),
    ontology_versions: [V04],
  });
  await insertRow('pilot.teach_training_export_items', {
    organization_id: ORG,
    training_export_id: EARLIER_EXPORT,
    file_key: 1,
    take_key: 1,
    capture_take_id: takes.earlier,
    video_session_id: earlierFile,
    split: 'test',
  });
  await insertRow('pilot.teach_training_export_items', {
    organization_id: ORG,
    training_export_id: EARLIER_EXPORT,
    file_key: 2,
    take_key: 2,
    capture_take_id: takes.earlierGone,
    video_session_id: earlierGoneDeleted,
    split: 'test',
  });
  await db.query('commit');
  await db.query('delete from pilot.video_sessions where organization_id = $1 and video_session_id = $2', [ORG, earlierGoneDeleted]);

  // LEFT OUT. Unconfirmed: two readings and an event-only gold record (no body points), TRAINING_ELIGIBLE.
  const [unconfirmedFile] = await take('unconfirmed', { adults: false, f1: await boxer() });
  const unconfirmedClip = await clip(unconfirmedFile);
  await goldRecord(
    unconfirmedClip,
    unconfirmedFile,
    await reading(unconfirmedClip, COACH_A, { startMs: UNCONFIRMED_START_MS }),
    await reading(unconfirmedClip, COACH_B, { startMs: UNCONFIRMED_START_MS }),
    { state: 'gold', eligibility: 'TRAINING_ELIGIBLE', fields: [{ name: 'punch_type', value: 'rear_uppercut' }] },
  );
  const [ungroupedFile] = await take('ungrouped', {});
  await reading(await clip(ungroupedFile), COACH_A);
  const [noFighter2File] = await take('noFighter2', { f1: await boxer() });
  await reading(await clip(noFighter2File), COACH_A, { actor: 'fighter_2' });
  // Gold settles the actor as Fighter 2 on a take with no Fighter 2 group, its readings naming Fighter 1 only.
  const [goldFighter2File] = await take('goldFighter2', { f1: await boxer() });
  const goldFighter2Clip = await clip(goldFighter2File);
  await goldRecord(goldFighter2Clip, goldFighter2File, await reading(goldFighter2Clip, COACH_A), await reading(goldFighter2Clip, COACH_B), {
    state: 'gold',
    eligibility: 'TRAINING_ELIGIBLE',
    fields: [{ name: 'actor_track', value: 'fighter_2' }],
  });
  const [archivedFile] = await take('archived', { f1: await boxer(), statuses: ['archived'] });
  await reading(await clip(archivedFile), COACH_A);
  const [processingFile] = await take('processing', { f1: await boxer(), statuses: ['processing'] });
  await reading(await clip(processingFile), COACH_A);
  const [otherFighterFile] = await take('otherFighter', { f1: await boxer() });
  await reading(await clip(otherFighterFile), COACH_A, { actor: 'red corner' });

  // Never candidates: a Film Study file (no take), and another gym's take.
  const filmStudy = newId('vs-txpg-film');
  await insertRow('pilot.video_sessions', {
    video_session_id: filmStudy,
    organization_id: ORG,
    uploaded_by_account_id: COACH_A,
    title: TYPED.fileTitle,
    notes: TYPED.fileNote,
    blob_path: TYPED.blobPath,
    file_name: TYPED.fileName,
    file_size_bytes: 2048,
    mime_type: 'video/mp4',
    status: 'ready',
  });
  await reading(await clip(filmStudy), COACH_A);
  const [otherGymFile] = await take('otherGym', { organizationId: OTHER_ORG });
  await reading(await clip(otherGymFile, OTHER_ORG), COACH_A, { organizationId: OTHER_ORG });
});

afterAll(async () => {
  await db?.end();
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

const EXPECTED_SPLITS = {
  train: 'train', validation: 'validation', locked: 'test', heldFighter1: 'test', heldFighter2: 'test', earlier: 'test', earlierGone: 'test',
};

describe('the governed export', () => {
  test('the log row and one item per file are written on the caller\'s transaction, with the manifest\'s hash', async () => {
    const rolledBack = await runExport(ORG, { rollback: true });
    const left = await db.query('select 1 from pilot.teach_training_exports where training_export_id = $1', [rolledBack.exportId]);
    expect(left.rows).toEqual([]);

    const result = await runExport();
    const log = await db.query(
      `select organization_id, manifest_sha256, ontology_versions, frame_preparation_version
         from pilot.teach_training_exports where training_export_id = $1`,
      [result.exportId],
    );
    expect(log.rows).toEqual([{ organization_id: ORG, manifest_sha256: result.manifestSha256, ontology_versions: [V04], frame_preparation_version: null }]);
    expect(result.manifestSha256).toBe(crypto.createHash('sha256').update(result.manifestJson).digest('hex'));
    expect(JSON.parse(result.manifestJson)).toEqual(result.manifest);
    expect(result.manifest).toMatchObject({ format_version: 1, export_id: result.exportId, ontology_versions: [V04], frame_preparation: null });

    const items = await itemsOf(result.exportId);
    expect(items.map((item) => [item.file_key, item.take_key, item.split])).toEqual(
      result.manifest.files.map((file) => [file.file, file.take, result.manifest.takes.find((t) => t.take === file.take)?.split]),
    );
    expect(result.filesBySplit).toEqual({ train: 1, validation: 1, test: 5 });
    // As 8a-Q2 A's insert guard will hold: each item names its file's own take, and each file once.
    const shape = await db.query(
      `select count(*)::int as items, count(distinct i.video_session_id)::int as files,
              count(*) filter (where v.capture_take_id is distinct from i.capture_take_id)::int as other_take
         from pilot.teach_training_export_items i
         join pilot.video_sessions v on v.organization_id = i.organization_id and v.video_session_id = i.video_session_id
        where i.organization_id = $1 and i.training_export_id = $2`,
      [ORG, result.exportId],
    );
    expect(shape.rows).toEqual([{ items: 7, files: 7, other_take: 0 }]);
  });

  test('a held-out boxer\'s take never reaches train; a LOCKED_TEST record on any clip of it, or an earlier export\'s test, puts it in test; VALIDATION_ONLY gold, validation; else train', async () => {
    // The earlier item whose file is gone still names its take, and carries it to test.
    const gone = await db.query('select video_session_id from pilot.teach_training_export_items where training_export_id = $1 and capture_take_id = $2', [EARLIER_EXPORT, takes.earlierGone]);
    expect(gone.rows).toEqual([{ video_session_id: null }]);
    const result = await runExport();
    expect(splitsByTake(await itemsOf(result.exportId))).toEqual(EXPECTED_SPLITS);
    expect(result.manifest.boxers.filter((entry) => entry.held_out)).toHaveLength(2);
  });

  test('a LOCKED_TEST row cannot be loosened, and deleting a held-out row is refused, so those takes stay in test', async () => {
    const loosened = await errorOf(db.query(
      `update pilot.calibration_gold_records set eligibility = 'TRAINING_ELIGIBLE' where organization_id = $1 and gold_record_id = $2`,
      [ORG, lockedRecord],
    ));
    expect(loosened?.message).toBe('CALIBRATION_GOLD_LOCKED_TEST_IS_TERMINAL');
    const deleted = await errorOf(db.query('delete from pilot.teach_heldout_boxer_groups where organization_id = $1', [ORG]));
    expect(deleted?.message).toBe('TEACH_HELDOUT_BOXER_IS_FINAL');
    const result = await runExport();
    expect(splitsByTake(await itemsOf(result.exportId))).toMatchObject({ locked: 'test', heldFighter1: 'test', heldFighter2: 'test' });
  });

  test('an unconfirmed, ungrouped, archived or not-ready file is not exported, and each take left out is counted once by reason', async () => {
    const result = await runExport();
    const items = await itemsOf(result.exportId);
    expect(Object.keys(splitsByTake(items)).sort()).toEqual(Object.keys(EXPECTED_SPLITS).sort());
    // The locked take's archived file stays home; its ready file goes.
    expect(items.filter((item) => item.capture_take_id === takes.locked)).toHaveLength(1);
    const { LEFT_OUT } = exportModule;
    expect(result.leftOut).toEqual({
      [LEFT_OUT.notAdultsOnly]: 1,
      [LEFT_OUT.noFighter1]: 1,
      [LEFT_OUT.noFighter2]: 2,
      [LEFT_OUT.noReadyFile]: 2,
      [LEFT_OUT.otherFighter]: 1,
    });
  });

  test('nothing of a take not confirmed adults-only reaches the manifest: no reading, event, moment or gold row, the event-only gold record included', async () => {
    const { manifest } = await runExport();
    const events = manifest.readings.flatMap((entry) => entry.events as Array<{ start_ms: number; moments: Array<{ observation_ms: number }> }>);
    expect(events.length).toBeGreaterThan(0);
    expect(events.filter((event) => event.start_ms === UNCONFIRMED_START_MS)).toEqual([]);
    expect(events.flatMap((event) => event.moments).filter((moment) => moment.observation_ms >= UNCONFIRMED_START_MS && moment.observation_ms <= UNCONFIRMED_START_MS + 400)).toEqual([]);
    expect(JSON.stringify(manifest.gold)).not.toContain('rear_uppercut');
  });

  /** The train clip: the one clip with a second pass. Its readings, and each coach's number in this export. */
  function trainClipOf(manifest: Awaited<ReturnType<typeof runExport>>['manifest']) {
    const clipNo = manifest.readings.find((entry) => entry.pass === 2)?.clip;
    const coachNo = rank(manifest.export_id, [COACH_A, COACH_B]);
    const onClip = manifest.readings.filter((entry) => entry.clip === clipNo);
    const eventOf = (coach: string, pass: number) =>
      (onClip.find((entry) => entry.coach === `coach ${coachNo.get(coach)}` && entry.pass === pass)?.events as Array<{ event: number }>)[0].event;
    return { clipNo, coachNo, onClip, eventOf };
  }

  test('only gold-state records go out, with settled values from their closed lists only and whose body points they took', async () => {
    const { manifest } = await runExport();
    const { clipNo, eventOf } = trainClipOf(manifest);
    expect(manifest.gold).toHaveLength(2);
    expect(manifest.gold).toEqual(expect.arrayContaining([
      { clip: clipNo, eligibility: 'TRAINING_ELIGIBLE', resolution: 'accept_a', event_a: eventOf(COACH_A, 1), event_b: eventOf(COACH_B, 1), settled: { punch_type: 'lead_straight' }, body_points_from: 'a' },
      { clip: expect.any(Number), eligibility: 'VALIDATION_ONLY', resolution: 'accept_a', event_a: expect.any(Number), event_b: expect.any(Number), settled: {}, body_points_from: null },
    ]));
    expect(manifest.gold.map((record) => record.clip)).toEqual(manifest.gold.map((record) => record.clip).sort((a, b) => a - b));
  });

  test('submitted 0.4 and 0.5 readings only, every pass; a reading naming another fighter is left out; a coach keeps one number', async () => {
    const { manifest } = await runExport();
    const { coachNo, onClip } = trainClipOf(manifest);
    const [coachA, coachB] = [`coach ${coachNo.get(COACH_A)}`, `coach ${coachNo.get(COACH_B)}`];
    expect(onClip.map((entry) => [entry.coach, entry.pass, entry.ontology_version])).toEqual(expect.arrayContaining([
      [coachA, 1, V04],
      [coachB, 1, V04],
      [coachA, 2, V04],
    ]));
    expect(onClip).toHaveLength(3);
    expect(new Set(manifest.readings.map((entry) => entry.coach))).toEqual(new Set(['coach 1', 'coach 2']));
  });

  test('takes, files and boxers are numbered by sha256(export id:row id), not in the order they were made', async () => {
    const result = await runExport();
    const items = await itemsOf(result.exportId);
    const takeNo = rank(result.exportId, items.map((item) => item.capture_take_id));
    const fileNo = rank(result.exportId, items.map((item) => item.video_session_id));
    expect(items.map((item) => [item.take_key, item.file_key])).toEqual(items.map((item) => [takeNo.get(item.capture_take_id), fileNo.get(item.video_session_id)]));
    const byId = Object.fromEntries(Object.entries(takes).map(([name, id]) => [id, name]));
    const groups = items.map((item) => takeGroups[byId[item.capture_take_id]]);
    const boxerNo = rank(result.exportId, groups.flat());
    expect(boxerNo.size).toBe(8);
    for (const [index, item] of items.entries()) {
      const [f1, f2] = groups[index].map((group) => (group === null ? null : `boxer ${boxerNo.get(group)}`));
      expect(result.manifest.takes.find((entry) => entry.take === item.take_key)).toMatchObject({ fighter_1: f1, fighter_2: f2 });
    }
    expect(result.manifest.takes.map((entry) => entry.take)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(result.manifest.boxers.map((entry) => entry.boxer)).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((number) => `boxer ${number}`));
  });

  test('a not_visible point is written as not_visible with no position; a placed point carries x and y; none is missing', async () => {
    const { manifest } = await runExport();
    type Moments = Array<{ moments: Array<{ slot: string; points: Array<Record<string, unknown>> }> }>;
    const chinHidden = manifest.readings.filter((entry) =>
      (entry.events as Moments).some((event) => event.moments.some((moment) => moment.points.some((p) => p.code === 'chin' && p.state === 'not_visible'))));
    expect(chinHidden).toHaveLength(1);
    const [first] = chinHidden[0].events as Moments;
    expect(first.moments.map((moment) => moment.slot)).toEqual(['start', 'middle', 'end']);
    for (const moment of first.moments) {
      expect(moment.points).toHaveLength(BODY_POINTS_BY_VERSION[V04].length);
      expect(moment.points.find((entry) => entry.code === 'chin')).toEqual({ code: 'chin', state: 'not_visible' });
      expect(moment.points.find((entry) => entry.code === 'nose')).toEqual({ code: 'nose', state: 'placed', x: 0.25, y: 0.75 });
    }
  });

  test('the manifest has no account id, athlete id, name, free text or database id but export_id (key list and value scan)', async () => {
    const { manifest, manifestJson, exportId } = await runExport();
    const keys = new Set<string>();
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) {
          keys.add(key);
          walk(child);
        }
      }
    };
    walk(manifest);
    const allowed = new Set([
      'actor', 'angle', 'body_points_from', 'boxer', 'boxers', 'camera_height', 'certainty', 'clip', 'clips', 'code',
      'coach', 'combination', 'contact_ms', 'contact_result', 'contact_zone', 'counter_against', 'defends_against',
      'defense_type', 'end_ms', 'eligibility', 'event', 'event_a', 'event_b', 'event_class', 'events', 'export_id', 'file',
      'files', 'fighter_1', 'fighter_2', 'format_version', 'frame_height_px', 'frame_preparation', 'frame_width_px', 'gold',
      'guard', 'hand_role', 'held_out', 'kind', 'lead_side', 'moments', 'observation_ms', 'ontology_version',
      'ontology_versions', 'opponent', 'pass', 'peak_ms', 'physical_hand', 'points', 'punch_type', 'reading', 'readings',
      'received_from', 'resolution', 'settled', 'slot', 'source_frame_height_px', 'source_frame_width_px', 'split',
      'start_ms', 'stance', 'state', 'sync_cue_ms', 'take', 'takes', 'target_zone', 'visibility', 'x', 'y',
    ]);
    expect([...keys].filter((key) => !allowed.has(key))).toEqual([]);

    // The capture session's join code and training context, as stored.
    const sessions = await db.query<{ join_code: string; training_context: string }>(
      'select join_code, training_context from pilot.recording_sessions where organization_id = $1',
      [ORG],
    );
    const sessionValues = sessions.rows.flatMap((row) => [row.join_code, row.training_context]);
    expect(sessionValues).toContain('heavy_bag');
    const scanned = [...ids, ...ACCOUNTS, ATHLETE, EARLIER_EXPORT, ...Object.values(TYPED), ...sessionValues];
    expect(scanned.length).toBeGreaterThan(150);
    for (const value of scanned) expect(manifestJson).not.toContain(value);
    // The gym's boxer letters, and any wall-clock time.
    expect(manifestJson).not.toMatch(/Boxer [A-Z]/);
    expect(withoutUuids(manifestJson)).not.toMatch(WALL_CLOCK);
    expect(manifestJson).toContain(exportId);
  });

  test('a gym with nothing to export is refused and writes nothing', async () => {
    const refused = await errorOf(runExport(EMPTY_ORG));
    expect(refused).toMatchObject({ status: 409, code: 'TEACH_TRAINING_EXPORT_EMPTY', leftOut: {} });
    expect((await db.query('select 1 from pilot.teach_training_exports where organization_id = $1', [EMPTY_ORG])).rows).toEqual([]);
  });

  test('the route: while another process holds this gym\'s export lock, POST is a 409 and writes nothing; another gym is not blocked', async () => {
    const { POST } = await import('@/app/api/pilot/teach-shadow/training-exports/route');
    const post = async (organizationId: string) => {
      jest.mocked(requirePrincipal).mockResolvedValue({ accountId: 'acct-txpg-admin', role: 'organization_admin', organizationId, athleteId: null } as unknown as PilotPrincipal);
      const response = await POST(new NextRequest('http://localhost/api/pilot/teach-shadow/training-exports', { method: 'POST' }));
      return { status: response.status, body: await response.json() };
    };
    const before = await exportCount();
    await db.query('begin');
    try {
      // The lock another process's POST holds (route.ts: its namespace, then the organization id).
      const held = await db.query(`select pg_try_advisory_xact_lock(hashtext('pilot.teach_training_export'), hashtext($1)) as locked`, [ORG]);
      expect(held.rows[0].locked).toBe(true);
      expect(await post(ORG)).toEqual({ status: 409, body: { error: 'An export or a hold-out is running. Try again when it finishes.', code: 'TEACH_TRAINING_EXPORT_BUSY' } });
      // Another gym takes its own lock and reaches the module, whose isolation check passes: its refusal is "nothing to export", not a 500.
      expect(await post(EMPTY_ORG)).toMatchObject({ status: 409, body: { code: 'TEACH_TRAINING_EXPORT_EMPTY' } });
    } finally {
      await db.query('rollback');
    }
    expect(await exportCount()).toBe(before);
  });

  test('a READ COMMITTED transaction is refused, with a plain error, before anything is written', async () => {
    const before = await exportCount();
    await db.query('begin');
    try {
      const refused = await errorOf(exportModule.exportTrainingData(db, ORG));
      expect(refused?.message).toBe(ISOLATION_REFUSAL);
      expect(refused).not.toHaveProperty('status');
    } finally {
      await db.query('rollback');
    }
    expect(await exportCount()).toBe(before);
  });

  test('the log row and its items are one statement: with no BEGIN, a refused item leaves no log row, and an unrefused one is written whole', async () => {
    const before = await exportCount();
    await db.query(`create function public.txpg_refuse_item() returns trigger language plpgsql as $$ begin raise exception 'TXPG_ITEM_REFUSED'; end $$`);
    await db.query('create trigger txpg_refuse_item before insert on pilot.teach_training_export_items for each row execute function public.txpg_refuse_item()');
    // Each statement its own REPEATABLE READ transaction: what a caller that forgot BEGIN gets.
    await db.query(`set default_transaction_isolation = 'repeatable read'`);
    try {
      expect((await errorOf(exportModule.exportTrainingData(db, ORG)))?.message).toBe('TXPG_ITEM_REFUSED');
      expect(await exportCount()).toBe(before);
      await db.query('drop trigger txpg_refuse_item on pilot.teach_training_export_items');
      const result = await exportModule.exportTrainingData(db, ORG);
      expect(await itemsOf(result.exportId)).toHaveLength(7);
      expect(await exportCount()).toBe(before + 1);
    } finally {
      await db.query('reset default_transaction_isolation');
      await db.query('drop trigger if exists txpg_refuse_item on pilot.teach_training_export_items');
      await db.query('drop function public.txpg_refuse_item()');
    }
  });

  test('before the export tables exist, it refuses as not set up (503)', async () => {
    await db.query('begin isolation level repeatable read');
    try {
      await db.query('drop table pilot.teach_training_export_items');
      const refused = await errorOf(exportModule.exportTrainingData(db, ORG));
      expect(refused).toMatchObject({ status: 503, code: 'TEACH_TRAINING_EXPORT_NOT_APPLIED' });
    } finally {
      await db.query('rollback');
    }
  });

  // 8b-1-Q1 A. These run last: each adds a take, and a held-out boxer, that the counts above do not expect.
  /** A take whose first file has one clip with two readings and a VALIDATION_ONLY record over them in `state`. */
  async function validationTake(name: string, state: GoldOptions['state'], f1?: string, statuses?: string[]) {
    const files = await take(name, { f1: f1 ?? await boxer(), statuses });
    const onClip = await clip(files[0]);
    const record = await goldRecord(onClip, files[0], await reading(onClip, COACH_A), await reading(onClip, COACH_B), { state, eligibility: 'VALIDATION_ONLY' });
    return { record, files };
  }
  const splitOfTake = async (name: string) => splitsByTake(await itemsOf((await runExport()).exportId))[name];

  test('a VALIDATION_ONLY record in any state puts its take in validation: candidate, then promoted, it never reaches train (M2)', async () => {
    const { record } = await validationTake('m2', 'candidate');
    await validationTake('excludedValidation', 'excluded');
    const first = splitsByTake(await itemsOf((await runExport()).exportId));
    expect([first.m2, first.excludedValidation]).toEqual(['validation', 'validation']);
    await promote(record);
    expect(await splitOfTake('m2')).toBe('validation');
  });

  test('a take an earlier export carried as validation stays validation when its VALIDATION_ONLY record is deleted since, and when that file is too', async () => {
    const { record, files: [first, later] } = await validationTake('validationGone', 'gold', undefined, ['ready', 'processing']);
    await reading(await clip(later), COACH_A);
    expect(await splitOfTake('validationGone')).toBe('validation');
    await db.query('delete from pilot.calibration_gold_records where organization_id = $1 and gold_record_id = $2', [ORG, record]);
    expect(await splitOfTake('validationGone')).toBe('validation');
    // Matched by take, not by file: the file carried is gone, and the take's one file now was never exported.
    await db.query(`update pilot.video_sessions set status = 'ready' where organization_id = $1 and video_session_id = $2`, [ORG, later]);
    await db.query('delete from pilot.video_sessions where organization_id = $1 and video_session_id = $2', [ORG, first]);
    const items = await itemsOf((await runExport()).exportId);
    expect(items.filter((item) => item.capture_take_id === takes.validationGone).map((item) => [item.video_session_id, item.split])).toEqual([[later, 'validation']]);
  });

  test('a take an earlier export carried as validation goes to test once it qualifies: its boxer is held out', async () => {
    const group = await boxer();
    const { record } = await validationTake('validationHeld', 'gold', group);
    expect(await splitOfTake('validationHeld')).toBe('validation');
    await db.query('delete from pilot.calibration_gold_records where organization_id = $1 and gold_record_id = $2', [ORG, record]);
    await insertRow('pilot.teach_heldout_boxer_groups', { organization_id: ORG, boxer_group_id: group });
    expect(await splitOfTake('validationHeld')).toBe('test');
  });
});

// 8b-2's list (GET): runs last, because it archives a file and clears a take's mark.
describe('the export list', () => {
  const OTHER_EXPORT = '8b8b8b8b-0000-4000-8000-0000000000e2';
  const rowOf = async (exportId: string, organizationId = ORG) =>
    (await exportModule.listTrainingExports(db, organizationId)).find((row) => row.export_id === exportId);

  test('each export: date, versions, files per split and the three flags; no other id; newest first; this gym only', async () => {
    const result = await runExport();
    const list = await exportModule.listTrainingExports(db, ORG);
    expect(list[0]).toEqual({
      export_id: result.exportId,
      exported_at: expect.any(Date),
      ontology_versions: [V04],
      // The list counts the stored items; the export counted what it wrote. Earlier tests'
      // exports change which split a take lands in, so compare the two, not fixed numbers.
      files_by_split: result.filesBySplit,
      footage_withdrawn_since: false,
      no_longer_confirmed_adults_only: false,
      // Its held-out boxers' takes are in test only (11F-F2).
      held_out_since_in_training: false,
    });
    const stored = await db.query<{ split: string; n: number }>(
      'select split, count(*)::int as n from pilot.teach_training_export_items where organization_id = $1 and training_export_id = $2 group by split',
      [ORG, result.exportId],
    );
    expect(Object.fromEntries(stored.rows.map((row) => [row.split, row.n]))).toEqual(
      Object.fromEntries(Object.entries(result.filesBySplit).filter(([, n]) => n > 0)),
    );
    expect(Object.values(result.filesBySplit).reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
    expect(list.map((row) => row.exported_at.getTime())).toEqual(list.map((row) => row.exported_at.getTime()).sort((a, b) => b - a));
    // The earlier export's second file was deleted, so its item's file id is null.
    expect(await rowOf(EARLIER_EXPORT)).toMatchObject({ files_by_split: { train: 0, validation: 0, test: 2 }, footage_withdrawn_since: true, no_longer_confirmed_adults_only: false });
    const exportIds = new Set([...list.map((row) => row.export_id)]);
    const text = JSON.stringify(list);
    for (const value of [...ids, ...ACCOUNTS, ATHLETE].filter((id) => !exportIds.has(id))) expect(text).not.toContain(value);

    // Another gym's export is not on this gym's list, and this gym's are not on its.
    const [otherFile] = (await db.query<{ video_session_id: string }>(
      'select video_session_id from pilot.video_sessions where organization_id = $1 and capture_take_id = $2', [OTHER_ORG, takes.otherGym],
    )).rows.map((row) => row.video_session_id);
    await db.query('begin');
    await insertRow('pilot.teach_training_exports', { training_export_id: OTHER_EXPORT, organization_id: OTHER_ORG, manifest_sha256: 'f'.repeat(64), ontology_versions: [V04] });
    await insertRow('pilot.teach_training_export_items', {
      organization_id: OTHER_ORG, training_export_id: OTHER_EXPORT, file_key: 1, take_key: 1, capture_take_id: takes.otherGym, video_session_id: otherFile, split: 'train',
    });
    await db.query('commit');
    expect((await exportModule.listTrainingExports(db, OTHER_ORG)).map((row) => row.export_id)).toEqual([OTHER_EXPORT]);
    expect(await rowOf(OTHER_EXPORT)).toBeUndefined();
    expect(await exportModule.listTrainingExports(db, EMPTY_ORG)).toEqual([]);
  });

  test('"footage withdrawn since" when a file is archived, and not once it is restored; "no longer confirmed adults-only" when a take loses its mark', async () => {
    const result = await runExport();
    const [trainItem] = (await itemsOf(result.exportId)).filter((item) => item.split === 'train');
    const setStatus = (status: string) =>
      db.query('update pilot.video_sessions set status = $3 where organization_id = $1 and video_session_id = $2', [ORG, trainItem.video_session_id, status]);
    await setStatus('archived');
    expect(await rowOf(result.exportId)).toMatchObject({ footage_withdrawn_since: true, no_longer_confirmed_adults_only: false });
    await setStatus('ready');
    expect(await rowOf(result.exportId)).toMatchObject({ footage_withdrawn_since: false, no_longer_confirmed_adults_only: false });

    await db.query('update pilot.capture_takes set adults_only_confirmed_at = null where organization_id = $1 and capture_take_id = $2', [ORG, trainItem.capture_take_id]);
    expect(await rowOf(result.exportId)).toMatchObject({ footage_withdrawn_since: false, no_longer_confirmed_adults_only: true });
    // The earlier export did not carry that take.
    expect(await rowOf(EARLIER_EXPORT)).toMatchObject({ no_longer_confirmed_adults_only: false });
  });

  test('before the export tables exist, the list refuses as not set up (503)', async () => {
    await db.query('begin');
    try {
      await db.query('drop table pilot.teach_training_export_items');
      expect(await errorOf(exportModule.listTrainingExports(db, ORG))).toMatchObject({ status: 503, code: 'TEACH_TRAINING_EXPORT_NOT_APPLIED' });
    } finally {
      await db.query('rollback');
    }
  });
});

describe('the wall-clock check', () => {
  test('ten digits inside a random id do not trip it, but a real time beside the id still does', () => {
    const randomId = '702529ba-99da-4d93-b9bc-ec9197735412'; // holds ten digits in a row: 9197735412
    expect(randomId).toMatch(WALL_CLOCK);
    expect(withoutUuids(`{"export_id":"${randomId}"}`)).not.toMatch(WALL_CLOCK);
    for (const time of ['"t":1764966660', '"t":1764966660000', '"at":"2026-12-05T20:31:00Z"']) {
      expect(withoutUuids(`{"export_id":"${randomId}",${time}}`)).toMatch(WALL_CLOCK);
    }
  });
});

/* 11F-F2 (REVIEW-3P; SHADOWFIX-1 PR b, OVERWATCH GO with Q1 A, Q2 A). A boxer
   held out while an export ran could land in that export's training part: the
   export reads the split from one snapshot, and the hold-out took no lock. A
   hold-out now takes the export's own per-gym lock first and waits for a
   running export; while it holds it, an export is refused. And the list marks
   an export that trained on a boxer held out since (train and validation, not
   test). Runs last: it holds boxers out. */
describe('a hold-out and an export at the same time (11F-F2)', () => {
  const BUSY_WORDS = 'An export or a hold-out is running. Try again when it finishes.';
  let gold: typeof import('./calibration/gold');
  const rowOf = async (exportId: string, organizationId = ORG) =>
    (await exportModule.listTrainingExports(db, organizationId)).find((row) => row.export_id === exportId);

  /** True once some session waits on an advisory lock; polls for up to five seconds. */
  async function someoneWaitsOnAdvisoryLock(): Promise<boolean> {
    const probe = new Client({ connectionString: connectionStringFor(DB_NAME) });
    await probe.connect();
    try {
      for (let tries = 0; tries < 50; tries += 1) {
        const waiting = await probe.query(`select 1 from pg_locks where locktype = 'advisory' and not granted`);
        if (waiting.rowCount) return true;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return false;
    } finally {
      await probe.end();
    }
  }

  async function trainTake(name: string): Promise<string> {
    const group = await boxer();
    const [file] = await take(name, { f1: group });
    await reading(await clip(file), COACH_A);
    return group;
  }

  beforeAll(async () => {
    gold = await import('./calibration/gold');
  });

  test('hold-out first: while it runs, an export is refused with words true for both, and writes nothing; the next export puts the boxer in test', async () => {
    const group = await trainTake('raceHoldFirst');
    const { POST } = await import('@/app/api/pilot/teach-shadow/training-exports/route');
    jest.mocked(requirePrincipal).mockResolvedValue({ accountId: 'acct-txpg-admin', role: 'organization_admin', organizationId: ORG, athleteId: null } as unknown as PilotPrincipal);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let entered!: () => void;
    const inside = new Promise<void>((resolve) => { entered = resolve; });
    // The hold-out pauses inside its own transaction, after its writes, before it commits.
    const holdOut = gold.holdOutBoxerGroup({ organizationId: ORG, boxerGroupId: group, recordWithin: async () => { entered(); await gate; } });
    try {
      await inside;
      const before = await exportCount();
      const response = await POST(new NextRequest('http://localhost/api/pilot/teach-shadow/training-exports', { method: 'POST' }));
      expect({ status: response.status, body: await response.json() }).toEqual({ status: 409, body: { error: BUSY_WORDS, code: 'TEACH_TRAINING_EXPORT_BUSY' } });
      expect(await exportCount()).toBe(before);
    } finally {
      release();
      await holdOut.catch(() => undefined);
    }
    await holdOut;

    const after = await runExport();
    expect(splitsByTake(await itemsOf(after.exportId)).raceHoldFirst).toBe('test');
    // Held out before this export, so in test only: not "held out since".
    expect(await rowOf(after.exportId)).toMatchObject({ held_out_since_in_training: false });
  });

  test('export first: a hold-out waits for the running export, which keeps the boxer in train; once it lands, the list marks that export', async () => {
    const group = await trainTake('raceExportFirst');
    let settled = false;
    let holdOut: Promise<unknown> | null = null;
    let exportId = '';
    await db.query('begin isolation level repeatable read');
    try {
      // A running export of this gym, as the route runs one: the lock first, then the module.
      const locked = await db.query(`select pg_try_advisory_xact_lock(hashtext('pilot.teach_training_export'), hashtext($1)) as locked`, [ORG]);
      expect(locked.rows[0].locked).toBe(true);
      exportId = (await exportModule.exportTrainingData(db, ORG)).exportId;

      holdOut = gold.holdOutBoxerGroup({ organizationId: ORG, boxerGroupId: group }).finally(() => { settled = true; });
      expect(await someoneWaitsOnAdvisoryLock()).toBe(true);
      expect(settled).toBe(false);
      expect(splitsByTake(await itemsOf(exportId)).raceExportFirst).toBe('train');
      expect(await rowOf(exportId)).toMatchObject({ held_out_since_in_training: false });
      await db.query('commit');
    } catch (error) {
      await db.query('rollback');
      throw error;
    } finally {
      await holdOut?.catch(() => undefined);
    }
    expect(settled).toBe(true);
    expect((await db.query('select 1 from pilot.teach_heldout_boxer_groups where organization_id = $1 and boxer_group_id = $2', [ORG, group])).rowCount).toBe(1);

    expect(await rowOf(exportId)).toMatchObject({ held_out_since_in_training: true, footage_withdrawn_since: false, no_longer_confirmed_adults_only: false });
    // Another gym's list is untouched.
    for (const row of await exportModule.listTrainingExports(db, OTHER_ORG)) expect(row.held_out_since_in_training).toBe(false);
  });

  test('a boxer held out since as Fighter 2 marks the export too', async () => {
    const group = await boxer();
    const [file] = await take('heldSinceFighter2', { f1: await boxer(), f2: group });
    await reading(await clip(file), COACH_A);
    const result = await runExport();
    expect(splitsByTake(await itemsOf(result.exportId)).heldSinceFighter2).toBe('train');
    expect(await rowOf(result.exportId)).toMatchObject({ held_out_since_in_training: false });
    await insertRow('pilot.teach_heldout_boxer_groups', { organization_id: ORG, boxer_group_id: group });
    expect(await rowOf(result.exportId)).toMatchObject({ held_out_since_in_training: true });
  });

  test('the mark counts train and validation, not test: an export whose held-out boxers are all in test reads No', async () => {
    // EARLIER_EXPORT carries two takes, both in test; hold one of their boxers out now.
    const [earlierGroup] = takeGroups.earlier;
    await insertRow('pilot.teach_heldout_boxer_groups', { organization_id: ORG, boxer_group_id: earlierGroup });
    expect(await rowOf(EARLIER_EXPORT)).toMatchObject({ held_out_since_in_training: false });
  });
});
