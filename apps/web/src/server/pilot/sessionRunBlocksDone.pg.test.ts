// Real PostgreSQL-backed suite for RUNS-1 PR b (REVIEW-3P 26C-F2): which blocks a finished run did.
//
// infra/azure/pilot_slice_postgres_session_run_blocks_done_migration.sql is tested on the schema it
// will meet: the base schema plus every migration ahead of it in the apply workflow's order
// (scripts/lib/full-schema.mjs), then applied THROUGH ITS RUNNER, so the readiness gate runs too.
// The finish is driven through the shipped functions in sessionScriptRuns.ts, inside a real
// transaction (BEGIN / COMMIT / ROLLBACK below), so a refused finish is seen to settle nothing.
//
// What it proves:
// 1. The runner refuses a database where the migration never ran, and one whose block key does not
//    cascade; a re-apply is a no-op.
// 2. A finish with the ticked blocks stores one row each and sets blocks_completed to their number;
//    an empty tick list stores nothing and records 0; without ticks the typed count stands.
// 3. A block of another script, or of another gym, refuses the whole finish: the run stays live
//    and nothing is written. Ticks on a plain session are refused. Ticks and a typed count together
//    are refused.
// 4. A settled run takes no second finish: nothing is written after the first.
// 5. Overwatch check 1 (#2661): the new keys never block a removal. Removing a plan or a run takes
//    the rows with it; a gym removal is already refused by an older key on pilot.accounts, and the
//    refusal is that key's, not the new table's.
// 6. Overwatch check 2 (#2661): a run closed by the idle sweep gets no rows and no invented count.
//
// Spins up the same disposable, local-only embedded Postgres the other suites use. It NEVER
// connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

import { closeIdleSessionRuns, finishSessionScriptRun, keyedSessionScriptRunAction } from './sessionScriptRuns';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

jest.setTimeout(240_000);

let activeClient: Client | null = null;

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows[0] ?? null;
  }),
  // A real transaction on the embedded connection, so a refusal is seen to roll the settle back.
  withTransaction: jest.fn(async (fn: (c: Client) => Promise<unknown>) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    await activeClient.query('BEGIN');
    try {
      const result = await fn(activeClient);
      await activeClient.query('COMMIT');
      return result;
    } catch (error) {
      await activeClient.query('ROLLBACK');
      throw error;
    }
  }),
}));

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-session-run-blocks-done-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-session-run-blocks-done-migration.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_session_run_blocks_done_migration.sql';

const BEFORE = 'ppbf_test_rbd_before';
const AFTER = 'ppbf_test_rbd_after';

const ORG = 'org-rbd-a';
const OTHER_ORG = 'org-rbd-b';
const COACH = 'coach-rbd-a';
const OTHER_COACH = 'coach-rbd-b';
const SCRIPT = 'scr-rbd-1';
const OTHER_SCRIPT = 'scr-rbd-2';
const FOREIGN_SCRIPT = 'scr-rbd-other-gym';
const BLOCKS = ['blk-rbd-1', 'blk-rbd-2', 'blk-rbd-3'];
const OTHER_SCRIPT_BLOCK = 'blk-rbd-other-script';
const FOREIGN_BLOCK = 'blk-rbd-other-gym';
const RUN = 'ssrun-rbd-live';
const PLAIN_RUN = 'ssrun-rbd-plain';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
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

