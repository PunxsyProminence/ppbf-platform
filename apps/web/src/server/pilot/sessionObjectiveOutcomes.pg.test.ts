// Real PostgreSQL-backed contract test for the session-objective-outcomes
// migration (lane OUTCOME-1, PR OUTCOME-1a; CAP-D-012; plan
// docs/current/OUTCOME1_PLAN.md section 6; OVERWATCH GO on #2504).
//
// The schema is built by applyFullSchema -- the base file plus every migration
// in the order apply-migrations.yml deploys them -- so this table is tested on
// the database production runs, after the session-objective-link and
// session-run-state migrations it depends on. The runner's refusal of a
// database where its predecessors never ran uses a base-schema-only database.
//
// What needs proving that reading SQL cannot prove, each asserted with RAW SQL
// so the DATABASE is what refuses, not a module habit:
//   * the column list is exact, with no count, score or derived column;
//   * four outcome words, no default; a note of at most 2000 characters;
//   * an outcome needs the standing objective link on the objective's own
//     block, and a settled run;
//   * the writer holds an active coach or gym-admin seat in this gym;
//   * append-only: a second entry keeps the first; no hand UPDATE or DELETE;
//   * unlinking leaves the outcome rows (OVERWATCH #2504 question 1: A);
//   * cascades with the run, the objective and the retention purge; an
//     account delete sets the writer to null and keeps the row;
//   * the runner refuses a database it did not build, and re-applies as a
//     no-op under a caller's search_path.
//
// Section 6 (PR OUTCOME-1b) drives the module, sessionObjectiveOutcomes.ts,
// against the same database: the write floor first, the hidden not-found for
// anything the link or the run does not admit, the guard's refusals mapped to
// a 403 or that not-found (never a raw database error), and the block read
// through the standing link only.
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

/* The module's queries run on the embedded database of the test at hand. */
jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows[0] ?? null;
  }),
}));

import { ForbiddenError, ValidationError } from './errors';
import { listOutcomesForBlock, recordSessionObjectiveOutcome } from './sessionObjectiveOutcomes';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-session-objective-outcomes-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_session_objective_outcomes_migration.sql';
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-session-objective-outcomes-migration.mjs');

// Jest's CJS transform rewrites a bare `import()` into `require()`, which
// cannot load an ESM .mjs module. Building the import through `new Function`
// keeps a real dynamic import in the emitted code, which Node honors under
// --experimental-vm-modules (the flag every test:migrations:* script passes).
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const T = 'pilot.session_run_objective_outcomes';

const ORG = 'org-out';
const OTHER_ORG = 'org-out-elsewhere';
const COACH = 'acct-out-coach';
const ADMIN = 'acct-out-admin';
const LEAVER = 'acct-out-leaver';
/* Home role 'coach' (what requireRole reads), membership here 'parent'. */
const DEMOTED = 'acct-out-demoted';
const OTHER_COACH = 'acct-out-other-coach';
const KID_A = 'ath-out-a';
const KID_B = 'ath-out-b';
const OTHER_KID = 'ath-out-other';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let baseSchemaSql: string;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;

type Runner = { applyMigrationTransaction: (c: Client, sql: string) => Promise<void> };
const runner = async () => (await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href)) as unknown as Runner;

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

async function emptyDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

/**
 * Two gyms. In this gym: a coach, an organization admin, a coach who will
 * leave, and a demoted account; two athletes with one block each; a group run
 * (run-1, settled before live-run tracking: run_state null) that supported
 * BOTH blocks and addressed one objective on each; a completed run, an
 * abandoned run and a live run, each linked to block A and its objectives.
 */
