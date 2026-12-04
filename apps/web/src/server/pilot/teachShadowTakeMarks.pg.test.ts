// Real PostgreSQL-backed suite for src/server/pilot/teachShadow/takeMarks.ts
// (lane PUNCH-1, PR 1b; plan PR #2390, OVERWATCH GO comment 7397016946): the
// server half of the take marks, read and written through db.ts's own pool.
//
// Two databases:
// - FULL: applyFullSchema, the schema production runs, with the
//   capture-take-marks migration (PR 1a) in it.
// - BEFORE: the base schema and every migration ahead of capture-take-marks,
//   in the workflow's order: what a database looks like when the code is
//   deployed before the migration is applied. Every read there answers
//   'not_applied' and every write answers 'not_applied', never a 500.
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

import type { PilotPrincipal } from './auth';
import { NotFoundError, ValidationError } from './errors';

/* ts-jest compiles a plain `await import()` down to require(), which cannot
   load an ES module here. Building it through Function keeps a real dynamic
   import in the emitted code, honored under --experimental-vm-modules. */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-take-marks-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MARKS_MIGRATION = 'pilot_slice_postgres_capture_take_marks_migration.sql';

const FULL = 'ppbf_test_take_marks_full';
const BEFORE = 'ppbf_test_take_marks_before';

const ORG_A = 'org-marks-a';
const ORG_B = 'org-marks-b';

const principal = (accountId: string, organizationId: string, role: PilotPrincipal['role'] = 'coach'): PilotPrincipal => ({
  accountId,
  role,
  organizationId,
  athleteId: null,
  sessionToken: 'token',
  authProvider: 'microsoft',
});
const COACH_A = principal('coach-marks-a', ORG_A);
const ADMIN_A = principal('admin-marks-a', ORG_A, 'organization_admin');
const COACH_B = principal('coach-marks-b', ORG_B);

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let databaseCount = 0;
let marks: typeof import('./teachShadow/takeMarks');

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

/**
 * A fresh copy of a template, with db.ts's pool pointed at it. Returns a direct client on the same
 * database for seeding and reading back; the caller ends it.
 */
