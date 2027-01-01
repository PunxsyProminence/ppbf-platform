// Real PostgreSQL-backed suite for
// infra/azure/pilot_slice_postgres_behaviour_key_direction_migration.sql
// (ALGO-BEHAVIOUR-DIRECTION, issue #3005 comment 8094867581): a behaviour name
// can say which way is better.
//
// THE SCHEMA THE MIGRATION WILL MEET: BEFORE is the base schema plus every
// migration ahead of this one in the apply workflow's own order, with one name
// already stored. AFTER is a copy with the migration applied through its runner.
// The tests work on copies of the two.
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

const DATA_DIR = path.join(os.tmpdir(), `ppbf-behaviour-key-direction-pg-test-${Date.now()}`);
const SCRIPTS_DIR = path.resolve(__dirname, '../../../scripts');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.join(SCRIPTS_DIR, 'pilot-apply-behaviour-key-direction-migration.mjs');
const BASE_FILE = 'pilot_slice_postgres.sql';
const LOOP_FILE = 'pilot_slice_postgres_learning_loop_migration.sql';
const MIGRATION_FILE = 'pilot_slice_postgres_behaviour_key_direction_migration.sql';
const FAIL_LINE = 'PILOT BEHAVIOUR KEY DIRECTION MIGRATION FAIL';

const BEFORE = 'keydir_before';
const AFTER = 'keydir_after';
const ORG = 'org-keydir';
const COACH = 'acct-keydir-coach';
const LEAVER = 'acct-keydir-leaver';
const OLD_NAME = 'drops_the_hand';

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

async function addName(client: Client, key: string, direction?: string | null, creator = COACH): Promise<void> {
  const named = direction === undefined ? [] : [direction];
  await client.query(
    `insert into pilot.behaviour_keys
       (organization_id, behaviour_key, label, skill_id, created_by_account_id${named.length ? ', improvement_direction' : ''})
     values ($1, $2, 'Rosa drops the hand', 'SK-JAB-01', $3${named.length ? ', $4' : ''})`,
    [ORG, key, creator, ...named],
  );
}

/** Changes one stored name by the given SET text. */
const change = (client: Client, set: string, key = OLD_NAME) => client.query(
  `update pilot.behaviour_keys set ${set} where organization_id = $1 and behaviour_key = $2`, [ORG, key],
);
const names = async (client: Client) => (await client.query('select * from pilot.behaviour_keys order by behaviour_key')).rows;
const directionOf = async (client: Client, key = OLD_NAME) => (await client.query(
  'select improvement_direction from pilot.behaviour_keys where behaviour_key = $1', [key],
)).rows[0]?.improvement_direction;

const CHECK_REFUSAL = { code: '23514', constraint: 'pilot_behaviour_keys_improvement_direction_check' };
const FIXED = { code: '23514', constraint: 'pilot_behaviour_keys_meaning_fixed' };