async function seededDatabase(name: string): Promise<Client> {
  const client = await emptyDatabase(name);
  await applyFullSchema(client, { infraDir: INFRA_DIR });

  for (const org of [ORG, OTHER_ORG]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [org],
    );
    await client.query(
      `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
       values ($1, 'boxing', 'Boxing', 'striking', 'head_impact') on conflict do nothing`,
      [org],
    );
  }

  for (const [account, homeOrg, memberRole] of [
    [COACH, ORG, 'coach'],
    [ADMIN, ORG, 'organization_admin'],
    [LEAVER, ORG, 'coach'],
    [DEMOTED, ORG, 'parent'],
    [OTHER_COACH, OTHER_ORG, 'coach'],
  ] as const) {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
      [account, homeOrg],
    );
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)`,
      [account, homeOrg, memberRole],
    );
  }

  for (const [org, kid, coach] of [[ORG, KID_A, COACH], [ORG, KID_B, COACH], [OTHER_ORG, OTHER_KID, OTHER_COACH]] as const) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Outcome Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
      [org, kid, coach],
    );
  }

  for (const [org, scriptId, coach] of [[ORG, 'scr-1', COACH], [OTHER_ORG, 'scr-other', OTHER_COACH]] as const) {
    await client.query(
      `insert into pilot.session_scripts (organization_id, script_id, lineage_id, version, name, created_by_account_id)
       values ($1, $2, $2, 1, 'Tuesday Technical', $3)`,
      [org, scriptId, coach],
    );
  }

  await client.query(
    `insert into pilot.session_script_runs
       (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on,
        run_state, started_at, ended_at)
     values ($1, 'run-1', 'scr-1', 1, $3, '2026-08-10', null, null, null),
            ($1, 'run-done', 'scr-1', 1, $3, '2026-08-17', 'completed', now() - interval '2 hours', now() - interval '1 hour'),
            ($1, 'run-cut', 'scr-1', 1, $3, '2026-08-18', 'abandoned', now() - interval '2 hours', now() - interval '1 hour'),
            -- A live PLAIN run: no script, so no block cursor (pilot_ssrun_cursor_matches_state).
            ($1, 'run-live', null, null, $3, current_date, 'in_progress', now() - interval '10 minutes', null),
            ($2, 'run-other', 'scr-other', 1, $4, '2026-08-12', null, null, null)`,
    [ORG, OTHER_ORG, COACH, OTHER_COACH],
  );

  for (const [org, blockId, kid, coach] of [
    [ORG, 'blk-a', KID_A, COACH], [ORG, 'blk-b', KID_B, COACH], [OTHER_ORG, 'blk-other', OTHER_KID, OTHER_COACH],
  ] as const) {
    await client.query(
      `insert into pilot.athlete_development_blocks
         (organization_id, block_id, athlete_id, title, training_emphasis, starts_on, ends_on, status, created_by_account_id)
       values ($1, $2, $3, 'Late summer block', 'Round-three work rate.', '2026-08-01', '2026-09-30', 'active', $4)`,
      [org, blockId, kid, coach],
    );
  }

  for (const [org, objectiveId, blockId, coach] of [
    [ORG, 'obj-a', 'blk-a', COACH], [ORG, 'obj-a2', 'blk-a', COACH],
    [ORG, 'obj-b', 'blk-b', COACH], [OTHER_ORG, 'obj-other', 'blk-other', OTHER_COACH],
  ] as const) {
    await client.query(
      `insert into pilot.athlete_development_block_objectives
         (organization_id, objective_id, block_id, domain, objective, status, created_by_account_id)
       values ($1, $2, $3, 'technical', 'Stop drifting to the ropes.', 'active', $4)`,
      [org, objectiveId, blockId, coach],
    );
  }

  for (const [org, runId, blockId, coach] of [
    [ORG, 'run-1', 'blk-a', COACH], [ORG, 'run-1', 'blk-b', COACH],
    [ORG, 'run-done', 'blk-a', COACH], [ORG, 'run-cut', 'blk-a', COACH], [ORG, 'run-live', 'blk-a', COACH],
    [OTHER_ORG, 'run-other', 'blk-other', OTHER_COACH],
  ] as const) {
    await client.query(
      `insert into pilot.session_run_development_block_links (organization_id, run_id, block_id, linked_by_account_id)
       values ($1, $2, $3, $4)`,
      [org, runId, blockId, coach],
    );
  }

  for (const [org, runId, objectiveId, blockId, coach] of [
    [ORG, 'run-1', 'obj-a', 'blk-a', COACH], [ORG, 'run-1', 'obj-b', 'blk-b', COACH],
    [ORG, 'run-done', 'obj-a', 'blk-a', COACH], [ORG, 'run-cut', 'obj-a', 'blk-a', COACH],
    [ORG, 'run-live', 'obj-a', 'blk-a', COACH],
    [OTHER_ORG, 'run-other', 'obj-other', 'blk-other', OTHER_COACH],
  ] as const) {
    await client.query(
      `insert into pilot.session_run_block_objective_links (organization_id, run_id, objective_id, block_id, linked_by_account_id)
       values ($1, $2, $3, $4, $5)`,
      [org, runId, objectiveId, blockId, coach],
    );
  }
  return client;
}

interface Outcome {
  organization_id?: string;
  run_id?: string;
  objective_id?: string;
  block_id?: string;
  outcome?: string | null;
  note?: string;
  recorded_by_account_id?: string | null;
}

/** One row, raw SQL, bypassing every module: the database is what decides. */
async function insertOutcome(client: Client, row: Outcome = {}): Promise<string> {
  const r = {
    organization_id: ORG, run_id: 'run-1', objective_id: 'obj-a', block_id: 'blk-a',
    outcome: 'met', note: 'Kept off the ropes in round three; the group stayed sharp.',
    recorded_by_account_id: COACH, ...row,
  };
  const inserted = await client.query(
    `insert into ${T} (organization_id, run_id, objective_id, block_id, outcome, note, recorded_by_account_id)
     values ($1, $2, $3, $4, $5, $6, $7) returning outcome_id`,
    [r.organization_id, r.run_id, r.objective_id, r.block_id, r.outcome, r.note, r.recorded_by_account_id],
  );
  return inserted.rows[0].outcome_id as string;
}

async function count(client: Client, where = 'true', params: unknown[] = []): Promise<number> {
  return (await client.query(`select count(*)::int as n from ${T} where ${where}`, params)).rows[0].n as number;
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

  baseSchemaSql = await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8');
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = helper.applyFullSchema as typeof applyFullSchema;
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

describe('1. the shape', () => {
  test('the column list is exact, and nothing on it counts, scores or derives', async () => {
    const client = await seededDatabase('soo_shape');
    try {
      const columns = await client.query(
        `select column_name, data_type, is_nullable, column_default from information_schema.columns
         where table_schema = 'pilot' and table_name = 'session_run_objective_outcomes' order by ordinal_position`,
      );
      expect(columns.rows.map((c) => c.column_name)).toEqual([
        'organization_id', 'outcome_id', 'run_id', 'objective_id', 'block_id',
        'outcome', 'note', 'recorded_by_account_id', 'recorded_at',
      ]);
      for (const c of columns.rows) {
        // Whole words between underscores: recorded_by_account_id is not a count.
        expect(c.column_name).not.toMatch(/(^|_)(count|counts|score|percent|percentage|total|rating|tally|grade|index|rank|weight|ratio)(_|$)/);
      }
      // No default outcome: "no outcome recorded" is the absence of a row.
      expect(columns.rows.find((c) => c.column_name === 'outcome')).toMatchObject({ is_nullable: 'NO', column_default: null });
    } finally {
      await client.end();
    }
  });

  test('four words and no other; a note of at most 2000 characters', async () => {
    const client = await seededDatabase('soo_words');
    try {
      for (const outcome of ['met', 'partly_met', 'not_met', 'not_judged']) {
        await insertOutcome(client, { outcome });
      }
      expect(await count(client)).toBe(4);
      for (const outcome of ['exceeded', 'Met', '', 'partly met']) {
        await expect(insertOutcome(client, { outcome })).rejects.toThrow(/pilot_srun_obj_outcomes_outcome_check/);
      }
      await expect(insertOutcome(client, { outcome: null })).rejects.toThrow(/null value in column "outcome"/);
      await insertOutcome(client, { note: 'x'.repeat(2000) });
      await expect(insertOutcome(client, { note: 'x'.repeat(2001) })).rejects.toThrow(/pilot_srun_obj_outcomes_note_check/);
      // A note may be left empty: the outcome word stands alone.
      await insertOutcome(client, { note: '' });
      expect(await count(client)).toBe(6);
    } finally {
      await client.end();
    }
  });
});

describe('2. what an outcome needs', () => {
  test('the standing objective link, on the objective\'s own block', async () => {
    const client = await seededDatabase('soo_link');
    try {
      // obj-a2 is on block A, and run-1 supported block A, but nobody said
      // run-1 addressed obj-a2.
      await expect(insertOutcome(client, { objective_id: 'obj-a2' })).rejects.toThrow(/SESSION_OBJECTIVE_OUTCOME_NEEDS_LINK/);
      // obj-b is linked to run-1, but on block B: naming block A finds no link
      // on block A. This is what holds the objective to its own block: the
      // link's key requires the objective to be on the link's block.
      await expect(insertOutcome(client, { objective_id: 'obj-b', block_id: 'blk-a' })).rejects.toThrow(/SESSION_OBJECTIVE_OUTCOME_NEEDS_LINK/);
      // Another gym's objective and run, written as this gym: no such link here.
      await expect(insertOutcome(client, { run_id: 'run-other', objective_id: 'obj-other', block_id: 'blk-other' }))
        .rejects.toThrow(/SESSION_OBJECTIVE_OUTCOME_NEEDS_LINK/);
      // The other gym's coach writing into the other gym's own pair is fine; into this gym's is not.
      await insertOutcome(client, {
        organization_id: OTHER_ORG, run_id: 'run-other', objective_id: 'obj-other', block_id: 'blk-other', recorded_by_account_id: OTHER_COACH,
      });
      await expect(insertOutcome(client, { recorded_by_account_id: OTHER_COACH })).rejects.toThrow(/SESSION_OBJECTIVE_OUTCOME_WRITER_OF_THIS_GYM/);
      // The group run: each child's objective takes its own outcome on its own block.
      await insertOutcome(client, { objective_id: 'obj-b', block_id: 'blk-b', outcome: 'partly_met' });
      await insertOutcome(client);
      expect(await count(client, 'organization_id = $1', [ORG])).toBe(2);
    } finally {
      await client.end();
    }
  });

  test('a settled run: completed, abandoned or older than live-run tracking, never live', async () => {
    const client = await seededDatabase('soo_settled');
    try {
      await expect(insertOutcome(client, { run_id: 'run-live' })).rejects.toThrow(/SESSION_OBJECTIVE_OUTCOME_RUN_SETTLED/);
      await insertOutcome(client, { run_id: 'run-done' });
      await insertOutcome(client, { run_id: 'run-cut', outcome: 'not_met' });
      await insertOutcome(client, { run_id: 'run-1', outcome: 'not_judged' });
      expect(await count(client)).toBe(3);
      // Nothing about the run is written: its close-out stays as it was.
      const runs = await client.query(
        `select run_id, run_state, deviation_note, what_worked, what_did_not from pilot.session_script_runs
         where organization_id = $1 order by run_id`,
        [ORG],
      );
      expect(runs.rows).toEqual([
        { run_id: 'run-1', run_state: null, deviation_note: '', what_worked: '', what_did_not: '' },
        { run_id: 'run-cut', run_state: 'abandoned', deviation_note: '', what_worked: '', what_did_not: '' },
        { run_id: 'run-done', run_state: 'completed', deviation_note: '', what_worked: '', what_did_not: '' },
        { run_id: 'run-live', run_state: 'in_progress', deviation_note: '', what_worked: '', what_did_not: '' },
      ]);
    } finally {
      await client.end();
    }
  });

  test('a writer with an active coach or gym-admin seat in this gym', async () => {
    const client = await seededDatabase('soo_writer');
    try {
      await expect(insertOutcome(client, { recorded_by_account_id: DEMOTED })).rejects.toThrow(/SESSION_OBJECTIVE_OUTCOME_WRITER_OF_THIS_GYM/);
      await expect(insertOutcome(client, { recorded_by_account_id: null })).rejects.toThrow(/SESSION_OBJECTIVE_OUTCOME_WRITER_OF_THIS_GYM/);
      await client.query(`update pilot.organization_memberships set active_flag = false where account_id = $1`, [LEAVER]);
      await expect(insertOutcome(client, { recorded_by_account_id: LEAVER })).rejects.toThrow(/SESSION_OBJECTIVE_OUTCOME_WRITER_OF_THIS_GYM/);
      await insertOutcome(client, { recorded_by_account_id: ADMIN });
      await insertOutcome(client, { recorded_by_account_id: COACH });
      expect(await count(client)).toBe(2);
    } finally {
      await client.end();
    }
  });
});

describe('3. append-only', () => {
  test('a changed mind is a new row; nothing is edited or deleted by hand; the time is the database\'s', async () => {
    const client = await seededDatabase('soo_append');
    try {
      const first = await insertOutcome(client, { outcome: 'partly_met', note: 'Two rounds of three.' });
      const second = await insertOutcome(client, { outcome: 'met', note: 'Watched the film: it held all three.' });
      const rows = await client.query(`select outcome_id, outcome, note from ${T} order by recorded_at, outcome_id`);
      expect(rows.rows.map((r) => r.outcome_id).sort()).toEqual([first, second].sort());
      expect(rows.rows.map((r) => r.note).sort()).toEqual(['Two rounds of three.', 'Watched the film: it held all three.']);

      await expect(client.query(`update ${T} set outcome = 'not_met' where outcome_id = $1`, [first])).rejects.toThrow(/SESSION_OBJECTIVE_OUTCOME_IS_FIXED/);
      await expect(client.query(`update ${T} set recorded_by_account_id = null where outcome_id = $1`, [first])).rejects.toThrow(/SESSION_OBJECTIVE_OUTCOME_IS_FIXED/);
      await expect(client.query(`delete from ${T} where outcome_id = $1`, [first])).rejects.toThrow(/SESSION_OBJECTIVE_OUTCOME_IS_NOT_DELETED/);
      expect(await count(client)).toBe(2);

      // A recorded_at the writer supplies is replaced by the database's own.
      const backdated = await client.query(
        `insert into ${T} (organization_id, run_id, objective_id, block_id, outcome, recorded_by_account_id, recorded_at)
         values ($1, 'run-1', 'obj-a', 'blk-a', 'met', $2, '2001-01-01') returning recorded_at`,
        [ORG, COACH],
      );
      expect(new Date(backdated.rows[0].recorded_at).getFullYear()).toBeGreaterThan(2001);
    } finally {
      await client.end();
    }
  });

  test('from inside another trigger, only an account detach is admitted', async () => {
    const client = await seededDatabase('soo_nested');
    try {
      const id = await insertOutcome(client, { note: '' });
      await client.query(`create function pg_temp.soo_rewrite() returns trigger language plpgsql as $f$
        begin update pilot.session_run_objective_outcomes set note = 'rewritten' where objective_id = new.objective_id; return new; end $f$`);
      await client.query(`create trigger soo_rewrite_test after update on pilot.athlete_development_block_objectives
        for each row execute function pg_temp.soo_rewrite()`);
      await expect(client.query(`update pilot.athlete_development_block_objectives set updated_at = now()
        where organization_id = $1 and objective_id = 'obj-a'`, [ORG])).rejects.toThrow(/SESSION_OBJECTIVE_OUTCOME_IS_FIXED/);
      await client.query(`drop trigger soo_rewrite_test on pilot.athlete_development_block_objectives`);
      expect((await client.query(`select note from ${T} where outcome_id = $1`, [id])).rows).toEqual([{ note: '' }]);
    } finally {
      await client.end();
    }
  });
});

describe('4. what removes a row, and what does not', () => {
  test('unlinking keeps what the coach wrote; linking again finds it unchanged (OVERWATCH #2504 question 1: A)', async () => {
    const client = await seededDatabase('soo_unlink');
    try {
      const id = await insertOutcome(client);
      const before = (await client.query(`select * from ${T} where outcome_id = $1`, [id])).rows;
      // The objective link's own delete, as unlinkSessionFromObjective runs it.
      const removed = await client.query(
        `delete from pilot.session_run_block_objective_links
         where organization_id = $1 and run_id = 'run-1' and objective_id = 'obj-a' and block_id = 'blk-a' returning run_id`,
        [ORG],
      );
      expect(removed.rowCount).toBe(1);
      expect((await client.query(`select * from ${T} where outcome_id = $1`, [id])).rows).toEqual(before);
      // While unlinked, no new outcome can be written on the pair.
      await expect(insertOutcome(client)).rejects.toThrow(/SESSION_OBJECTIVE_OUTCOME_NEEDS_LINK/);
      // Removing the block link (which takes its objective links) keeps them too.
      await client.query(`delete from pilot.session_run_development_block_links where organization_id = $1 and run_id = 'run-1' and block_id = 'blk-a'`, [ORG]);
      expect((await client.query(`select * from ${T} where outcome_id = $1`, [id])).rows).toEqual(before);
      await client.query(`insert into pilot.session_run_development_block_links (organization_id, run_id, block_id, linked_by_account_id) values ($1, 'run-1', 'blk-a', $2)`, [ORG, COACH]);
      await client.query(`insert into pilot.session_run_block_objective_links (organization_id, run_id, objective_id, block_id, linked_by_account_id) values ($1, 'run-1', 'obj-a', 'blk-a', $2)`, [ORG, COACH]);
      expect((await client.query(`select * from ${T} where outcome_id = $1`, [id])).rows).toEqual(before);
    } finally {
      await client.end();
    }
  });

  test('the run going, or the objective going, takes its outcomes and no others', async () => {
    const client = await seededDatabase('soo_cascade');
    try {
      await insertOutcome(client, { run_id: 'run-done' });
      await insertOutcome(client, { run_id: 'run-cut' });
      await insertOutcome(client, { objective_id: 'obj-b', block_id: 'blk-b' });
      await client.query(`delete from pilot.session_script_runs where organization_id = $1 and run_id = 'run-done'`, [ORG]);
      expect(await count(client, `run_id = 'run-done'`)).toBe(0);
      expect(await count(client)).toBe(2);
      await client.query(`delete from pilot.athlete_development_block_objectives where organization_id = $1 and objective_id = 'obj-b'`, [ORG]);
      expect(await count(client, `objective_id = 'obj-b'`)).toBe(0);
      expect(await count(client)).toBe(1);
    } finally {
      await client.end();
    }
  });

  /* The retention purge (scripts/pilot-cleanup-deleted-data.mjs) removes a
     child with a bare per-athlete delete and relies on cascades. A row here
     that held it back would keep a soft-deleted minor's record past its
     retention date. */
  test('the retention purge takes one child\'s outcomes and leaves the other child\'s', async () => {
    const client = await seededDatabase('soo_purge');
    try {
      await insertOutcome(client);
      await insertOutcome(client, { objective_id: 'obj-b', block_id: 'blk-b' });
      await client.query(`update pilot.athletes set deleted_at = now() - interval '3 years' where organization_id = $1 and athlete_id = $2`, [ORG, KID_A]);
      // The statement the purge runs per athlete (pilot-cleanup-deleted-data.mjs, purge loop).
      const purged = await client.query(
        'delete from pilot.athletes where organization_id = $1 and athlete_id = $2 returning athlete_id',
        [ORG, KID_A],
      );
      expect(purged.rows.map((r) => r.athlete_id)).toEqual([KID_A]);
      expect((await client.query(`select objective_id from ${T}`)).rows).toEqual([{ objective_id: 'obj-b' }]);
      // The session itself is a gym record and stays.
      expect(Number((await client.query(`select count(*)::int as n from pilot.session_script_runs where run_id = 'run-1'`)).rows[0].n)).toBe(1);
    } finally {
      await client.end();
    }
  });

  test('deleting the recording account detaches it and keeps the words', async () => {
    const client = await seededDatabase('soo_account');
    try {
      const id = await insertOutcome(client, { recorded_by_account_id: LEAVER, note: 'Kept it.' });
      await client.query(`delete from pilot.organization_memberships where account_id = $1`, [LEAVER]);
      await client.query(`delete from pilot.accounts where account_id = $1`, [LEAVER]);
      expect((await client.query(`select recorded_by_account_id, outcome, note from ${T} where outcome_id = $1`, [id])).rows)
        .toEqual([{ recorded_by_account_id: null, outcome: 'met', note: 'Kept it.' }]);
    } finally {
      await client.end();
    }
  });
});

describe('5. the runner', () => {
  test('re-applies as a no-op on the full schema, under a caller search_path too', async () => {
    const client = await seededDatabase('soo_reapply');
    try {
      await insertOutcome(client);
      const rows = async () => (await client.query(`select * from ${T} order by outcome_id`)).rows;
      const before = await rows();
      await client.query('set search_path = pilot, public');
      try {
        await (await runner()).applyMigrationTransaction(client, migrationSql);
        expect((await client.query('show search_path')).rows[0].search_path).toBe('pilot, public');
      } finally {
        await client.query('reset search_path');
      }
      expect(await rows()).toEqual(before);
    } finally {
      await client.end();
    }
  });

  test('refuses a database where its predecessors never ran', async () => {
    const bare = await emptyDatabase('soo_base_only');
    try {
      await bare.query(baseSchemaSql);
      await expect((await runner()).applyMigrationTransaction(bare, migrationSql)).rejects.toThrow(/SESSION_OBJECTIVE_OUTCOMES_NOT_READY/);
      expect((await bare.query(`select to_regclass('${T}') as t`)).rows[0].t).toBeNull();
    } finally {
      await bare.end();
    }
  });

  test('refuses a table that is not the one it builds', async () => {
    const client = await seededDatabase('soo_tamper');
    try {
      const apply = async (sql: string) => (await runner()).applyMigrationTransaction(client, sql);
      await apply('select 1');
      await client.query(`alter table ${T} disable trigger trg_session_run_objective_outcomes_guard`);
      await expect(apply('select 1')).rejects.toThrow(/SESSION_OBJECTIVE_OUTCOMES_NOT_READY:.*trigger_ready/);
      await client.query(`alter table ${T} enable trigger trg_session_run_objective_outcomes_guard`);
      await client.query(`drop index pilot.idx_srun_obj_outcomes_by_run`);
      await expect(apply('select 1')).rejects.toThrow(/SESSION_OBJECTIVE_OUTCOMES_NOT_READY:.*indexes_ready/);
      await apply(migrationSql);
      await client.query(`alter table ${T} drop constraint pilot_srun_obj_outcomes_note_check`);
      await expect(apply(migrationSql)).rejects.toThrow(/SESSION_OBJECTIVE_OUTCOMES_NOT_READY:.*constraints_ready/);
      await client.query(`alter table ${T} add constraint pilot_srun_obj_outcomes_note_check check (char_length(note) <= 5000)`);
      await expect(apply(migrationSql)).rejects.toThrow(/SESSION_OBJECTIVE_OUTCOMES_NOT_READY:.*constraints_ready/);
      await client.query(`alter table ${T} drop constraint pilot_srun_obj_outcomes_note_check`);
      await client.query(`alter table ${T} add constraint pilot_srun_obj_outcomes_note_check check (char_length(note) <= 2000)`);
      await apply('select 1');
      await client.query(`create or replace function pilot.session_run_objective_outcomes_guard() returns trigger language plpgsql as $f$ begin return new; end $f$`);
      await expect(apply('select 1')).rejects.toThrow(/SESSION_OBJECTIVE_OUTCOMES_NOT_READY:.*guard_ready/);
    } finally {
      await client.end();
    }
  });
});

describe('6. the module (OUTCOME-1b)', () => {
  const record = (over: Partial<Parameters<typeof recordSessionObjectiveOutcome>[0]> = {}) =>
    recordSessionObjectiveOutcome({
      organizationId: ORG, runId: 'run-1', objectiveId: 'obj-a', blockId: 'blk-a',
      outcome: 'met', note: '  Kept off the ropes.  ', recordedByAccountId: COACH, ...over,
    });

  test('a coach or gym admin records on a settled run with a standing link; every record is its own row', async () => {
    const client = await seededDatabase('soo_mod_record');
    activeClient = client;
    try {
      const first = await record();
      expect(first).toEqual(expect.objectContaining({
        run_id: 'run-1', objective_id: 'obj-a', block_id: 'blk-a', outcome: 'met',
        note: 'Kept off the ropes.', recorded_by_account_id: COACH,
      }));
      const second = await record({ outcome: 'partly_met', note: undefined, recordedByAccountId: ADMIN });
      expect(second).toEqual(expect.objectContaining({ outcome: 'partly_met', note: '', recorded_by_account_id: ADMIN }));
      expect(second?.outcome_id).not.toBe(first?.outcome_id);
      for (const runId of ['run-done', 'run-cut']) {
        expect(await record({ runId, outcome: 'not_judged' })).not.toBeNull();
      }
      expect(await count(client)).toBe(4);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('anything the link or the run does not admit is the same hidden not-found, and writes nothing', async () => {
    const client = await seededDatabase('soo_mod_hidden');
    activeClient = client;
    try {
      for (const over of [
        { objectiveId: 'obj-a2' },                        // on the block, but this session is not marked as addressing it
        { objectiveId: 'obj-b' },                         // another child's objective on the same group run, under block A
        { blockId: 'blk-b' },                             // block A's objective, under the other child's block
        { runId: 'run-live' },                            // linked, but the session is still live
        { runId: 'run-other', objectiveId: 'obj-other', blockId: 'blk-other' }, // another gym's
        { runId: 'run-nope' },
        { objectiveId: 'obj-nope' },
      ]) {
        expect({ over, row: await record(over) }).toEqual({ over, row: null });
      }
      expect(await count(client)).toBe(0);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('no writing seat in this gym is a 403 before any read; an inactive account is a 403 from the guard, not a database error', async () => {
    const client = await seededDatabase('soo_mod_floor');
    activeClient = client;
    try {
      // The demoted account (membership 'parent') and another gym's coach: refused by the floor, even for ids that do not exist.
      for (const recordedByAccountId of [DEMOTED, OTHER_COACH]) {
        await expect(record({ recordedByAccountId })).rejects.toBeInstanceOf(ForbiddenError);
        await expect(record({ recordedByAccountId, runId: 'run-nope' })).rejects.toBeInstanceOf(ForbiddenError);
      }
      // Membership active, account switched off: hasBlockWriteMembership admits it, the guard does not.
      await client.query(`update pilot.accounts set active_flag = false where account_id = $1`, [LEAVER]);
      const refusal = await record({ recordedByAccountId: LEAVER }).catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(ForbiddenError);
      expect((refusal as ForbiddenError).code).toBe('SESSION_OBJECTIVE_OUTCOME_NOT_A_WRITER');
      expect(await count(client)).toBe(0);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('a fifth word or an over-long note is a bad request, and nothing is written', async () => {
    const client = await seededDatabase('soo_mod_input');
    activeClient = client;
    try {
      await expect(record({ outcome: 'mostly_met' })).rejects.toBeInstanceOf(ValidationError);
      await expect(record({ outcome: undefined })).rejects.toBeInstanceOf(ValidationError);
      await expect(record({ note: 'x'.repeat(2001) })).rejects.toBeInstanceOf(ValidationError);
      // 2000 characters of four UTF-8 bytes each fit the table's char_length cap.
      expect(await record({ note: '🥊'.repeat(2000) })).not.toBeNull();
      expect(await count(client)).toBe(1);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  // WEEKONE-1 PR a: an outcome on a 9:42 PM class from Dec 12, stored by the old writer on the UTC
  // day (Dec 13), reads and sorts as Dec 12.
  test('an outcome is dated by the night of its session, not the UTC day', async () => {
    const client = await seededDatabase('soo_mod_night');
    activeClient = client;
    try {
      await client.query(
        `insert into pilot.session_script_runs
           (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on, run_state, started_at, ended_at, created_at)
         values ($1, 'run-old-evening', 'scr-1', 1, $2, '2026-12-13', 'completed', '2026-12-13T02:42:00Z', '2026-12-13T03:40:00Z', '2026-12-13T03:40:00Z'),
                ($1, 'run-morning-12', 'scr-1', 1, $2, '2026-12-12', 'completed', '2026-12-12T15:00:00Z', '2026-12-12T16:00:00Z', '2026-12-12T16:00:00Z'),
                ($1, 'run-morning-13', 'scr-1', 1, $2, '2026-12-13', 'completed', '2026-12-13T15:00:00Z', '2026-12-13T16:00:00Z', '2026-12-13T16:00:00Z'),
                -- A day the coach gave, stored the same day as the old evening run but created earlier:
                -- only night order puts it ahead of the old evening run.
                ($1, 'run-given-13', 'scr-1', 1, $2, '2026-12-13', 'completed', '2026-12-12T15:00:00Z', '2026-12-12T16:00:00Z', '2026-12-12T16:00:00Z')`,
        [ORG, COACH],
      );
      for (const runId of ['run-old-evening', 'run-morning-12', 'run-morning-13', 'run-given-13']) {
        await client.query(
          `insert into pilot.session_run_development_block_links (organization_id, run_id, block_id, linked_by_account_id) values ($1, $2, 'blk-b', $3)`,
          [ORG, runId, COACH],
        );
        await client.query(
          `insert into pilot.session_run_block_objective_links (organization_id, run_id, objective_id, block_id, linked_by_account_id)
           values ($1, $2, 'obj-b', 'blk-b', $3)`,
          [ORG, runId, COACH],
        );
        expect(await record({ runId, objectiveId: 'obj-b', blockId: 'blk-b' })).not.toBeNull();
      }
      const rows = (await listOutcomesForBlock(ORG, 'blk-b')).filter((row) => row.run_id !== 'run-1');
      expect(rows.map((row) => [row.run_id, row.delivered_on])).toEqual([
        ['run-morning-13', '2026-12-13'],
        ['run-given-13', '2026-12-13'],
        ['run-old-evening', '2026-12-12'],
        ['run-morning-12', '2026-12-12'],
      ]);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('the block read: this block only, only while the link stands, newest first, the session named, nothing counted', async () => {
    const client = await seededDatabase('soo_mod_read');
    activeClient = client;
    try {
      // A plain session (no script), completed (pilot_ssrun_plain_has_state: a plain run always has a state).
      await client.query(
        `insert into pilot.session_script_runs
           (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on, run_state, started_at, ended_at)
         values ($1, 'run-plain', null, null, $2, '2026-08-05', 'completed', now() - interval '2 hours', now() - interval '1 hour')`,
        [ORG, COACH],
      );
      await client.query(
        `insert into pilot.session_run_development_block_links (organization_id, run_id, block_id, linked_by_account_id) values ($1, 'run-plain', 'blk-a', $2)`,
        [ORG, COACH],
      );
      await client.query(
        `insert into pilot.session_run_block_objective_links (organization_id, run_id, objective_id, block_id, linked_by_account_id)
         values ($1, 'run-plain', 'obj-a2', 'blk-a', $2)`,
        [ORG, COACH],
      );

      const older = await record({ outcome: 'not_met', note: 'Dropped the hands late.' });
      await client.query(`select pg_sleep(0.01)`);
      const newer = await record({ outcome: 'partly_met', note: 'Better in round two.' });
      const done = await record({ runId: 'run-done', outcome: 'met' });
      const plain = await record({ runId: 'run-plain', objectiveId: 'obj-a2', outcome: 'not_judged', note: '' });
      // The other child's objective on the same group run, through the other block.
      const otherChild = await record({ objectiveId: 'obj-b', blockId: 'blk-b' });
      expect(otherChild).not.toBeNull();

      const rows = await listOutcomesForBlock(ORG, 'blk-a');
      expect(rows.map((row) => [row.run_id, row.objective_id, row.outcome_id])).toEqual([
        ['run-done', 'obj-a', done?.outcome_id],
        ['run-1', 'obj-a', newer?.outcome_id],
        ['run-1', 'obj-a', older?.outcome_id],
        ['run-plain', 'obj-a2', plain?.outcome_id],
      ]);
      expect(rows.find((row) => row.run_id === 'run-plain')).toEqual(expect.objectContaining({ script_name: 'Plain session', delivered_on: '2026-08-05' }));
      expect(rows.find((row) => row.run_id === 'run-1')).toEqual(expect.objectContaining({ script_name: 'Tuesday Technical', delivered_on: '2026-08-10' }));
      expect(Object.keys(rows[0]).sort()).toEqual([
        'block_id', 'delivered_on', 'note', 'objective_id', 'outcome', 'outcome_id',
        'recorded_at', 'recorded_by_account_id', 'run_id', 'script_name',
      ]);
      // Block B's read never returns block A's outcomes, and the reverse.
      expect((await listOutcomesForBlock(ORG, 'blk-b')).map((row) => row.outcome_id)).toEqual([otherChild?.outcome_id]);
      // Another gym's read of the same block id finds nothing.
      expect(await listOutcomesForBlock(OTHER_ORG, 'blk-a')).toEqual([]);

      // Unlinked: the rows stay in the table but are not read, and recording is refused. Relinked: they are back.
      await client.query(`delete from pilot.session_run_block_objective_links where organization_id = $1 and run_id = 'run-1' and objective_id = 'obj-a'`, [ORG]);
      expect((await listOutcomesForBlock(ORG, 'blk-a')).map((row) => row.run_id)).toEqual(['run-done', 'run-plain']);
      expect(await record()).toBeNull();
      expect(await count(client, `run_id = 'run-1' and objective_id = 'obj-a'`)).toBe(2);
      await client.query(
        `insert into pilot.session_run_block_objective_links (organization_id, run_id, objective_id, block_id, linked_by_account_id)
         values ($1, 'run-1', 'obj-a', 'blk-a', $2)`,
        [ORG, COACH],
      );
      expect((await listOutcomesForBlock(ORG, 'blk-a')).map((row) => row.outcome_id)).toEqual(
        [done?.outcome_id, newer?.outcome_id, older?.outcome_id, plain?.outcome_id],
      );
    } finally {
      activeClient = null;
      await client.end();
    }
  });
});
