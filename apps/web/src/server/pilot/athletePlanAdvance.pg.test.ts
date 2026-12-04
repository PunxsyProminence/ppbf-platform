// Real PostgreSQL-backed test for the coach's two clicks on a started class plan
// (lane W6-TRK, TRK-6b): "Complete this block and open the next" and "Re-date
// the rest from today". The real functions, the real setDevelopmentBlockStatus
// and the real access.ts executing their real SQL against a database built from
// the whole schema (scripts/lib/full-schema.mjs), with './db' routed into the
// embedded server.
//
// WHAT NEEDS REAL ROWS HERE.
//   * completing a block opens the next draft of the SAME start and no other
//     start's, skips a cancelled block, leaves an already active one alone, and
//     opens nothing after the last block;
//   * re-dating moves the first draft or active block and every later one by the
//     same days, keeps each block's length and the gaps, leaves completed and
//     cancelled blocks, other starts and other athletes alone, and refuses when
//     nothing would move;
//   * refusals change nothing; who may write is the block authors' list with an
//     active membership; an unreachable block answers null;
//   * W6-FIX-2: that membership is read again inside each click's transaction,
//     after the plan locks, so one turned off while a click waits gets no write;
//   * one audit row each, field names only.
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

import { Client, Pool } from 'pg';

let activeClient: Client | null = null;
let activeDatabase = '';
let PG_PORT: number;
// W6-FIX: when set, the next plan read outside a transaction returns its rows
// and then waits on this before handing them back, so a test can hold one
// click with a stale picture of the plan while another click runs.
let mockPauseAfterPlanRead: (() => Promise<void>) | null = null;
// W6-FIX: pool queries made while a transaction of this module is open. Each
// one is a second connection held up by the first; ten clicks at once could
// then hold the whole pool and wait forever.
let mockOpenTransactions = 0;
const mockPoolQueriesInsideTransaction: string[] = [];
// W6-FIX: when set, './db' runs on this real, small pool exactly as the app's
// db.ts does (query on the pool, a transaction on a checked-out client), so a
// test can show that N+1 clicks on a pool of N connections all finish.
let mockPool: Pool | null = null;

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (mockPool) return (await mockPool.query(text, params)).rows;
    if (!activeClient) throw new Error('test bug: no active embedded client');
    if (mockOpenTransactions > 0) mockPoolQueriesInsideTransaction.push(text);
    const result = await activeClient.query(text, params);
    if (mockPauseAfterPlanRead && text.includes('row_number() over')) {
      const pause = mockPauseAfterPlanRead;
      mockPauseAfterPlanRead = null;
      await pause();
    }
    return result.rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (mockPool) return (await mockPool.query(text, params)).rows[0] ?? null;
    if (!activeClient) throw new Error('test bug: no active embedded client');
    if (mockOpenTransactions > 0) mockPoolQueriesInsideTransaction.push(text);
    const result = await activeClient.query(text, params);
    return result.rows[0] ?? null;
  }),
  // A real, separate connection per transaction.
  withTransaction: jest.fn(async (fn: (client: Client) => Promise<unknown>) => {
    if (mockPool) {
      const pooled = await mockPool.connect();
      try {
        await pooled.query('BEGIN');
        const value = await fn(pooled as unknown as Client);
        await pooled.query('COMMIT');
        return value;
      } catch (error) {
        await pooled.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        pooled.release();
      }
    }
    const tx = new Client({
      connectionString: `postgres://postgres:postgres@localhost:${PG_PORT}/${activeDatabase}`,
    });
    await tx.connect();
    mockOpenTransactions += 1;
    try {
      await tx.query('BEGIN');
      const value = await fn(tx);
      await tx.query('COMMIT');
      return value;
    } catch (error) {
      await tx.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      mockOpenTransactions -= 1;
      await tx.end();
    }
  }),
}));


import { gymDayIso } from '@/src/lib/gymTime';

import type { ActorIdentity } from './access';
import { completeBlockAndOpenNext, redateRestFromToday } from './athletePlanAdvance';
import type { PilotRole } from './contracts';
import { ForbiddenError, ValidationError } from './errors';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-plan-advance-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-adv';
const OTHER_ORG_ID = 'org-adv-elsewhere';
const ADMIN_ID = 'acct-adv-admin';
const COACH_ID = 'acct-adv-coach';
const LAPSED_COACH_ID = 'acct-adv-lapsed';
const OTHER_COACH_ID = 'acct-adv-other-coach';
const ATHLETE_ACCOUNT_ID = 'acct-adv-athlete';
const ATHLETE_ID = 'ath-adv-1';
const ATHLETE_2_ID = 'ath-adv-2';
const OTHER_ORG_ATHLETE_ID = 'ath-adv-other';

