// Real PostgreSQL-backed suite for the session run lifecycle: the columns and guards added by
// pilot_slice_postgres_session_run_state_migration.sql, and the write path in sessionScriptRuns.ts.
//
// LEADS WITH A NEGATIVE CONTROL in beforeAll: before the migration is applied, selecting run_state
// is an error. That is the state every environment is in right now, and proving it first means
// everything below tests the migration rather than something that was always true.
//
// The migration is applied THROUGH ITS OWN RUNNER, so the runner's readiness gate is exercised as
// well -- if the gate is wrong about what the migration produces, beforeAll throws.
//
// What needs proving here, none of which a unit test or a reading of the SQL can establish:
//
// 1. Each of the five check constraints actually rejects. A constraint that failed to attach looks
//    identical to one that is holding until something tries to violate it.
// 2. pilot_ssrun_one_live_per_coach really is unique per coach and NOT global -- a second coach on
//    the same floor must be able to run their own class at the same time.
// 3. Rows written before the migration keep NULL run_state. A default would silently relabel a
//    post-hoc record as a live or completed session.
// 4. The database's own pause arithmetic. resumeSessionScriptRun banks elapsed pause time using
//    now() inside SQL, so only real Postgres can prove it accumulates across repeated pauses.
// 5. The two invariants the database cannot hold: a cursor from another script is refused, and
//    another coach's run is indistinguishable from a missing one.
// 6. A repeated run action changes nothing (W4 item 7, the retry queue): cursor, pause, resume and
//    Show on TV sent twice leave the row as the first left it; a second finish is refused 409.
//
// Spins up the same disposable, local-only embedded Postgres the other migration suites use. It
// NEVER connects to production or staging.
import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

import {
  SessionScriptRunError,
  finishSessionScriptRun,
  getLiveRunForCoach,
  listSettledRunsForScript,
  moveSessionScriptRunCursor,
  pauseSessionScriptRun,
  resumeSessionScriptRun,
  setSessionScriptRunShowOnWall,
  startSessionScriptRun,
} from './sessionScriptRuns';

jest.setTimeout(180_000);

let activeClient: Client | null = null;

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
  // startSessionScriptRun runs in a transaction. The embedded client IS the connection here, so
  // this hands it straight through -- the point is that the module's own BEGIN/COMMIT path is the
  // one exercised, not a substitute.
  withTransaction: jest.fn(async (fn: (c: Client) => Promise<unknown>) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return fn(activeClient);
  }),
}));

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-session-run-state-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_session_scripts_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-session-scripts-migration.mjs',
);
// The suite under test. Applied SECOND, because it alters the table the first one creates.
const RUN_STATE_MIGRATION_FILE = 'pilot_slice_postgres_session_run_state_migration.sql';
const RUN_STATE_RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-session-run-state-migration.mjs',
);
let runStateMigrationSql: string;
let applyRunStateMigration: (c: Client, sql: string) => Promise<void>;
// The coach's "Show on TV" switch. Applied THIRD: it alters the same table and its check reads
// run_state, so it needs the run-state migration first.
const SHOW_ON_WALL_MIGRATION_FILE = 'pilot_slice_postgres_session_run_show_on_wall_migration.sql';
const SHOW_ON_WALL_RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-session-run-show-on-wall-migration.mjs',
);
let showOnWallMigrationSql: string;
let applyShowOnWallMigration: (c: Client, sql: string) => Promise<void>;
// Issue #1523: the plain-session migration (script_id nullable), applied after show-on-wall.
const PLAIN_MIGRATION_FILE = 'pilot_slice_postgres_session_run_plain_migration.sql';
const PLAIN_RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-session-run-plain-migration.mjs');
// Read in beforeAll, right after the migration: beforeEach clears the runs table before any test.
let preMigrationRunShowOnWall: unknown;

