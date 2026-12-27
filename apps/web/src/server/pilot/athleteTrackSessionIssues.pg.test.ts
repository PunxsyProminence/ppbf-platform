// Real PostgreSQL contract test for the athlete-track-session-issues migration
// (lane PLANPROG-1b, 26D-F3 and 26D-F4): which issued workout belongs to which
// session of which plan start. Storage only: no product code reads or writes
// the table yet, so every row here is written by this suite.
//
// The whole schema (scripts/lib/full-schema.mjs) is built once and copied per
// case. "Before" copies have this one table dropped, so the migration creates
// it from nothing. Disposable, local-only embedded Postgres; it NEVER connects
// to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-track-issues-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_athlete_track_session_issues_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-athlete-track-session-issues-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

// Jest's CJS transform rewrites a bare `import()` into `require()`, which
// cannot load an ESM .mjs file; same pattern as the other pg suites.
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const TABLE = 'pilot.athlete_track_session_issues';
const TEMPLATE_DB = 'ats_issues_template';
const NOT_READY = /ATHLETE_TRACK_SESSION_ISSUES_NOT_READY/;

const ORG = 'org-issues';
const OTHER_ORG = 'org-issues-elsewhere';
const COACH = 'acct-issues-coach';
const ATHLETE = 'ath-issues-1';
const OTHER_ATHLETE = 'ath-issues-other';
const SESSION = 'tbs_00000000000001';
// Two starts of one plan write two blocks; the plan's session id is the same in both.
const START_ONE = 'blk-issues-start-one';
const START_TWO = 'blk-issues-start-two';
const OTHER_ORG_BLOCK = 'blk-issues-other';
const ISSUE_ONE = '00000000-0000-4000-8000-000000000001';
const ISSUE_TWO = '00000000-0000-4000-8000-000000000002';
const OTHER_ORG_ISSUE = '00000000-0000-4000-8000-000000000003';
const MISSING_ISSUE = '00000000-0000-4000-8000-0000000000ff';

type RetryOptions = { attempts?: number; delayMs?: () => number; onRetry?: (attempt: number, error: Error) => unknown };

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
let applyMigrationWithRetry: (client: Client, sql: string, options?: RetryOptions) => Promise<number>;
let describeFailure: (error: unknown) => string;
const open: Client[] = [];

