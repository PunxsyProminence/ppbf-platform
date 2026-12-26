// Real PostgreSQL-backed suite for
// infra/azure/pilot_slice_postgres_training_attempt_drill_migration.sql (lane
// ATTEMPT-DRILL-1; OVERWATCH GO 8094327337 on issue #3013): an attempt can name
// the library drill it was made at.
//
// THE SCHEMA THE MIGRATION WILL MEET: BEFORE is the base schema plus every
// migration ahead of this one in the apply workflow's own order, with one
// attempt already stored. AFTER is a copy with the migration applied through its
// runner. The tests work on copies of the two.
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

jest.setTimeout(300_000);

const DATA_DIR = path.join(os.tmpdir(), `ppbf-training-attempt-drill-pg-test-${Date.now()}`);
const SCRIPTS_DIR = path.resolve(__dirname, '../../../scripts');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.join(SCRIPTS_DIR, 'pilot-apply-training-attempt-drill-migration.mjs');
const BASE_FILE = 'pilot_slice_postgres.sql';
const MIGRATION_FILE = 'pilot_slice_postgres_training_attempt_drill_migration.sql';
const FAIL_LINE = 'PILOT TRAINING ATTEMPT DRILL MIGRATION FAIL';

const BEFORE = 'attdrill_before';
const AFTER = 'attdrill_after';
const ORG = 'org-attdrill';
const OTHER_ORG = 'org-attdrill-other';
const COACH = 'acct-attdrill-coach';
const ATHLETE = 'ath-attdrill-1';
const OLD_ATTEMPT = 'att-attdrill-old';

type Apply = (client: Client, sql: string) => Promise<void>;

// Jest's CJS transform rewrites a bare import() into require(), which cannot
// load an ESM .mjs module; same pattern as the other migration suites.
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;
const loadScript = (file: string) => nativeDynamicImport(pathToFileURL(path.join(SCRIPTS_DIR, file)).href);
const readSql = (file: string) => fs.readFile(path.join(INFRA_DIR, file), 'utf8');

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let apply: Apply;
let describeFailure: (error: unknown) => string;
let migrationSql: string;
let migrationFiles: string[];