const ORG_A = 'org-ss-a';
const ORG_B = 'org-ss-b';
const COACH_A = 'acct-ss-coach-a';
const COACH_B = 'acct-ss-coach-b';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
// pilot.session_script_blocks carries an FK to pilot.drill_library, so folder
// 01's migration is a genuine prerequisite -- this mirrors the dependency
// APPLY_ORDER.md records, and the migration fails outright without it.
let prerequisiteSchemaSql: string[];
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
let client: Client;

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
      if (address === null || typeof address === 'string') {
        reject(new Error('Could not determine a free port'));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

// NOTE: the bootstrap above is shared with sessionScripts.pg.test.ts. Its insertScript/insertBlock
// helpers were removed here rather than left unused -- this suite seeds through seedScript below,
// which also satisfies pilot_ssb_content, and two ways to insert the same fixture is how the two
// suites would drift apart.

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

  prerequisiteSchemaSql = await Promise.all(
    ['pilot_slice_postgres.sql', 'pilot_slice_postgres_drill_library_v3_migration.sql']
      .map((file) => fs.readFile(path.join(INFRA_DIR, file), 'utf8')),
  );
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
  runStateMigrationSql = await fs.readFile(path.join(INFRA_DIR, RUN_STATE_MIGRATION_FILE), 'utf8');
  showOnWallMigrationSql = await fs.readFile(path.join(INFRA_DIR, SHOW_ON_WALL_MIGRATION_FILE), 'utf8');

  const runnerModule = await nativeDynamicImport(pathToFileURL(MIGRATION_RUNNER_PATH).href);
  applyMigrationTransaction = runnerModule.applyMigrationTransaction as (
    c: Client,
    sql: string,
  ) => Promise<void>;

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query('drop database if exists ppbf_test_session_run_state');
  await admin.query('create database ppbf_test_session_run_state');
  await admin.end();

  client = new Client({ connectionString: connectionStringFor('ppbf_test_session_run_state') });
  await client.connect();
  for (const sql of prerequisiteSchemaSql) {
    await client.query(sql);
  }
  await applyMigrationTransaction(client, migrationSql);

  // NEGATIVE CONTROL. Before the run-state migration the columns do not exist -- which is the
  // state every environment is in right now. Proving that first means the assertions below are
  // testing the migration rather than something that was always true.
  await expect(
    client.query('select run_state from pilot.session_script_runs'),
  ).rejects.toThrow(/run_state/);

  const runStateRunner = await nativeDynamicImport(pathToFileURL(RUN_STATE_RUNNER_PATH).href);
  applyRunStateMigration = runStateRunner.applyMigrationTransaction as (
    c: Client,
    sql: string,
  ) => Promise<void>;
  // Applied through its own runner, so the runner's readiness gate is exercised too: if the gate
  // is wrong about what the migration produces, this throws.
  await applyRunStateMigration(client, runStateMigrationSql);

  // A live run written BEFORE the show-on-wall migration, so the suite proves the migration lands
  // an existing row off the TV rather than relying only on rows created after the default exists.
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ('org-ss-premigration','org-ss-premigration','active')`,
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ('acct-pre','coach','org-ss-premigration','microsoft')`,
  );
  await client.query(
    `insert into pilot.session_scripts
       (organization_id, script_id, lineage_id, version, name, created_by_account_id)
     values ('org-ss-premigration','scr-pre','scr-pre',1,'scr-pre','acct-pre')`,
  );
  await client.query(
    `insert into pilot.session_script_blocks
       (organization_id, block_id, script_id, block_order,
        start_offset_min, end_offset_min, block_label, what_to_say)
     values ('org-ss-premigration','blk-pre','scr-pre',1,0,10,'block 1','cue')`,
  );
  await client.query(
    `insert into pilot.session_script_runs
       (organization_id, run_id, script_id, script_version, delivered_by_account_id,
        delivered_on, run_state, started_at, current_block_id, paused_seconds)
     values ('org-ss-premigration','run-pre','scr-pre',1,'acct-pre',current_date,
             'in_progress', now(), 'blk-pre', 0)`,
  );

  // NEGATIVE CONTROL for the show-on-wall migration: the column does not exist before it.
  await expect(
    client.query('select show_on_wall from pilot.session_script_runs'),
  ).rejects.toThrow(/show_on_wall/);

  const showOnWallRunner = await nativeDynamicImport(pathToFileURL(SHOW_ON_WALL_RUNNER_PATH).href);
  applyShowOnWallMigration = showOnWallRunner.applyMigrationTransaction as (
    c: Client,
    sql: string,
  ) => Promise<void>;
  await applyShowOnWallMigration(client, showOnWallMigrationSql);
  preMigrationRunShowOnWall = (
    await client.query(`select show_on_wall from pilot.session_script_runs where run_id = 'run-pre'`)
  ).rows[0]?.show_on_wall;
  // Idempotent: a second application (a rebuild, or a re-dispatched `all`) passes its own gate.
  await applyShowOnWallMigration(client, showOnWallMigrationSql);
  const plainRunner = await nativeDynamicImport(pathToFileURL(PLAIN_RUNNER_PATH).href);
  await (plainRunner.applyMigrationTransaction as (c: Client, sql: string) => Promise<void>)(
    client,
    await fs.readFile(path.join(INFRA_DIR, PLAIN_MIGRATION_FILE), 'utf8'),
  );
  // D4: the module reads and writes class_id (session-run-class), which alters session_run_athletes
  // (session-run-athletes), which widens session_staff_notes (session-staff-notes). Each through
  // its own runner, in that order.
  for (const slug of ['session-staff-notes', 'session-run-athletes', 'session-run-class']) {
    const runner = await nativeDynamicImport(
      pathToFileURL(path.resolve(__dirname, `../../../scripts/pilot-apply-${slug}-migration.mjs`)).href,
    );
    await (runner.applyMigrationTransaction as (c: Client, sql: string) => Promise<void>)(
      client,
      await fs.readFile(path.join(INFRA_DIR, `pilot_slice_postgres_${slug.replace(/-/g, '_')}_migration.sql`), 'utf8'),
    );
  }

  for (const [org, coach] of [[ORG_A, COACH_A], [ORG_B, COACH_B]]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1,$1,'active') on conflict do nothing`,
      [org],
    );
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
       values ($1,'coach',$2,'microsoft') on conflict do nothing`,
      [coach, org],
    );
  }

  activeClient = client;
});

afterAll(async () => {
  activeClient = null;
  if (client) await client.end();

  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(safetyTimer);
      resolve();
    };
    const safetyTimer = setTimeout(finish, 10_000);
    serverProcess.once('exit', finish);
    serverProcess.kill('SIGTERM');
  });
  await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

beforeEach(async () => {
  // Runs first: current_block_id and script_id are foreign keys into the two below.
  await client.query('delete from pilot.session_script_runs');
  await client.query('delete from pilot.session_script_blocks');
  await client.query('delete from pilot.session_scripts');
});


// ---------------------------------------------------------------------------
// Fixtures. Blocks must satisfy pilot_ssb_content -- a block either teaches
// something or moves the room -- so these carry what_to_say rather than being
// empty, which is the authoring error that constraint exists to catch.
async function seedScript(
  org: string,
  coach: string,
  scriptId: string,
  blockIds: string[],
  version = 1,
): Promise<void> {
  await client.query(
    `insert into pilot.session_scripts
       (organization_id, script_id, lineage_id, version, name, created_by_account_id)
     values ($1,$2,$2,$3,$2,$4)`,
    [org, scriptId, version, coach],
  );
  for (let i = 0; i < blockIds.length; i += 1) {
    await client.query(
      `insert into pilot.session_script_blocks
         (organization_id, block_id, script_id, block_order,
          start_offset_min, end_offset_min, block_label, what_to_say)
       values ($1,$2,$3,$4,$5,$6,$7,'cue')`,
      [org, blockIds[i], scriptId, i + 1, i * 10, (i + 1) * 10, `block ${i + 1}`],
    );
  }
}

async function readRun(runId: string) {
  const result = await client.query(
    `select run_state, started_at, ended_at, current_block_id, paused_at, paused_seconds,
            script_version, blocks_completed
       from pilot.session_script_runs where run_id = $1`,
    [runId],
  );
  return result.rows[0];
}

// A row inserted the way one would have been written before this migration existed: no run_state,
// no started_at. Used to prove nothing backfills or relabels it.
async function seedLegacyRun(org: string, coach: string, scriptId: string, runId: string) {
  await client.query(
    `insert into pilot.session_script_runs
       (organization_id, run_id, script_id, script_version, delivered_by_account_id,
        delivered_on, blocks_completed)
     values ($1,$2,$3,1,$4,current_date - 30,7)`,
    [org, runId, scriptId, coach],
  );
}