async function connect(database: string): Promise<Client> {
  const client = new Client({ connectionString: `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}` });
  await client.connect();
  open.push(client);
  return client;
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

async function seed(client: Client) {
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, $1, 'active'), ($2, $2, 'active')`,
    [ORG, OTHER_ORG],
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
    [COACH, ORG],
  );
  for (const [org, athlete, blocks, issues] of [
    [ORG, ATHLETE, [START_ONE, START_TWO], [ISSUE_ONE, ISSUE_TWO]],
    [OTHER_ORG, OTHER_ATHLETE, [OTHER_ORG_BLOCK], [OTHER_ORG_ISSUE]],
  ] as const) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Test Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
      [org, athlete, COACH],
    );
    await client.query(
      `insert into pilot.workout_templates
         (organization_id, template_id, lineage_id, version, name, session_type, difficulty, age_band, active,
          duration_minutes, intent)
       values ($1, 'wtp_issues', 'wtp_issues', 1, 'Test Template', 'technical', 'intermediate', 'any', true, 30, 'Test intent')`,
      [org],
    );
    for (const block of blocks) {
      await client.query(
        `insert into pilot.athlete_development_blocks
           (organization_id, block_id, athlete_id, title, training_emphasis, starts_on, ends_on, status, created_by_account_id)
         values ($1, $2, $3, 'Week 1', 'Test emphasis.', '2026-12-01', '2026-12-07', 'draft', $4)`,
        [org, block, athlete, COACH],
      );
    }
    for (const issue of issues) {
      await client.query(
        `insert into pilot.workout_issues
           (organization_id, issue_id, athlete_id, template_id, template_name, template_version, issued_by_account_id)
         values ($1, $2, $3, 'wtp_issues', 'Test Template', 1, $4)`,
        [org, issue, athlete, COACH],
      );
    }
  }
}

/** A copy of the whole seeded schema; `migrated: false` drops this migration's table first. */
async function database(name: string, { migrated = true } = {}): Promise<Client> {
  const admin = await connect('postgres');
  await admin.query(`create database ${name} template ${TEMPLATE_DB}`);
  const client = await connect(name);
  if (!migrated) await client.query(`drop table ${TABLE}`);
  return client;
}

function link(client: Client, { org = ORG, block = START_ONE, session = SESSION, issue = ISSUE_ONE } = {}) {
  return client.query(
    `insert into ${TABLE} (organization_id, block_id, block_session_id, issue_id) values ($1, $2, $3, $4)`,
    [org, block, session, issue],
  );
}

const links = async (client: Client) =>
  (await client.query(`select block_id, block_session_id, issue_id from ${TABLE} order by block_id, block_session_id`)).rows;

const tableExists = async (client: Client) =>
  (await client.query(`select to_regclass('${TABLE}') is not null as there`)).rows[0].there as boolean;

/** Everything the catalog holds about the table, with object ids, so a rebuilt object shows as a change. */
async function catalog(client: Client) {
  const result = await client.query(
    `select t.oid::text as table_oid, t.relfilenode::text, obj_description(t.oid) as comment, t.relacl::text, t.relrowsecurity,
            (select jsonb_agg(jsonb_build_array(a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull,
                                                pg_get_expr(d.adbin, d.adrelid), col_description(t.oid, a.attnum)) order by a.attnum)
               from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
              where a.attrelid = t.oid and a.attnum > 0) as columns,
            (select jsonb_agg(jsonb_build_array(c.oid::text, c.conname, pg_get_constraintdef(c.oid)) order by c.conname)
               from pg_constraint c where c.conrelid = t.oid and c.contype in ('p', 'f', 'c', 'u')) as constraints,
            (select jsonb_agg(jsonb_build_array(i.indexrelid::text, pg_get_indexdef(i.indexrelid)) order by i.indexrelid::text)
               from pg_index i where i.indrelid = t.oid) as indexes
       from pg_class t where t.oid = to_regclass($1)`,
    [TABLE],
  );
  return result.rows[0];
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
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  const applyFullSchema = fullSchema.applyFullSchema as (client: Client, opts: { infraDir: string }) => Promise<unknown>;
  const runner = await nativeDynamicImport(pathToFileURL(MIGRATION_RUNNER_PATH).href);
  applyMigrationTransaction = runner.applyMigrationTransaction as typeof applyMigrationTransaction;
  applyMigrationWithRetry = runner.applyMigrationWithRetry as typeof applyMigrationWithRetry;
  describeFailure = runner.describeFailure as typeof describeFailure;

  await (await connect('postgres')).query(`create database ${TEMPLATE_DB}`);
  const template = await connect(TEMPLATE_DB);
  await applyFullSchema(template, { infraDir: INFRA_DIR });
  await seed(template);
  await template.end();
});

afterEach(async () => {
  await Promise.all(open.splice(0).map((client) => client.end().catch(() => {})));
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

describe('the migration', () => {
  test('the whole schema, applied in release order, has the table, its keys and its index', async () => {
    const client = await database('ats_full');
    const { columns, constraints, indexes } = await catalog(client);
    expect(columns.map((column: unknown[]) => column.slice(0, 4))).toEqual([
      ['organization_id', 'text', true, null],
      ['block_id', 'text', true, null],
      ['block_session_id', 'text', true, null],
      ['issue_id', 'uuid', true, null],
      ['issued_at', 'timestamp with time zone', true, 'now()'],
    ]);
    expect(constraints.map((constraint: unknown[]) => constraint[2])).toEqual([
      expect.stringMatching(/^FOREIGN KEY \(organization_id, block_id\) REFERENCES (pilot\.)?athlete_development_blocks\(organization_id, block_id\) ON DELETE CASCADE$/),
      expect.stringMatching(/^FOREIGN KEY \(organization_id, issue_id\) REFERENCES (pilot\.)?workout_issues\(organization_id, issue_id\) ON DELETE CASCADE$/),
      'PRIMARY KEY (organization_id, block_id, block_session_id)',
    ]);
    expect(indexes.map((index: unknown[]) => index[1])).toContain(
      `CREATE INDEX idx_athlete_track_session_issues_by_issue ON ${TABLE} USING btree (organization_id, issue_id)`,
    );
  });

  test('the runner creates it from nothing, and a second apply changes nothing and keeps the rows', async () => {
    const client = await database('ats_twice', { migrated: false });
    expect(await tableExists(client)).toBe(false);
    await applyMigrationTransaction(client, migrationSql);
    await link(client);
    const before = { catalog: await catalog(client), rows: (await client.query(`select * from ${TABLE}`)).rows };
    expect(before.rows).toHaveLength(1);

    await applyMigrationTransaction(client, migrationSql);
    expect({ catalog: await catalog(client), rows: (await client.query(`select * from ${TABLE}`)).rows }).toEqual(before);
  });

  test.each(['athlete_development_blocks', 'workout_issues'])('refuses by name when pilot.%s is absent', async (needed) => {
    const client = await database(`ats_without_${needed}`, { migrated: false });
    await client.query(`drop table pilot.${needed} cascade`);
    await expect(applyMigrationTransaction(client, migrationSql)).rejects.toThrow(
      `ATHLETE_TRACK_SESSION_ISSUES_NOT_READY: pilot.${needed} does not exist`,
    );
    expect(await tableExists(client)).toBe(false);
  });
});

describe('what the keys hold', () => {
  test('26D-F4: two starts of one plan each keep their own row for the same session', async () => {
    const client = await database('ats_two_starts');
    await link(client, { block: START_ONE, issue: ISSUE_ONE });
    await link(client, { block: START_TWO, issue: ISSUE_TWO });
    expect(await links(client)).toEqual([
      { block_id: START_ONE, block_session_id: SESSION, issue_id: ISSUE_ONE },
      { block_id: START_TWO, block_session_id: SESSION, issue_id: ISSUE_TWO },
    ]);
    // Within one start, a session has one link.
    await expect(link(client, { block: START_ONE, issue: ISSUE_TWO })).rejects.toThrow(/pilot_athlete_track_session_issues_pkey/);
  });

  test("a block or an issue that does not exist, or is another gym's, is refused", async () => {
    const client = await database('ats_keys');
    await expect(link(client, { block: 'blk-issues-missing' })).rejects.toThrow(/pilot_athlete_track_session_issues_block_fk/);
    await expect(link(client, { block: OTHER_ORG_BLOCK })).rejects.toThrow(/pilot_athlete_track_session_issues_block_fk/);
    await expect(link(client, { issue: MISSING_ISSUE })).rejects.toThrow(/pilot_athlete_track_session_issues_issue_fk/);
    await expect(link(client, { issue: OTHER_ORG_ISSUE })).rejects.toThrow(/pilot_athlete_track_session_issues_issue_fk/);
    expect(await links(client)).toEqual([]);
    // Each is fine in its own gym.
    await link(client, { org: OTHER_ORG, block: OTHER_ORG_BLOCK, issue: OTHER_ORG_ISSUE });
  });

  test('a block or an issue takes its links with it', async () => {
    const client = await database('ats_delete');
    await link(client, { block: START_ONE, issue: ISSUE_ONE });
    await link(client, { block: START_TWO, issue: ISSUE_TWO });
    await client.query('delete from pilot.athlete_development_blocks where block_id = $1', [START_ONE]);
    expect((await links(client)).map((row) => row.block_id)).toEqual([START_TWO]);
    await client.query('delete from pilot.workout_issues where issue_id = $1', [ISSUE_TWO]);
    expect(await links(client)).toEqual([]);
  });

  // PostgreSQL fires an athlete's cascades in the order of their trigger names,
  // which end in object ids, so either table can go first. A no-action issue
  // key refused the whole delete (and so the retention purge) when the issues
  // went first. Re-creating a table's athlete key makes its cascade fire last.
  test.each(['athlete_development_blocks', 'workout_issues'])(
    'an athlete delete takes the blocks, issues and links, with the cascade to %s last',
    async (last) => {
      const client = await database(`ats_athlete_${last}`);
      await link(client, { block: START_ONE, issue: ISSUE_ONE });
      const key = `pilot_${last}_athlete_fk`;
      await client.query(`alter table pilot.${last} drop constraint ${key}`);
      await client.query(
        `alter table pilot.${last} add constraint ${key} foreign key (organization_id, athlete_id)
           references pilot.athletes(organization_id, athlete_id) on delete cascade`,
      );
      const order = await client.query(
        `select tgconstrrelid::regclass::text as child from pg_trigger
          where tgrelid = 'pilot.athletes'::regclass and tgfoid = '"RI_FKey_cascade_del"'::regproc
            and tgconstrrelid in ('pilot.athlete_development_blocks'::regclass, 'pilot.workout_issues'::regclass)
          order by tgname`,
      );
      expect(order.rows).toHaveLength(2);
      expect(order.rows[1].child).toMatch(new RegExp(`${last}$`));

      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);
      const left = await client.query(
        `select (select count(*)::int from ${TABLE}) as links,
                (select count(*)::int from pilot.workout_issues where organization_id = $1) as issues,
                (select count(*)::int from pilot.athlete_development_blocks where organization_id = $1) as blocks`,
        [ORG],
      );
      expect(left.rows[0]).toEqual({ links: 0, issues: 0, blocks: 0 });
    },
  );
});

describe('the runner', () => {
  test('refuses a database the migration never reached', async () => {
    const client = await database('ats_gate', { migrated: false });
    await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(
      'ATHLETE_TRACK_SESSION_ISSUES_NOT_READY: columns_ready, pkey_ready, block_fk_ready, issue_fk_ready, constraint_count_ready, issue_index_ready',
    );
  });

  test('reads the keys right when the session has pilot on its search_path', async () => {
    const client = await database('ats_path');
    await client.query('set search_path to pilot, public');
    await applyMigrationTransaction(client, migrationSql);
  });

  test('refuses a same-named table or index of another shape, naming what is wrong', async () => {
    const client = await database('ats_drift');
    const key = (name: string) => `alter table ${TABLE} drop constraint pilot_athlete_track_session_issues_${name}`;
    const index = 'idx_athlete_track_session_issues_by_issue';
    for (const [drift, named] of [
      [`alter table ${TABLE} add column note text`, 'columns_ready'],
      [`alter table ${TABLE} alter column issued_at drop not null`, 'columns_ready'],
      [`${key('pkey')}, add constraint pilot_athlete_track_session_issues_pkey primary key (organization_id, block_session_id)`, 'pkey_ready'],
      [`${key('block_fk')}, add constraint pilot_athlete_track_session_issues_block_fk foreign key (organization_id, block_id) references pilot.athlete_development_blocks(organization_id, block_id)`, 'block_fk_ready'],
      // The shape that refuses an athlete delete when the issues cascade fires first.
      [`${key('issue_fk')}, add constraint pilot_athlete_track_session_issues_issue_fk foreign key (organization_id, issue_id) references pilot.workout_issues(organization_id, issue_id)`, 'issue_fk_ready'],
      [`alter table ${TABLE} add constraint stray check (block_id = 'z')`, 'constraint_count_ready'],
      [`drop index pilot.${index}; create index ${index} on ${TABLE}(issue_id)`, 'issue_index_ready'],
    ]) {
      await client.query(drift);
      // The real file, re-run: it repairs none of these, so readiness has to refuse.
      const error = await applyMigrationTransaction(client, migrationSql).then(() => null, (caught: Error) => caught);
      expect(error?.message).toMatch(NOT_READY);
      expect(error?.message.split(': ')[1]).toBe(named);
      // Back to the real shape for the next drift.
      await client.query(`drop table ${TABLE}`);
      await applyMigrationTransaction(client, migrationSql);
    }
  });
});

describe('locks', () => {
  test('a first apply gives way at once to a busy issues table, applies nothing, and the retry applies', async () => {
    const client = await database('ats_busy', { migrated: false });
    const writer = await connect('ats_busy');
    await writer.query('begin');
    await writer.query('lock table pilot.workout_issues in row exclusive mode');

    const busy: string[] = [];
    const attempts = await applyMigrationWithRetry(client, migrationSql, {
      delayMs: () => 50,
      onRetry: async (_attempt, error) => {
        busy.push(error.message);
        expect(await tableExists(client)).toBe(false);
        // Nothing is still held on the blocks: an app write there goes straight through.
        await writer.query(`update pilot.athlete_development_blocks set title = title where block_id = '${START_ONE}'`);
        await writer.query('commit');
      },
    });
    expect(attempts).toBe(2);
    expect(busy).toEqual(['could not obtain lock on relation "pilot.workout_issues"']);
    expect(await tableExists(client)).toBe(true);
  });

  test('a first apply waits for an open write to the blocks holding no lock on the issues, then applies', async () => {
    const client = await database('ats_order', { migrated: false });
    const writer = await connect('ats_order');
    await writer.query('begin');
    await writer.query(`update pilot.athlete_development_blocks set title = title where block_id = '${START_ONE}'`);
    const pid = (await client.query('select pg_backend_pid() as pid')).rows[0].pid;
    const applying = applyMigrationTransaction(client, migrationSql);
    // Read as a result, so a failure while the poll below runs is not an unhandled rejection.
    const outcome = applying.then(() => 'applied', (error: Error) => error.message);

    const locks = async () => (await writer.query(
      `select relation::regclass::text as relation, mode, granted from pg_locks
        where pid = $1 and relation in ('pilot.athlete_development_blocks'::regclass, 'pilot.workout_issues'::regclass)`,
      [pid],
    )).rows;
    let held = await locks();
    for (const until = Date.now() + 8_000; held.length === 0 && Date.now() < until; held = await locks()) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(held).toEqual([{ relation: 'pilot.athlete_development_blocks', mode: 'ShareRowExclusiveLock', granted: false }]);

    await writer.query('commit');
    expect(await outcome).toBe('applied');
    expect(await tableExists(client)).toBe(true);
  });

  test('every wait and statement of an apply is bounded', async () => {
    const client = await database('ats_bounds');
    await client.query('create table public.seen (lock_timeout text, statement_timeout text)');
    await applyMigrationTransaction(client, "insert into public.seen values (current_setting('lock_timeout'), current_setting('statement_timeout'))");
    expect((await client.query('select * from public.seen')).rows).toEqual([{ lock_timeout: '10s', statement_timeout: '30s' }]);
  });

  test('gives up with nothing applied after the last attempt, and does not retry another failure', async () => {
    const client = await database('ats_held', { migrated: false });
    const writer = await connect('ats_held');
    await writer.query('begin');
    await writer.query('lock table pilot.workout_issues in row exclusive mode');
    await expect(applyMigrationWithRetry(client, migrationSql, { attempts: 2, delayMs: () => 10 })).rejects.toThrow(
      'ATHLETE_TRACK_SESSION_ISSUES_LOCK_BUSY: a lock was still held after 2 attempts (SQLSTATE 55P03); nothing was applied, re-run in a quiet window',
    );
    expect(await tableExists(client)).toBe(false);

    const onRetry = jest.fn();
    await expect(applyMigrationWithRetry(client, 'select 1', { onRetry })).rejects.toThrow(NOT_READY);
    expect(onRetry).not.toHaveBeenCalled();
  });

  test('a re-run waits for no open write to the table or to the two it points at', async () => {
    const client = await database('ats_rerun');
    const writer = await connect('ats_rerun');
    await writer.query('begin');
    await link(writer);
    await writer.query(`update pilot.athlete_development_blocks set title = title where block_id = '${START_ONE}'`);
    await writer.query(`update pilot.workout_issues set template_name = template_name where issue_id = '${ISSUE_ONE}'`);
    // One attempt; a wait would end in 55P03 after the runner's 10 s.
    await applyMigrationTransaction(client, migrationSql);
    await writer.query('commit');
    expect(await links(client)).toHaveLength(1);
  });
});

describe('what the runner prints', () => {
  const FAIL = 'PILOT ATHLETE TRACK SESSION ISSUES MIGRATION FAIL';
  const at = (name: string) => `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${name}`;

  /** The runner as the workflow starts it: its own process, given only the environment. */
  async function runCli(connectionString: string, expectedDatabase: string): Promise<{ code: number | null; output: string }> {
    const child = spawn(process.execPath, [MIGRATION_RUNNER_PATH], {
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

  /** Ends the runner's one session once it is in the given state; the number of sessions ended. */
  async function cutRunner(name: string, holder: Client, state: string): Promise<number> {
    const holderPid = (await holder.query('select pg_backend_pid() as pid')).rows[0].pid;
    const admin = await connect('postgres');
    let cut = 0;
    for (let i = 0; i < 300 && cut === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      cut = (await admin.query(
        `select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> $2 and ${state}`,
        [name, holderPid],
      )).rows.length;
    }
    return cut;
  }

  test('it applies from the command line, and a failed connect prints a fixed message and its SQLSTATE', async () => {
    const client = await database('ats_cli', { migrated: false });
    const applied = await runCli(at('ats_cli'), 'ats_cli');
    expect(applied.output).toContain('PILOT ATHLETE TRACK SESSION ISSUES MIGRATION PASS');
    expect(applied.code).toBe(0);
    expect(await tableExists(client)).toBe(true);

    // PostgreSQL's own words here would be: database "ats_absent" does not exist.
    expect(await runCli(at('ats_absent'), 'ats_absent')).toEqual({
      code: 1, output: `${FAIL}\nATHLETE_TRACK_SESSION_ISSUES_CONNECT_FAILED (SQLSTATE 3D000)\n`,
    });
    expect(await runCli(at('ats_cli'), 'another_database')).toEqual({ code: 1, output: `${FAIL}\nPOSTGRES_TARGET_MISMATCH\n` });
  });

  test('a refusal the runner words itself is printed as worded', async () => {
    const client = await database('ats_not_ready_text', { migrated: false });
    const refused = await applyMigrationTransaction(client, 'select 1').catch((error: unknown) => error);
    expect(describeFailure(refused)).toMatch(/^ATHLETE_TRACK_SESSION_ISSUES_NOT_READY: columns_ready, /);

    expect(await runCli('', 'postgres')).toEqual({
      code: 1, output: 'PILOT ATHLETE TRACK SESSION ISSUES MIGRATION FAIL\nMISSING_AZURE_POSTGRES_CONNECTION_STRING\n',
    });
  });

  test('a connection cut while it waits for a lock prints a fixed message and its SQLSTATE, no driver text or stack', async () => {
    const holder = await database('ats_cut', { migrated: false });
    await holder.query('begin');
    await holder.query('lock table pilot.athlete_development_blocks in row exclusive mode');
    const run = runCli(at('ats_cut'), 'ats_cut');
    expect(await cutRunner('ats_cut', holder, `wait_event_type = 'Lock'`)).toBe(1);
    expect(await run).toEqual({ code: 1, output: `${FAIL}\nATHLETE_TRACK_SESSION_ISSUES_APPLY_FAILED (SQLSTATE 57P01)\n` });
  });

  test('a connection cut between two tries, with no query waiting, prints fixed text only', async () => {
    const holder = await database('ats_cut_idle', { migrated: false });
    await holder.query('begin');
    await holder.query('lock table pilot.workout_issues in row exclusive mode');
    const run = runCli(at('ats_cut_idle'), 'ats_cut_idle');
    expect(await cutRunner('ats_cut_idle', holder, `state = 'idle' and query = 'ROLLBACK'`)).toBe(1);
    expect(await run).toEqual({
      code: 1,
      output: 'lock busy on attempt 1 of 5, nothing applied, retrying (SQLSTATE 55P03)\n'
        + `${FAIL}\nATHLETE_TRACK_SESSION_ISSUES_APPLY_FAILED (no SQLSTATE)\n`,
    });
  });

  test('a lock that stays busy is tried 5 times, then prints the busy message', async () => {
    const holder = await database('ats_cli_busy', { migrated: false });
    await holder.query('begin');
    await holder.query('lock table pilot.workout_issues in row exclusive mode');
    expect(await runCli(at('ats_cli_busy'), 'ats_cli_busy')).toEqual({
      code: 1,
      output: [1, 2, 3, 4].map((n) => `lock busy on attempt ${n} of 5, nothing applied, retrying (SQLSTATE 55P03)\n`).join('')
        + `${FAIL}\nATHLETE_TRACK_SESSION_ISSUES_LOCK_BUSY: a lock was still held after 5 attempts (SQLSTATE 55P03); nothing was applied, re-run in a quiet window\n`,
    });
  });

  test.each([
    ['athlete_development_blocks', 'athlete-development-blocks'],
    ['workout_issues', 'workout-issues'],
  ])("the migration file's own refusal, pilot.%s absent, is still printed as it is worded there", async (needed, slug) => {
    const client = await database(`ats_cli_${needed}`, { migrated: false });
    await client.query(`drop table pilot.${needed} cascade`);
    expect(await runCli(at(`ats_cli_${needed}`), `ats_cli_${needed}`)).toEqual({
      code: 1,
      output: `${FAIL}\nATHLETE_TRACK_SESSION_ISSUES_NOT_READY: pilot.${needed} does not exist -- apply the ${slug} migration first\n`,
    });
  });

  test('a failure this runner did not word is never printed in its own words', () => {
    const withCode = (code: unknown) => Object.assign(new Error('postgres://user:secret@host/db refused'), { code });
    expect(describeFailure(withCode('42501'))).toBe('ATHLETE_TRACK_SESSION_ISSUES_APPLY_FAILED (SQLSTATE 42501)');
    for (const code of ['EPIPE', 'ECONNREFUSED', '42501 secret', '425011', 'x42501', 42501, undefined]) {
      expect(describeFailure(withCode(code))).toBe('ATHLETE_TRACK_SESSION_ISSUES_APPLY_FAILED (no SQLSTATE)');
    }
    expect(describeFailure('postgres://user:secret@host/db')).toBe('ATHLETE_TRACK_SESSION_ISSUES_APPLY_FAILED (no SQLSTATE)');
  });
});
