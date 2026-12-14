// Real PostgreSQL-backed test for where an athlete is in each plan the coach
// started them on (lane W6-TRK, TRK-6a): the real getAthletePlanProgress and the
// real access.ts executing their real SQL against a database built from the
// whole schema (scripts/lib/full-schema.mjs), with './db' routed into the
// embedded server.
//
// WHAT NEEDS REAL ROWS HERE.
//   * each start of a plan is its own entry, with its blocks in plan order and
//     each block's sessions in order with the coach's mark on them;
//   * the next session is the first session in plan order with no mark; a
//     skipped session counts as passed; a cancelled block offers nothing;
//   * a start never reads another start's marks, nor another athlete's;
//   * the shape carries NO count, percent or "behind" (Jason, 2026-11-28): the
//     exact keys are pinned;
//   * the same people who may mark may read, and an athlete the actor does not
//     reach answers null.
//   * a content load that revises a started plan (a new track version) leaves a
//     started athlete on the version they started, days and marks as they were,
//     and a new start reads the new version (P1CONTENT-1 PR b).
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

let activeClient: Client | null = null;
let activeDatabase = '';
let PG_PORT: number;

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows[0] ?? null;
  }),
  // A real, separate connection per transaction.
  withTransaction: jest.fn(async (fn: (client: Client) => Promise<unknown>) => {
    const tx = new Client({
      connectionString: `postgres://postgres:postgres@localhost:${PG_PORT}/${activeDatabase}`,
    });
    await tx.connect();
    try {
      await tx.query('BEGIN');
      const value = await fn(tx);
      await tx.query('COMMIT');
      return value;
    } catch (error) {
      await tx.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      await tx.end();
    }
  }),
}));

import type { ActorIdentity } from './access';
import { getAthletePlanProgress } from './athletePlanProgress';
import { applyImport } from './contentImport/apply';
import { writeCsv } from './contentImport/csv';
import { hex14 } from './contentImport/ids';
import { planImport } from './contentImport/plan';
import type { PilotRole } from './contracts';
import { ForbiddenError } from './errors';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-plan-progress-read-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-marks';
const OTHER_ORG_ID = 'org-marks-elsewhere';
const ADMIN_ID = 'acct-mk-admin';
const COACH_ID = 'acct-mk-coach';
const LAPSED_COACH_ID = 'acct-mk-lapsed';
const OTHER_COACH_ID = 'acct-mk-other-coach';
const ATHLETE_ACCOUNT_ID = 'acct-mk-athlete';
const ATHLETE_ID = 'ath-mk-1';
const ATHLETE_2_ID = 'ath-mk-2';
const OTHER_ORG_ATHLETE_ID = 'ath-mk-other';

const PLAN_A = 'trk_00000000000001';
const PLAN_A_BLOCK_1 = 'trb_00000000000001';
const PLAN_A_BLOCK_2 = 'trb_00000000000002';
const PLAN_B = 'trk_00000000000002';
const PLAN_B_BLOCK_1 = 'trb_00000000000003';
const S_1A = 'tbs_00000000000001';
const S_1B = 'tbs_00000000000002';
const S_2A = 'tbs_00000000000003';
const S_PLAN_B = 'tbs_00000000000004';
const BLOCK_1 = 'blk-mk-1';
const BLOCK_1_SECOND_START = 'blk-mk-1b';
const BLOCK_2 = 'blk-mk-2';
const BLOCK_CANCELLED = 'blk-mk-cancelled';
const BLOCK_MANUAL = 'blk-mk-manual';
const OTHER_ORG_BLOCK = 'blk-mk-other';
const BLOCK_ATHLETE_2 = 'blk-mk-a2';
const OTHER_ORG_PLAN = 'trk_00000000000009';
const OTHER_ORG_PLAN_BLOCK = 'trb_00000000000009';
const OTHER_ORG_SESSION = 'tbs_00000000000009';
const ISSUE_OF_ATHLETE_1 = '00000000-0000-4000-8000-000000000001';
const ISSUE_OF_ATHLETE_2 = '00000000-0000-4000-8000-000000000002';
const EMPHASIS = 'Foundation build, stance and balance.';

function actorFor(accountId: string, role: PilotRole, organizationId = ORG_ID, athleteId: string | null = null): ActorIdentity {
  return { accountId, role, organizationId, athleteId };
}

const ADMIN = actorFor(ADMIN_ID, 'organization_admin');
const COACH = actorFor(COACH_ID, 'coach');
const LAPSED_COACH = actorFor(LAPSED_COACH_ID, 'coach');
const ATHLETE = actorFor(ATHLETE_ACCOUNT_ID, 'athlete', ORG_ID, ATHLETE_ID);

let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;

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