async function freshDatabase(template: typeof FULL | typeof BEFORE): Promise<Client> {
  databaseCount += 1;
  const name = `ppbf_test_take_marks_${databaseCount}`;
  await asAdmin(async (admin) => {
    await admin.query(`drop database if exists ${name}`);
    await admin.query(`create database ${name} template ${template}`);
  });
  const db = await import('./db');
  await db.closePool();
  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(name);
  // db.ts only honors this when NODE_ENV is exactly 'test' (Jest sets it).
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

/**
 * Two gyms. Gym A: a session with two takes, a capture file on take 1, and a Film Study upload
 * (no take). Gym B: a session with one take and its file.
 */
async function seed(client: Client): Promise<void> {
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active'), ($2, $2, 'active')`,
    [ORG_A, ORG_B],
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'coach', $4, 'microsoft'), ($2, 'organization_admin', $4, 'microsoft'), ($3, 'coach', $5, 'microsoft')`,
    [COACH_A.accountId, ADMIN_A.accountId, COACH_B.accountId, ORG_A, ORG_B],
  );
  for (const [session, org, coach] of [['rs-a', ORG_A, COACH_A.accountId], ['rs-b', ORG_B, COACH_B.accountId]]) {
    await client.query(
      `insert into pilot.recording_sessions (recording_session_id, organization_id, created_by_account_id, join_code, training_context)
       values ($1, $2, $3, upper($1), 'sparring')`,
      [session, org, coach],
    );
  }
  for (const [take, session, org, n, at] of [
    ['take-a1', 'rs-a', ORG_A, 1, '2026-11-01T10:00:00Z'],
    ['take-a2', 'rs-a', ORG_A, 2, '2026-11-20T10:00:00Z'],
    ['take-b1', 'rs-b', ORG_B, 1, '2026-11-05T10:00:00Z'],
  ] as const) {
    await client.query(
      `insert into pilot.capture_takes (capture_take_id, recording_session_id, organization_id, take_number, state, created_at)
       values ($1, $2, $3, $4, 'closed', $5)`,
      [take, session, org, n, at],
    );
  }
  for (const [video, org, coach, session, take] of [
    ['vid-a1', ORG_A, COACH_A.accountId, 'rs-a', 'take-a1'],
    ['vid-film', ORG_A, COACH_A.accountId, null, null],
    ['vid-b1', ORG_B, COACH_B.accountId, 'rs-b', 'take-b1'],
  ] as const) {
    await client.query(
      `insert into pilot.video_sessions
         (video_session_id, organization_id, uploaded_by_account_id, title, blob_path, file_name, file_size_bytes, mime_type,
          recording_session_id, capture_take_id, camera_view)
       values ($1, $2, $3, 'Take', $2 || '/' || $1, 't.webm', 1024, 'video/webm', $4, $5, 'by the ropes')`,
      [video, org, coach, session, take],
    );
  }
}

async function auditRows(client: Client, entityType: string) {
  const { rows } = await client.query(
    `select event_type, actor_account_id, actor_role, organization_id, entity_id, details
       from pilot.audit_events where entity_type = $1 order by created_at, entity_id`,
    [entityType],
  );
  return rows;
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

  marks = await import('./teachShadow/takeMarks');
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

describe('before the migration is applied', () => {
  test('every read and every write answers not_applied, and nothing is written', async () => {
    const client = await freshDatabase(BEFORE);
    try {
      await expect(marks.listBoxerGroups(ORG_A)).resolves.toBe('not_applied');
      await expect(marks.createBoxerGroup(COACH_A)).resolves.toBe('not_applied');
      await expect(marks.readTakeMarks(ORG_A, ['take-a1'])).resolves.toBe('not_applied');
      await expect(marks.readFileFacts(ORG_A, ['vid-a1'])).resolves.toBe('not_applied');
      await expect(
        marks.setTakeMarks({ principal: COACH_A, captureTakeId: 'take-a1', fighter1BoxerGroupId: null, fighter2BoxerGroupId: null, adultsOnly: true }),
      ).resolves.toBe('not_applied');
      await expect(marks.setFileMarks({ principal: COACH_A, videoSessionId: 'vid-a1', changes: { cameraAngle: 'side' } })).resolves.toBe('not_applied');
      await expect(
        marks.recordUploadFacts({ organizationId: ORG_A, videoSessionId: 'vid-a1', cameraAngle: 'side', cameraHeight: 'chest', frameWidthPx: 1920, frameHeightPx: 1080 }),
      ).resolves.toBe('not_applied');
      const { rows } = await client.query(`select count(*)::int as n from pilot.audit_events`);
      expect(rows).toEqual([{ n: 0 }]);
    } finally {
      await client.end();
    }
  });
});

describe('the gym boxers', () => {
  test('are numbered from 1 in each gym, read as letters, and each create writes one audit row', async () => {
    const client = await freshDatabase(FULL);
    try {
      const first = await marks.createBoxerGroup(COACH_A);
      const second = await marks.createBoxerGroup(ADMIN_A);
      const otherGym = await marks.createBoxerGroup(COACH_B);
      expect(first).toMatchObject({ label: 'Boxer A', lastFilmedAt: null });
      expect(second).toMatchObject({ label: 'Boxer B', lastFilmedAt: null });
      expect(otherGym).toMatchObject({ label: 'Boxer A', lastFilmedAt: null });
      const audit = await auditRows(client, 'teach_boxer_group');
      expect(audit).toHaveLength(3);
      expect(audit[0]).toEqual({
        event_type: 'create',
        actor_account_id: COACH_A.accountId,
        actor_role: 'coach',
        organization_id: ORG_A,
        entity_id: (first as { boxerGroupId: string }).boxerGroupId,
        details: { group_number: 1 },
      });
    } finally {
      await client.end();
    }
  });

  test('six coaches adding a boxer at the same moment get six different numbers', async () => {
    const client = await freshDatabase(FULL);
    try {
      const made = await Promise.all(Array.from({ length: 6 }, () => marks.createBoxerGroup(COACH_A)));
      const labels = made.map((group) => (group as { label: string }).label).sort();
      expect(labels).toEqual(['Boxer A', 'Boxer B', 'Boxer C', 'Boxer D', 'Boxer E', 'Boxer F']);
      const { rows } = await client.query(
        `select array_agg(group_number order by group_number) as numbers from pilot.teach_boxer_groups where organization_id = $1`,
        [ORG_A],
      );
      expect(rows).toEqual([{ numbers: [1, 2, 3, 4, 5, 6] }]);
    } finally {
      await client.end();
    }
  });

  test('the list is this gym only, in order, with the last date each boxer was filmed and no counts', async () => {
    const client = await freshDatabase(FULL);
    try {
      const a = (await marks.createBoxerGroup(COACH_A)) as { boxerGroupId: string };
      const b = (await marks.createBoxerGroup(COACH_A)) as { boxerGroupId: string };
      const c = (await marks.createBoxerGroup(COACH_A)) as { boxerGroupId: string };
      await marks.createBoxerGroup(COACH_B);
      // Boxer A is Fighter 1 on take 1 (Nov 1) and Fighter 2 on take 2 (Nov 20); Boxer B is Fighter 1 on take 2.
      await marks.setTakeMarks({ principal: COACH_A, captureTakeId: 'take-a1', fighter1BoxerGroupId: a.boxerGroupId, fighter2BoxerGroupId: null, adultsOnly: false });
      await marks.setTakeMarks({ principal: COACH_A, captureTakeId: 'take-a2', fighter1BoxerGroupId: b.boxerGroupId, fighter2BoxerGroupId: a.boxerGroupId, adultsOnly: false });
      const list = await marks.listBoxerGroups(ORG_A);
      expect(list).toEqual([
        { boxerGroupId: a.boxerGroupId, label: 'Boxer A', lastFilmedAt: new Date('2026-11-20T10:00:00Z').toISOString() },
        { boxerGroupId: b.boxerGroupId, label: 'Boxer B', lastFilmedAt: new Date('2026-11-20T10:00:00Z').toISOString() },
        { boxerGroupId: c.boxerGroupId, label: 'Boxer C', lastFilmedAt: null },
      ]);
      for (const group of list as object[]) expect(Object.keys(group).sort()).toEqual(['boxerGroupId', 'label', 'lastFilmedAt']);
    } finally {
      await client.end();
    }
  });
});

describe('who is in a take, and the adults-only confirmation', () => {
  async function twoBoxers() {
    const a = (await marks.createBoxerGroup(COACH_A)) as { boxerGroupId: string };
    const b = (await marks.createBoxerGroup(COACH_A)) as { boxerGroupId: string };
    return { a: a.boxerGroupId, b: b.boxerGroupId };
  }

  test('a write sets all three marks; reading back gives the labels; existing takes read as not marked', async () => {
    const client = await freshDatabase(FULL);
    try {
      const { a, b } = await twoBoxers();
      const saved = await marks.setTakeMarks({ principal: COACH_A, captureTakeId: 'take-a1', fighter1BoxerGroupId: a, fighter2BoxerGroupId: b, adultsOnly: true });
      expect(saved).toMatchObject({
        captureTakeId: 'take-a1',
        fighter1: { boxerGroupId: a, label: 'Boxer A' },
        fighter2: { boxerGroupId: b, label: 'Boxer B' },
        adultsOnlyConfirmedAt: expect.any(String),
      });
      const read = await marks.readTakeMarks(ORG_A, ['take-a1', 'take-a2', 'take-b1']);
      expect(read).toBeInstanceOf(Map);
      const map = read as Map<string, unknown>;
      expect(map.get('take-a1')).toEqual(saved);
      expect(map.get('take-a2')).toEqual({ captureTakeId: 'take-a2', fighter1: null, fighter2: null, adultsOnlyConfirmedAt: null });
      // Another gym's take is not read at all.
      expect(map.has('take-b1')).toBe(false);
    } finally {
      await client.end();
    }
  });

  test('the confirmation stays with the people it was made about', async () => {
    const client = await freshDatabase(FULL);
    try {
      const { a, b } = await twoBoxers();
      const confirmedAt = (s: unknown) => (s as { adultsOnlyConfirmedAt: string | null }).adultsOnlyConfirmedAt;
      const first = await marks.setTakeMarks({ principal: COACH_A, captureTakeId: 'take-a1', fighter1BoxerGroupId: a, fighter2BoxerGroupId: null, adultsOnly: true });
      // Saving the same people again, still confirmed, keeps the first confirmation time.
      const again = await marks.setTakeMarks({ principal: ADMIN_A, captureTakeId: 'take-a1', fighter1BoxerGroupId: a, fighter2BoxerGroupId: null, adultsOnly: true });
      expect(confirmedAt(again)).toBe(confirmedAt(first));
      // Changing who is in frame without confirming again clears it.
      const changed = await marks.setTakeMarks({ principal: COACH_A, captureTakeId: 'take-a1', fighter1BoxerGroupId: a, fighter2BoxerGroupId: b, adultsOnly: true });
      expect(confirmedAt(changed)).not.toBe(confirmedAt(first));
      expect(confirmedAt(changed)).toEqual(expect.any(String));
      const unconfirmed = await marks.setTakeMarks({ principal: COACH_A, captureTakeId: 'take-a1', fighter1BoxerGroupId: b, fighter2BoxerGroupId: a, adultsOnly: false });
      expect(confirmedAt(unconfirmed)).toBeNull();
      // Clearing everything is allowed.
      const cleared = await marks.setTakeMarks({ principal: COACH_A, captureTakeId: 'take-a1', fighter1BoxerGroupId: null, fighter2BoxerGroupId: null, adultsOnly: false });
      expect(cleared).toEqual({ captureTakeId: 'take-a1', fighter1: null, fighter2: null, adultsOnlyConfirmedAt: null });
    } finally {
      await client.end();
    }
  });

  test('each write is one audit row, naming boxers by letter only', async () => {
    const client = await freshDatabase(FULL);
    try {
      const { a, b } = await twoBoxers();
      await marks.setTakeMarks({ principal: COACH_A, captureTakeId: 'take-a1', fighter1BoxerGroupId: a, fighter2BoxerGroupId: b, adultsOnly: true });
      await marks.setTakeMarks({ principal: ADMIN_A, captureTakeId: 'take-a1', fighter1BoxerGroupId: b, fighter2BoxerGroupId: null, adultsOnly: false });
      expect(await auditRows(client, 'capture_take')).toEqual([
        {
          event_type: 'update',
          actor_account_id: COACH_A.accountId,
          actor_role: 'coach',
          organization_id: ORG_A,
          entity_id: 'take-a1',
          details: { fighter_1: 'Boxer A', fighter_2: 'Boxer B', adults_only_confirmed: true },
        },
        {
          event_type: 'update',
          actor_account_id: ADMIN_A.accountId,
          actor_role: 'organization_admin',
          organization_id: ORG_A,
          entity_id: 'take-a1',
          details: { fighter_1: 'Boxer B', fighter_2: null, adults_only_confirmed: false },
        },
      ]);
    } finally {
      await client.end();
    }
  });

  test("another gym's take or boxer is not found, the same answer as a take that does not exist, and nothing is written", async () => {
    const client = await freshDatabase(FULL);
    try {
      const { a } = await twoBoxers();
      const theirs = (await marks.createBoxerGroup(COACH_B)) as { boxerGroupId: string };
      const write = (p: PilotPrincipal, take: string, fighter1: string | null) =>
        marks.setTakeMarks({ principal: p, captureTakeId: take, fighter1BoxerGroupId: fighter1, fighter2BoxerGroupId: null, adultsOnly: true });
      await expect(write(COACH_A, 'take-a1', theirs.boxerGroupId)).rejects.toThrow(new NotFoundError('Not found'));
      await expect(write(COACH_B, 'take-a1', theirs.boxerGroupId)).rejects.toThrow(new NotFoundError('Not found'));
      await expect(write(COACH_A, 'take-b1', a)).rejects.toThrow(new NotFoundError('Not found'));
      await expect(write(COACH_A, 'take-missing', a)).rejects.toThrow(new NotFoundError('Not found'));
      await expect(write(COACH_A, 'take-a1', 'boxer-missing')).rejects.toThrow(new NotFoundError('Not found'));
      const { rows } = await client.query(
        `select capture_take_id, fighter_1_boxer_group_id, adults_only_confirmed_at from pilot.capture_takes order by capture_take_id`,
      );
      expect(rows.every((row) => row.fighter_1_boxer_group_id === null && row.adults_only_confirmed_at === null)).toBe(true);
      expect(await auditRows(client, 'capture_take')).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test('a rule the database would refuse is refused first as a bad request', async () => {
    const client = await freshDatabase(FULL);
    try {
      const { a } = await twoBoxers();
      await expect(
        marks.setTakeMarks({ principal: COACH_A, captureTakeId: 'take-a1', fighter1BoxerGroupId: a, fighter2BoxerGroupId: a, adultsOnly: true }),
      ).rejects.toBeInstanceOf(ValidationError);
      await expect(
        marks.setTakeMarks({ principal: COACH_A, captureTakeId: 'take-a1', fighter1BoxerGroupId: null, fighter2BoxerGroupId: a, adultsOnly: true }),
      ).rejects.toBeInstanceOf(ValidationError);
    } finally {
      await client.end();
    }
  });
});

describe('how a file was filmed', () => {
  const NONE = { cameraAngle: null, cameraHeight: null, frameWidthPx: null, frameHeightPx: null, syncCueMs: null };

  test('a coach marks the angle, height and sync cue of a capture file; only what is sent changes; one audit row per write', async () => {
    const client = await freshDatabase(FULL);
    try {
      await expect(
        marks.setFileMarks({ principal: COACH_A, videoSessionId: 'vid-a1', changes: { cameraAngle: 'front_45', cameraHeight: 'chest' } }),
      ).resolves.toEqual({ ...NONE, videoSessionId: 'vid-a1', cameraAngle: 'front_45', cameraHeight: 'chest' });
      await expect(
        marks.setFileMarks({ principal: ADMIN_A, videoSessionId: 'vid-a1', changes: { syncCueMs: 1500 } }),
      ).resolves.toEqual({ ...NONE, videoSessionId: 'vid-a1', cameraAngle: 'front_45', cameraHeight: 'chest', syncCueMs: 1500 });
      await expect(
        marks.setFileMarks({ principal: COACH_A, videoSessionId: 'vid-a1', changes: { cameraAngle: null } }),
      ).resolves.toEqual({ ...NONE, videoSessionId: 'vid-a1', cameraHeight: 'chest', syncCueMs: 1500 });
      expect((await auditRows(client, 'video_session')).map((row) => [row.actor_account_id, row.entity_id, row.details])).toEqual([
        [COACH_A.accountId, 'vid-a1', { camera_angle: 'front_45', camera_height: 'chest' }],
        [ADMIN_A.accountId, 'vid-a1', { sync_cue_ms: 1500 }],
        [COACH_A.accountId, 'vid-a1', { camera_angle: null }],
      ]);
    } finally {
      await client.end();
    }
  });

  test("a Film Study upload (no take) or another gym's file is not found, and nothing is written", async () => {
    const client = await freshDatabase(FULL);
    try {
      for (const video of ['vid-film', 'vid-b1', 'vid-missing']) {
        await expect(
          marks.setFileMarks({ principal: COACH_A, videoSessionId: video, changes: { cameraAngle: 'side', syncCueMs: 40 } }),
        ).rejects.toThrow(new NotFoundError('Not found'));
      }
      const { rows } = await client.query(
        `select count(*)::int as n from pilot.video_sessions where camera_angle is not null or sync_cue_ms is not null`,
      );
      expect(rows).toEqual([{ n: 0 }]);
      expect(await auditRows(client, 'video_session')).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test('the upload records the angle, height and frame size; a size it could not read stays not recorded', async () => {
    const client = await freshDatabase(FULL);
    try {
      await expect(
        marks.recordUploadFacts({ organizationId: ORG_A, videoSessionId: 'vid-a1', cameraAngle: 'side', cameraHeight: 'head', frameWidthPx: 1080, frameHeightPx: 1920 }),
      ).resolves.toBe('saved');
      await expect(
        marks.recordUploadFacts({ organizationId: ORG_B, videoSessionId: 'vid-b1', cameraAngle: null, cameraHeight: null, frameWidthPx: null, frameHeightPx: null }),
      ).resolves.toBe('saved');
      // Another gym's file is never touched, and neither is a Film Study upload: the teaching marks
      // stay on teaching footage (OD-2026-09-28-006 ruling 1, the two never mix).
      await expect(
        marks.recordUploadFacts({ organizationId: ORG_B, videoSessionId: 'vid-a1', cameraAngle: 'rear', cameraHeight: 'floor', frameWidthPx: 1, frameHeightPx: 1 }),
      ).resolves.toBe('not_found');
      await expect(
        marks.recordUploadFacts({ organizationId: ORG_A, videoSessionId: 'vid-film', cameraAngle: 'rear', cameraHeight: 'floor', frameWidthPx: 1, frameHeightPx: 1 }),
      ).resolves.toBe('not_found');
      const facts = await marks.readFileFacts(ORG_A, ['vid-a1', 'vid-film', 'vid-b1']);
      expect([...(facts as Map<string, unknown>).values()]).toEqual([
        { ...NONE, videoSessionId: 'vid-a1', cameraAngle: 'side', cameraHeight: 'head', frameWidthPx: 1080, frameHeightPx: 1920 },
      ]);
      const { rows } = await client.query(
        `select video_session_id, camera_angle, frame_width_px from pilot.video_sessions where video_session_id in ('vid-film', 'vid-b1') order by 1`,
      );
      expect(rows).toEqual([
        { video_session_id: 'vid-b1', camera_angle: null, frame_width_px: null },
        { video_session_id: 'vid-film', camera_angle: null, frame_width_px: null },
      ]);
      // No audit row: these facts are part of the upload.
      expect(await auditRows(client, 'video_session')).toEqual([]);
    } finally {
      await client.end();
    }
  });
});
