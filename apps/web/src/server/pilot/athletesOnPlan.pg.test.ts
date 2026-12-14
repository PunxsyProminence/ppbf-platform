// Real PostgreSQL-backed test for "Athletes on this plan" (lane W6-TRK, TRK-7b):
// the real listAthletesOnPlan and the real access.ts executing their real SQL
// against a database built from the whole schema (scripts/lib/full-schema.mjs),
// with './db' routed into the embedded server.
//
// WHAT NEEDS REAL ROWS HERE.
//   * an athlete started on the plan is listed once however many starts and
//     blocks they have, with the latest day any of their marks was made;
//   * an athlete started on another plan, in another gym, or soft-deleted is not;
//   * the shape is exactly id, name and last-marked day, ordered by name and not
//     by progress, and carries no count, percent or lateness;
//   * who may read is the block authors' list with an active membership.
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


import { gymDayIso } from '@/src/lib/gymTime';

import type { ActorIdentity } from './access';
import { listAthletesOnPlan } from './athletesOnPlan';
import type { PilotRole } from './contracts';
import { ForbiddenError } from './errors';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athletes-on-plan-pg-test-${Date.now()}`);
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

async function mark(client: Client, blockId: string, sessionId: string, markedOn: string) {
  await client.query(
    `insert into pilot.athlete_track_session_progress
       (organization_id, block_id, block_session_id, state, marked_on, marked_by_account_id)
     values ($1, $2, $3, 'done', $4::date, $5)`,
    [ORG_ID, blockId, sessionId, markedOn, COACH_ID],
  );
}

async function session(client: Client, sessionId: string, blockOrder: number, ordinal: number) {
  await client.query(
    `insert into pilot.track_block_sessions
       (organization_id, block_session_id, track_id, block_order, ordinal, week, day, template_lineage_id)
     values ($1, $2, $3, $4, $5, $4, 'Monday', 'wtp_00000000000001')`,
    [ORG_ID, sessionId, PLAN, blockOrder, ordinal],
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

describe('Athletes on this plan', () => {
  test('lists each athlete started on the plan once, with the latest day marked, by name, in the exact shape', async () => {
    const client = await database('pp_onplan_list');
    try {
      await client.query(`update pilot.athletes set full_name = 'Beta Athlete' where athlete_id = $1`, [ATHLETE_ID]);
      await client.query(`update pilot.athletes set full_name = 'Alpha Athlete' where athlete_id = $1`, [ATHLETE_2_ID]);
      await session(client, 'tbs_00000000000001', 1, 1);
      await session(client, 'tbs_00000000000002', 1, 2);
      // Beta: two starts of the plan, marks on both; Alpha: one start, no marks.
      await insertBlock(client, 'b-beta-1', { source: TB[0], status: 'active' });
      await insertBlock(client, 'b-beta-2', { source: TB[1], status: 'draft' });
      await insertBlock(client, 'b-beta-again', { source: TB[0], status: 'active' });
      await insertBlock(client, 'b-alpha', { source: TB[0], status: 'active', athleteId: ATHLETE_2_ID });
      await mark(client, 'b-beta-1', 'tbs_00000000000001', day(-3));
      await mark(client, 'b-beta-again', 'tbs_00000000000002', day(-1));
      const list = await listAthletesOnPlan(COACH, PLAN);
      // By name, not by how far along anyone is.
      expect(list).toEqual([
        { athlete_id: ATHLETE_2_ID, full_name: 'Alpha Athlete', last_marked_on: null },
        { athlete_id: ATHLETE_ID, full_name: 'Beta Athlete', last_marked_on: day(-1) },
      ]);
      for (const entry of list) expect(Object.keys(entry).sort()).toEqual(['athlete_id', 'full_name', 'last_marked_on']);
      expect(JSON.stringify(list)).not.toMatch(/\b(behind|late|overdue|percent|remaining|total|count)\b|%/i);
      expect(await listAthletesOnPlan(ADMIN, PLAN)).toHaveLength(2);
    } finally {
      await client.end();
    }
  });

  test('another plan, another gym and a soft-deleted athlete are not listed; a plan nobody started is empty', async () => {
    const client = await database('pp_onplan_scope');
    try {
      await insertBlock(client, 'b-1', { source: TB[0], status: 'active' });
      await insertBlock(client, 'b-gone', { source: TB[0], status: 'active', athleteId: ATHLETE_2_ID });
      await client.query(`update pilot.athletes set deleted_at = now() where athlete_id = $1`, [ATHLETE_2_ID]);
      await insertBlock(client, 'b-other-gym', { organizationId: OTHER_ORG_ID, athleteId: OTHER_ORG_ATHLETE_ID, source: OTHER_ORG_TB, status: 'active' });
      expect((await listAthletesOnPlan(COACH, PLAN)).map((a) => a.athlete_id)).toEqual([ATHLETE_ID]);
      // The other gym's plan is not visible from this gym, and this gym's plan is not visible from the other.
      expect(await listAthletesOnPlan(COACH, OTHER_ORG_PLAN)).toEqual([]);
      expect((await listAthletesOnPlan(OTHER_COACH, OTHER_ORG_PLAN)).map((a) => a.athlete_id)).toEqual([OTHER_ORG_ATHLETE_ID]);
      expect(await listAthletesOnPlan(OTHER_COACH, PLAN)).toEqual([]);
      expect(await listAthletesOnPlan(COACH, 'trk_nobody')).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test('a plan re-imported as a new version still lists the athletes started on the older version', async () => {
    const client = await database('pp_onplan_version');
    try {
      await insertBlock(client, 'b-1', { source: TB[0], status: 'active' });
      await client.query(`update pilot.training_tracks set superseded_at = now(), active = false where organization_id = $1 and track_id = $2`, [ORG_ID, PLAN]);
      await client.query(
        `insert into pilot.training_tracks (organization_id, track_id, lineage_id, name, lane, status, version)
         values ($1, 'trk_00000000000011', $2, 'Test plan', 'standard', 'OBSERVED', 2)`,
        [ORG_ID, PLAN],
      );
      // The Class plans screen names the current version; the start was made on the first.
      expect((await listAthletesOnPlan(COACH, 'trk_00000000000011')).map((a) => a.athlete_id)).toEqual([ATHLETE_ID]);
      expect((await listAthletesOnPlan(COACH, PLAN)).map((a) => a.athlete_id)).toEqual([ATHLETE_ID]);
    } finally {
      await client.end();
    }
  });

  test('only block authors with an active membership may read it', async () => {
    const client = await database('pp_onplan_who');
    try {
      await insertBlock(client, 'b-1', { source: TB[0], status: 'active' });
      await expect(listAthletesOnPlan(ATHLETE, PLAN)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(listAthletesOnPlan(LAPSED_COACH, PLAN)).rejects.toBeInstanceOf(ForbiddenError);
      expect(await listAthletesOnPlan(COACH, PLAN)).toHaveLength(1);
    } finally {
      await client.end();
    }
  });
});