describe('the migration leaves pre-existing rows alone', () => {
  it('keeps run_state NULL on a row written without one, and does not invent a start time', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-legacy', ['blk-l1']);
    await seedLegacyRun(ORG_A, COACH_A, 'scr-legacy', 'run-legacy');

    const row = await readRun('run-legacy');
    // Null, not 'completed' and not 'in_progress'. See the migration header: either default would
    // be a claim about a session nobody timed.
    expect(row.run_state).toBeNull();
    expect(row.started_at).toBeNull();
    expect(row.paused_seconds).toBeNull();
    // The pre-existing data is untouched.
    expect(row.blocks_completed).toBe(7);
  });

  it('does not treat a legacy row as a live run, so it cannot block a coach starting one', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-legacy2', ['blk-l2']);
    await seedLegacyRun(ORG_A, COACH_A, 'scr-legacy2', 'run-legacy2');

    expect(await getLiveRunForCoach(ORG_A, COACH_A)).toBeNull();
    // And the partial unique index must not count it, or this coach could never start again.
    const started = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-legacy2' });
    expect(started.run_state).toBe('in_progress');
  });
});

describe('the six check constraints actually reject', () => {
  beforeEach(async () => {
    await seedScript(ORG_A, COACH_A, 'scr-c', ['blk-c1', 'blk-c2']);
  });

  async function insertRaw(cols: string, vals: string, params: unknown[]) {
    return client.query(
      `insert into pilot.session_script_runs
         (organization_id, run_id, script_id, script_version, delivered_by_account_id,
          delivered_on, ${cols})
       values ($1,$2,'scr-c',1,$3,current_date, ${vals})`,
      params,
    );
  }

  // An unknown state is refused by BOTH pilot_ssrun_state_vocab and pilot_ssrun_state_times, since
  // state_times enumerates the valid states in its own branches. Postgres reports whichever it
  // evaluates first, so this asserts either name rather than pinning one and going red on an
  // implementation detail of constraint ordering. The overlap is worth keeping: the vocabulary
  // still cannot be bypassed if one of the two were ever dropped.
  it('rejects a run_state outside the vocabulary', async () => {
    await expect(
      insertRaw('run_state, started_at', `'paused', now()`, [ORG_A, 'run-v1', COACH_A]),
    ).rejects.toThrow(/pilot_ssrun_state_vocab|pilot_ssrun_state_times|pilot_ssrun_cursor_matches_state/);
  });

  it('rejects an in_progress run with no start time', async () => {
    await expect(
      insertRaw('run_state, current_block_id', `'in_progress', 'blk-c1'`, [ORG_A, 'run-v2', COACH_A]),
    ).rejects.toThrow(/pilot_ssrun_state_times/);
  });

  it('rejects an in_progress run that has already ended', async () => {
    await expect(
      insertRaw('run_state, started_at, ended_at, current_block_id',
        `'in_progress', now(), now(), 'blk-c1'`, [ORG_A, 'run-v3', COACH_A]),
    ).rejects.toThrow(/pilot_ssrun_state_times/);
  });

  it('rejects a completed run with no end time', async () => {
    await expect(
      insertRaw('run_state, started_at', `'completed', now()`, [ORG_A, 'run-v4', COACH_A]),
    ).rejects.toThrow(/pilot_ssrun_state_times/);
  });

  it('rejects an end time before the start time', async () => {
    await expect(
      insertRaw(
        'run_state, started_at, ended_at',
        `'completed', now(), now() - interval '1 hour'`,
        [ORG_A, 'run-v5', COACH_A],
      ),
    ).rejects.toThrow(/pilot_ssrun_end_after_start/);
  });

  // A settled run that claims to be paused is the shape a stuck timer takes.
  it('rejects a paused run that is not live', async () => {
    await expect(
      insertRaw(
        'run_state, started_at, ended_at, paused_at',
        `'completed', now(), now(), now()`,
        [ORG_A, 'run-v6', COACH_A],
      ),
    ).rejects.toThrow(/pilot_ssrun_pause_only_live/);
  });

  it('rejects negative banked pause time', async () => {
    await expect(
      insertRaw('run_state, started_at, paused_seconds, current_block_id',
        `'in_progress', now(), -1, 'blk-c1'`, [ORG_A, 'run-v7', COACH_A]),
    ).rejects.toThrow(/pilot_ssrun_paused_seconds_sane/);
  });

  it('rejects a live run with no cursor -- a session on no block at all', async () => {
    await expect(
      insertRaw('run_state, started_at', `'in_progress', now()`, [ORG_A, 'run-c1', COACH_A]),
    ).rejects.toThrow(/pilot_ssrun_cursor_matches_state/);
  });

  it('rejects a settled run that still points at a block', async () => {
    await expect(
      insertRaw(
        'run_state, started_at, ended_at, current_block_id',
        `'completed', now(), now(), 'blk-c1'`,
        [ORG_A, 'run-c2', COACH_A],
      ),
    ).rejects.toThrow(/pilot_ssrun_cursor_matches_state/);
  });

  it('still admits a legacy row with neither run_state nor cursor', async () => {
    await expect(
      insertRaw('blocks_completed', '5', [ORG_A, 'run-c3', COACH_A]),
    ).resolves.toBeDefined();
  });

  it('rejects a cursor pointing at a block that does not exist', async () => {
    await expect(
      insertRaw('run_state, started_at, current_block_id', `'in_progress', now(), 'blk-nope'`, [
        ORG_A, 'run-v8', COACH_A,
      ]),
    ).rejects.toThrow(/pilot_ssrun_current_block_fk/);
  });
});