/** Every column, constraint and trigger of the names table and its guard's body, as the catalog has them. */
async function shape(client: Client): Promise<string[]> {
  return (await client.query<{ line: string }>(
    `select 'column ' || attname || ' ' || format_type(atttypid, atttypmod) || ' ' || attnotnull || ' ' || atthasdef as line
       from pg_attribute where attrelid = 'pilot.behaviour_keys'::regclass and attnum > 0 and not attisdropped
     union all select 'constraint ' || conname || ' ' || pg_get_constraintdef(oid) || ' ' || convalidated
       from pg_constraint where conrelid = 'pilot.behaviour_keys'::regclass
     union all select 'trigger ' || pg_get_triggerdef(oid) || ' ' || tgenabled::text
       from pg_trigger where tgrelid = 'pilot.behaviour_keys'::regclass and not tgisinternal
     union all select 'guard ' || md5(prosrc) from pg_proc where oid = 'pilot.behaviour_keys_guard()'::regprocedure
     order by 1`,
  )).rows.map((row) => row.line);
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

  const runner = await loadScript('pilot-apply-behaviour-key-direction-migration.mjs');
  apply = runner.applyMigrationTransaction as Apply;
  describeFailure = runner.describeFailure as typeof describeFailure;
  migrationSql = await readSql(MIGRATION_FILE);
  const fullSchema = await loadScript('lib/full-schema.mjs');
  migrationFiles = await (fullSchema.listMigrationFiles as (dir: string) => Promise<string[]>)(INFRA_DIR);
  const position = migrationFiles.indexOf(MIGRATION_FILE);
  if (position < 0) throw new Error(`${MIGRATION_FILE} is not in the apply workflow's all list`);

  await withDatabase(BEFORE, null, async (client) => {
    for (const file of [BASE_FILE, ...migrationFiles.slice(0, position)]) await client.query(await readSql(file));
    await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [ORG]);
    for (const coach of [COACH, LEAVER]) {
      await client.query(
        `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`, [coach, ORG],
      );
      await client.query(
        `insert into pilot.organization_memberships (organization_id, account_id, role, active_flag) values ($1, $2, 'coach', true)
         on conflict do nothing`,
        [ORG, coach],
      );
    }
    await addName(client, OLD_NAME);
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
  test('one nullable column and its check; the stored name is unchanged and says nothing', async () => {
    await withDatabase('keydir_adds', BEFORE, async (client) => {
      const read = async () => ({
        shape: await shape(client),
        rows: await names(client),
        file: (await client.query(`select pg_relation_filenode('pilot.behaviour_keys') as node`)).rows,
      });
      const before = await read();
      expect(before.rows).toHaveLength(1);
      await apply(client, migrationSql);
      const after = await read();
      expect(after.shape.filter((line) => !before.shape.includes(line))).toEqual([
        'column improvement_direction text false false',
        `constraint pilot_behaviour_keys_improvement_direction_check CHECK ((improvement_direction = ANY (ARRAY['decrease'::text, 'increase'::text]))) true`,
      ]);
      expect(before.shape.filter((line) => !after.shape.includes(line))).toEqual([]);
      expect(after.rows).toEqual([{ ...before.rows[0], improvement_direction: null }]);
      // The same file on disk: the table was not rewritten.
      expect(after.file).toEqual(before.file);
    });
  });

  test('a new name may carry either word or none, and no other word', async () => {
    await withDatabase('keydir_words', AFTER, async (client) => {
      await addName(client, 'less', 'decrease');
      await addName(client, 'more', 'increase');
      await addName(client, 'unsaid');
      for (const word of ['', 'better', 'Decrease', ' increase']) {
        expect([word, await refusal(addName(client, 'refused', word))]).toEqual([word, CHECK_REFUSAL]);
      }
      expect((await names(client)).map((row) => [row.behaviour_key, row.improvement_direction])).toEqual([
        [OLD_NAME, null], ['less', 'decrease'], ['more', 'increase'], ['unsaid', null],
      ]);
    });
  });

  test('a stored name\'s direction can be set and corrected, never cleared, and nothing moves with it', async () => {
    await withDatabase('keydir_guard', AFTER, async (client) => {
      await change(client, `improvement_direction = 'decrease'`);
      expect(await directionOf(client)).toBe('decrease');
      await change(client, `improvement_direction = 'increase'`);
      expect(await directionOf(client)).toBe('increase');
      for (const set of [
        'improvement_direction = null',
        `improvement_direction = 'decrease', label = 'Something else'`,
        `improvement_direction = 'decrease', skill_id = 'SK-HOOK-01'`,
        `improvement_direction = 'decrease', status = 'retired'`,
        `improvement_direction = 'decrease', created_by_account_id = null`,
        `improvement_direction = null, status = 'retired'`,
        `improvement_direction = 'decrease', created_at = created_at - interval '1 day'`,
        `improvement_direction = 'decrease', behaviour_key = 'another_key'`,
        `improvement_direction = 'decrease', organization_id = 'org-elsewhere'`,
      ]) expect([set, await refusal(change(client, set))]).toEqual([set, FIXED]);
      expect(await refusal(change(client, `improvement_direction = 'sideways'`))).toEqual(CHECK_REFUSAL);
      expect(await directionOf(client)).toBe('increase');
    });
  });

  test('what the guard already admitted and refused, it still does', async () => {
    await withDatabase('keydir_kept', AFTER, async (client) => {
      await change(client, `improvement_direction = 'decrease'`);
      expect(await refusal(change(client, `label = 'Something else'`))).toEqual(FIXED);
      expect(await refusal(client.query('delete from pilot.behaviour_keys'))).toEqual({ code: '23514', constraint: 'pilot_behaviour_keys_no_delete' });
      await change(client, `status = 'retired'`);
      await client.query('begin');
      await client.query(`select set_config('pilot.name_scrub_pattern', $1, true)`, ['\\mRosa\\M']);
      await change(client, `label = '[name] drops the hand'`);
      await client.query('commit');
      await addName(client, 'leavers', 'increase', LEAVER);
      await client.query('delete from pilot.organization_memberships where account_id = $1', [LEAVER]);
      await client.query('delete from pilot.accounts where account_id = $1', [LEAVER]);
      expect((await names(client)).map((row) => [row.label, row.status, row.created_by_account_id, row.improvement_direction])).toEqual([
        ['[name] drops the hand', 'retired', COACH, 'decrease'], ['Rosa drops the hand', 'active', null, 'increase'],
      ]);
    });
  });
});