function connectionStringFor(database: string): string {
  return `postgres://postgres:postgres@localhost:${PG_PORT}/${database}`;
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

async function connect(database: string): Promise<Client> {
  const client = new Client({ connectionString: connectionStringFor(database) });
  await client.connect();
  return client;
}

/** Creates `name` (a copy of `template`, or empty) and runs `work` on it. */
async function withDatabase(name: string, template: string | null, work: (client: Client) => Promise<void>): Promise<void> {
  const admin = await connect('postgres');
  try {
    await admin.query(`drop database if exists ${name} with (force)`);
    await admin.query(`create database ${name}${template ? ` template ${template}` : ''}`);
  } finally {
    await admin.end();
  }
  const client = await connect(name);
  try {
    await work(client);
  } finally {
    await client.end();
  }
}

async function addDrill(client: Client, org: string, drillId: string): Promise<void> {
  await client.query(
    `insert into pilot.drill_library
       (organization_id, drill_id, lineage_id, name, category, target_behavior, purpose, standard_setup, execution,
        what_good_looks_like, what_bad_looks_like)
     values ($1, $2, $2, $2, 'c', 't', 'p', 's', 'e', 'g', 'b')`,
    [org, drillId],
  );
}

/** Like today's writer, the insert does not name drill_id when no drill is given. */
async function addAttempt(client: Client, attemptId: string, drillId?: string): Promise<void> {
  const named = drillId === undefined ? [] : [drillId];
  await client.query(
    `insert into pilot.training_attempts
       (organization_id, attempt_id, athlete_id, metric_kind, target_value, achieved_value, made, recorded_by_account_id${named.length ? ', drill_id' : ''})
     values ($1, $2, $3, 'reps', 10, 12, true, $4${named.length ? ', $5' : ''})`,
    [ORG, attemptId, ATHLETE, COACH, ...named],
  );
}

async function refusal(promise: Promise<unknown>): Promise<{ code?: string; constraint?: string }> {
  try {
    await promise;
  } catch (error) {
    const { code, constraint } = error as { code?: string; constraint?: string };
    return { code, constraint };
  }
  throw new Error('expected the statement to be refused');
}

const DRILL_KEY_REFUSAL = { code: '23503', constraint: 'pilot_training_attempts_drill_fk' };

/** Every column, constraint and index of the attempts table, as the catalog prints them. */
async function shape(client: Client): Promise<string[]> {
  return (await client.query<{ line: string }>(
    `select 'column ' || attname || ' ' || format_type(atttypid, atttypmod) || ' ' || attnotnull as line
       from pg_attribute where attrelid = 'pilot.training_attempts'::regclass and attnum > 0 and not attisdropped
     union all select 'constraint ' || conname || ' ' || pg_get_constraintdef(oid) || ' ' || convalidated
       from pg_constraint where conrelid = 'pilot.training_attempts'::regclass
     union all select 'index ' || pg_get_indexdef(indexrelid)
       from pg_index where indrelid = 'pilot.training_attempts'::regclass
     order by 1`,
  )).rows.map((row) => row.line);
}

/** The runner as the workflow starts it: its own process, given only the environment. */
async function runCli(connectionString: string, expectedDatabase: string): Promise<{ code: number | null; output: string }> {
  const child = spawn(process.execPath, [RUNNER_PATH], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PPBF_POSTGRES_DISABLE_SSL: 'true',
      AZURE_POSTGRES_CONNECTION_STRING: connectionString,
      PPBF_EXPECTED_POSTGRES_HOSTNAME: 'localhost',
      PPBF_EXPECTED_POSTGRES_DATABASE: expectedDatabase,
    },
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  const code = await new Promise<number | null>((resolve) => { child.once('close', resolve); });
  return { code, output };
}

beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [path.join(SCRIPTS_DIR, 'test-embedded-pg-server.mjs'), DATA_DIR, String(PG_PORT)], {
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

  const runner = await loadScript('pilot-apply-training-attempt-drill-migration.mjs');
  apply = runner.applyMigrationTransaction as Apply;
  describeFailure = runner.describeFailure as typeof describeFailure;
  migrationSql = await readSql(MIGRATION_FILE);
  const fullSchema = await loadScript('lib/full-schema.mjs');
  migrationFiles = await (fullSchema.listMigrationFiles as (dir: string) => Promise<string[]>)(INFRA_DIR);
  const position = migrationFiles.indexOf(MIGRATION_FILE);
  if (position < 0) throw new Error(`${MIGRATION_FILE} is not in the apply workflow's all list`);

  await withDatabase(BEFORE, null, async (client) => {
    for (const file of [BASE_FILE, ...migrationFiles.slice(0, position)]) await client.query(await readSql(file));
    for (const org of [ORG, OTHER_ORG]) {
      await client.query(
        `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org],
      );
      await client.query(
        `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
         values ($1, 'boxing', 'Boxing', 'striking', 'head_impact') on conflict do nothing`,
        [org],
      );
    }
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
      [COACH, ORG],
    );
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
          coach_id, created_at, updated_at)
       values ($1, $2, 'Drill Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
      [ORG, ATHLETE, COACH],
    );
    await addDrill(client, ORG, 'jab');
    await addDrill(client, ORG, 'hook');
    await addDrill(client, OTHER_ORG, 'elsewhere');
    await addAttempt(client, OLD_ATTEMPT);
  });
  await withDatabase(AFTER, BEFORE, (client) => apply(client, migrationSql));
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

describe('what the migration adds', () => {
  test('one column, one key and one index, and the stored attempt is unchanged with no drill', async () => {
    await withDatabase('attdrill_adds', BEFORE, async (client) => {
      const read = async () => ({
        shape: await shape(client),
        row: (await client.query('select * from pilot.training_attempts')).rows,
        view: (await client.query('select * from pilot.v_training_attempts_effective')).rows,
        file: (await client.query(`select pg_relation_filenode('pilot.training_attempts') as node`)).rows,
      });
      const before = await read();
      expect(before.row).toHaveLength(1);
      await apply(client, migrationSql);
      const after = await read();

      expect(after.shape.filter((line) => !before.shape.includes(line))).toEqual([
        'column drill_id text false',
        'constraint pilot_training_attempts_drill_fk FOREIGN KEY (organization_id, drill_id) REFERENCES pilot.drill_library(organization_id, drill_id) true',
        'index CREATE INDEX idx_training_attempts_drill ON pilot.training_attempts USING btree (organization_id, drill_id) WHERE (drill_id IS NOT NULL)',
      ]);
      expect(before.shape.filter((line) => !after.shape.includes(line))).toEqual([]);
      expect(after.row).toEqual([{ ...before.row[0], drill_id: null }]);
      expect(after.view).toEqual(before.view);
      // The same file on disk: the table was not rewritten.
      expect(after.file).toEqual(before.file);
    });
  });

  test('an attempt can name its own gym\'s drill or none; another gym\'s drill and an unknown one are refused', async () => {
    await withDatabase('attdrill_names', AFTER, async (client) => {
      await addAttempt(client, 'att-jab', 'jab');
      await addAttempt(client, 'att-none');
      expect(await refusal(addAttempt(client, 'att-elsewhere', 'elsewhere'))).toEqual(DRILL_KEY_REFUSAL);
      expect(await refusal(addAttempt(client, 'att-unknown', 'unknown'))).toEqual(DRILL_KEY_REFUSAL);
      expect((await client.query('select attempt_id, drill_id from pilot.training_attempts order by 1')).rows).toEqual([
        { attempt_id: OLD_ATTEMPT, drill_id: null },
        { attempt_id: 'att-jab', drill_id: 'jab' },
        { attempt_id: 'att-none', drill_id: null },
      ]);
    });
  });

  test('a drill an attempt names cannot be deleted, another can; deleting the athlete still removes the attempts', async () => {
    await withDatabase('attdrill_deletes', AFTER, async (client) => {
      await addAttempt(client, 'att-jab', 'jab');
      expect(await refusal(client.query(`delete from pilot.drill_library where drill_id = 'jab'`))).toEqual(DRILL_KEY_REFUSAL);
      expect((await client.query(`delete from pilot.drill_library where drill_id = 'hook'`)).rowCount).toBe(1);
      expect((await client.query('delete from pilot.athletes where athlete_id = $1', [ATHLETE])).rowCount).toBe(1);
      expect((await client.query('select 1 from pilot.training_attempts')).rows).toEqual([]);
      expect((await client.query(`delete from pilot.drill_library where drill_id = 'jab'`)).rowCount).toBe(1);
    });
  });

  test('the duplicate-drill cleanup accepts the new key: it answers as it did before the migration', async () => {
    const { readSnapshot } = await loadScript('pilot-duplicate-reference-drills.mjs') as {
      readSnapshot: (client: Client, options: { copyA: string; copyB: string }) => Promise<{ refusal?: string; foreign_keys?: string[] }>;
    };
    const options = { copyA: ORG, copyB: OTHER_ORG };
    await withDatabase('attdrill_cleanup', BEFORE, async (client) => {
      const before = await readSnapshot(client, options);
      expect(before.refusal).not.toBe('UNKNOWN_FOREIGN_KEY');
      await apply(client, migrationSql);
      expect(await readSnapshot(client, options)).toEqual(before);
      // The control: a key that set the drill to null would stop that script.
      await client.query(`alter table pilot.training_attempts drop constraint pilot_training_attempts_drill_fk,
        add constraint pilot_training_attempts_drill_fk foreign key (organization_id, drill_id)
          references pilot.drill_library(organization_id, drill_id) on delete set null (drill_id)`);
      expect(await readSnapshot(client, options)).toEqual({
        refusal: 'UNKNOWN_FOREIGN_KEY', foreign_keys: ['training_attempts.pilot_training_attempts_drill_fk'],
      });
    });
  });
});

describe('running it again', () => {
  test('a second apply changes nothing and takes no lock on a pilot table that blocks a write', async () => {
    await withDatabase('attdrill_twice', AFTER, async (client) => {
      await addAttempt(client, 'att-jab', 'jab');
      const before = [await shape(client), (await client.query('select * from pilot.training_attempts order by attempt_id')).rows];
      await apply(client, migrationSql);
      expect([await shape(client), (await client.query('select * from pilot.training_attempts order by attempt_id')).rows]).toEqual(before);

      await client.query('begin');
      await client.query(migrationSql);
      const held = await client.query(
        `select c.relname, l.mode from pg_locks l join pg_class c on c.oid = l.relation
          where l.pid = pg_backend_pid() and c.relnamespace = 'pilot'::regnamespace
            and l.mode not in ('AccessShareLock', 'RowShareLock', 'RowExclusiveLock')`,
      );
      await client.query('rollback');
      expect(held.rows).toEqual([]);
    });
  });

  test('every migration in the all list runs again after it, and the attempts keep their drill', async () => {
    await withDatabase('attdrill_all_again', AFTER, async (client) => {
      await addAttempt(client, 'att-jab', 'jab');
      const before = await shape(client);
      for (const file of migrationFiles) {
        await client.query(await readSql(file)).catch((error: Error) => {
          throw new Error(`${file} failed on its second run: ${error.message}`);
        });
      }
      // The older attempt migrations through their own runners, whose readiness
      // checks read this table and its view.
      for (const slug of ['training-attempts', 'sparring-attempt-contexts', 'training-attempt-reviews', 'training-attempt-partials']) {
        const runner = await loadScript(`pilot-apply-${slug}-migration.mjs`);
        await (runner.applyMigrationTransaction as Apply)(client, await readSql(`pilot_slice_postgres_${slug.replaceAll('-', '_')}_migration.sql`));
      }
      expect(await shape(client)).toEqual(before);
      expect((await client.query(`select drill_id from pilot.training_attempts where attempt_id = 'att-jab'`)).rows).toEqual([{ drill_id: 'jab' }]);
    });
  });
});

describe('the runner', () => {
  const KEY = 'alter table pilot.training_attempts drop constraint pilot_training_attempts_drill_fk';
  const ADD_KEY = `${KEY}, add constraint pilot_training_attempts_drill_fk foreign key (organization_id, drill_id) references pilot.drill_library(organization_id, drill_id)`;
  const INDEX = 'drop index pilot.idx_training_attempts_drill; create index idx_training_attempts_drill on pilot.training_attempts';

  test.each([
    ['a default on the column', `alter table pilot.training_attempts alter column drill_id set default 'jab'`, 'column_ready'],
    ['a column that cannot be empty', `delete from pilot.training_attempts;
      alter table pilot.training_attempts alter column drill_id set not null`, 'column_ready'],
    // Here the key and the index are missing, so the migration adds them before readiness refuses: the
    // unchanged shape shows they were rolled back.
    ['a column of another type', `alter table pilot.training_attempts drop column drill_id;
      alter table pilot.training_attempts add column drill_id varchar(50)`, 'column_ready'],
    ['a key that sets the drill to null', `${ADD_KEY} on delete set null (drill_id)`, 'key_ready'],
    ['a key that was never checked', `${ADD_KEY} not valid`, 'key_ready'],
    ['a second key onto the library', `alter table pilot.training_attempts add constraint another_drill_fk
      foreign key (organization_id, drill_id) references pilot.drill_library(organization_id, drill_id) on delete cascade`, 'only_key_ready'],
    ['an index over the drill alone', `${INDEX} (drill_id) where drill_id is not null`, 'index_ready'],
    ['an index a failed build left invalid', `update pg_index set indisvalid = false
      where indexrelid = 'pilot.idx_training_attempts_drill'::regclass`, 'index_ready'],
  ])('refuses %s, and leaves it as it was', async (_label, change, missing) => {
    await withDatabase('attdrill_not_ready', AFTER, async (client) => {
      await client.query(change);
      const before = await shape(client);
      // Read from a second connection too: what this one sees could still be uncommitted.
      const error = await apply(client, migrationSql).catch((caught: unknown) => caught);
      expect(describeFailure(error)).toBe(`TRAINING_ATTEMPT_DRILL_NOT_READY: ${missing}`);
      const other = await connect('attdrill_not_ready');
      try {
        expect(await shape(other)).toEqual(before);
      } finally {
        await other.end();
      }
    });
  });

  test.each([
    ['key', KEY],
    ['index', 'drop index pilot.idx_training_attempts_drill'],
  ])('puts back a missing %s, also with pilot on the search_path', async (_label, change) => {
    await withDatabase('attdrill_put_back', AFTER, async (client) => {
      const before = await shape(client);
      await client.query(change);
      expect(await shape(client)).not.toEqual(before);
      await client.query('set search_path to pilot, public');
      await apply(client, migrationSql);
      await client.query('reset search_path');
      expect(await shape(client)).toEqual(before);
    });
  });

  test('names the missing table when either one is absent', async () => {
    await withDatabase('attdrill_absent', null, async (client) => {
      const attempt = () => apply(client, migrationSql).then(() => 'applied', describeFailure);
      expect(await attempt()).toBe('TRAINING_ATTEMPT_DRILL_NOT_READY: pilot.training_attempts does not exist -- apply the training-attempts migration first');
      await client.query('create schema pilot; create table pilot.training_attempts (organization_id text)');
      expect(await attempt()).toBe('TRAINING_ATTEMPT_DRILL_NOT_READY: pilot.drill_library does not exist -- apply the drill-library-v3 migration first');
    });
  });

  test('applies it from the command line; its failures print fixed text, never the driver\'s', async () => {
    await withDatabase('attdrill_cli', BEFORE, async (client) => {
      const applied = await runCli(connectionStringFor('attdrill_cli'), 'attdrill_cli');
      expect(applied.output).toContain('PILOT TRAINING ATTEMPT DRILL MIGRATION PASS');
      expect(applied.code).toBe(0);
      expect(await shape(client)).toContain('column drill_id text false');
    });
    // PostgreSQL's own words here would be: database "attdrill_missing" does not exist.
    expect(await runCli(connectionStringFor('attdrill_missing'), 'attdrill_missing'))
      .toEqual({ code: 1, output: `${FAIL_LINE}\nTRAINING_ATTEMPT_DRILL_CONNECT_FAILED (SQLSTATE 3D000)\n` });
    expect(await runCli(connectionStringFor('attdrill_cli'), 'another_database'))
      .toEqual({ code: 1, output: `${FAIL_LINE}\nPOSTGRES_TARGET_MISMATCH\n` });
    expect(await runCli('', 'postgres')).toEqual({ code: 1, output: `${FAIL_LINE}\nMISSING_AZURE_POSTGRES_CONNECTION_STRING\n` });
    // A failure PostgreSQL words itself: the key cannot join a number to the library's text.
    await withDatabase('attdrill_cli_driver', BEFORE, async (client) => {
      await client.query('alter table pilot.training_attempts add column drill_id integer');
      expect(await runCli(connectionStringFor('attdrill_cli_driver'), 'attdrill_cli_driver'))
        .toEqual({ code: 1, output: `${FAIL_LINE}\nTRAINING_ATTEMPT_DRILL_APPLY_FAILED (SQLSTATE 42804)\n` });
    });

    const driver = (code: unknown) => Object.assign(new Error('postgres://user:secret@host/db refused'), { code });
    expect(describeFailure(driver('55P03'))).toBe('TRAINING_ATTEMPT_DRILL_APPLY_FAILED (SQLSTATE 55P03)');
    expect(describeFailure(driver('ECONNREFUSED'))).toBe('TRAINING_ATTEMPT_DRILL_APPLY_FAILED (no SQLSTATE)');
  });

  /** Resolves with the runner's process id once it is waiting for a lock in `database`. Not inside a transaction: it would read one snapshot. */
  async function waitingRunner(client: Client, database: string): Promise<number> {
    for (let i = 0; i < 300; i += 1) {
      const { rows } = await client.query<{ pid: number }>(
        `select pid from pg_stat_activity where datname = $1 and wait_event_type = 'Lock'`, [database],
      );
      if (rows[0]) return rows[0].pid;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('the runner never waited for a lock');
  }

  test('while it waits for the library the attempts stay free; a wait over 10 seconds, or a cut connection, applies nothing', async () => {
    await withDatabase('attdrill_wait', BEFORE, async (client) => {
      const before = await shape(client);
      const watcher = await connect('attdrill_wait');
      // A write to the library that has not finished.
      await client.query('begin');
      await client.query('lock table pilot.drill_library in row exclusive mode');

      const cut = runCli(connectionStringFor('attdrill_wait'), 'attdrill_wait');
      const pid = await waitingRunner(watcher, 'attdrill_wait');
      expect((await client.query(
        `select mode from pg_locks where pid = $1 and relation = 'pilot.training_attempts'::regclass`, [pid],
      )).rows).toEqual([]);
      await client.query('select pg_terminate_backend($1)', [pid]);
      expect(await cut).toEqual({ code: 1, output: `${FAIL_LINE}\nTRAINING_ATTEMPT_DRILL_APPLY_FAILED (SQLSTATE 57P01)\n` });

      expect(await runCli(connectionStringFor('attdrill_wait'), 'attdrill_wait'))
        .toEqual({ code: 1, output: `${FAIL_LINE}\nTRAINING_ATTEMPT_DRILL_APPLY_FAILED (SQLSTATE 55P03)\n` });
      await client.query('rollback');
      expect(await shape(client)).toEqual(before);
      await watcher.end();
    });
  });
});