describe('one live run per coach', () => {
  it('refuses a second live run for the same coach', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-1', ['blk-1a']);
    await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-1' });

    await expect(startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-1' })).rejects.toThrow(
      'SESSION_RUN_ALREADY_LIVE',
    );
  });

  // The index must be per coach, not per organization. Two coaches run two classes on the same
  // floor at the same time; a global constraint would stop the second one dead.
  it('allows a different coach in the same organization to run their own class simultaneously', async () => {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
       values ('acct-ss-coach-a2','coach',$1,'microsoft') on conflict do nothing`,
      [ORG_A],
    );
    await seedScript(ORG_A, COACH_A, 'scr-2', ['blk-2a']);

    const first = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-2' });
    const second = await startSessionScriptRun(ORG_A, 'acct-ss-coach-a2', { scriptId: 'scr-2' });

    expect(first.run_state).toBe('in_progress');
    expect(second.run_state).toBe('in_progress');
    expect(second.run_id).not.toBe(first.run_id);
  });

  it('frees the coach to start again once the run is finished', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-3', ['blk-3a']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-3' });
    await finishSessionScriptRun(ORG_A, COACH_A, live.run_id, { runState: 'completed' });

    const next = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-3' });
    expect(next.run_id).not.toBe(live.run_id);
  });
});

describe('starting a run', () => {
  it('opens the cursor on the first block in running order, not the first inserted', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-order', ['blk-o1', 'blk-o2', 'blk-o3']);
    // Make the LAST-inserted block the first in running order. Pushing the other two up rather
    // than setting this one to 0, because block_order carries its own `> 0` check.
    await client.query(
      `update pilot.session_script_blocks set block_order = block_order + 10
        where block_id in ('blk-o1','blk-o2')`,
    );

    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-order' });
    expect(live.current_block_id).toBe('blk-o3');
  });

  it('pins the script version so a later edit cannot rewrite what was delivered', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-ver', ['blk-ver1'], 4);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-ver' });
    expect(live.script_version).toBe(4);

    await client.query(`update pilot.session_scripts set version = 9 where script_id = 'scr-ver'`);
    expect((await readRun(live.run_id)).script_version).toBe(4);
  });

  // This is the state the pilot_ssb_content seed blocker leaves scripts in, so it must fail with a
  // reason rather than opening a live run whose cursor is null.
  it('refuses a script with no blocks, by name', async () => {
    await client.query(
      `insert into pilot.session_scripts
         (organization_id, script_id, lineage_id, version, name, created_by_account_id)
       values ($1,'scr-empty','scr-empty',1,'empty',$2)`,
      [ORG_A, COACH_A],
    );
    await expect(
      startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-empty' }),
    ).rejects.toThrow('SESSION_SCRIPT_HAS_NO_BLOCKS');
    // And leaves nothing behind.
    const count = await client.query('select count(*)::int as n from pilot.session_script_runs');
    expect(count.rows[0].n).toBe(0);
  });

  it('refuses a script from another organization even when the id is known', async () => {
    await seedScript(ORG_B, COACH_B, 'scr-b', ['blk-b1']);
    await expect(startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-b' })).rejects.toThrow(
      'SESSION_SCRIPT_NOT_FOUND',
    );
  });
});

describe('the two invariants the database cannot hold', () => {
  it('refuses a cursor belonging to a different script in the same organization', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-tue', ['blk-tue1']);
    await seedScript(ORG_A, COACH_A, 'scr-wed', ['blk-wed1']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-wed' });

    // blk-tue1 exists and satisfies the FK, which is exactly why the FK is not enough.
    await expect(
      moveSessionScriptRunCursor(ORG_A, COACH_A, live.run_id, 'blk-tue1'),
    ).rejects.toThrow('SESSION_RUN_BLOCK_NOT_IN_SCRIPT');
    expect((await readRun(live.run_id)).current_block_id).toBe('blk-wed1');
  });

  it("reports another coach's run as not found rather than as forbidden", async () => {
    await seedScript(ORG_A, COACH_A, 'scr-own', ['blk-own1', 'blk-own2']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-own' });

    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
       values ('acct-ss-coach-a3','coach',$1,'microsoft') on conflict do nothing`,
      [ORG_A],
    );
    // Same code and status as a run that does not exist, so the id cannot be probed.
    const attempt = moveSessionScriptRunCursor(ORG_A, 'acct-ss-coach-a3', live.run_id, 'blk-own2');
    await expect(attempt).rejects.toThrow('SESSION_RUN_NOT_FOUND');
    await expect(attempt.catch((e) => (e as SessionScriptRunError).status)).resolves.toBe(404);
  });
});

describe("the database's own pause arithmetic", () => {
  it('banks elapsed pause time on resume and accumulates it across repeated pauses', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-pause', ['blk-p1']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-pause' });

    // Backdate the pause so there is real elapsed time to bank, rather than sleeping in a test.
    await pauseSessionScriptRun(ORG_A, COACH_A, live.run_id);
    await client.query(
      `update pilot.session_script_runs set paused_at = now() - interval '90 seconds'
        where run_id = $1`,
      [live.run_id],
    );
    const afterFirst = await resumeSessionScriptRun(ORG_A, COACH_A, live.run_id);
    expect(afterFirst.paused_at).toBeNull();
    expect(afterFirst.paused_seconds).toBeGreaterThanOrEqual(90);
    expect(afterFirst.paused_seconds).toBeLessThan(95);

    // A second pause must ADD to the banked total, not replace it.
    await pauseSessionScriptRun(ORG_A, COACH_A, live.run_id);
    await client.query(
      `update pilot.session_script_runs set paused_at = now() - interval '30 seconds'
        where run_id = $1`,
      [live.run_id],
    );
    const afterSecond = await resumeSessionScriptRun(ORG_A, COACH_A, live.run_id);
    expect(afterSecond.paused_seconds).toBeGreaterThanOrEqual(120);
    expect(afterSecond.paused_seconds).toBeLessThan(126);
  });

  it('is idempotent: pausing twice does not restart the pause and lose banked time', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-idem', ['blk-i1']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-idem' });

    const first = await pauseSessionScriptRun(ORG_A, COACH_A, live.run_id);
    await client.query(
      `update pilot.session_script_runs set paused_at = now() - interval '60 seconds'
        where run_id = $1`,
      [live.run_id],
    );
    const second = await pauseSessionScriptRun(ORG_A, COACH_A, live.run_id);

    expect(first.is_paused).toBe(true);
    expect(second.is_paused).toBe(true);
    // The backdated pause survived the second call, so resuming still banks the full 60s.
    const resumed = await resumeSessionScriptRun(ORG_A, COACH_A, live.run_id);
    expect(resumed.paused_seconds).toBeGreaterThanOrEqual(60);
  });

  // The race Codex found: both callers used to read paused_at, branch on it, then UPDATE conditioned
  // on it. The loser matched no row and got SESSION_RUN_NOT_LIVE for a live run that had reached the
  // state it asked for. Firing them together is the only way to see it.
  it('survives two concurrent pauses without reporting the run as not live', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-racep', ['blk-rp1']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-racep' });

    const results = await Promise.allSettled([
      pauseSessionScriptRun(ORG_A, COACH_A, live.run_id),
      pauseSessionScriptRun(ORG_A, COACH_A, live.run_id),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect((await readRun(live.run_id)).paused_at).not.toBeNull();
  });

  it('survives two concurrent resumes without double-banking the pause', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-racer', ['blk-rr1']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-racer' });
    await pauseSessionScriptRun(ORG_A, COACH_A, live.run_id);
    await client.query(
      `update pilot.session_script_runs set paused_at = now() - interval '20 seconds'
        where run_id = $1`,
      [live.run_id],
    );

    const results = await Promise.allSettled([
      resumeSessionScriptRun(ORG_A, COACH_A, live.run_id),
      resumeSessionScriptRun(ORG_A, COACH_A, live.run_id),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    const row = await readRun(live.run_id);
    expect(row.paused_at).toBeNull();
    // Banked once, not twice: ~20s, definitely not ~40s.
    expect(row.paused_seconds).toBeGreaterThanOrEqual(20);
    expect(row.paused_seconds).toBeLessThan(30);
  });

  it('resuming a run that is not paused is a no-op rather than an error', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-nores', ['blk-n1']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-nores' });
    const resumed = await resumeSessionScriptRun(ORG_A, COACH_A, live.run_id);
    expect(resumed.is_paused).toBe(false);
    expect(resumed.paused_seconds).toBe(0);
  });
});