async function cloneOf(template: typeof BEFORE | typeof AFTER): Promise<Client> {
  databaseCount += 1;
  const name = `ppbf_test_rbd_${databaseCount}`;
  await asAdmin(async (admin) => {
    await admin.query(`drop database if exists ${name}`);
    await admin.query(`create database ${name} template ${template}`);
  });
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

/** Two gyms; in the first a plan of three blocks, a second plan, and a live scripted and a live plain run. */
async function seed(client: Client): Promise<void> {
  for (const [org, coach] of [[ORG, COACH], [OTHER_ORG, OTHER_COACH]] as const) {
    await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
    await client.query(`insert into pilot.accounts (account_id, role, organization_id) values ($1, 'coach', $2)`, [coach, org]);
    await client.query(
      `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
       values ($1, 'boxing', 'Boxing', 'striking', 'head_impact') on conflict do nothing`,
      [org],
    );
  }
  for (const [org, script, coach] of [[ORG, SCRIPT, COACH], [ORG, OTHER_SCRIPT, COACH], [OTHER_ORG, FOREIGN_SCRIPT, OTHER_COACH]] as const) {
    await client.query(
      `insert into pilot.session_scripts (organization_id, script_id, lineage_id, version, name, created_by_account_id)
       values ($1, $2, $2, 1, 'Tuesday Technical', $3)`,
      [org, script, coach],
    );
  }
  const blockRows: Array<[string, string, string, number]> = [
    ...BLOCKS.map((id, index) => [ORG, SCRIPT, id, index + 1] as [string, string, string, number]),
    [ORG, OTHER_SCRIPT, OTHER_SCRIPT_BLOCK, 1],
    [OTHER_ORG, FOREIGN_SCRIPT, FOREIGN_BLOCK, 1],
  ];
  for (const [org, script, block, order] of blockRows) {
    await client.query(
      `insert into pilot.session_script_blocks
         (organization_id, block_id, script_id, block_order, start_offset_min, end_offset_min, block_label, what_to_say)
       values ($1, $2, $3, $4, ($4 - 1) * 10, $4 * 10, 'Block ' || $4, 'Say it.')`,
      [org, block, script, order],
    );
  }
  await client.query(
    `insert into pilot.session_script_runs
       (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on,
        run_state, started_at, current_block_id, paused_seconds)
     values ($1, $2, $3, 1, $4, current_date, 'in_progress', now() - interval '20 minutes', $5, 0)`,
    [ORG, RUN, SCRIPT, COACH, BLOCKS[0]],
  );
  await client.query(
    `insert into pilot.session_script_runs
       (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on,
        run_state, started_at, paused_seconds)
     values ($1, $2, null, null, $3, current_date, 'in_progress', now() - interval '20 minutes', 0)`,
    [OTHER_ORG, PLAIN_RUN, OTHER_COACH],
  );
}

async function doneRows(client: Client, runId = RUN): Promise<string[]> {
  const { rows } = await client.query<{ block_id: string }>(
    `select block_id from pilot.session_run_blocks_done where run_id = $1 order by block_id`,
    [runId],
  );
  return rows.map((row) => row.block_id);
}

async function runRow(client: Client, runId = RUN) {
  const { rows } = await client.query<{ run_state: string; blocks_completed: number | null }>(
    `select run_state, blocks_completed from pilot.session_script_runs where run_id = $1`,
    [runId],
  );
  return rows[0];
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
  const baseSchemaFile = helper.BASE_SCHEMA_FILE as string;
  const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
  applyMigrationTransaction = runner.applyMigrationTransaction as typeof applyMigrationTransaction;
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
  const inOrder = await listMigrationFiles(INFRA_DIR);
  const at = inOrder.indexOf(MIGRATION_FILE);
  if (at < 0) throw new Error(`${MIGRATION_FILE} is not in the apply workflow's order`);

  await asAdmin(async (admin) => {
    await admin.query(`drop database if exists ${AFTER}`);
    await admin.query(`drop database if exists ${BEFORE}`);
    await admin.query(`create database ${BEFORE}`);
  });
  const before = new Client({ connectionString: connectionStringFor(BEFORE) });
  await before.connect();
  try {
    await before.query(await fs.readFile(path.join(INFRA_DIR, baseSchemaFile), 'utf8'));
    for (const file of inOrder.slice(0, at)) {
      await before.query('BEGIN');
      await before.query(await fs.readFile(path.join(INFRA_DIR, file), 'utf8'));
      await before.query('COMMIT');
    }
    await seed(before);
  } finally {
    await before.end();
  }

  await asAdmin(async (admin) => {
    await admin.query(`create database ${AFTER} template ${BEFORE}`);
  });
  const after = new Client({ connectionString: connectionStringFor(AFTER) });
  await after.connect();
  try {
    await applyMigrationTransaction(after, migrationSql);
  } finally {
    await after.end();
  }
});