const PLAN = 'trk_00000000000001';
const TB = ['trb_00000000000001', 'trb_00000000000002', 'trb_00000000000003', 'trb_00000000000004'];
const OTHER_ORG_PLAN = 'trk_00000000000009';
const OTHER_ORG_TB = 'trb_00000000000009';
const EMPHASIS = 'Foundation build, stance and balance.';

function actorFor(accountId: string, role: PilotRole, organizationId = ORG_ID, athleteId: string | null = null): ActorIdentity {
  return { accountId, role, organizationId, athleteId };
}

const ADMIN = actorFor(ADMIN_ID, 'organization_admin');
const COACH = actorFor(COACH_ID, 'coach');
const LAPSED_COACH = actorFor(LAPSED_COACH_ID, 'coach');
const ATHLETE = actorFor(ATHLETE_ACCOUNT_ID, 'athlete', ORG_ID, ATHLETE_ID);
const OTHER_COACH = actorFor(OTHER_COACH_ID, 'coach', OTHER_ORG_ID);

const TODAY = gymDayIso() as string;

/** A calendar day `offset` days from today, as YYYY-MM-DD. */
function day(offset: number): string {
  const [y, m, d] = TODAY.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + offset)).toISOString().slice(0, 10);
}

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


async function insertBlock(
  client: Client,
  blockId: string,
  options: { athleteId?: string; source?: string | null; status?: string; startsOn?: string; endsOn?: string; organizationId?: string } = {},
) {
  const organizationId = options.organizationId ?? ORG_ID;
  await client.query(
    `insert into pilot.athlete_development_blocks
       (organization_id, block_id, athlete_id, title, training_emphasis, starts_on, ends_on, status,
        created_by_account_id, source_track_block_id)
     values ($1, $2, $3, 'Week', $4, $5::date, $6::date, $7, $8, $9)`,
    [
      organizationId,
      blockId,
      options.athleteId ?? ATHLETE_ID,
      EMPHASIS,
      options.startsOn ?? day(0),
      options.endsOn ?? day(6),
      options.status ?? 'draft',
      organizationId === ORG_ID ? COACH_ID : OTHER_COACH_ID,
      options.source === undefined ? TB[0] : options.source,
    ],
  );
}

/**
 * A block of a start the way TRK-1's follow-up writes one: every block of one start carries the
 * same start id and the same written time (one transaction), `hour` hours into 2026.
 */
async function insertStartBlock(
  client: Client,
  blockId: string,
  options: { source: string; status: string; startId: string; hour: number; startsOn?: string; endsOn?: string },
) {
  await client.query(
    `insert into pilot.athlete_development_blocks
       (organization_id, block_id, athlete_id, title, training_emphasis, starts_on, ends_on, status,
        created_by_account_id, source_track_block_id, start_id, created_at)
     values ($1, $2, $3, 'Week', $4, $5::date, $6::date, $7, $8, $9, $10::uuid,
             timestamptz '2026-01-01T00:00:00Z' + make_interval(hours => $11))`,
    [ORG_ID, blockId, ATHLETE_ID, EMPHASIS, options.startsOn ?? day(0), options.endsOn ?? day(6), options.status,
      COACH_ID, options.source, options.startId, options.hour],
  );
}

const START_1 = '00000000-0000-4000-8000-0000000000a1';
const START_2 = '00000000-0000-4000-8000-0000000000a2';