describe('finishing settles the row', () => {
  it('clears the cursor and the pause, and records the outcome', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-fin', ['blk-f1', 'blk-f2']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-fin' });
    await pauseSessionScriptRun(ORG_A, COACH_A, live.run_id);

    const settled = await finishSessionScriptRun(ORG_A, COACH_A, live.run_id, {
      runState: 'completed',
      blocksCompleted: 2,
      whatWorked: 'slip drill landed',
    });

    expect(settled.run_state).toBe('completed');
    expect(settled.ended_at).not.toBeNull();
    // Both cleared: neither is meaningful once the room has emptied, and a paused settled run
    // would violate pilot_ssrun_pause_only_live.
    expect(settled.current_block_id).toBeNull();
    expect(settled.paused_at).toBeNull();
    expect(settled.blocks_completed).toBe(2);
    expect(settled.what_worked).toBe('slip drill landed');
  });

  // Found in review, not by the original suite: the first version of finishSessionScriptRun cleared
  // paused_at without banking the open interval, so ending a session that was still paused lost that
  // pause and made every later reading of actual teaching time overcount by its length. The original
  // test paused and finished but only asserted paused_at was null, which this defect satisfies.
  it('banks an OPEN pause into paused_seconds instead of discarding it', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-finpause', ['blk-fp1']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-finpause' });

    await pauseSessionScriptRun(ORG_A, COACH_A, live.run_id);
    // Backdate the pause so there is a real interval to lose.
    await client.query(
      `update pilot.session_script_runs set paused_at = now() - interval '45 seconds'
        where run_id = $1`,
      [live.run_id],
    );

    const settled = await finishSessionScriptRun(ORG_A, COACH_A, live.run_id, {
      runState: 'completed',
    });

    expect(settled.paused_at).toBeNull();
    expect(settled.paused_seconds).toBeGreaterThanOrEqual(45);
    expect(settled.paused_seconds).toBeLessThan(50);
  });

  it('leaves paused_seconds alone when the run was not paused at the end', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-finnopause', ['blk-fn1']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-finnopause' });
    const settled = await finishSessionScriptRun(ORG_A, COACH_A, live.run_id, {
      runState: 'completed',
    });
    // 0, not null: this run genuinely never paused, which is a different fact from unknown.
    expect(settled.paused_seconds).toBe(0);
  });

  it('records an abandoned session as abandoned rather than as a delivery', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-ab', ['blk-ab1']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-ab' });
    const settled = await finishSessionScriptRun(ORG_A, COACH_A, live.run_id, {
      runState: 'abandoned',
      deviationNote: 'room cleared after an injury',
    });
    expect(settled.run_state).toBe('abandoned');
    expect(settled.deviation_note).toBe('room cleared after an injury');
  });

  it('refuses to reopen or re-finish a settled run', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-imm', ['blk-im1', 'blk-im2']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-imm' });
    await finishSessionScriptRun(ORG_A, COACH_A, live.run_id, { runState: 'completed' });

    await expect(
      finishSessionScriptRun(ORG_A, COACH_A, live.run_id, { runState: 'abandoned' }),
    ).rejects.toThrow('SESSION_RUN_NOT_LIVE');
    await expect(
      moveSessionScriptRunCursor(ORG_A, COACH_A, live.run_id, 'blk-im2'),
    ).rejects.toThrow('SESSION_RUN_NOT_LIVE');
    await expect(pauseSessionScriptRun(ORG_A, COACH_A, live.run_id)).rejects.toThrow(
      'SESSION_RUN_NOT_LIVE',
    );
  });
});

describe('history', () => {
  it('excludes a run still on the floor, and includes legacy NULL-state rows', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-hist', ['blk-h1']);
    await seedLegacyRun(ORG_A, COACH_A, 'scr-hist', 'run-h-legacy');

    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-hist' });
    let settledIds = (await listSettledRunsForScript(ORG_A, 'scr-hist')).map((r) => r.run_id);
    // A session still being taught is not yet a record of what happened.
    expect(settledIds).not.toContain(live.run_id);
    expect(settledIds).toContain('run-h-legacy');

    await finishSessionScriptRun(ORG_A, COACH_A, live.run_id, { runState: 'completed' });
    settledIds = (await listSettledRunsForScript(ORG_A, 'scr-hist')).map((r) => r.run_id);
    expect(settledIds).toContain(live.run_id);
  });
});

describe('resume', () => {
  it('returns the live run with a clock the caller did not compute', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-res', ['blk-r1']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-res' });
    await client.query(
      `update pilot.session_script_runs set started_at = now() - interval '12 minutes'
        where run_id = $1`,
      [live.run_id],
    );

    const resumed = await getLiveRunForCoach(ORG_A, COACH_A);
    expect(resumed?.run_id).toBe(live.run_id);
    expect(resumed?.elapsed_seconds).toBeGreaterThanOrEqual(12 * 60);
    expect(resumed?.elapsed_seconds).toBeLessThan(13 * 60);
    expect(resumed?.is_paused).toBe(false);
  });

  it('is organization-scoped', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-scope', ['blk-s1']);
    await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-scope' });
    expect(await getLiveRunForCoach(ORG_B, COACH_A)).toBeNull();
  });
});