async function insertPlan(
  client: Client,
  organizationId: string,
  trackId: string,
  blocks: Array<{ trackBlockId: string; order: number; sessions: string[] }>,
) {
  await client.query(
    `insert into pilot.training_tracks (organization_id, track_id, lineage_id, name, lane, status)
     values ($1, $2, $2, 'Test plan', 'standard', 'OBSERVED')`,
    [organizationId, trackId],
  );
  for (const block of blocks) {
    await client.query(
      `insert into pilot.track_blocks
         (organization_id, track_block_id, block_lineage_id, track_id, block_order, title, weeks, status)
       values ($1, $2, $2, $3, $4, $5, 1, 'OBSERVED')`,
      [organizationId, block.trackBlockId, trackId, block.order, `Week ${block.order}`],
    );
    for (const [index, sessionId] of block.sessions.entries()) {
      await client.query(
        `insert into pilot.track_block_sessions
           (organization_id, block_session_id, track_id, block_order, ordinal, week, day, template_lineage_id)
         values ($1, $2, $3, $4, $5, $4, 'Monday', 'wtp_00000000000001')`,
        [organizationId, sessionId, trackId, block.order, index + 1],
      );
    }
  }
}

async function insertBlock(
  client: Client,
  blockId: string,
  options: { organizationId?: string; athleteId?: string; source?: string | null; status?: string } = {},
) {
  const organizationId = options.organizationId ?? ORG_ID;
  await client.query(
    `insert into pilot.athlete_development_blocks
       (organization_id, block_id, athlete_id, title, training_emphasis, starts_on, ends_on, status,
        created_by_account_id, source_track_block_id)
     values ($1, $2, $3, 'Week', $4, '2026-01-12'::date, '2026-01-18'::date, $5, $6, $7)`,
    [
      organizationId,
      blockId,
      options.athleteId ?? ATHLETE_ID,
      EMPHASIS,
      options.status ?? 'active',
      organizationId === ORG_ID ? COACH_ID : OTHER_COACH_ID,
      options.source === undefined ? PLAN_A_BLOCK_1 : options.source,
    ],
  );
}

async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });

  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [org],
    );
  }
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id)
     values ($1, 'organization_admin', $6, 'microsoft', null),
            ($2, 'coach',              $6, 'microsoft', null),
            ($3, 'coach',              $6, 'microsoft', null),
            ($4, 'coach',              $7, 'microsoft', null),
            ($5, 'athlete',            $6, 'microsoft', $8)
     on conflict do nothing`,
    [ADMIN_ID, COACH_ID, LAPSED_COACH_ID, OTHER_COACH_ID, ATHLETE_ACCOUNT_ID, ORG_ID, OTHER_ORG_ID, ATHLETE_ID],
  );
  await client.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
     values ($1, $6, 'organization_admin', true),
            ($2, $6, 'coach', true),
            ($3, $6, 'coach', false),
            ($4, $7, 'coach', true),
            ($5, $6, 'athlete', true)
     on conflict do nothing`,
    [ADMIN_ID, COACH_ID, LAPSED_COACH_ID, OTHER_COACH_ID, ATHLETE_ACCOUNT_ID, ORG_ID, OTHER_ORG_ID],
  );
  for (const [org, athleteId, coachId] of [
    [ORG_ID, ATHLETE_ID, COACH_ID],
    [ORG_ID, ATHLETE_2_ID, COACH_ID],
    [OTHER_ORG_ID, OTHER_ORG_ATHLETE_ID, OTHER_COACH_ID],
  ] as const) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Marks Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())
       on conflict do nothing`,
      [org, athleteId, coachId],
    );
  }

  await insertPlan(client, ORG_ID, PLAN_A, [
    { trackBlockId: PLAN_A_BLOCK_1, order: 1, sessions: [S_1A, S_1B] },
    { trackBlockId: PLAN_A_BLOCK_2, order: 2, sessions: [S_2A] },
  ]);
  await insertPlan(client, ORG_ID, PLAN_B, [{ trackBlockId: PLAN_B_BLOCK_1, order: 1, sessions: [S_PLAN_B] }]);
  await insertPlan(client, OTHER_ORG_ID, OTHER_ORG_PLAN, [{ trackBlockId: OTHER_ORG_PLAN_BLOCK, order: 1, sessions: [OTHER_ORG_SESSION] }]);

  await insertBlock(client, BLOCK_1);
  await insertBlock(client, BLOCK_1_SECOND_START);
  await insertBlock(client, BLOCK_2, { source: PLAN_A_BLOCK_2 });
  await insertBlock(client, BLOCK_CANCELLED, { status: 'cancelled' });
  await insertBlock(client, BLOCK_MANUAL, { source: null });
  await insertBlock(client, OTHER_ORG_BLOCK, { organizationId: OTHER_ORG_ID, athleteId: OTHER_ORG_ATHLETE_ID, source: OTHER_ORG_PLAN_BLOCK });

  // One issued workout for each of two athletes, to prove the reference must be this athlete's.
  await client.query(
    `insert into pilot.workout_templates
       (organization_id, template_id, lineage_id, version, name, session_type, difficulty, age_band, active,
        duration_minutes, intent)
     values ($1, 'wtp_marks', 'wtp_marks', 1, 'Marks Fixture', 'technical', 'intermediate', 'any', true, 30, 'Test intent')`,
    [ORG_ID],
  );
  for (const [issueId, athleteId] of [
    [ISSUE_OF_ATHLETE_1, ATHLETE_ID],
    [ISSUE_OF_ATHLETE_2, ATHLETE_2_ID],
  ] as const) {
    await client.query(
      `insert into pilot.workout_issues
         (organization_id, issue_id, athlete_id, template_id, template_name, template_version, issued_by_account_id)
       values ($1, $2, $3, 'wtp_marks', 'Marks Fixture', 1, $4)`,
      [ORG_ID, issueId, athleteId, COACH_ID],
    );
  }
  // A third athlete with no started plan, a block for the second athlete on plan A, and the template the sessions name.
  await client.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
        emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, 'ath-mk-3', 'Marks Athlete', '2012-01-01', '100', 'active', 'contact', true, $2, now(), now())`,
    [ORG_ID, COACH_ID],
  );
  await insertBlock(client, BLOCK_ATHLETE_2, { athleteId: ATHLETE_2_ID });
  await client.query(
    `insert into pilot.workout_templates
       (organization_id, template_id, lineage_id, version, name, session_type, difficulty, age_band, active,
        duration_minutes, intent)
     values ($1, 'wtp_plan_template', 'wtp_00000000000001', 1, 'Plan Template', 'technical', 'intermediate', 'any', true, 30, 'Test intent')`,
    [ORG_ID],
  );
  return client;
}