describe('running it again', () => {
  test('a second apply changes nothing, keeps the directions, and takes no lock on a pilot table that blocks a write', async () => {
    await withDatabase('keydir_twice', AFTER, async (client) => {
      await change(client, `improvement_direction = 'decrease'`);
      const before = [await shape(client), await names(client)];
      await apply(client, migrationSql);
      expect([await shape(client), await names(client)]).toEqual(before);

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

  test('the learning-loop migration carries the same guard, so running it alone afterwards keeps the rule', async () => {
    const loopSql = await readSql(LOOP_FILE);
    const guard = (sql: string) => /create or replace function pilot\.behaviour_keys_guard\(\)[\s\S]*?\$behaviour_keys_guard\$;/.exec(sql)?.[0];
    expect(guard(loopSql)).toBeDefined();
    expect(guard(migrationSql)).toBe(guard(loopSql));
    await withDatabase('keydir_loop_again', AFTER, async (client) => {
      const runner = await loadScript('pilot-apply-learning-loop-migration.mjs');
      await (runner.applyMigrationTransaction as Apply)(client, loopSql);
      await change(client, `improvement_direction = 'increase'`);
      expect(await directionOf(client)).toBe('increase');
      expect(await refusal(change(client, 'improvement_direction = null'))).toEqual(FIXED);
    });
  });

  test('over the guard as production has it, which refuses the direction, it installs the new one', async () => {
    await withDatabase('keydir_old_guard', BEFORE, async (client) => {
      // The learning-loop guard as it stood before this change: the new branch taken out.
      const branch = /    if to_jsonb\(new\) ->> 'improvement_direction' is not null[\s\S]*?    end if;\n/;
      const guard = /create or replace function pilot\.behaviour_keys_guard\(\)[\s\S]*?\$behaviour_keys_guard\$;/.exec(migrationSql)![0];
      expect(guard).toMatch(branch);
      await client.query(guard.replace(branch, ''));
      await client.query('begin');
      await client.query('alter table pilot.behaviour_keys add column improvement_direction text null');
      expect(await refusal(change(client, `improvement_direction = 'decrease'`))).toEqual(FIXED);
      await client.query('rollback');
      await apply(client, migrationSql);
      await change(client, `improvement_direction = 'decrease'`);
      expect(await directionOf(client)).toBe('decrease');
    });
  });
});

describe('the runner', () => {
  const CHECK = 'alter table pilot.behaviour_keys drop constraint pilot_behaviour_keys_improvement_direction_check';
  const ADD_CHECK = `${CHECK}, add constraint pilot_behaviour_keys_improvement_direction_check check`;
  const trigger = (events: string, condition = '') => `drop trigger trg_behaviour_keys_guard on pilot.behaviour_keys;
    create trigger trg_behaviour_keys_guard before ${events} on pilot.behaviour_keys for each row ${condition}
      execute function pilot.behaviour_keys_guard()`;

  test.each([
    ['a default on the column', `alter table pilot.behaviour_keys alter column improvement_direction set default 'decrease'`, 'column_ready'],
    ['a column of another type', 'alter table pilot.behaviour_keys drop column improvement_direction; alter table pilot.behaviour_keys add column improvement_direction varchar(20)', 'column_ready, check_ready'],
    ['a check that admits another word', `${ADD_CHECK} (improvement_direction in ('decrease', 'increase', 'either'))`, 'check_ready'],
    ['a check that was never checked', `${ADD_CHECK} (improvement_direction in ('decrease', 'increase')) not valid`, 'check_ready'],
    ['a guard trigger switched off', 'alter table pilot.behaviour_keys disable trigger trg_behaviour_keys_guard', 'trigger_ready'],
    ['a guard trigger that skips changes', trigger('insert or delete'), 'trigger_ready'],
    ['a guard trigger for one column\'s updates', trigger('insert or delete or update of status'), 'trigger_ready'],
    ['a guard trigger with a condition', trigger('insert or update or delete', 'when (pg_trigger_depth() < 1)'), 'trigger_ready'],
    ['a guard trigger that fires only on a replica', 'alter table pilot.behaviour_keys enable replica trigger trg_behaviour_keys_guard', 'trigger_ready'],
  ])('refuses %s, and leaves it as it was', async (_label, sql, missing) => {
    await withDatabase('keydir_not_ready', AFTER, async (client) => {
      await client.query(sql);
      const before = await shape(client);
      const error = await apply(client, migrationSql).catch((caught: unknown) => caught);
      expect(describeFailure(error)).toBe(`BEHAVIOUR_KEY_DIRECTION_NOT_READY: ${missing}`);
      // From a second connection: what this one sees could still be uncommitted.
      const other = await connect('keydir_not_ready');
      try {
        expect(await shape(other)).toEqual(before);
      } finally {
        await other.end();
      }
    });
  });

  test('refuses when the guard left in place is not the file\'s own, and applies nothing', async () => {
    await withDatabase('keydir_other_guard', BEFORE, async (client) => {
      const before = await shape(client);
      const looser = `${migrationSql}
        create or replace function pilot.behaviour_keys_guard() returns trigger language plpgsql as $other$ begin return new; end; $other$;`;
      const error = await apply(client, looser).catch((caught: unknown) => caught);
      expect(describeFailure(error)).toBe('BEHAVIOUR_KEY_DIRECTION_NOT_READY: guard_ready');
      expect(await shape(client)).toEqual(before);
    });
  });

  test('puts back a missing check, and names a missing table', async () => {
    await withDatabase('keydir_put_back', AFTER, async (client) => {
      const before = await shape(client);
      await client.query(CHECK);
      expect(await shape(client)).not.toEqual(before);
      await apply(client, migrationSql);
      expect(await shape(client)).toEqual(before);
    });
    await withDatabase('keydir_absent', null, async (client) => {
      expect(await apply(client, migrationSql).then(() => 'applied', describeFailure))
        .toBe('BEHAVIOUR_KEY_DIRECTION_NOT_READY: pilot.behaviour_keys does not exist -- apply the learning-loop migration first');
    });
  });

  test('applies it from the command line, twice; its failures print fixed text, never the driver\'s', async () => {
    await withDatabase('keydir_cli', BEFORE, async (client) => {
      for (const time of ['first', 'second']) {
        const applied = await runCli(connectionStringFor('keydir_cli'), 'keydir_cli');
        expect([time, applied.code, applied.output.includes('PILOT BEHAVIOUR KEY DIRECTION MIGRATION PASS')]).toEqual([time, 0, true]);
      }
      expect(await directionOf(client)).toBeNull();
    });
    // PostgreSQL's own words here would be: database "keydir_missing" does not exist.
    expect(await runCli(connectionStringFor('keydir_missing'), 'keydir_missing'))
      .toEqual({ code: 1, output: `${FAIL_LINE}\nBEHAVIOUR_KEY_DIRECTION_CONNECT_FAILED (SQLSTATE 3D000)\n` });
    expect(await runCli(connectionStringFor('keydir_cli'), 'another_database'))
      .toEqual({ code: 1, output: `${FAIL_LINE}\nPOSTGRES_TARGET_MISMATCH\n` });
    expect(await runCli('', 'postgres')).toEqual({ code: 1, output: `${FAIL_LINE}\nMISSING_AZURE_POSTGRES_CONNECTION_STRING\n` });
    const driver = (code: unknown) => Object.assign(new Error('postgres://user:secret@host/db refused'), { code });
    expect(describeFailure(driver('ECONNREFUSED'))).toBe('BEHAVIOUR_KEY_DIRECTION_APPLY_FAILED (no SQLSTATE)');
  });

  test('gives up after ten seconds behind an open write, with nothing applied', async () => {
    await withDatabase('keydir_wait', BEFORE, async (client) => {
      const before = await shape(client);
      await client.query('begin');
      await client.query('lock table pilot.behaviour_keys in row exclusive mode');
      expect(await runCli(connectionStringFor('keydir_wait'), 'keydir_wait'))
        .toEqual({ code: 1, output: `${FAIL_LINE}\nBEHAVIOUR_KEY_DIRECTION_APPLY_FAILED (SQLSTATE 55P03)\n` });
      await client.query('rollback');
      expect(await shape(client)).toEqual(before);
    });
  });
});