describe('the Show on TV switch (show-on-wall migration)', () => {
  it('landed every row that existed before it OFF the TV, including a live one', async () => {
    expect(preMigrationRunShowOnWall).toBe(false);
  });

  it('a newly started run is off the TV until the coach turns it on', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-wall-new', ['blk-w1']);
    const started = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-wall-new' });
    expect(started.show_on_wall).toBe(false);
  });

  it('the delivering coach turns it on and off, and repeating a value succeeds', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-wall-flip', ['blk-wf1']);
    const started = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-wall-flip' });

    const on = await setSessionScriptRunShowOnWall(ORG_A, COACH_A, started.run_id, true);
    expect(on.show_on_wall).toBe(true);
    // Still a live run on the same block: the switch changes nothing else.
    expect(on.run_state).toBe('in_progress');
    expect(on.current_block_id).toBe('blk-wf1');

    const onAgain = await setSessionScriptRunShowOnWall(ORG_A, COACH_A, started.run_id, true);
    expect(onAgain.show_on_wall).toBe(true);

    const off = await setSessionScriptRunShowOnWall(ORG_A, COACH_A, started.run_id, false);
    expect(off.show_on_wall).toBe(false);
    const stored = await client.query(
      'select show_on_wall from pilot.session_script_runs where run_id = $1',
      [started.run_id],
    );
    expect(stored.rows[0].show_on_wall).toBe(false);
  });

  it('another coach, in the same gym or another gym, gets not-found and the switch does not move', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-wall-own', ['blk-wo1']);
    const started = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-wall-own' });
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
       values ('acct-ss-coach-a2','coach',$1,'microsoft') on conflict do nothing`,
      [ORG_A],
    );

    for (const [org, coach] of [[ORG_A, 'acct-ss-coach-a2'], [ORG_B, COACH_B]] as const) {
      await expect(
        setSessionScriptRunShowOnWall(org, coach, started.run_id, true),
      ).rejects.toMatchObject({ message: 'SESSION_RUN_NOT_FOUND', status: 404 });
    }
    const stored = await client.query(
      'select show_on_wall from pilot.session_script_runs where run_id = $1',
      [started.run_id],
    );
    expect(stored.rows[0].show_on_wall).toBe(false);
  });

  it('finishing a run takes it off the TV in the same update', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-wall-finish', ['blk-wfin1']);
    const started = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-wall-finish' });
    await setSessionScriptRunShowOnWall(ORG_A, COACH_A, started.run_id, true);

    const settled = await finishSessionScriptRun(ORG_A, COACH_A, started.run_id, {
      runState: 'abandoned',
    });
    expect(settled.run_state).toBe('abandoned');
    expect(settled.show_on_wall).toBe(false);
  });

  it('a settled run cannot be put on the TV, through the module or past it', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-wall-settled', ['blk-ws1']);
    const started = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-wall-settled' });
    await finishSessionScriptRun(ORG_A, COACH_A, started.run_id, { runState: 'completed' });

    await expect(
      setSessionScriptRunShowOnWall(ORG_A, COACH_A, started.run_id, true),
    ).rejects.toMatchObject({ message: 'SESSION_RUN_NOT_LIVE', status: 409 });

    // pilot_ssrun_wall_only_live: a direct write cannot do it either.
    await expect(
      client.query(
        'update pilot.session_script_runs set show_on_wall = true where run_id = $1',
        [started.run_id],
      ),
    ).rejects.toThrow(/pilot_ssrun_wall_only_live/);
  });

  it('a legacy row with no run_state cannot be put on the TV', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-wall-legacy', ['blk-wl1']);
    await seedLegacyRun(ORG_A, COACH_A, 'scr-wall-legacy', 'run-wall-legacy');
    await expect(
      client.query(
        `update pilot.session_script_runs set show_on_wall = true where run_id = 'run-wall-legacy'`,
      ),
    ).rejects.toThrow(/pilot_ssrun_wall_only_live/);
  });

  it('the column cannot be null', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-wall-null', ['blk-wn1']);
    const started = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-wall-null' });
    await expect(
      client.query(
        'update pilot.session_script_runs set show_on_wall = null where run_id = $1',
        [started.run_id],
      ),
    ).rejects.toThrow(/null value/);
  });

  // The runner opens its own transaction and rolls back on a failed gate, so feeding it SQL that
  // removes the check proves the gate notices -- and that the rollback puts the check back.
  it("the runner's readiness gate refuses a database without the only-live check", async () => {
    await expect(
      applyShowOnWallMigration(
        client,
        'alter table pilot.session_script_runs drop constraint if exists pilot_ssrun_wall_only_live;',
      ),
    ).rejects.toThrow('SESSION_RUN_SHOW_ON_WALL_NOT_READY');

    const check = await client.query(
      `select 1 from pg_constraint
        where conrelid = to_regclass('pilot.session_script_runs')
          and conname = 'pilot_ssrun_wall_only_live'`,
    );
    expect(check.rowCount).toBe(1);
  });

  it("the runner's readiness gate refuses a default that would put every new run on the TV", async () => {
    await expect(
      applyShowOnWallMigration(
        client,
        'alter table pilot.session_script_runs alter column show_on_wall set default true;',
      ),
    ).rejects.toThrow('SESSION_RUN_SHOW_ON_WALL_NOT_READY');
  });
});

// Issue #1523 (Jason 2026-10-12, "A: Yes, allow a plain session"): a session with no script.
describe('a plain session', () => {
  it('starts with no script: no version, no cursor, live, with the server clock', async () => {
    const live = await startSessionScriptRun(ORG_A, COACH_A, { athletesPresent: 6 });
    expect(live).toMatchObject({
      script_id: null,
      script_version: null,
      current_block_id: null,
      run_state: 'in_progress',
      athletes_present: 6,
      is_paused: false,
      show_on_wall: false,
    });
    expect(live.elapsed_seconds).toBeGreaterThanOrEqual(0);
    expect((await getLiveRunForCoach(ORG_A, COACH_A))?.run_id).toBe(live.run_id);
    // For today, as a scripted session is (issue #1523 Q3 A): the gym's today, not the database's
    // UTC day (WEEKONE-1 PR a).
    const today = await client.query(
      `select delivered_on = (now() at time zone 'America/New_York')::date as today
         from pilot.session_script_runs where run_id = $1`,
      [live.run_id],
    );
    expect(today.rows[0].today).toBe(true);
  });

  it('is still one live session per coach, plain or scripted, and says so', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-one', ['blk-o1']);
    await startSessionScriptRun(ORG_A, COACH_A, {});
    await expect(startSessionScriptRun(ORG_A, COACH_A, {})).rejects.toMatchObject({ message: 'SESSION_RUN_ALREADY_LIVE', status: 409 });
    await expect(startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-one' })).rejects.toMatchObject({ message: 'SESSION_RUN_ALREADY_LIVE' });
    // Another coach is unaffected.
    await expect(startSessionScriptRun(ORG_A, COACH_B, {})).resolves.toMatchObject({ script_id: null });
  });

  it('pauses, resumes, goes on the TV and finishes like any session', async () => {
    const live = await startSessionScriptRun(ORG_A, COACH_A, {});
    expect((await pauseSessionScriptRun(ORG_A, COACH_A, live.run_id)).is_paused).toBe(true);
    expect((await resumeSessionScriptRun(ORG_A, COACH_A, live.run_id)).is_paused).toBe(false);
    expect((await setSessionScriptRunShowOnWall(ORG_A, COACH_A, live.run_id, true)).show_on_wall).toBe(true);
    const finished = await finishSessionScriptRun(ORG_A, COACH_A, live.run_id, { runState: 'completed', athletesPresent: 8 });
    expect(finished).toMatchObject({ run_state: 'completed', script_id: null, current_block_id: null, show_on_wall: false, athletes_present: 8 });
    expect(await getLiveRunForCoach(ORG_A, COACH_A)).toBeNull();
  });

  it('has no blocks to move between', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-move', ['blk-m1']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, {});
    await expect(moveSessionScriptRunCursor(ORG_A, COACH_A, live.run_id, 'blk-m1'))
      .rejects.toMatchObject({ message: 'SESSION_RUN_HAS_NO_SCRIPT', status: 409 });
    const row = await client.query('select current_block_id from pilot.session_script_runs where run_id = $1', [live.run_id]);
    expect(row.rows[0].current_block_id).toBeNull();
  });

  it('a scripted session still starts on its first block, as before', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-still', ['blk-s1', 'blk-s2']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-still' });
    expect(live).toMatchObject({ script_id: 'scr-still', script_version: 1, current_block_id: 'blk-s1' });
  });

  it("is not listed among any plan's deliveries", async () => {
    await seedScript(ORG_A, COACH_A, 'scr-hist', ['blk-h1']);
    const plain = await startSessionScriptRun(ORG_A, COACH_A, {});
    await finishSessionScriptRun(ORG_A, COACH_A, plain.run_id, { runState: 'completed' });
    expect(await listSettledRunsForScript(ORG_A, 'scr-hist')).toEqual([]);
  });
});

// W4 item 7: the live page keeps a save whose answer was lost and sends it again later. Run actions
// carry no request key because each one sets a target state; that holds only if the IDENTICAL call
// made a second time changes nothing. Each case makes the call, reads the whole row, waits long
// enough for the database clock to move (so a re-stamped now() would show), makes the same call
// again and reads the row again. This module writes no audit event and no other table for these
// actions, so the run row is everything a repeat could change.
describe('a repeated run action changes nothing (W4 item 7 retry queue)', () => {
  async function wholeRun(runId: string) {
    const { rows } = await client.query('select * from pilot.session_script_runs where run_id = $1', [runId]);
    expect(rows).toHaveLength(1);
    return rows[0];
  }

  const letTheClockMove = () => client.query('select pg_sleep(0.05)');

  it('moving the cursor to the same block twice: the cursor stays there and the row is otherwise unchanged', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-rep-move', ['blk-rm1', 'blk-rm2', 'blk-rm3']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-rep-move' });

    expect((await moveSessionScriptRunCursor(ORG_A, COACH_A, live.run_id, 'blk-rm2')).current_block_id).toBe('blk-rm2');
    const before = await wholeRun(live.run_id);
    await letTheClockMove();
    expect((await moveSessionScriptRunCursor(ORG_A, COACH_A, live.run_id, 'blk-rm2')).current_block_id).toBe('blk-rm2');
    expect(await wholeRun(live.run_id)).toEqual(before);
  });

  it('pausing twice: the second pause leaves paused_at where the first put it', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-rep-pause', ['blk-rp1']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-rep-pause' });

    const first = await pauseSessionScriptRun(ORG_A, COACH_A, live.run_id);
    expect(first.paused_at).not.toBeNull();
    const before = await wholeRun(live.run_id);
    await letTheClockMove();
    const second = await pauseSessionScriptRun(ORG_A, COACH_A, live.run_id);
    expect(second.is_paused).toBe(true);
    expect(new Date(second.paused_at as string).getTime()).toBe(new Date(first.paused_at as string).getTime());
    expect(await wholeRun(live.run_id)).toEqual(before);
  });

  it('resuming twice: the second resume banks nothing more and paused_at stays null', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-rep-resume', ['blk-rr1']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-rep-resume' });
    await pauseSessionScriptRun(ORG_A, COACH_A, live.run_id);
    // A real interval to bank, so the first resume has something to add and a second could add again.
    await client.query(
      `update pilot.session_script_runs set paused_at = now() - interval '30 seconds' where run_id = $1`,
      [live.run_id],
    );

    const first = await resumeSessionScriptRun(ORG_A, COACH_A, live.run_id);
    expect(first.paused_at).toBeNull();
    expect(first.paused_seconds).toBeGreaterThanOrEqual(30);
    const before = await wholeRun(live.run_id);
    await letTheClockMove();
    const second = await resumeSessionScriptRun(ORG_A, COACH_A, live.run_id);
    expect(second.paused_at).toBeNull();
    expect(second.paused_seconds).toBe(first.paused_seconds);
    expect(await wholeRun(live.run_id)).toEqual(before);
  });

  it('Show on TV set on twice: the second leaves the row as the first left it', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-rep-wall', ['blk-rw1']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-rep-wall' });

    expect((await setSessionScriptRunShowOnWall(ORG_A, COACH_A, live.run_id, true)).show_on_wall).toBe(true);
    const before = await wholeRun(live.run_id);
    await letTheClockMove();
    expect((await setSessionScriptRunShowOnWall(ORG_A, COACH_A, live.run_id, true)).show_on_wall).toBe(true);
    expect(await wholeRun(live.run_id)).toEqual(before);
  });

  it('finishing twice with the same input: the second is refused 409 SESSION_RUN_NOT_LIVE and the settled row is unchanged', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-rep-finish', ['blk-rf1', 'blk-rf2']);
    const live = await startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-rep-finish' });
    // Finished while paused, so the first finish banks a pause a second one could bank again.
    await pauseSessionScriptRun(ORG_A, COACH_A, live.run_id);
    await client.query(
      `update pilot.session_script_runs set paused_at = now() - interval '20 seconds' where run_id = $1`,
      [live.run_id],
    );
    const input = {
      runState: 'completed' as const,
      blocksCompleted: 2,
      athletesPresent: 7,
      deviationNote: 'cut the last round short',
      whatWorked: 'slip drill landed',
      whatDidNot: 'too long on the bag',
    };

    const settled = await finishSessionScriptRun(ORG_A, COACH_A, live.run_id, input);
    expect(settled).toMatchObject({ run_state: 'completed', paused_at: null, what_worked: 'slip drill landed' });
    expect(settled.ended_at).not.toBeNull();
    expect(settled.paused_seconds).toBeGreaterThanOrEqual(20);
    const before = await wholeRun(live.run_id);
    await letTheClockMove();

    const again = await finishSessionScriptRun(ORG_A, COACH_A, live.run_id, input).then(
      () => null,
      (error: unknown) => error,
    );
    expect(again).toBeInstanceOf(SessionScriptRunError);
    expect(again).toMatchObject({ message: 'SESSION_RUN_NOT_LIVE', status: 409 });
    // run_state, ended_at, paused_seconds and every end note, exactly as the first finish wrote them.
    expect(await wholeRun(live.run_id)).toEqual(before);
  });
});

// WEEKONE-1 PR a: an evening class was dated the next day. With no day given, the writer filled in
// the database's current_date, which is UTC: a class at 9:42 PM Eastern on Dec 13 (02:42 UTC on
// Dec 14) was stored as Dec 14. The writer now stores the gym's day, and every reader maps a row the
// old writer stored to the gym's day it started (sessionRunNight.ts), without changing the row.
//
// The clock: now() cannot be set in Postgres, so this suite puts a fakeclock.now() ahead of
// pg_catalog on the search path for the duration of each call. The module's SQL calls now()
// unqualified, so its writer, its started_at and its ended_at all read the instant given here.
describe('which night a run was (WEEKONE-1 PR a)', () => {
  beforeAll(async () => {
    await client.query('create schema if not exists fakeclock');
    await client.query(
      `create or replace function fakeclock.now() returns timestamptz language sql stable
         as $$ select current_setting('fakeclock.at')::timestamptz $$`,
    );
  });

  async function atInstant<T>(instant: string, fn: () => Promise<T>): Promise<T> {
    await client.query(`select set_config('fakeclock.at', $1, false)`, [instant]);
    await client.query('set search_path = fakeclock, pg_catalog, public');
    try {
      return await fn();
    } finally {
      await client.query('reset search_path');
    }
  }

  // A raw pg client returns a DATE as a local-midnight Date (db.ts's string parser is mocked away).
  function day(value: unknown): string {
    if (value instanceof Date) {
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
    }
    return String(value).slice(0, 10);
  }

  async function runAt(start: string, end: string, deliveredOn?: string): Promise<string> {
    const live = await atInstant(start, () =>
      startSessionScriptRun(ORG_A, COACH_A, { scriptId: 'scr-night', deliveredOn }),
    );
    await atInstant(end, () => finishSessionScriptRun(ORG_A, COACH_A, live.run_id, { runState: 'completed' }));
    return live.run_id;
  }

  async function storedDay(runId: string): Promise<string> {
    const { rows } = await client.query(
      'select delivered_on from pilot.session_script_runs where run_id = $1',
      [runId],
    );
    return day(rows[0].delivered_on);
  }

  it('stores a 9:42 PM class as that evening, and reads every kind of row as its night', async () => {
    await seedScript(ORG_A, COACH_A, 'scr-night', ['blk-n1']);

    // A new evening run: 9:42 PM Eastern on Dec 13 is 02:42 UTC on Dec 14.
    const evening = await runAt('2026-12-14T02:42:00Z', '2026-12-14T03:40:00Z');
    // A new morning run: 10:00 AM Eastern on Dec 14.
    const morning = await runAt('2026-12-14T15:00:00Z', '2026-12-14T16:00:00Z');
    // A day the coach gave is kept, whatever the clock says.
    const given = await runAt('2026-12-15T15:00:00Z', '2026-12-15T16:00:00Z', '2026-12-10');
    // An evening run the OLD writer stored on the UTC day: 9:42 PM Eastern on Dec 12.
    await client.query(
      `insert into pilot.session_script_runs
         (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on,
          run_state, started_at, ended_at, paused_seconds)
       values ($1, 'run-old-evening', 'scr-night', 1, $2, '2026-12-13', 'completed',
               '2026-12-13T02:42:00Z', '2026-12-13T03:40:00Z', 0)`,
      [ORG_A, COACH_A],
    );

    // The writer: the gym's day, not the database's UTC day.
    expect(await storedDay(evening)).toBe('2026-12-13');
    expect(await storedDay(morning)).toBe('2026-12-14');
    expect(await storedDay(given)).toBe('2026-12-10');
    // The old row is left as it was stored.
    expect(await storedDay('run-old-evening')).toBe('2026-12-13');

    // The reader: each row's night, most recent night first.
    const settled = await listSettledRunsForScript(ORG_A, 'scr-night');
    expect(settled.map((row) => [row.run_id, day(row.delivered_on)])).toEqual([
      [morning, '2026-12-14'],
      [evening, '2026-12-13'],
      ['run-old-evening', '2026-12-12'],
      [given, '2026-12-10'],
    ]);

    // The rule takes the UTC day of the start explicitly: a connection set to the gym's zone reads
    // the same nights (reviewer A on #2752: started_at::date followed the connection's TimeZone).
    await client.query(`set timezone = 'America/New_York'`);
    try {
      const underEastern = await listSettledRunsForScript(ORG_A, 'scr-night');
      expect(underEastern.map((row) => [row.run_id, day(row.delivered_on)])).toEqual(
        settled.map((row) => [row.run_id, day(row.delivered_on)]),
      );
    } finally {
      await client.query('reset timezone');
    }
  });
});