async function database(name: string): Promise<Client> {
  const client = await freshDatabase(name);
  activeClient = client;
  activeDatabase = name;
  return client;
}


const START_1 = '00000000-0000-4000-8000-0000000000a1';
const START_2 = '00000000-0000-4000-8000-0000000000a2';

/**
 * A block of a start for the third athlete, `hour` hours into 2026, with the start id given (null as
 * every block written before the column existed). Every block of one start shares its written time,
 * as one start transaction gives them.
 */
async function insertStartBlock(client: Client, blockId: string, source: string, startId: string | null, hour: number) {
  await client.query(
    `insert into pilot.athlete_development_blocks
       (organization_id, block_id, athlete_id, title, training_emphasis, starts_on, ends_on, status,
        created_by_account_id, source_track_block_id, start_id, created_at)
     values ($1, $2, 'ath-mk-3', 'Week', $3, '2026-01-12', '2026-01-18', 'active', $4, $5, $6::uuid,
             timestamptz '2026-01-01T00:00:00Z' + make_interval(hours => $7))`,
    [ORG_ID, blockId, EMPHASIS, COACH_ID, source, startId, hour],
  );
}

async function mark(client: Client, blockId: string, sessionId: string, state: 'done' | 'skipped', day: string) {
  await client.query(
    `insert into pilot.athlete_track_session_progress
       (organization_id, block_id, block_session_id, state, marked_on, marked_by_account_id)
     values ($1, $2, $3, $4, $5::date, $6)`,
    [ORG_ID, blockId, sessionId, state, day, COACH_ID],
  );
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
  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = fullSchema.applyFullSchema as typeof applyFullSchema;
});

