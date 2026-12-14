/*
 * THE TAKE-MARK ROUTES ON A REAL DATABASE (lane PUNCH-1, PR 1c; plan #2390,
 * "Tests that fail first", 1b and 1c). The upload and capture-session handlers
 * run as they are, against embedded PostgreSQL, twice over: with the
 * capture-take-marks migration (FULL) and with every migration before it
 * (BEFORE). Only the sign-in, blob storage, SHADOW events, telemetry and the
 * rate limit are stubbed; the SQL and takeMarks.ts are real.
 *
 * Why it exists (1c reviews A and B): the route suites mock `query`, so they
 * could not see which placeholder feeds which fact column, whether a real
 * PostgreSQL answers 42703 before the migration, or how the screen's `shown`
 * boxers reach the stale-save check. Adapted from review B's scratch suite;
 * the harness is teachShadowTakeMarks.pg.test.ts's.
 */

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

import type { PilotPrincipal } from './auth';
import { requirePrincipal } from '@/src/server/pilot/http';
import { deletePilotVideoFile, uploadPilotVideoFile } from '@/src/server/pilot/blob';
import { rowIdFor } from '@/src/server/pilot/uploadRowId';
import { POST as uploadPOST } from '@/app/api/pilot/video/upload/route';
import { GET as capGET, POST as capPOST } from '@/app/api/pilot/video/capture-session/route';

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});
jest.mock('@/src/server/pilot/blob', () => ({
  uploadPilotVideoFile: jest.fn().mockResolvedValue(undefined),
  deletePilotVideoFile: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@/src/server/pilot/shadowEvents', () => ({ emitShadowEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/src/server/pilot/shadowTelemetry', () => ({ writeShadowTelemetryEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/src/server/pilot/shadowRateLimit', () => {
  const actual = jest.requireActual('@/src/server/pilot/shadowRateLimit');
  return { ...actual, enforceShadowRateLimit: jest.fn().mockResolvedValue(undefined) };
});

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-capture-marks-routes-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MARKS_MIGRATION = 'pilot_slice_postgres_capture_take_marks_migration.sql';
const FULL = 'ppbf_marks_routes_full';
const BEFORE = 'ppbf_marks_routes_before';
const ORG_A = 'org-marks-a';

const COACH_A: PilotPrincipal = {
  accountId: 'coach-marks-a',
  role: 'coach',
  organizationId: ORG_A,
  athleteId: null,
  sessionToken: 'token',
  authProvider: 'microsoft',
};

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let databaseCount = 0;
const mockRequirePrincipal = requirePrincipal as jest.Mock;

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
        server.close(() => reject(new Error('no port')));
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

async function freshDatabase(template: typeof FULL | typeof BEFORE): Promise<Client> {
  databaseCount += 1;
  const name = `ppbf_marks_routes_${databaseCount}`;
  await asAdmin(async (admin) => {
    await admin.query(`drop database if exists ${name}`);
    await admin.query(`create database ${name} template ${template}`);
  });
  const db = await import('./db');
  await db.closePool();
  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(name);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

/** One gym, one coach, one open session with one open take and no files yet. */
async function seed(client: Client): Promise<void> {
  await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [ORG_A]);
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
    [COACH_A.accountId, ORG_A],
  );
  await client.query(
    `insert into pilot.recording_sessions (recording_session_id, organization_id, created_by_account_id, join_code, training_context)
     values ('rs-marks', $1, $2, 'RSMRK', 'sparring')`,
    [ORG_A, COACH_A.accountId],
  );
  await client.query(
    `insert into pilot.capture_takes (capture_take_id, recording_session_id, organization_id, take_number, state)
     values ('take-marks', 'rs-marks', $1, 1, 'open')`,
    [ORG_A],
  );
}

const videoFile = () =>
  new File([new Uint8Array([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0, 0, 0, 0])], 'clip.mp4', { type: 'video/mp4' });

function uploadRequest(fields: Record<string, string | Blob>) {
  const formData = new FormData();
  for (const [key, value] of Object.entries(fields)) formData.append(key, value);
  return new NextRequest('http://localhost/api/pilot/video/upload', {
    method: 'POST',
    body: formData,
    headers: { 'content-length': '4096' },
  });
}

function jsonRequest(body: unknown): NextRequest {
  return new NextRequest('https://ppbf.example/api/pilot/video/capture-session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// What a route answered, read loosely: each test states the fields it checks.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Answer = Record<string, any>;

async function upload(fields: Record<string, string>) {
  mockRequirePrincipal.mockResolvedValueOnce(COACH_A);
  const response = await uploadPOST(
    uploadRequest({ file: videoFile(), capture_take_id: 'take-marks', capture_source: 'in_app_recording', ...fields }),
  );
  return { status: response.status, body: (await response.json()) as Answer };
}

async function getSession() {
  mockRequirePrincipal.mockResolvedValueOnce(COACH_A);
  const response = await capGET(new NextRequest('https://ppbf.example/api/pilot/video/capture-session?recording_session_id=rs-marks'));
  return { status: response.status, body: (await response.json()) as Answer };
}

async function cap(body: Record<string, unknown>) {
  mockRequirePrincipal.mockResolvedValueOnce(COACH_A);
  const response = await capPOST(jsonRequest(body));
  return { status: response.status, body: (await response.json()) as Answer };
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

  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  const listMigrationFiles = helper.listMigrationFiles as (infraDir?: string) => Promise<string[]>;
  const applyFullSchema = helper.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
  const baseSchemaFile = helper.BASE_SCHEMA_FILE as string;
  const files = await listMigrationFiles(INFRA_DIR);
  const ahead = files.slice(0, files.indexOf(MARKS_MIGRATION));
  if (ahead.length === files.length) throw new Error(`${MARKS_MIGRATION} is not in the apply order`);

  await asAdmin(async (admin) => {
    await admin.query(`drop database if exists ${FULL}`);
    await admin.query(`drop database if exists ${BEFORE}`);
    await admin.query(`create database ${FULL}`);
    await admin.query(`create database ${BEFORE}`);
  });
  const full = new Client({ connectionString: connectionStringFor(FULL) });
  await full.connect();
  try {
    await applyFullSchema(full, { infraDir: INFRA_DIR });
    await seed(full);
  } finally {
    await full.end();
  }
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
  await fs.rm(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => {});
});

const SHOWN_NOTHING = { fighter_1: null, fighter_2: null, adults_only_confirmed: false };

async function newBoxer(): Promise<string> {
  const marks = await import('./teachShadow/takeMarks');
  const boxer = await marks.createBoxerGroup(COACH_A);
  if (boxer === 'not_applied') throw new Error('the marks migration is not applied');
  return boxer.boxerGroupId;
}

describe('with the capture-take-marks migration', () => {
  test('an upload stores the four facts in their own columns, on the one row', async () => {
    const client = await freshDatabase(FULL);
    try {
      const { status, body } = await upload({
        camera_angle: 'front_45', camera_height: 'chest', frame_width_px: '1920', frame_height_px: '1080', camera_view: 'by the ropes',
      });
      expect(status).toBe(202);
      expect(body.file_marks).toEqual({ camera_angle: 'saved', camera_height: 'saved', frame_size: 'saved' });
      const { rows } = await client.query(
        `select capture_take_id, recording_session_id, athlete_id, camera_view, capture_source, camera_view_id is not null as has_view_id,
                camera_angle, camera_height, frame_width_px, frame_height_px, sync_cue_ms, status
           from pilot.video_sessions where video_session_id = $1`,
        [body.video_session_id],
      );
      expect(rows).toEqual([
        {
          capture_take_id: 'take-marks', recording_session_id: 'rs-marks', athlete_id: null, camera_view: 'by the ropes',
          capture_source: 'in_app_recording', has_view_id: true, camera_angle: 'front_45', camera_height: 'chest',
          frame_width_px: 1920, frame_height_px: 1080, sync_cue_ms: null, status: 'quarantined',
        },
      ]);
    } finally {
      await client.end();
    }
  });

  test('an upload with none of them is stored with every fact null', async () => {
    const client = await freshDatabase(FULL);
    try {
      const { status, body } = await upload({});
      expect(status).toBe(202);
      expect(body.file_marks).toEqual({ camera_angle: 'not_sent', camera_height: 'not_sent', frame_size: 'not_sent' });
      const { rows } = await client.query(
        'select camera_angle, camera_height, frame_width_px, frame_height_px from pilot.video_sessions where video_session_id = $1',
        [body.video_session_id],
      );
      expect(rows).toEqual([{ camera_angle: null, camera_height: null, frame_width_px: null, frame_height_px: null }]);
    } finally {
      await client.end();
    }
  });

  test("a fact refused by its own check costs only that fact: the others are stored, on one row", async () => {
    const client = await freshDatabase(FULL);
    try {
      // A narrower angle list than the route's, under the check's own name, so the database refuses 'side' (23514).
      await client.query(`alter table pilot.video_sessions drop constraint video_sessions_camera_angle_check`);
      await client.query(
        `alter table pilot.video_sessions add constraint video_sessions_camera_angle_check check (camera_angle is null or camera_angle = 'front')`,
      );
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        const { status, body } = await upload({ camera_angle: 'side', camera_height: 'chest', frame_width_px: '640', frame_height_px: '480' });
        expect(status).toBe(202);
        expect(body.file_marks).toEqual({
          camera_angle: 'not_saved', camera_height: 'saved', frame_size: 'saved',
          not_saved_reasons: { camera_angle: 'not_accepted' },
        });
        expect(warn).toHaveBeenCalledWith('video upload fact refused by a check', { constraint: 'video_sessions_camera_angle_check' });
      } finally {
        warn.mockRestore();
      }
      const { rows } = await client.query(
        "select camera_angle, camera_height, frame_width_px, frame_height_px from pilot.video_sessions where capture_take_id = 'take-marks'",
      );
      expect(rows).toEqual([{ camera_angle: null, camera_height: 'chest', frame_width_px: 640, frame_height_px: 480 }]);
    } finally {
      await client.end();
    }
  });

  test('a refusal by any other check sets every fact aside, and the file is stored once without them', async () => {
    const client = await freshDatabase(FULL);
    try {
      await client.query(`alter table pilot.video_sessions add constraint marks_routes_test_no_side check (camera_angle is distinct from 'side')`);
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        const { status, body } = await upload({ camera_angle: 'side', camera_height: 'chest' });
        expect(status).toBe(202);
        expect(body.file_marks).toEqual({
          camera_angle: 'not_saved', camera_height: 'not_saved', frame_size: 'not_sent',
          not_saved_reasons: { camera_angle: 'not_accepted', camera_height: 'not_accepted' },
        });
      } finally {
        warn.mockRestore();
      }
      const { rows } = await client.query("select camera_angle, camera_height from pilot.video_sessions where capture_take_id = 'take-marks'");
      expect(rows).toEqual([{ camera_angle: null, camera_height: null }]);
    } finally {
      await client.end();
    }
  });

  test('the session payload: a take with no files has marks; after an upload the file carries its facts', async () => {
    const client = await freshDatabase(FULL);
    try {
      const first = await getSession();
      expect(first.status).toBe(200);
      expect(first.body.session.marks_available).toBe(true);
      expect(first.body.session.current_take.marks).toEqual({ fighter1: null, fighter2: null, adultsOnlyConfirmedAt: null });
      const up = await upload({ camera_angle: 'rear', camera_height: 'head', frame_width_px: '720', frame_height_px: '1280' });
      const second = await getSession();
      expect(second.body.session.current_take.files).toEqual([
        expect.objectContaining({
          videoSessionId: up.body.video_session_id, cameraAngle: 'rear', cameraHeight: 'head', frameWidthPx: 720, frameHeightPx: 1280, syncCueMs: null,
        }),
      ]);
    } finally {
      await client.end();
    }
  });

  test("the screen's shown boxers reach the stale-save check in order: the swap is refused, the take as it is saves", async () => {
    const client = await freshDatabase(FULL);
    try {
      const a = await newBoxer();
      const b = await newBoxer();
      const first = await cap({
        action: 'set_take_marks', capture_take_id: 'take-marks', fighter_1: a, fighter_2: b, adults_only: true, shown: SHOWN_NOTHING,
      });
      expect(first.status).toBe(200);
      expect(first.body.marks.fighter1).toEqual({ boxerGroupId: a, label: 'Boxer A' });
      expect(first.body.marks.fighter2).toEqual({ boxerGroupId: b, label: 'Boxer B' });
      const stale = await cap({
        action: 'set_take_marks', capture_take_id: 'take-marks', fighter_1: a, fighter_2: null, adults_only: true,
        shown: { fighter_1: b, fighter_2: a, adults_only_confirmed: true },
      });
      expect(stale.status).toBe(409);
      const fresh = await cap({
        action: 'set_take_marks', capture_take_id: 'take-marks', fighter_1: a, fighter_2: null, adults_only: true,
        shown: { fighter_1: a, fighter_2: b, adults_only_confirmed: true },
      });
      expect(fresh.status).toBe(200);
      expect(fresh.body.marks.fighter2).toBeNull();
    } finally {
      await client.end();
    }
  });

  test('adults_only sent as the string "false" is refused and confirms nothing', async () => {
    const client = await freshDatabase(FULL);
    try {
      const a = await newBoxer();
      expect((await cap({ action: 'set_take_marks', capture_take_id: 'take-marks', fighter_1: a, fighter_2: null, adults_only: false, shown: SHOWN_NOTHING })).status).toBe(200);
      const res = await cap({
        action: 'set_take_marks', capture_take_id: 'take-marks', fighter_1: a, fighter_2: null, adults_only: 'false',
        shown: { fighter_1: a, fighter_2: null, adults_only_confirmed: false },
      });
      expect(res.status).toBe(400);
      const { rows } = await client.query("select adults_only_confirmed_at from pilot.capture_takes where capture_take_id = 'take-marks'");
      expect(rows).toEqual([{ adults_only_confirmed_at: null }]);
    } finally {
      await client.end();
    }
  });

  test('a save that leaves out fighter_1 is refused and keeps Fighter 1', async () => {
    const client = await freshDatabase(FULL);
    try {
      const a = await newBoxer();
      expect((await cap({ action: 'set_take_marks', capture_take_id: 'take-marks', fighter_1: a, fighter_2: null, adults_only: false, shown: SHOWN_NOTHING })).status).toBe(200);
      const res = await cap({
        action: 'set_take_marks', capture_take_id: 'take-marks', fighter_2: null, adults_only: false,
        shown: { fighter_1: a, fighter_2: null, adults_only_confirmed: false },
      });
      expect(res.status).toBe(400);
      const { rows } = await client.query("select fighter_1_boxer_group_id from pilot.capture_takes where capture_take_id = 'take-marks'");
      expect(rows).toEqual([{ fighter_1_boxer_group_id: a }]);
    } finally {
      await client.end();
    }
  });

  test('set_file_marks changes only the field sent, and a marked sync cue shows in the session payload', async () => {
    const client = await freshDatabase(FULL);
    try {
      const up = await upload({ camera_angle: 'front', camera_height: 'waist' });
      const res = await cap({ action: 'set_file_marks', video_session_id: up.body.video_session_id, sync_cue_ms: 1500 });
      expect(res.status).toBe(200);
      expect(res.body.file).toEqual(expect.objectContaining({ cameraAngle: 'front', cameraHeight: 'waist', syncCueMs: 1500 }));
      const { body } = await getSession();
      expect(body.session.current_take.files[0]).toEqual(expect.objectContaining({ cameraAngle: 'front', cameraHeight: 'waist', syncCueMs: 1500 }));
    } finally {
      await client.end();
    }
  });

  test('advance_take starts the next take unmarked and leaves the last one as it was (Q2 A)', async () => {
    const client = await freshDatabase(FULL);
    try {
      const a = await newBoxer();
      expect((await cap({ action: 'set_take_marks', capture_take_id: 'take-marks', fighter_1: a, fighter_2: null, adults_only: true, shown: SHOWN_NOTHING })).status).toBe(200);
      const advanced = await cap({ action: 'advance_take', recording_session_id: 'rs-marks' });
      expect(advanced.status).toBe(200);
      expect(advanced.body.session.current_take.capture_take_id).not.toBe('take-marks');
      expect(advanced.body.session.marks_available).toBe(true);
      expect(advanced.body.session.current_take.marks).toEqual({ fighter1: null, fighter2: null, adultsOnlyConfirmedAt: null });
      const { rows } = await client.query(
        `select capture_take_id, fighter_1_boxer_group_id, fighter_2_boxer_group_id, adults_only_confirmed_at is not null as confirmed
           from pilot.capture_takes where recording_session_id = 'rs-marks' order by take_number`,
      );
      expect(rows).toEqual([
        { capture_take_id: 'take-marks', fighter_1_boxer_group_id: a, fighter_2_boxer_group_id: null, confirmed: true },
        { capture_take_id: advanced.body.session.current_take.capture_take_id, fighter_1_boxer_group_id: null, fighter_2_boxer_group_id: null, confirmed: false },
      ]);
    } finally {
      await client.end();
    }
  });
});

describe('before the capture-take-marks migration', () => {
  test('an upload with all four: PostgreSQL answers 42703 and the file is stored once, without them', async () => {
    const client = await freshDatabase(BEFORE);
    try {
      const { status, body } = await upload({ camera_angle: 'front_45', camera_height: 'chest', frame_width_px: '1920', frame_height_px: '1080' });
      expect(status).toBe(202);
      expect(body.file_marks).toEqual({
        camera_angle: 'not_saved', camera_height: 'not_saved', frame_size: 'not_saved',
        not_saved_reasons: { camera_angle: 'not_available_yet', camera_height: 'not_available_yet', frame_size: 'not_available_yet' },
      });
      const { rows } = await client.query("select video_session_id from pilot.video_sessions where capture_take_id = 'take-marks'");
      expect(rows).toEqual([{ video_session_id: body.video_session_id }]);
    } finally {
      await client.end();
    }
  });

  test('the session payload on a fresh take and after an upload: no marks, and the files as today', async () => {
    const client = await freshDatabase(BEFORE);
    try {
      const fresh = await getSession();
      expect(fresh.status).toBe(200);
      expect(fresh.body.session.marks_available).toBe(false);
      expect(fresh.body.session.current_take).not.toHaveProperty('marks');
      await upload({});
      const { body } = await getSession();
      expect(body.session.marks_available).toBe(false);
      expect(Object.keys(body.session.current_take.files[0]).sort()).toEqual(
        ['cameraView', 'cameraViewId', 'createdAt', 'recordedAt', 'status', 'uploadedByAccountId', 'videoSessionId'].sort(),
      );
    } finally {
      await client.end();
    }
  });

  test('advance_take still works, and says there are no marks', async () => {
    const client = await freshDatabase(BEFORE);
    try {
      const advanced = await cap({ action: 'advance_take', recording_session_id: 'rs-marks' });
      expect(advanced.status).toBe(200);
      expect(advanced.body.session.marks_available).toBe(false);
      expect(advanced.body.session.current_take).not.toHaveProperty('marks');
    } finally {
      await client.end();
    }
  });

  test('set_take_marks and set_file_marks answer 409 and say why', async () => {
    const client = await freshDatabase(BEFORE);
    try {
      const up = await upload({});
      const take = await cap({ action: 'set_take_marks', capture_take_id: 'take-marks', fighter_1: null, fighter_2: null, adults_only: false, shown: SHOWN_NOTHING });
      expect(take).toEqual({ status: 409, body: { error: 'Take marks are not available until the database is updated' } });
      const file = await cap({ action: 'set_file_marks', video_session_id: up.body.video_session_id, camera_angle: 'side' });
      expect(file).toEqual({ status: 409, body: { error: 'Take marks are not available until the database is updated' } });
    } finally {
      await client.end();
    }
  });
});

describe('WRONGREC-1 PR c: a closed take gets no file and, from the capture screen, no marks', () => {
  const takeRows = (client: Client) =>
    client.query(`select count(*)::int as n from pilot.video_sessions where capture_take_id = 'take-marks'`);

  test('WRONGREC-1 PR c from the capture screen a closed take\'s marks are refused (409 TAKE_CLOSED) and left as they were', async () => {
    const client = await freshDatabase(FULL);
    try {
      const a = await newBoxer();
      expect((await cap({ action: 'advance_take', recording_session_id: 'rs-marks' })).status).toBe(200);
      const refused = await cap({
        action: 'set_take_marks', capture_take_id: 'take-marks', fighter_1: a, fighter_2: null, adults_only: true,
        shown: SHOWN_NOTHING, open_take_only: true,
      });
      expect(refused.status).toBe(409);
      expect(refused.body).toEqual({
        error: 'That take has closed, so these marks were not saved. The screen now shows the current take.',
        code: 'TAKE_CLOSED',
      });
      const { rows } = await client.query(
        `select fighter_1_boxer_group_id, adults_only_confirmed_at from pilot.capture_takes where capture_take_id = 'take-marks'`,
      );
      expect(rows).toEqual([{ fighter_1_boxer_group_id: null, adults_only_confirmed_at: null }]);
    } finally {
      await client.end();
    }
  });

  test('WRONGREC-1 PR c from the cut screen (no open_take_only) a closed take is marked as before (PUNCH-1 Q3 A)', async () => {
    const client = await freshDatabase(FULL);
    try {
      const a = await newBoxer();
      expect((await cap({ action: 'advance_take', recording_session_id: 'rs-marks' })).status).toBe(200);
      const saved = await cap({
        action: 'set_take_marks', capture_take_id: 'take-marks', fighter_1: a, fighter_2: null, adults_only: true, shown: SHOWN_NOTHING,
      });
      expect(saved.status).toBe(200);
      const { rows } = await client.query(
        `select fighter_1_boxer_group_id, adults_only_confirmed_at is not null as confirmed from pilot.capture_takes where capture_take_id = 'take-marks'`,
      );
      expect(rows).toEqual([{ fighter_1_boxer_group_id: a, confirmed: true }]);
    } finally {
      await client.end();
    }
  });

  test('WRONGREC-1 PR c a take closed while the bytes were stored gets no row, a 409, and the bytes removed', async () => {
    const client = await freshDatabase(FULL);
    try {
      (uploadPilotVideoFile as jest.Mock).mockImplementationOnce(async () => {
        // Next take on another phone, while this file was on its way to storage.
        mockRequirePrincipal.mockResolvedValueOnce(COACH_A);
        await capPOST(jsonRequest({ action: 'advance_take', recording_session_id: 'rs-marks' }));
      });
      (deletePilotVideoFile as jest.Mock).mockClear();
      const { status, body } = await upload({ camera_angle: 'front_45' });
      expect(status).toBe(409);
      expect(body).toEqual({ error: 'That attempt is already closed. Start the next take and record again.' });
      expect((await takeRows(client)).rows).toEqual([{ n: 0 }]);
      expect(deletePilotVideoFile).toHaveBeenCalledTimes(1);
    } finally {
      await client.end();
    }
  });

  test('WRONGREC-1 PR c an upload that meets a Next take still in progress waits for it, then is refused', async () => {
    const client = await freshDatabase(FULL);
    const closer = new Client({ connectionString: connectionStringFor(`ppbf_marks_routes_${databaseCount}`) });
    await closer.connect();
    try {
      let committed = false;
      (uploadPilotVideoFile as jest.Mock).mockImplementationOnce(async () => {
        // The order advanceTake takes: the session row, then the take. Not yet committed.
        await closer.query('begin');
        await closer.query(`select 1 from pilot.recording_sessions where recording_session_id = 'rs-marks' for update`);
        await closer.query(`update pilot.capture_takes set state = 'closed', closed_at = now() where capture_take_id = 'take-marks'`);
        setTimeout(() => {
          committed = true;
          void closer.query('commit');
        }, 400);
      });
      const { status } = await upload({});
      expect(committed).toBe(true);
      expect(status).toBe(409);
      expect((await takeRows(client)).rows).toEqual([{ n: 0 }]);
    } finally {
      await closer.end();
      await client.end();
    }
  });

  test('WRONGREC-1 PR c a take still open when the row goes in stores the file on it, with its facts, as before', async () => {
    const client = await freshDatabase(FULL);
    try {
      const { status, body } = await upload({ camera_angle: 'front_45' });
      expect(status).toBe(202);
      expect(body.file_marks).toEqual({ camera_angle: 'saved', camera_height: 'not_sent', frame_size: 'not_sent' });
      expect((await takeRows(client)).rows).toEqual([{ n: 1 }]);
    } finally {
      await client.end();
    }
  });
});

/*
 * FILMCAP-1 PR a (11E-F5). Next take sends the take the screen showed; under the
 * session lock a press for a take that is no longer open changes nothing and
 * answers with the open one. On the real database, through the route.
 */
describe('FILMCAP-1: two presses of Next take move on once', () => {
  const takes = (client: Client) =>
    client.query<{ capture_take_id: string; take_number: number; state: string }>(
      `select capture_take_id, take_number, state from pilot.capture_takes where recording_session_id = 'rs-marks' order by take_number`,
    );

  test('FILMCAP-1 two phones pressing Next take on the same take at once make one new take', async () => {
    const client = await freshDatabase(FULL);
    try {
      const [first, second] = await Promise.all([
        cap({ action: 'advance_take', recording_session_id: 'rs-marks', capture_take_id: 'take-marks' }),
        cap({ action: 'advance_take', recording_session_id: 'rs-marks', capture_take_id: 'take-marks' }),
      ]);
      expect([first.status, second.status]).toEqual([200, 200]);
      const { rows } = await takes(client);
      expect(rows.map((row) => [row.take_number, row.state])).toEqual([[1, 'closed'], [2, 'open']]);
      // Both screens show the one open take; exactly one is told the session had moved on.
      expect(first.body.session.current_take.capture_take_id).toBe(rows[1]!.capture_take_id);
      expect(second.body.session.current_take.capture_take_id).toBe(rows[1]!.capture_take_id);
      expect([first.body.moved_on_elsewhere, second.body.moved_on_elsewhere].filter(Boolean)).toEqual([true]);
    } finally {
      await client.end();
    }
  });

  test('FILMCAP-1 a first press whose answer was lost, pressed again, makes one new take, not two', async () => {
    const client = await freshDatabase(FULL);
    try {
      // The first press lands; its answer never reaches the phone, which still shows take 1.
      expect((await cap({ action: 'advance_take', recording_session_id: 'rs-marks', capture_take_id: 'take-marks' })).status).toBe(200);
      const again = await cap({ action: 'advance_take', recording_session_id: 'rs-marks', capture_take_id: 'take-marks' });
      expect(again.status).toBe(200);
      expect(again.body.moved_on_elsewhere).toBe(true);
      const { rows } = await takes(client);
      expect(rows.map((row) => [row.take_number, row.state])).toEqual([[1, 'closed'], [2, 'open']]);
      expect(again.body.session.current_take.capture_take_id).toBe(rows[1]!.capture_take_id);
    } finally {
      await client.end();
    }
  });

  test('FILMCAP-1 a take id from another session changes nothing; a press without one moves on as before', async () => {
    const client = await freshDatabase(FULL);
    try {
      const stray = await cap({ action: 'advance_take', recording_session_id: 'rs-marks', capture_take_id: 'take-of-another-session' });
      expect(stray.status).toBe(200);
      expect(stray.body.moved_on_elsewhere).toBe(true);
      expect((await takes(client)).rows).toHaveLength(1);
      const plain = await cap({ action: 'advance_take', recording_session_id: 'rs-marks' });
      expect(plain.status).toBe(200);
      expect(plain.body.moved_on_elsewhere).toBeUndefined();
      expect((await takes(client)).rows.map((row) => row.state)).toEqual(['closed', 'open']);
    } finally {
      await client.end();
    }
  });
});

/*
 * FILMCAP-1 PR b. The page makes one id for a recording and sends it each time;
 * the primary key of pilot.video_sessions keeps it to one row. On the real
 * database, through the route; the store is mocked, so "one file" is the one
 * path the row names, with every other path the sends wrote removed again.
 */
describe('FILMCAP-1 PR b: one recording is stored once, however often it is sent', () => {
  const ID = '0f6e2b9c-3d1a-4c5e-8f7a-9b0c1d2e3f40';
  const rowsFor = (client: Client) =>
    client.query<{ video_session_id: string; blob_path: string; capture_take_id: string | null }>(
      `select video_session_id, blob_path, capture_take_id from pilot.video_sessions order by created_at`,
    );
  const storedPaths = () => (uploadPilotVideoFile as jest.Mock).mock.calls.map((call) => call[0] as string);
  const removedPaths = () => (deletePilotVideoFile as jest.Mock).mock.calls.map((call) => call[0] as string);

  async function chosenFile(fields: Record<string, string>) {
    mockRequirePrincipal.mockResolvedValueOnce(COACH_A);
    const response = await uploadPOST(uploadRequest({ file: videoFile(), capture_source: 'file_upload', ...fields }));
    return { status: response.status, body: (await response.json()) as Answer };
  }

  beforeEach(() => {
    (uploadPilotVideoFile as jest.Mock).mockClear();
    (deletePilotVideoFile as jest.Mock).mockClear();
  });

  test('FILMCAP-1 two sends of one recording at once leave one row and one file', async () => {
    const client = await freshDatabase(FULL);
    try {
      const [first, second] = await Promise.all([upload({ video_session_id: ID }), upload({ video_session_id: ID })]);
      expect([first.status, second.status]).toEqual([202, 202]);
      expect([first.body.already_saved, second.body.already_saved].filter(Boolean)).toHaveLength(1);
      const { rows } = await rowsFor(client);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.video_session_id).toBe(rowIdFor(ORG_A, ID));
      const written = storedPaths();
      expect(written).toHaveLength(2);
      expect(new Set(written).size).toBe(2);
      // The path the row names stays; the other send's path, and only that, is removed.
      expect(removedPaths()).toEqual(written.filter((p) => p !== rows[0]!.blob_path));
    } finally {
      await client.end();
    }
  });

  test('FILMCAP-1 a send that landed (its answer lost on the way), sent again after Next take, is told it is saved and stays one row', async () => {
    const client = await freshDatabase(FULL);
    try {
      expect((await upload({ video_session_id: ID, camera_angle: 'front_45' })).status).toBe(202);
      expect((await cap({ action: 'advance_take', recording_session_id: 'rs-marks', capture_take_id: 'take-marks' })).status).toBe(200);
      const again = await upload({ video_session_id: ID, camera_angle: 'front_45' });
      expect(again.status).toBe(202);
      expect(again.body).toEqual(
        expect.objectContaining({ video_session_id: rowIdFor(ORG_A, ID), already_saved: true, status: 'quarantined', file_marks: expect.objectContaining({ camera_angle: 'saved' }) }),
      );
      expect((await rowsFor(client)).rows).toHaveLength(1);
      expect(storedPaths()).toHaveLength(1);
      // A recording never sent before is still refused on the closed take.
      const fresh = await upload({ video_session_id: '1f6e2b9c-3d1a-4c5e-8f7a-9b0c1d2e3f40' });
      expect(fresh.status).toBe(409);
      expect((await rowsFor(client)).rows).toHaveLength(1);
    } finally {
      await client.end();
    }
  });

  test('FILMCAP-1 the same page id from another gym is its own row: no 409, nothing that says the id is in use', async () => {
    const client = await freshDatabase(FULL);
    try {
      await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ('org-marks-b', 'org-marks-b', 'active')`);
      await client.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ('coach-marks-b', 'coach', 'org-marks-b', 'microsoft')`);
      expect((await chosenFile({ video_session_id: ID })).status).toBe(202);
      mockRequirePrincipal.mockResolvedValueOnce({ ...COACH_A, accountId: 'coach-marks-b', organizationId: 'org-marks-b' });
      const response = await uploadPOST(uploadRequest({ file: videoFile(), capture_source: 'file_upload', video_session_id: ID }));
      const body = (await response.json()) as Answer;
      expect(response.status).toBe(202);
      expect(body.already_saved).toBeUndefined();
      expect(body.video_session_id).toBe(rowIdFor('org-marks-b', ID));
      expect(body.video_session_id).not.toBe(rowIdFor(ORG_A, ID));
      const { rows } = await client.query<{ video_session_id: string; organization_id: string }>(
        `select video_session_id, organization_id from pilot.video_sessions order by organization_id`,
      );
      expect(rows).toEqual([
        { video_session_id: rowIdFor(ORG_A, ID), organization_id: ORG_A },
        { video_session_id: rowIdFor('org-marks-b', ID), organization_id: 'org-marks-b' },
      ]);
    } finally {
      await client.end();
    }
  });

  test('FILMCAP-1 a chosen file whose answer was lost, sent again with its id, is one row; sent with a new id, a second', async () => {
    const client = await freshDatabase(FULL);
    try {
      expect((await chosenFile({ video_session_id: ID })).status).toBe(202);
      const again = await chosenFile({ video_session_id: ID });
      expect(again.status).toBe(202);
      expect(again.body.already_saved).toBe(true);
      expect((await rowsFor(client)).rows).toHaveLength(1);
      // The same file chosen for something else gets a new id from the page.
      const other = await chosenFile({ video_session_id: '2f6e2b9c-3d1a-4c5e-8f7a-9b0c1d2e3f40' });
      expect(other.status).toBe(202);
      expect(other.body.already_saved).toBeUndefined();
      expect((await rowsFor(client)).rows).toHaveLength(2);
      // The id sent once for a file with no take is not taken by a send for the take.
      const crossed = await upload({ video_session_id: ID });
      expect(crossed.status).toBe(409);
      expect((await rowsFor(client)).rows).toHaveLength(2);
    } finally {
      await client.end();
    }
  });
});