afterAll(async () => {
  if (serverProcess) {
    serverProcess.kill('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

let client: Client;
afterEach(async () => {
  activeClient = null;
  await client?.end().catch(() => {});
});

describe('the runner', () => {
  test('refuses a database where the migration never ran', async () => {
    client = await cloneOf(BEFORE);
    await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/SESSION_RUN_BLOCKS_DONE_NOT_READY: .*table_ready/);
  });

  test('refuses a block key that does not cascade (a row would block a plan removal)', async () => {
    client = await cloneOf(AFTER);
    await client.query(`alter table pilot.session_run_blocks_done drop constraint pilot_session_run_blocks_done_block_fk`);
    await client.query(
      `alter table pilot.session_run_blocks_done add constraint pilot_session_run_blocks_done_block_fk
         foreign key (organization_id, block_id) references pilot.session_script_blocks(organization_id, block_id)`,
    );
    await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(/block_fk_ready/);
  });

  test('a re-apply is a no-op, and the readiness holds under a search_path that names pilot', async () => {
    client = await cloneOf(AFTER);
    await client.query('set search_path to pilot, public');
    await expect(applyMigrationTransaction(client, migrationSql)).resolves.toBeUndefined();
  });
});

describe('the finish records which blocks were done', () => {
  beforeEach(async () => {
    client = await cloneOf(AFTER);
    activeClient = client;
  });

  test('the ticked blocks are stored, one row each, and the count is their number', async () => {
    const run = await finishSessionScriptRun(ORG, COACH, RUN, { runState: 'completed', blocksDone: [BLOCKS[0], BLOCKS[2]] });
    expect(run.blocks_completed).toBe(2);
    expect(await doneRows(client)).toEqual([BLOCKS[0], BLOCKS[2]].sort());
    expect(await runRow(client)).toEqual({ run_state: 'completed', blocks_completed: 2 });
  });

  test('every block unticked stores nothing and records 0, a count the coach stated', async () => {
    await finishSessionScriptRun(ORG, COACH, RUN, { runState: 'abandoned', blocksDone: [] });
    expect(await doneRows(client)).toEqual([]);
    expect(await runRow(client)).toEqual({ run_state: 'abandoned', blocks_completed: 0 });
  });

  test('without ticks the typed count stands, and no rows are written', async () => {
    await finishSessionScriptRun(ORG, COACH, RUN, { runState: 'completed', blocksCompleted: 3 });
    expect(await doneRows(client)).toEqual([]);
    expect((await runRow(client)).blocks_completed).toBe(3);
  });

  test.each([
    ['a block of another plan in this gym', OTHER_SCRIPT_BLOCK],
    ['a block of another gym', FOREIGN_BLOCK],
    ['a block that does not exist', 'blk-none'],
  ])('%s refuses the whole finish: the run stays live and nothing is written', async (_label, stranger) => {
    // The same code and status for all three, so a block of another gym cannot be told from one
    // that does not exist.
    await expect(
      finishSessionScriptRun(ORG, COACH, RUN, { runState: 'completed', blocksDone: [BLOCKS[0], stranger] }),
    ).rejects.toMatchObject({ message: 'SESSION_RUN_BLOCK_NOT_IN_SCRIPT', status: 422 });
    expect(await doneRows(client)).toEqual([]);
    expect(await runRow(client)).toEqual({ run_state: 'in_progress', blocks_completed: null });
  });

  test('ticks and a typed count together are refused; a repeated tick is refused', async () => {
    await expect(
      finishSessionScriptRun(ORG, COACH, RUN, { runState: 'completed', blocksDone: [BLOCKS[0]], blocksCompleted: 1 }),
    ).rejects.toThrow('SESSION_RUN_BLOCKS_DONE_AND_COUNT');
    await expect(
      finishSessionScriptRun(ORG, COACH, RUN, { runState: 'completed', blocksDone: [BLOCKS[0], BLOCKS[0]] }),
    ).rejects.toThrow('SESSION_RUN_BLOCKS_DONE_REPEATED');
    expect(await runRow(client)).toEqual({ run_state: 'in_progress', blocks_completed: null });
  });

  test("another coach's ticks on this run read as a missing run, and write nothing", async () => {
    await expect(
      finishSessionScriptRun(ORG, 'coach-rbd-a-2', RUN, { runState: 'completed', blocksDone: [BLOCKS[0]] }),
    ).rejects.toMatchObject({ message: 'SESSION_RUN_NOT_FOUND', status: 404 });
    expect(await doneRows(client)).toEqual([]);
    expect((await runRow(client)).run_state).toBe('in_progress');
  });

  test('ticks on a plain session are refused, and it stays live', async () => {
    await expect(
      finishSessionScriptRun(OTHER_ORG, OTHER_COACH, PLAIN_RUN, { runState: 'completed', blocksDone: [FOREIGN_BLOCK] }),
    ).rejects.toThrow('SESSION_RUN_HAS_NO_SCRIPT');
    expect(await doneRows(client, PLAIN_RUN)).toEqual([]);
    expect((await runRow(client, PLAIN_RUN)).run_state).toBe('in_progress');
  });

  test('a settled run takes no second finish: nothing is written after the first', async () => {
    await finishSessionScriptRun(ORG, COACH, RUN, { runState: 'completed', blocksDone: [BLOCKS[0]] });
    await expect(
      finishSessionScriptRun(ORG, COACH, RUN, { runState: 'completed', blocksDone: BLOCKS }),
    ).rejects.toThrow();
    expect(await doneRows(client)).toEqual([BLOCKS[0]]);
    expect((await runRow(client)).blocks_completed).toBe(1);
  });

  test('the keyed finish stores the ticks once; its replay writes nothing more', async () => {
    const actor = { organizationId: ORG, accountId: COACH, role: 'coach' as const };
    const asked = { action: 'finish' as const, input: { runState: 'completed' as const, blocksDone: [BLOCKS[1]] } };
    await keyedSessionScriptRunAction(actor, RUN, 'key-rbd-1', asked);
    const replay = await keyedSessionScriptRunAction(actor, RUN, 'key-rbd-1', asked);
    expect(replay.replayed).toBe(true);
    expect(await doneRows(client)).toEqual([BLOCKS[1]]);
    expect((await runRow(client)).blocks_completed).toBe(1);
  });
});

// Overwatch check 1 on #2661: no code deletes a run or a block directly; they leave only when their
// gym's or plan's removal cascades. The new keys cascade, so they never block that removal.
describe('the new keys never block a removal (Overwatch check 1)', () => {
  beforeEach(async () => {
    client = await cloneOf(AFTER);
    activeClient = client;
    await finishSessionScriptRun(ORG, COACH, RUN, { runState: 'completed', blocksDone: BLOCKS });
  });

  test('removing the plan removes its blocks, its runs and their rows', async () => {
    await client.query(`delete from pilot.session_scripts where organization_id = $1 and script_id = $2`, [ORG, SCRIPT]);
    expect(await doneRows(client)).toEqual([]);
  });

  test('removing the run takes its rows (the run key cascades)', async () => {
    await client.query(`delete from pilot.session_script_runs where organization_id = $1 and run_id = $2`, [ORG, RUN]);
    expect(await doneRows(client)).toEqual([]);
  });

  test('a gym removal is refused today by an older key on accounts, never by the new table', async () => {
    // Recorded, not changed: pilot.accounts' organization key does not cascade, so a gym with
    // accounts cannot be removed at all. The refusal names that key; the new table's keys cascade.
    await expect(
      client.query(`delete from pilot.organizations where organization_id = $1`, [ORG]),
    ).rejects.toThrow(/accounts_organization_id_fkey/);
    const { rows } = await client.query<{ confdeltype: string }>(
      `select confdeltype from pg_constraint where conrelid = 'pilot.session_run_blocks_done'::regclass and contype = 'f'`,
    );
    expect(rows.map((row) => row.confdeltype)).toEqual(['c', 'c', 'c']);
  });
});

// Overwatch check 2 on #2661 (AUTOCLOSE-1, #2652): a run nobody finished, closed by the idle sweep,
// gets no rows and no invented count.
describe('a run closed by the idle sweep records no blocks (Overwatch check 2)', () => {
  test('the sweep settles it with no rows and blocks_completed left unstated', async () => {
    client = await cloneOf(AFTER);
    activeClient = client;
    await client.query(`update pilot.session_script_runs set started_at = now() - interval '2 days' where run_id = $1`, [RUN]);
    await closeIdleSessionRuns(ORG, { now: new Date(), idleLimitSeconds: 60 });
    expect(await runRow(client)).toEqual({ run_state: 'abandoned', blocks_completed: null });
    expect(await doneRows(client)).toEqual([]);
  });
});