/** One plan of four blocks and an empty gym; each test writes the development blocks it needs. */
async function database(name: string): Promise<Client> {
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
       values ($1, $2, 'Plan Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())
       on conflict do nothing`,
      [org, athleteId, coachId],
    );
  }
  for (const [org, trackId, blocks] of [
    [ORG_ID, PLAN, TB],
    [OTHER_ORG_ID, OTHER_ORG_PLAN, [OTHER_ORG_TB]],
  ] as const) {
    await client.query(
      `insert into pilot.training_tracks (organization_id, track_id, lineage_id, name, lane, status)
       values ($1, $2, $2, 'Test plan', 'standard', 'OBSERVED')`,
      [org, trackId],
    );
    for (const [index, trackBlockId] of blocks.entries()) {
      await client.query(
        `insert into pilot.track_blocks
           (organization_id, track_block_id, block_lineage_id, track_id, block_order, title, weeks, status)
         values ($1, $2, $2, $3, $4, $5, 1, 'OBSERVED')`,
        [org, trackBlockId, trackId, index + 1, `Week ${index + 1}`],
      );
    }
  }
  activeClient = client;
  activeDatabase = name;
  return client;
}

async function statuses(client: Client, ...ids: string[]): Promise<Record<string, string>> {
  const result = await client.query(
    `select block_id, status from pilot.athlete_development_blocks where organization_id = $1 and block_id = any($2::text[])`,
    [ORG_ID, ids],
  );
  return Object.fromEntries(result.rows.map((row) => [row.block_id, row.status]));
}

async function windows(client: Client, ...ids: string[]): Promise<Record<string, [string, string]>> {
  const result = await client.query(
    `select block_id, starts_on::text as s, ends_on::text as e from pilot.athlete_development_blocks
      where organization_id = $1 and block_id = any($2::text[])`,
    [ORG_ID, ids],
  );
  return Object.fromEntries(result.rows.map((row) => [row.block_id, [row.s, row.e]]));
}

async function auditRows(client: Client) {
  const result = await client.query(
    `select event_type, entity_id, actor_account_id, details::text as details
       from pilot.audit_events where entity_type = 'athlete_development_block' order by audit_id`,
  );
  return result.rows;
}

/** A plan of four blocks for the first athlete: b1..b4 in plan order, with the statuses given. */
async function plan(client: Client, states: string[], windowsOf: Array<[string, string]> = []) {
  for (const [index, status] of states.entries()) {
    await insertBlock(client, `b${index + 1}`, {
      source: TB[index],
      status,
      startsOn: windowsOf[index]?.[0],
      endsOn: windowsOf[index]?.[1],
    });
  }
}

/** Turns the coach's write membership off, as an admin would, on its own committed statement. */
async function turnOffCoachMembership(client: Client) {
  await client.query(
    `update pilot.organization_memberships set active_flag = false where account_id = $1 and organization_id = $2`,
    [COACH_ID, ORG_ID],
  );
}

/** Waits until some connection to this database is blocked on a row lock (the click, past its pre-check). */
async function untilBlockedOnLock(client: Client): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const waiting = await client.query(
      `select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and pid <> pg_backend_pid()`,
    );
    if (waiting.rowCount) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('test bug: the click never waited on the plan lock');
}

/**
 * Starts `click` while `holder` keeps a plan block locked, waits until the click
 * is blocked on that lock (so its membership pre-check has already passed: it
 * runs before the transaction), turns the coach's membership off, then lets
 * the click go.
 */
async function clickWhileMembershipTurnsOff<T>(client: Client, holder: Client, click: () => Promise<T>): Promise<{ waiting: Promise<T> }> {
  await holder.connect();
  await holder.query('begin');
  await holder.query(`select 1 from pilot.athlete_development_blocks where organization_id = $1 and block_id = 'b1' for update`, [ORG_ID]);
  const waiting = click();
  let settled = false;
  void waiting.then(() => { settled = true; }, () => { settled = true; });
  await untilBlockedOnLock(client);
  expect(settled).toBe(false);
  await turnOffCoachMembership(client);
  await holder.query('commit');
  // Wrapped: an async function returning the promise itself would wait for it.
  return { waiting };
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

describe('Complete this block and open the next', () => {
  test('completes the block and opens the next draft of the same plan; the audit row names a field and no value', async () => {
    const client = await database('pp_adv_open');
    try {
      await plan(client, ['active', 'draft', 'draft', 'draft']);
      const result = await completeBlockAndOpenNext(COACH, 'b1');
      expect(result?.completed).toMatchObject({ block_id: 'b1', status: 'completed' });
      expect(result?.opened).toMatchObject({ block_id: 'b2', status: 'active' });
      expect(await statuses(client, 'b1', 'b2', 'b3', 'b4')).toEqual({ b1: 'completed', b2: 'active', b3: 'draft', b4: 'draft' });
      const audit = await auditRows(client);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ event_type: 'update', entity_id: 'b1', actor_account_id: COACH_ID });
      expect(JSON.parse(audit[0].details)).toEqual({ athlete_id: ATHLETE_ID, action: 'complete_block_open_next', fields: ['status'] });
    } finally {
      await client.end();
    }
  });

  test('an admin may; nothing opens after the last block; a cancelled next block is skipped', async () => {
    const client = await database('pp_adv_edges');
    try {
      await plan(client, ['active', 'cancelled', 'draft', 'active']);
      const skipping = await completeBlockAndOpenNext(ADMIN, 'b1');
      expect(skipping?.opened).toMatchObject({ block_id: 'b3', status: 'active' });
      expect((await statuses(client, 'b2')).b2).toBe('cancelled');
      const last = await completeBlockAndOpenNext(COACH, 'b4');
      expect(last?.completed.status).toBe('completed');
      expect(last?.opened).toBeNull();
    } finally {
      await client.end();
    }
  });

  test('a next block that is already active or completed is left as it is, and running it twice is safe', async () => {
    const client = await database('pp_adv_idem');
    try {
      await plan(client, ['active', 'active', 'completed', 'draft']);
      const first = await completeBlockAndOpenNext(COACH, 'b1');
      expect(first?.opened).toBeNull();
      expect(await statuses(client, 'b1', 'b2', 'b3', 'b4')).toEqual({ b1: 'completed', b2: 'active', b3: 'completed', b4: 'draft' });
      const again = await completeBlockAndOpenNext(COACH, 'b1');
      expect(again?.completed.status).toBe('completed');
      expect((await statuses(client, 'b2')).b2).toBe('active');
    } finally {
      await client.end();
    }
  });

  test('two starts of the same plan: completing one never opens the other, and another athlete is untouched', async () => {
    const client = await database('pp_adv_starts');
    try {
      await insertBlock(client, 's1-b1', { source: TB[0], status: 'active' });
      await insertBlock(client, 's1-b2', { source: TB[1], status: 'draft' });
      await insertBlock(client, 's2-b1', { source: TB[0], status: 'active' });
      await insertBlock(client, 's2-b2', { source: TB[1], status: 'draft' });
      await insertBlock(client, 'a2-b1', { source: TB[0], status: 'active', athleteId: ATHLETE_2_ID });
      await insertBlock(client, 'a2-b2', { source: TB[1], status: 'draft', athleteId: ATHLETE_2_ID });
      const result = await completeBlockAndOpenNext(COACH, 's2-b1');
      expect(result?.opened?.block_id).toBe('s2-b2');
      expect(await statuses(client, 's1-b1', 's1-b2', 's2-b1', 's2-b2', 'a2-b1', 'a2-b2')).toEqual({
        's1-b1': 'active', 's1-b2': 'draft', 's2-b1': 'completed', 's2-b2': 'active', 'a2-b1': 'active', 'a2-b2': 'draft',
      });
    } finally {
      await client.end();
    }
  });

  test('TRK-1 follow-up: deleting an earlier start\'s first block does not pull a later start\'s blocks into it', async () => {
    const client = await database('pp_adv_start_id');
    try {
      await insertStartBlock(client, 's1-b1', { source: TB[0], status: 'completed', startId: START_1, hour: 1 });
      await insertStartBlock(client, 's1-b2', { source: TB[1], status: 'active', startId: START_1, hour: 1 });
      await insertStartBlock(client, 's2-b1', { source: TB[0], status: 'active', startId: START_2, hour: 2 });
      await insertStartBlock(client, 's2-b2', { source: TB[1], status: 'draft', startId: START_2, hour: 2 });
      // Counted per plan block, s2-b1 would now be the first block one and read as start 1 beside s1-b2.
      await client.query(`delete from pilot.athlete_development_blocks where block_id = 's1-b1'`);
      const result = await completeBlockAndOpenNext(COACH, 's2-b1');
      expect(result?.opened?.block_id).toBe('s2-b2');
      expect(await statuses(client, 's1-b2', 's2-b1', 's2-b2')).toEqual({
        's1-b2': 'active', 's2-b1': 'completed', 's2-b2': 'active',
      });
    } finally {
      await client.end();
    }
  });

  test('refusals change nothing: a cancelled block, a block not from a plan, an athlete, a lapsed coach', async () => {
    const client = await database('pp_adv_refuse');
    try {
      await plan(client, ['cancelled', 'draft', 'draft', 'draft']);
      await insertBlock(client, 'manual', { source: null, status: 'active' });
      await expect(completeBlockAndOpenNext(COACH, 'b1')).rejects.toMatchObject({ code: 'BLOCK_CANCELLED' });
      await expect(completeBlockAndOpenNext(COACH, 'manual')).rejects.toMatchObject({ code: 'BLOCK_NOT_FROM_PLAN' });
      await expect(completeBlockAndOpenNext(COACH, ' ')).rejects.toBeInstanceOf(ValidationError);
      await expect(completeBlockAndOpenNext(ATHLETE, 'b2')).rejects.toBeInstanceOf(ForbiddenError);
      await expect(completeBlockAndOpenNext(LAPSED_COACH, 'b2')).rejects.toBeInstanceOf(ForbiddenError);
      expect(await statuses(client, 'b1', 'b2', 'manual')).toEqual({ b1: 'cancelled', b2: 'draft', manual: 'active' });
      expect(await auditRows(client)).toHaveLength(0);
    } finally {
      await client.end();
    }
  });

  test('W6-FIX #2276:132: a click that read the plan before another click completed the next block does not set it back to active', async () => {
    const client = await database('pp_adv_stale');
    try {
      await plan(client, ['active', 'draft', 'draft', 'draft']);
      // The first click (complete b1) reads the plan while b2 is still a draft, and is held there.
      let release!: () => void;
      let reached!: () => void;
      const atPause = new Promise<void>((resolve) => { reached = resolve; });
      mockPauseAfterPlanRead = () => { reached(); return new Promise<void>((resolve) => { release = resolve; }); };
      const first = completeBlockAndOpenNext(COACH, 'b1');
      await atPause;
      // Meanwhile another click completes b2 and opens b3.
      const second = await completeBlockAndOpenNext(COACH, 'b2');
      expect(second?.opened?.block_id).toBe('b3');
      release();
      const result = await first;
      // b2 stays completed: the first click works from the plan as it is now, not as it read it.
      expect(result?.opened).toBeNull();
      expect(await statuses(client, 'b1', 'b2', 'b3', 'b4')).toEqual({ b1: 'completed', b2: 'completed', b3: 'active', b4: 'draft' });
    } finally {
      mockPauseAfterPlanRead = null;
      await client.end();
    }
  });

  test('W6-FIX #2276:132: a status change from the block screens that is still open makes the click wait, and it is not undone', async () => {
    const client = await database('pp_adv_wait');
    const holder = new Client({ connectionString: connectionStringFor('pp_adv_wait') });
    try {
      await plan(client, ['active', 'draft', 'draft', 'draft']);
      // A coach completes b2 from the block screens; that write is still open.
      await holder.connect();
      await holder.query('begin');
      await holder.query(`update pilot.athlete_development_blocks set status = 'completed' where organization_id = $1 and block_id = 'b2'`, [ORG_ID]);
      const waiting = completeBlockAndOpenNext(COACH, 'b1');
      let settled = false;
      void waiting.then(() => { settled = true; }, () => { settled = true; });
      await new Promise((resolve) => setTimeout(resolve, 800));
      expect(settled).toBe(false);
      await holder.query('commit');
      expect((await waiting)?.opened).toBeNull();
      expect(await statuses(client, 'b1', 'b2', 'b3')).toEqual({ b1: 'completed', b2: 'completed', b3: 'draft' });
    } finally {
      await holder.end().catch(() => {});
      await client.end();
    }
  });

  test('W6-FIX #2276:132: neither click borrows a second pool connection while its transaction is open', async () => {
    const client = await database('pp_adv_pool');
    try {
      await plan(client, ['active', 'draft', 'draft', 'draft'], [
        [day(-14), day(-8)], [day(-7), day(-1)], [day(0), day(6)], [day(7), day(13)],
      ]);
      mockPoolQueriesInsideTransaction.length = 0;
      expect((await completeBlockAndOpenNext(COACH, 'b1'))?.opened?.block_id).toBe('b2');
      expect((await redateRestFromToday(COACH, 'b2'))?.blocks.length).toBeGreaterThan(0);
      expect(mockPoolQueriesInsideTransaction).toEqual([]);
      expect(await auditRows(client)).toHaveLength(2);
    } finally {
      await client.end();
    }
  });

  test('W6-FIX #2276:132: four clicks at once on a pool of three connections all finish (no click holds one connection while it waits for another)', async () => {
    const client = await database('pp_adv_pool_size');
    const POOL_SIZE = 3;
    const pool = new Pool({ connectionString: connectionStringFor('pp_adv_pool_size'), max: POOL_SIZE });
    pool.on('error', () => {});
    let outcome: unknown = 'stuck';
    try {
      // POOL_SIZE + 1 starts of the plan, each with an active first block and a draft second one.
      const starts = Array.from({ length: POOL_SIZE + 1 }, (_, index) => `p${index + 1}`);
      for (const start of starts) {
        await insertBlock(client, `${start}-b1`, { source: TB[0], status: 'active' });
        await insertBlock(client, `${start}-b2`, { source: TB[1], status: 'draft' });
      }
      mockPool = pool;
      let timer: NodeJS.Timeout | undefined;
      const stuck = new Promise<'stuck'>((resolve) => { timer = setTimeout(() => resolve('stuck'), 20_000); });
      const all = Promise.all(starts.map((start) => completeBlockAndOpenNext(COACH, `${start}-b1`)));
      outcome = await Promise.race([all, stuck]);
      clearTimeout(timer);
      expect(outcome).not.toBe('stuck');
      expect((outcome as Awaited<typeof all>).map((result) => result?.opened?.block_id)).toEqual(starts.map((start) => `${start}-b2`));
    } finally {
      mockPool = null;
      if (outcome === 'stuck') {
        // A stuck run leaves connections waiting forever: end them so the suite can go on.
        await client.query(
          `select pg_terminate_backend(pid) from pg_stat_activity where datname = 'pp_adv_pool_size' and pid <> pg_backend_pid()`,
        ).catch(() => {});
      } else {
        await pool.end();
      }
      await client.end();
    }
  });

  test('W6-FIX-2 #2292:186: a coach whose membership is turned off while the click waits on the plan lock is refused, and nothing changes', async () => {
    const client = await database('pp_adv_lapse_wait');
    const holder = new Client({ connectionString: connectionStringFor('pp_adv_lapse_wait') });
    try {
      await plan(client, ['active', 'draft', 'draft', 'draft']);
      const { waiting } = await clickWhileMembershipTurnsOff(client, holder, () => completeBlockAndOpenNext(COACH, 'b1'));
      await expect(waiting).rejects.toMatchObject({ code: 'DEVELOPMENT_BLOCK_CREATOR_NOT_PERMITTED' });
      await expect(waiting).rejects.toBeInstanceOf(ForbiddenError);
      expect(await statuses(client, 'b1', 'b2', 'b3', 'b4')).toEqual({ b1: 'active', b2: 'draft', b3: 'draft', b4: 'draft' });
      expect(await auditRows(client)).toHaveLength(0);
    } finally {
      await holder.end().catch(() => {});
      await client.end();
    }
  });

  test('W6-FIX-2 #2292:186: a membership change still open when the click reads it makes the click wait, then refuses it', async () => {
    const client = await database('pp_adv_lapse_open');
    const deactivator = new Client({ connectionString: connectionStringFor('pp_adv_lapse_open') });
    try {
      await plan(client, ['active', 'draft', 'draft', 'draft']);
      // An admin is turning the coach's membership off; that write is not yet committed,
      // so the pre-check outside the transaction still reads it as active.
      await deactivator.connect();
      await deactivator.query('begin');
      await turnOffCoachMembership(deactivator);
      const waiting = completeBlockAndOpenNext(COACH, 'b1');
      let settled = false;
      void waiting.then(() => { settled = true; }, () => { settled = true; });
      await new Promise((resolve) => setTimeout(resolve, 800));
      expect(settled).toBe(false);
      await deactivator.query('commit');
      await expect(waiting).rejects.toMatchObject({ code: 'DEVELOPMENT_BLOCK_CREATOR_NOT_PERMITTED' });
      expect(await statuses(client, 'b1', 'b2')).toEqual({ b1: 'active', b2: 'draft' });
      expect(await auditRows(client)).toHaveLength(0);
    } finally {
      await deactivator.end().catch(() => {});
      await client.end();
    }
  });

  test('another gym\'s block and an unknown block answer null', async () => {
    const client = await database('pp_adv_hidden');
    try {
      await insertBlock(client, 'other', { organizationId: OTHER_ORG_ID, athleteId: OTHER_ORG_ATHLETE_ID, source: OTHER_ORG_TB, status: 'active' });
      await plan(client, ['active', 'draft', 'draft', 'draft']);
      expect(await completeBlockAndOpenNext(COACH, 'other')).toBeNull();
      expect(await completeBlockAndOpenNext(COACH, 'nope')).toBeNull();
      expect(await completeBlockAndOpenNext(OTHER_COACH, 'b1')).toBeNull();
      expect(await statuses(client, 'b1', 'b2')).toEqual({ b1: 'active', b2: 'draft' });
    } finally {
      await client.end();
    }
  });
});

describe('Re-date the rest from today', () => {
  test('the first remaining block starts today, the rest move by the same days, lengths and gaps kept, finished blocks stay', async () => {
    const client = await database('pp_redate_move');
    try {
      await plan(client, ['completed', 'active', 'cancelled', 'draft'], [
        [day(-30), day(-24)],
        [day(-14), day(-8)],
        [day(-7), day(-1)],
        [day(0), day(6)],
      ]);
      // Any block of the plan names it, a cancelled one included.
      const result = await redateRestFromToday(COACH, 'b3');
      // b2 is the first remaining block: 14 days later. b4 moves by the same 14 days; the cancelled b3 and the completed b1 stay.
      expect(result?.blocks.map((b) => [b.block_id, b.block_order, b.starts_on, b.ends_on])).toEqual([
        ['b2', 2, day(0), day(6)],
        ['b4', 4, day(14), day(20)],
      ]);
      expect(Object.keys(result!)).toEqual(['blocks']);
      expect(Object.keys(result!.blocks[0]).sort()).toEqual(['block_id', 'block_order', 'ends_on', 'starts_on']);
      expect(await windows(client, 'b1', 'b2', 'b3', 'b4')).toEqual({
        b1: [day(-30), day(-24)],
        b2: [day(0), day(6)],
        b3: [day(-7), day(-1)],
        b4: [day(14), day(20)],
      });
      const audit = await auditRows(client);
      expect(audit).toHaveLength(1);
      expect(JSON.parse(audit[0].details)).toEqual({ athlete_id: ATHLETE_ID, action: 'redate_rest_of_plan', fields: ['starts_on', 'ends_on'] });
    } finally {
      await client.end();
    }
  });

  test('another start of the plan and another athlete keep their dates', async () => {
    const client = await database('pp_redate_scope');
    try {
      await insertBlock(client, 's1-b1', { source: TB[0], status: 'active', startsOn: day(-10), endsOn: day(-4) });
      await insertBlock(client, 's1-b2', { source: TB[1], status: 'draft', startsOn: day(-3), endsOn: day(3) });
      await insertBlock(client, 's2-b1', { source: TB[0], status: 'active', startsOn: day(-10), endsOn: day(-4) });
      await insertBlock(client, 'a2-b1', { source: TB[0], status: 'active', athleteId: ATHLETE_2_ID, startsOn: day(-10), endsOn: day(-4) });
      await redateRestFromToday(COACH, 's1-b2');
      expect(await windows(client, 's1-b1', 's1-b2', 's2-b1', 'a2-b1')).toEqual({
        's1-b1': [day(0), day(6)],
        's1-b2': [day(7), day(13)],
        's2-b1': [day(-10), day(-4)],
        'a2-b1': [day(-10), day(-4)],
      });
    } finally {
      await client.end();
    }
  });

  test('TRK-1 follow-up: after an earlier start loses a block, a re-date moves only the later start\'s blocks', async () => {
    const client = await database('pp_redate_start_id');
    try {
      await insertStartBlock(client, 's1-b1', { source: TB[0], status: 'completed', startId: START_1, hour: 1, startsOn: day(-20), endsOn: day(-14) });
      await insertStartBlock(client, 's1-b2', { source: TB[1], status: 'active', startId: START_1, hour: 1, startsOn: day(-13), endsOn: day(-7) });
      await insertStartBlock(client, 's2-b1', { source: TB[0], status: 'active', startId: START_2, hour: 2, startsOn: day(-10), endsOn: day(-4) });
      await insertStartBlock(client, 's2-b2', { source: TB[1], status: 'draft', startId: START_2, hour: 2, startsOn: day(-3), endsOn: day(3) });
      await client.query(`delete from pilot.athlete_development_blocks where block_id = 's1-b1'`);
      await redateRestFromToday(COACH, 's2-b1');
      expect(await windows(client, 's1-b2', 's2-b1', 's2-b2')).toEqual({
        's1-b2': [day(-13), day(-7)],
        's2-b1': [day(0), day(6)],
        's2-b2': [day(7), day(13)],
      });
    } finally {
      await client.end();
    }
  });

  test('nothing moves when the first remaining block already starts today or later, or none is left', async () => {
    const client = await database('pp_redate_nothing');
    try {
      await plan(client, ['completed', 'draft', 'draft', 'draft'], [
        [day(-20), day(-14)],
        [day(0), day(6)],
        [day(7), day(13)],
        [day(14), day(20)],
      ]);
      await expect(redateRestFromToday(COACH, 'b1')).rejects.toMatchObject({ code: 'REDATE_NOTHING_TO_MOVE' });
      await client.query(`update pilot.athlete_development_blocks set status = 'completed' where block_id in ('b2','b3','b4')`);
      await expect(redateRestFromToday(COACH, 'b1')).rejects.toMatchObject({ code: 'REDATE_NOTHING_TO_MOVE' });
      expect(await windows(client, 'b2', 'b3')).toEqual({ b2: [day(0), day(6)], b3: [day(7), day(13)] });
      expect(await auditRows(client)).toHaveLength(0);
    } finally {
      await client.end();
    }
  });

  test('a second re-date that arrives while the first is still open waits for it, reads the moved dates, and is refused: the plan moves once', async () => {
    const client = await database('pp_redate_lock');
    const holder = new Client({ connectionString: connectionStringFor('pp_redate_lock') });
    try {
      await plan(client, ['active', 'draft'], [
        [day(-14), day(-8)],
        [day(-7), day(-1)],
      ]);
      // The first click, held open: it has shifted both blocks by 14 days and not yet committed.
      await holder.connect();
      await holder.query('begin');
      await holder.query(
        `update pilot.athlete_development_blocks set starts_on = starts_on + 14, ends_on = ends_on + 14
          where organization_id = $1 and block_id in ('b1', 'b2')`,
        [ORG_ID],
      );
      // The second click reads the old dates first, then must wait on the first click's row locks.
      const second = redateRestFromToday(COACH, 'b1');
      let settled = false;
      void second.then(() => { settled = true; }, () => { settled = true; });
      await new Promise((resolve) => setTimeout(resolve, 800));
      expect(settled).toBe(false);
      await holder.query('commit');
      // Without the lock it would have applied 14 more days on top: the plan moving twice.
      await expect(second).rejects.toMatchObject({ code: 'REDATE_NOTHING_TO_MOVE' });
      expect(await windows(client, 'b1', 'b2')).toEqual({ b1: [day(0), day(6)], b2: [day(7), day(13)] });
      expect(await auditRows(client)).toHaveLength(0);
    } finally {
      await holder.end().catch(() => {});
      await client.end();
    }
  });

  test('W6-FIX-2 #2292:186: a coach whose membership is turned off while the re-date waits on the plan lock is refused, and no date moves', async () => {
    const client = await database('pp_redate_lapse_wait');
    const holder = new Client({ connectionString: connectionStringFor('pp_redate_lapse_wait') });
    try {
      await plan(client, ['active', 'draft'], [
        [day(-14), day(-8)],
        [day(-7), day(-1)],
      ]);
      const { waiting } = await clickWhileMembershipTurnsOff(client, holder, () => redateRestFromToday(COACH, 'b1'));
      await expect(waiting).rejects.toMatchObject({ code: 'DEVELOPMENT_BLOCK_CREATOR_NOT_PERMITTED' });
      await expect(waiting).rejects.toBeInstanceOf(ForbiddenError);
      expect(await windows(client, 'b1', 'b2')).toEqual({ b1: [day(-14), day(-8)], b2: [day(-7), day(-1)] });
      expect(await auditRows(client)).toHaveLength(0);
    } finally {
      await holder.end().catch(() => {});
      await client.end();
    }
  });

  test('refusals and hidden blocks change nothing', async () => {
    const client = await database('pp_redate_refuse');
    try {
      await plan(client, ['active', 'draft', 'draft', 'draft'], [
        [day(-10), day(-4)],
        [day(-3), day(3)],
        [day(4), day(10)],
        [day(11), day(17)],
      ]);
      await insertBlock(client, 'manual', { source: null, status: 'active' });
      await insertBlock(client, 'other', { organizationId: OTHER_ORG_ID, athleteId: OTHER_ORG_ATHLETE_ID, source: OTHER_ORG_TB, status: 'active', startsOn: day(-10), endsOn: day(-4) });
      await expect(redateRestFromToday(COACH, 'manual')).rejects.toMatchObject({ code: 'BLOCK_NOT_FROM_PLAN' });
      await expect(redateRestFromToday(COACH, '')).rejects.toBeInstanceOf(ValidationError);
      await expect(redateRestFromToday(ATHLETE, 'b1')).rejects.toBeInstanceOf(ForbiddenError);
      await expect(redateRestFromToday(LAPSED_COACH, 'b1')).rejects.toBeInstanceOf(ForbiddenError);
      expect(await redateRestFromToday(COACH, 'other')).toBeNull();
      expect(await redateRestFromToday(COACH, 'nope')).toBeNull();
      expect(await windows(client, 'b1', 'b2', 'b3', 'b4')).toEqual({
        b1: [day(-10), day(-4)], b2: [day(-3), day(3)], b3: [day(4), day(10)], b4: [day(11), day(17)],
      });
      expect(await auditRows(client)).toHaveLength(0);
    } finally {
      await client.end();
    }
  });
});