afterEach(() => {
  activeClient = null;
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
  await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

describe('where an athlete is in the plans they were started on', () => {
  test('each start is its own entry, blocks and sessions in plan order, the template named by its current version', async () => {
    const client = await database('pp_shape');
    try {
      const progress = await getAthletePlanProgress(COACH, ATHLETE_ID);
      expect(progress?.athlete_id).toBe(ATHLETE_ID);
      // Plan A started three times: the first with both blocks, the second with block one, the third a cancelled block one.
      expect(progress?.plans.map((p) => [p.track_id, p.start_number, p.blocks.map((b) => b.block_id)])).toEqual([
        [PLAN_A, 1, [BLOCK_1, BLOCK_2]],
        [PLAN_A, 2, [BLOCK_1_SECOND_START]],
        [PLAN_A, 3, [BLOCK_CANCELLED]],
      ]);
      const first = progress!.plans[0];
      expect(first.track_name).toBe('Test plan');
      expect(first.blocks[0]).toMatchObject({ block_order: 1, title: 'Week', status: 'active', starts_on: '2026-01-12', ends_on: '2026-01-18' });
      expect(first.blocks[0].sessions.map((s) => [s.block_session_id, s.ordinal, s.state])).toEqual([
        [S_1A, 1, null],
        [S_1B, 2, null],
      ]);
      expect(first.blocks[1].sessions.map((s) => s.block_session_id)).toEqual([S_2A]);
      expect(first.blocks[0].sessions[0].template).toEqual({ template_id: 'wtp_plan_template', name: 'Plan Template', withdrawn: false });
    } finally {
      await client.end();
    }
  });

  test('the next session is the first with no mark, a skipped one counts as passed, and the last marked day is the latest', async () => {
    const client = await database('pp_next');
    try {
      const next = async () => (await getAthletePlanProgress(COACH, ATHLETE_ID))!.plans[0];

      expect((await next()).next).toMatchObject({ block_id: BLOCK_1, block_session_id: S_1A, ordinal: 1 });
      expect((await next()).last_marked_on).toBeNull();

      await mark(client, BLOCK_1, S_1A, 'done', '2026-01-13');
      expect((await next()).next).toMatchObject({ block_id: BLOCK_1, block_session_id: S_1B });

      await mark(client, BLOCK_1, S_1B, 'skipped', '2026-01-16');
      const afterSkip = await next();
      expect(afterSkip.next).toMatchObject({ block_id: BLOCK_2, block_order: 2, block_session_id: S_2A });
      expect(afterSkip.last_marked_on).toBe('2026-01-16');

      await mark(client, BLOCK_2, S_2A, 'done', '2026-01-14');
      const finished = await next();
      expect(finished.next).toBeNull();
      // The latest day, not the last one written.
      expect(finished.last_marked_on).toBe('2026-01-16');
    } finally {
      await client.end();
    }
  });

  test('a start never reads another start\'s marks, another athlete\'s, and a cancelled block offers nothing', async () => {
    const client = await database('pp_isolation');
    try {
      await mark(client, BLOCK_1, S_1A, 'done', '2026-01-13');
      const mine = (await getAthletePlanProgress(COACH, ATHLETE_ID))!;
      expect(mine.plans[0].blocks[0].sessions[0].state).toBe('done');
      expect(mine.plans[1].blocks[0].sessions[0].state).toBeNull();
      expect(mine.plans[1].next).toMatchObject({ block_id: BLOCK_1_SECOND_START, block_session_id: S_1A });
      // The third start is a cancelled block: its sessions are listed, none is offered as next.
      expect(mine.plans[2].blocks[0].status).toBe('cancelled');
      expect(mine.plans[2].next).toBeNull();

      const theirs = (await getAthletePlanProgress(COACH, ATHLETE_2_ID))!;
      expect(theirs.plans.map((p) => [p.track_id, p.start_number])).toEqual([[PLAN_A, 1]]);
      expect(theirs.plans[0].blocks[0].sessions[0].state).toBeNull();
      expect(theirs.plans[0].next).toMatchObject({ block_id: BLOCK_ATHLETE_2, block_session_id: S_1A });
    } finally {
      await client.end();
    }
  });

  test('a withdrawn template is named as withdrawn, so the screen offers no Issue (26D-F12)', async () => {
    const client = await database('pp_withdrawn');
    try {
      await client.query(`update pilot.workout_templates set active = false where organization_id = $1 and template_id = 'wtp_plan_template'`, [ORG_ID]);
      const first = (await getAthletePlanProgress(COACH, ATHLETE_ID))!.plans[0];
      expect(first.blocks[0].sessions[0].template).toEqual({ template_id: 'wtp_plan_template', name: 'Plan Template', withdrawn: true });
    } finally {
      await client.end();
    }
  });

  test('a completed block\'s unmarked sessions read skipped, and next is in the opened block (26D-F6)', async () => {
    const client = await database('pp_completed');
    try {
      await mark(client, BLOCK_1, S_1A, 'done', '2026-01-13');
      await client.query(`update pilot.athlete_development_blocks set status = 'completed' where organization_id = $1 and block_id = $2`, [ORG_ID, BLOCK_1]);
      await client.query(`update pilot.athlete_development_blocks set status = 'active' where organization_id = $1 and block_id = $2`, [ORG_ID, BLOCK_2]);
      const first = (await getAthletePlanProgress(COACH, ATHLETE_ID))!.plans[0];
      expect(first.blocks[0].sessions.map((x) => [x.block_session_id, x.state, x.marked_on])).toEqual([
        [S_1A, 'done', '2026-01-13'],
        [S_1B, 'skipped', null],
      ]);
      expect(first.next).toMatchObject({ block_id: BLOCK_2, block_session_id: S_2A });
      expect(first.last_marked_on).toBe('2026-01-13');
    } finally {
      await client.end();
    }
  });

  test('a block that lists no session has nothing to offer, and a missing template reads as none', async () => {
    const client = await database('pp_empty');
    try {
      await client.query(
        `update pilot.workout_templates set superseded_at = now() where organization_id = $1 and template_id = 'wtp_plan_template'`,
        [ORG_ID],
      );
      await client.query(
        `delete from pilot.track_block_sessions where organization_id = $1 and block_session_id in ($2, $3)`,
        [ORG_ID, S_1A, S_1B],
      );
      const first = (await getAthletePlanProgress(COACH, ATHLETE_ID))!.plans[0];
      expect(first.blocks[0].sessions).toEqual([]);
      expect(first.next).toMatchObject({ block_id: BLOCK_2, block_session_id: S_2A });
      expect(first.next?.template).toBeNull();
    } finally {
      await client.end();
    }
  });

  test('a plan re-imported as a new version still shows the starts made on the older version, and the filter names one plan', async () => {
    const client = await database('pp_version');
    try {
      // PLAN_A becomes superseded by a second version of the same lineage; the athlete was started on the first.
      await client.query(`update pilot.training_tracks set superseded_at = now(), active = false where organization_id = $1 and track_id = $2`, [ORG_ID, PLAN_A]);
      await client.query(
        `insert into pilot.training_tracks (organization_id, track_id, lineage_id, name, lane, status, version)
         values ($1, 'trk_00000000000011', $2, 'Test plan', 'standard', 'OBSERVED', 2)`,
        [ORG_ID, PLAN_A],
      );
      const named = await getAthletePlanProgress(COACH, ATHLETE_ID, 'trk_00000000000011');
      expect(named?.plans.length).toBeGreaterThan(0);
      for (const plan of named!.plans) {
        expect(plan.track_id).toBe(PLAN_A);
        expect(plan.track_lineage_id).toBe(PLAN_A);
      }
      // Naming the current version finds the same starts as naming the old one, and another plan finds none of them.
      expect(await getAthletePlanProgress(COACH, ATHLETE_ID, PLAN_A)).toEqual(named);
      expect((await getAthletePlanProgress(COACH, ATHLETE_ID, PLAN_B))?.plans).toEqual([]);
      expect((await getAthletePlanProgress(COACH, ATHLETE_ID, 'trk_unknown'))?.plans).toEqual([]);
      expect((await getAthletePlanProgress(COACH, ATHLETE_ID))!.plans.length).toBe(named!.plans.length);
    } finally {
      await client.end();
    }
  });

  test('W6-FIX #2275:145: ten or more starts come back oldest first, numbered as numbers (1, 2, ... 10, 11, 12)', async () => {
    const client = await database('pp_many_starts');
    try {
      for (let start = 1; start <= 12; start += 1) {
        await client.query(
          `insert into pilot.athlete_development_blocks
             (organization_id, block_id, athlete_id, title, training_emphasis, starts_on, ends_on, status,
              created_by_account_id, source_track_block_id, created_at)
           values ($1, $2, 'ath-mk-3', 'Week', $3, '2026-01-12', '2026-01-18', 'active', $4, $5,
                   timestamptz '2026-01-01T00:00:00Z' + make_interval(hours => $6))`,
          [ORG_ID, `many-${start}`, EMPHASIS, COACH_ID, PLAN_B_BLOCK_1, start],
        );
      }
      const progress = await getAthletePlanProgress(COACH, 'ath-mk-3', PLAN_B);
      expect(progress!.plans.map((plan) => plan.start_number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
      expect(progress!.plans.map((plan) => plan.blocks[0].block_id)).toEqual(
        Array.from({ length: 12 }, (_, index) => `many-${index + 1}`),
      );
    } finally {
      await client.end();
    }
  });

  test('W6-FIX #2280:296: starts on two versions of one plan come back in the order they were made, whatever the track ids', async () => {
    const client = await database('pp_version_order');
    try {
      // A second version of PLAN_B whose track id sorts BEFORE the first version's.
      const V2 = 'trk_00000000000000';
      const V2_BLOCK = 'trb_000000000000a1';
      await client.query(`update pilot.training_tracks set superseded_at = now(), active = false where organization_id = $1 and track_id = $2`, [ORG_ID, PLAN_B]);
      await client.query(
        `insert into pilot.training_tracks (organization_id, track_id, lineage_id, name, lane, status, version)
         values ($1, $2, $3, 'Test plan', 'standard', 'OBSERVED', 2)`,
        [ORG_ID, V2, PLAN_B],
      );
      await client.query(
        `insert into pilot.track_blocks
           (organization_id, track_block_id, block_lineage_id, track_id, block_order, title, weeks, status)
         values ($1, $2, $3, $4, 1, 'Week 1', 1, 'OBSERVED')`,
        [ORG_ID, V2_BLOCK, PLAN_B_BLOCK_1, V2],
      );
      // Started on version 1 first, then on version 2, then on version 1 again (an old screen).
      for (const [blockId, source, hour] of [['v1-first', PLAN_B_BLOCK_1, 1], ['v2-second', V2_BLOCK, 2], ['v1-third', PLAN_B_BLOCK_1, 3]] as const) {
        await client.query(
          `insert into pilot.athlete_development_blocks
             (organization_id, block_id, athlete_id, title, training_emphasis, starts_on, ends_on, status,
              created_by_account_id, source_track_block_id, created_at)
           values ($1, $2, 'ath-mk-3', 'Week', $3, '2026-01-12', '2026-01-18', 'active', $4, $5,
                   timestamptz '2026-01-01T00:00:00Z' + make_interval(hours => $6))`,
          [ORG_ID, blockId, EMPHASIS, COACH_ID, source, hour],
        );
      }
      const progress = await getAthletePlanProgress(COACH, 'ath-mk-3', V2);
      expect(progress!.plans.map((plan) => plan.blocks[0].block_id)).toEqual(['v1-first', 'v2-second', 'v1-third']);
      // Each version numbers its own starts, as before the start id (TRK-1 follow-ups keep it).
      expect(progress!.plans.map((plan) => [plan.track_id, plan.start_number])).toEqual([[PLAN_B, 1], [V2, 1], [PLAN_B, 2]]);
      // The answer's keys are unchanged: no time or count is added to it.
      expect(Object.keys(progress!.plans[0]).sort()).toEqual(['blocks', 'last_marked_on', 'next', 'start_number', 'track_id', 'track_lineage_id', 'track_name']);
    } finally {
      await client.end();
    }
  });

  test('TRK-1 follow-up: deleting an earlier block does not renumber a later start that has a start id, nor move its marks', async () => {
    const client = await database('pp_start_id');
    try {
      // Two starts of plan A as the start path now writes them: one id and one written time per start.
      for (const [blockId, source, startId, hour] of [
        ['s1-b1', PLAN_A_BLOCK_1, START_1, 1], ['s1-b2', PLAN_A_BLOCK_2, START_1, 1],
        ['s2-b1', PLAN_A_BLOCK_1, START_2, 2], ['s2-b2', PLAN_A_BLOCK_2, START_2, 2],
      ] as const) {
        await insertStartBlock(client, blockId, source, startId, hour);
      }
      await mark(client, 's2-b1', S_1A, 'done', '2026-01-13');
      await client.query(`delete from pilot.athlete_development_blocks where block_id = 's1-b1'`);

      const progress = (await getAthletePlanProgress(COACH, 'ath-mk-3', PLAN_A))!;
      // Counted per plan block instead, start 1 would read s2-b1 and s1-b2, and start 2 only s2-b2.
      expect(progress.plans.map((p) => [p.start_number, p.blocks.map((b) => b.block_id)])).toEqual([
        [1, ['s1-b2']],
        [2, ['s2-b1', 's2-b2']],
      ]);
      expect(progress.plans[1].blocks[0].sessions[0].state).toBe('done');
      expect(progress.plans[1].next).toMatchObject({ block_id: 's2-b1', block_session_id: S_1B });
      expect(progress.plans[0].next).toMatchObject({ block_id: 's1-b2', block_session_id: S_2A });
    } finally {
      await client.end();
    }
  });

  test('TRK-1 follow-up: starts are numbered in the order they were written, whatever their ids', async () => {
    const client = await database('pp_start_id_order');
    try {
      // The first start happens to get the larger id: the number still follows when each was written.
      for (const [blockId, source, startId, hour] of [
        ['first-b1', PLAN_A_BLOCK_1, START_2, 1], ['first-b2', PLAN_A_BLOCK_2, START_2, 1],
        ['second-b1', PLAN_A_BLOCK_1, START_1, 2], ['second-b2', PLAN_A_BLOCK_2, START_1, 2],
      ] as const) {
        await insertStartBlock(client, blockId, source, startId, hour);
      }
      const progress = (await getAthletePlanProgress(COACH, 'ath-mk-3', PLAN_A))!;
      expect(progress.plans.map((p) => [p.start_number, p.blocks.map((b) => b.block_id)])).toEqual([
        [1, ['first-b1', 'first-b2']],
        [2, ['second-b1', 'second-b2']],
      ]);
    } finally {
      await client.end();
    }
  });

  test('TRK-1 follow-up: blocks with no start id number as today, beside a later start that has one', async () => {
    const client = await database('pp_start_id_mixed');
    try {
      // Two starts written before the start id existed, then one written after it.
      for (const [blockId, source, startId, hour] of [
        ['old1-b1', PLAN_A_BLOCK_1, null, 1], ['old1-b2', PLAN_A_BLOCK_2, null, 1],
        ['old2-b1', PLAN_A_BLOCK_1, null, 2], ['old2-b2', PLAN_A_BLOCK_2, null, 2],
        ['new-b1', PLAN_A_BLOCK_1, START_1, 3], ['new-b2', PLAN_A_BLOCK_2, START_1, 3],
      ] as const) {
        await insertStartBlock(client, blockId, source, startId, hour);
      }
      const read = async () => (await getAthletePlanProgress(COACH, 'ath-mk-3', PLAN_A))!.plans
        .map((p) => [p.start_number, p.blocks.map((b) => b.block_id)]);
      expect(await read()).toEqual([
        [1, ['old1-b1', 'old1-b2']],
        [2, ['old2-b1', 'old2-b2']],
        [3, ['new-b1', 'new-b2']],
      ]);

      // With no start id, a block is still the k-th one its plan block holds, as today: once old1-b1 is
      // gone, old2-b1 is counted first and reads beside old1-b2. The start with an id keeps its blocks and number.
      await client.query(`delete from pilot.athlete_development_blocks where block_id = 'old1-b1'`);
      expect(await read()).toEqual([
        [1, ['old2-b1', 'old1-b2']],
        [2, ['old2-b2']],
        [3, ['new-b1', 'new-b2']],
      ]);
    } finally {
      await client.end();
    }
  });

  test('an athlete with no started plan has none, and a manual block is not a plan', async () => {
    const client = await database('pp_none');
    try {
      expect(await getAthletePlanProgress(COACH, 'ath-mk-3')).toEqual({ athlete_id: 'ath-mk-3', plans: [] });
    } finally {
      await client.end();
    }
  });

  test('carries no count, percent or behind figure: the exact keys are pinned', async () => {
    const client = await database('pp_keys');
    try {
      await mark(client, BLOCK_1, S_1A, 'done', '2026-01-13');
      const progress = (await getAthletePlanProgress(COACH, ATHLETE_ID))!;
      const plan = progress.plans[0];
      expect(Object.keys(progress).sort()).toEqual(['athlete_id', 'plans']);
      expect(Object.keys(plan).sort()).toEqual(['blocks', 'last_marked_on', 'next', 'start_number', 'track_id', 'track_lineage_id', 'track_name']);
      expect(Object.keys(plan.blocks[0]).sort()).toEqual(['block_id', 'block_order', 'ends_on', 'sessions', 'starts_on', 'status', 'title']);
      expect(Object.keys(plan.blocks[0].sessions[0]).sort()).toEqual([
        'block_session_id', 'day', 'issue_id', 'marked_on', 'ordinal', 'state', 'template', 'week',
      ]);
      expect(Object.keys(plan.next!).sort()).toEqual(['block_id', 'block_order', 'block_session_id', 'day', 'ordinal', 'template', 'week']);
      // Keys, not values: a template may be named anything. No field anywhere may be a figure or a lateness.
      const keysOf = (value: unknown): string[] =>
        Array.isArray(value)
          ? value.flatMap(keysOf)
          : value !== null && typeof value === 'object'
            ? Object.entries(value).flatMap(([key, inner]) => [key, ...keysOf(inner)])
            : [];
      // Whole words of each key ("template" is not "late"): no count, percent, ratio or lateness anywhere.
      const figures = new Set(['count', 'counts', 'percent', 'percentage', 'behind', 'late', 'overdue', 'remaining', 'total', 'complete', 'completed', 'ratio', 'pace']);
      expect(keysOf(progress).filter((key) => key.toLowerCase().split('_').some((word) => figures.has(word)))).toEqual([]);
    } finally {
      await client.end();
    }
  });
});

describe('who may read', () => {
  test('block authors only: an athlete and a lapsed coach are refused; another gym\'s and a missing athlete answer null', async () => {
    const client = await database('pp_who');
    try {
      await expect(getAthletePlanProgress(ATHLETE, ATHLETE_ID)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(getAthletePlanProgress(LAPSED_COACH, ATHLETE_ID)).rejects.toBeInstanceOf(ForbiddenError);
      expect((await getAthletePlanProgress(ADMIN, ATHLETE_ID))?.plans.length).toBe(3);
      expect(await getAthletePlanProgress(COACH, OTHER_ORG_ATHLETE_ID)).toBeNull();
      expect(await getAthletePlanProgress(COACH, 'ath-mk-missing')).toBeNull();
    } finally {
      await client.end();
    }
  });
});

describe('a plan revised by a content load (P1CONTENT-1 PR b)', () => {
  // A training-tracks package through the importer's own plan and apply, as trainingTracks.pg.test.ts loads one.
  const PKG_ORG = '{{PPBF_ORG_ID}}';
  const T_A = `wtp_${hex14('Revised Day A')}`;
  const T_B = `wtp_${hex14('Revised Day B')}`;
  const TRACK = `trk_${hex14('revised:track')}`;
  const BLOCK = `trb_${hex14('revised:block-1')}`;
  type Row = Record<string, string>;
  const csv = (rows: Row[]) => writeCsv(Object.keys(rows[0]), rows.map((row) => Object.values(row)));
  const template = (id: string, name: string): Row => ({
    organization_id: PKG_ORG, template_id: id, name, session_type: 'technical', difficulty: 'beginner', duration_minutes: '60', intent: `${name} intent`,
  });
  const session = (ordinal: number, day: string, templateId: string): Row => ({
    organization_id: PKG_ORG, block_session_id: '', track_id: TRACK, block_order: '1', ordinal: String(ordinal), week: '1', day, template_lineage_id: templateId,
  });
  const packageWith = (sessions: Row[]): Record<string, string> => ({
    'pathway-catalog/seed_pathway_stages.csv': csv([{
      organization_id: PKG_ORG, stage_key: 'FT1', segment: 'recreational', ordinal: '17', name: 'Fitness Track', contact_default: 'none', backbone_version: 'test',
    }]),
    'workout-templates/seed_workout_templates.csv': csv([template(T_A, 'Revised Day A'), template(T_B, 'Revised Day B')]),
    'training-tracks/seed_training_tracks.csv': csv([{
      organization_id: PKG_ORG, track_id: TRACK, name: 'Revised Plan', lane: 'standard', track: 'fitness', duration_weeks: '1', age_band: 'all ages',
      status: 'REPORTED', stage_keys: 'FT1',
    }]),
    'training-tracks/seed_track_blocks.csv': csv([{
      organization_id: PKG_ORG, track_block_id: BLOCK, block_lineage_id: BLOCK, track_id: TRACK, block_order: '1', title: 'Week 1', weeks: '1',
      status: 'REPORTED', stage_keys: '["FT1"]',
    }]),
    'training-tracks/seed_track_block_sessions.csv': csv(sessions),
  });
  async function load(client: Client, files: Record<string, string>) {
    const shown = await planImport({ client, organizationId: ORG_ID, actorAccountId: ADMIN_ID, files });
    expect(shown.blocking).toEqual([]);
    await client.query('BEGIN');
    try {
      await applyImport({ client, organizationId: ORG_ID, actorAccountId: ADMIN_ID, files, expectedPlanHash: shown.planHash });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }
  const currentBlock = async (client: Client) => (await client.query<{ track_block_id: string; track_id: string }>(
    `select b.track_block_id, b.track_id from pilot.track_blocks b
       join pilot.training_tracks t on t.organization_id = b.organization_id and t.track_id = b.track_id
      where b.organization_id = $1 and t.lineage_id = $2 and t.superseded_at is null`,
    [ORG_ID, TRACK],
  )).rows[0];
  const daysAndMarks = (plan: { blocks: { sessions: { day: string; state: string | null }[] }[] }) =>
    plan.blocks.flatMap((block) => block.sessions.map((s) => [s.day, s.state]));

  test('an athlete started on the old version keeps its days and marks; a new start reads the new version', async () => {
    const client = await database('pp_revised');
    try {
      await load(client, packageWith([session(1, 'Monday', T_A), session(2, 'Tuesday', T_B)]));
      const v1 = await currentBlock(client);
      expect(v1.track_id).toBe(TRACK);
      await insertBlock(client, 'blk-rev-1', { source: v1.track_block_id });
      const v1Sessions = (await client.query<{ block_session_id: string }>(
        'select block_session_id from pilot.track_block_sessions where organization_id = $1 and track_id = $2 order by ordinal',
        [ORG_ID, TRACK],
      )).rows.map((row) => row.block_session_id);
      await mark(client, 'blk-rev-1', v1Sessions[0], 'done', '2026-01-12');
      const before = (await getAthletePlanProgress(COACH, ATHLETE_ID, TRACK))!;
      expect(before.plans.map(daysAndMarks)).toEqual([[['Monday', 'done'], ['Tuesday', null]]]);

      // The day map's shape: a day with a morning and an evening row.
      await load(client, packageWith([session(1, 'Monday morning', T_A), session(2, 'Monday evening', T_B), session(3, 'Tuesday', T_B)]));
      const v2 = await currentBlock(client);
      expect(v2.track_id).not.toBe(TRACK);
      expect((await client.query(
        'select version, superseded_at is not null as superseded from pilot.training_tracks where organization_id = $1 and lineage_id = $2 order by version',
        [ORG_ID, TRACK],
      )).rows).toEqual([{ version: 1, superseded: true }, { version: 2, superseded: false }]);

      // The started athlete reads exactly what they read before the load.
      expect(await getAthletePlanProgress(COACH, ATHLETE_ID, TRACK)).toEqual(before);

      await insertBlock(client, 'blk-rev-2', { athleteId: ATHLETE_2_ID, source: v2.track_block_id });
      const fresh = (await getAthletePlanProgress(COACH, ATHLETE_2_ID, TRACK))!;
      expect(fresh.plans.map((plan) => plan.track_id)).toEqual([v2.track_id]);
      expect(fresh.plans.map(daysAndMarks)).toEqual([[['Monday morning', null], ['Monday evening', null], ['Tuesday', null]]]);
    } finally {
      await client.end();
    }
  });
});
