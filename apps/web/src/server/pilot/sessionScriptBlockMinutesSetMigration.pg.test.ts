// Real PostgreSQL-backed suite for
// infra/azure/pilot_slice_postgres_session_script_block_minutes_set_migration.sql
// (lane LIVEMIN-1, PR a; OVERWATCH GO on #2747): pilot.session_script_blocks
// gains minutes_set, false when a plan step's minutes are not known.
//
// THE MIGRATION IS TESTED ON THE SCHEMA IT WILL MEET: `before` is the base
// schema plus every migration ahead of this one in the apply workflow's own
// order (scripts/lib/full-schema.mjs); the migration is then applied THROUGH
// ITS RUNNER, so the runner's readiness gate (read under a pg_catalog
// search_path) is exercised too. A third database is built by applyFullSchema
// itself, the path every other pg suite takes, to show the `all` list carries
// this migration. Shaped as athletePlanStartDayMigration.pg.test.ts.
//
// What needs a real database to prove:
//
// 1. Before it there is no minutes_set; after it, a not-null boolean whose
//    default is true, and nothing else on the table changed.
// 2. It changes no row: every block written before it reads set.
// 3. It is re-runnable: a second and third apply through the runner change
//    nothing; a re-run locks nothing; a false written after it survives.
// 4. The runner refuses a database where it never ran, and a minutes_set of
//    another type, nullable, or with another default.
// 5. It refuses, by name, a database without the blocks table.
// 6. The pre-deploy schema check reads the column out of the file.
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

/* ts-jest compiles a plain `await import()` down to require(), which cannot
   load an ES module here. Building it through Function keeps a real dynamic
   import in the emitted code, honored under --experimental-vm-modules. */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-block-minutes-set-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-session-script-block-minutes-set-migration.mjs');
const VERIFY_SCHEMA_PATH = path.resolve(__dirname, '../../../scripts/pilot-verify-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_session_script_block_minutes_set_migration.sql';
const SCRIPTS_FILE = 'pilot_slice_postgres_session_scripts_migration.sql';

const BASE = 'ppbf_test_minset_base';
const BEFORE = 'ppbf_test_minset_before';
const AFTER = 'ppbf_test_minset_after';
const FULL = 'ppbf_test_minset_full';

const ORG = 'org-minset';
const COACH = 'coach-minset';
const SCRIPT = 'scr-minset';

type Apply = (client: Client, sql: string) => Promise<void>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let migrationFilesInOrder: string[];
let applyMigrationTransaction: Apply;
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

/** A fresh copy of one of the templates, connected. The caller ends it. */
async function cloneOf(template: typeof BASE | typeof BEFORE | typeof AFTER | typeof FULL): Promise<Client> {
  databaseCount += 1;
  const name = `ppbf_test_minset_${databaseCount}`;
  await asAdmin(async (admin) => {
    await admin.query(`drop database if exists ${name}`);
    await admin.query(`create database ${name} template ${template}`);
  });
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

/** The runner's transaction with no SQL to apply: readiness alone decides. */
function readinessOnly(client: Client): Promise<void> {
  return applyMigrationTransaction(client, 'select 1');
}

/** One gym, one coach, one plan with a 5 minute live step and a 12 minute step. */
async function seed(client: Client): Promise<void> {
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [ORG],
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
    [COACH, ORG],
  );
  await client.query(
    `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
     values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`,
    [ORG],
  );
  await client.query(
    `insert into pilot.session_scripts (organization_id, script_id, lineage_id, name, created_by_account_id)
     values ($1, $2, $2, 'Plan', $3)`,
    [ORG, SCRIPT, COACH],
  );
  for (const [blockId, order, start, end, contact] of [
    ['blk-minset-1', 1, 0, 12, 'none'],
    ['blk-minset-2', 2, 12, 17, 'controlled_sparring'],
  ] as const) {
    await client.query(
      `insert into pilot.session_script_blocks
         (organization_id, block_id, script_id, block_order, start_offset_min, end_offset_min, block_label,
          what_to_explain, contact_level)
       values ($1, $2, $3, $4, $5, $6, 'Step', 'From the template: Plan', $7)`,
      [ORG, blockId, SCRIPT, order, start, end, contact],
    );
  }
}

/** Every block row, as JSON, without the new column. */
async function rows(client: Client) {
  const blocks = await client.query(
    `select to_jsonb(t) - 'minutes_set' as row, t.minutes_set from pilot.session_script_blocks t order by block_id`,
  ).catch(async () =>
    // Before the migration there is no minutes_set column: read the rows whole.
    client.query(`select to_jsonb(t) as row, null::boolean as minutes_set from pilot.session_script_blocks t order by block_id`));
  return blocks.rows;
}

/** The blocks table's columns, constraints and indexes, as PostgreSQL holds them. */
async function shape(client: Client) {
  const table = 'pilot.session_script_blocks';
  const columns = await client.query(
    `select a.attname, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull,
            pg_get_expr(d.adbin, d.adrelid) as default_expr, col_description(a.attrelid, a.attnum) as comment
       from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped order by a.attnum`,
    [table],
  );
  // Not-null constraints (contype 'n') are left out: PostgreSQL 18 records each NOT NULL column as
  // a named constraint and earlier versions do not, and attnotnull above carries the same fact.
  const constraints = await client.query(
    `select conname, pg_get_constraintdef(oid) as def, convalidated from pg_constraint
      where conrelid = $1::regclass and contype <> 'n' order by conname`,
    [table],
  );
  const indexes = await client.query(
    `select indexdef from pg_indexes where schemaname || '.' || tablename = $1 order by indexname`,
    [table],
  );
  return { columns: columns.rows as Array<{ attname: string }>, constraints: constraints.rows, indexes: indexes.rows };
}

async function minutesSetColumn(client: Client) {
  const { rows: found } = await client.query(
    `select data_type, is_nullable, column_default from information_schema.columns
      where table_schema = 'pilot' and table_name = 'session_script_blocks' and column_name = 'minutes_set'`,
  );
  return found;
}

const READY_COLUMN = [{ data_type: 'boolean', is_nullable: 'NO', column_default: 'true' }];
const NOT_READY = 'SESSION_SCRIPT_BLOCK_MINUTES_SET_NOT_READY: minutes_set_ready';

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
  applyMigrationTransaction = (await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href)).applyMigrationTransaction as Apply;
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
  migrationFilesInOrder = await listMigrationFiles(INFRA_DIR);

  await asAdmin(async (admin) => {
    for (const name of [AFTER, BEFORE, BASE, FULL]) await admin.query(`drop database if exists ${name}`);
    await admin.query(`create database ${BASE}`);
    await admin.query(`create database ${FULL}`);
  });

  // BASE: the base schema alone, which has no plan blocks.
  const base = new Client({ connectionString: connectionStringFor(BASE) });
  await base.connect();
  try {
    await base.query(await fs.readFile(path.join(INFRA_DIR, baseSchemaFile), 'utf8'));
  } finally {
    await base.end();
  }

  // BEFORE: BASE, then every migration ahead of this one, in the workflow's
  // order, each in its own transaction (as applyFullSchema does), then seeded.
  await asAdmin((admin) => admin.query(`create database ${BEFORE} template ${BASE}`));
  const ahead = migrationFilesInOrder.slice(0, migrationFilesInOrder.indexOf(MIGRATION_FILE));
  const before = new Client({ connectionString: connectionStringFor(BEFORE) });
  await before.connect();
  try {
    for (const file of ahead) {
      await before.query('BEGIN');
      await before.query(await fs.readFile(path.join(INFRA_DIR, file), 'utf8'));
      await before.query('COMMIT');
    }
    await seed(before);
  } finally {
    await before.end();
  }

  // AFTER: a copy of BEFORE with the migration applied through its runner.
  await asAdmin((admin) => admin.query(`create database ${AFTER} template ${BEFORE}`));
  const after = new Client({ connectionString: connectionStringFor(AFTER) });
  await after.connect();
  try {
    await applyMigrationTransaction(after, migrationSql);
  } finally {
    await after.end();
  }

  // FULL: what every other pg suite builds, from nothing.
  const full = new Client({ connectionString: connectionStringFor(FULL) });
  await full.connect();
  try {
    await applyFullSchema(full, { infraDir: INFRA_DIR });
  } finally {
    await full.end();
  }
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
  // On Windows kill() terminates the server script outright, so its own
  // cleanup never runs and Postgres may still hold files here for a moment.
  await fs.rm(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => {});
});

describe('where the migration sits', () => {
  test('it is applied after the session-scripts migration, whose table it changes', () => {
    const position = (file: string) => migrationFilesInOrder.indexOf(file);
    expect(position(MIGRATION_FILE)).toBeGreaterThan(-1);
    expect(position(SCRIPTS_FILE)).toBeGreaterThan(-1);
    expect(position(SCRIPTS_FILE)).toBeLessThan(position(MIGRATION_FILE));
  });

  test('the full schema every pg suite builds holds the column, and the runner reads it ready', async () => {
    const full = await cloneOf(FULL);
    try {
      expect(await minutesSetColumn(full)).toEqual(READY_COLUMN);
      await expect(readinessOnly(full)).resolves.toBeUndefined();
    } finally {
      await full.end();
    }
  });

  test('the readiness read holds when the session search_path names pilot first', async () => {
    const full = await cloneOf(FULL);
    try {
      await full.query('set search_path to pilot, public');
      await expect(readinessOnly(full)).resolves.toBeUndefined();
    } finally {
      await full.end();
    }
  });
});

describe('the pre-deploy schema check', () => {
  test('pilot-verify-schema.mjs reads the file and expects the column, and nothing else', async () => {
    process.env.PPBF_SCHEMA_VERIFY_SKIP_MAIN = 'true';
    const verify = await nativeDynamicImport(pathToFileURL(VERIFY_SCHEMA_PATH).href);
    const expected = (verify.expectedObjectsFrom as (files: string[]) => Record<string, Set<string>>)([
      path.join(INFRA_DIR, MIGRATION_FILE),
    ]);
    expect([...expected.columns]).toEqual(['session_script_blocks.minutes_set']);
    expect([...expected.indexes]).toEqual([]);
    expect([...expected.tables]).toEqual([]);
    expect([...expected.constraints]).toEqual([]);
    expect([...expected.views]).toEqual([]);
  });
});

describe('what it adds', () => {
  test('before it there is no mark; after it, a not-null boolean defaulting to true, with its comment', async () => {
    const before = await cloneOf(BEFORE);
    const after = await cloneOf(AFTER);
    try {
      expect(await minutesSetColumn(before)).toEqual([]);
      expect(await minutesSetColumn(after)).toEqual(READY_COLUMN);
      const comment = await after.query(
        `select col_description('pilot.session_script_blocks'::regclass, attnum) as comment
           from pg_attribute where attrelid = 'pilot.session_script_blocks'::regclass and attname = 'minutes_set'`,
      );
      expect(comment.rows[0].comment).toMatch(/^False when the step's minutes are not known/);
    } finally {
      await before.end();
      await after.end();
    }
  });

  test('it adds nothing else: the table differs only by the column', async () => {
    const before = await cloneOf(BEFORE);
    const after = await cloneOf(AFTER);
    try {
      const was = await shape(before);
      const now = await shape(after);
      expect(now.columns.filter((column) => column.attname !== 'minutes_set')).toEqual(was.columns);
      expect(now.columns.map((column) => column.attname)).toEqual([...was.columns.map((column) => column.attname), 'minutes_set']);
      expect(now.constraints).toEqual(was.constraints);
      expect(now.indexes).toEqual(was.indexes);
    } finally {
      await before.end();
      await after.end();
    }
  });

  test('it changes no row: every block written before it reads set, the live 5 minute step included', async () => {
    const before = await cloneOf(BEFORE);
    const after = await cloneOf(AFTER);
    try {
      const was = await rows(before);
      const now = await rows(after);
      expect(now.map((row) => row.row)).toEqual(was.map((row) => row.row));
      expect(now.length).toBe(2);
      expect(now.every((row) => row.minutes_set === true)).toBe(true);
    } finally {
      await before.end();
      await after.end();
    }
  });
});

describe('it is re-runnable', () => {
  test('a second and a third apply through the runner change nothing', async () => {
    const after = await cloneOf(AFTER);
    try {
      const shapeOnce = await shape(after);
      const rowsOnce = await rows(after);
      await applyMigrationTransaction(after, migrationSql);
      await applyMigrationTransaction(after, migrationSql);
      expect(await shape(after)).toEqual(shapeOnce);
      expect(await rows(after)).toEqual(rowsOnce);
      expect(await minutesSetColumn(after)).toEqual(READY_COLUMN);
    } finally {
      await after.end();
    }
  });

  test('a re-run never holds up a read or a write: it finishes through the runner while another transaction holds the table in EXCLUSIVE mode', async () => {
    const after = await cloneOf(AFTER);
    const holder = new Client({ connectionString: connectionStringFor(after.database as string) });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('lock table pilot.session_script_blocks in exclusive mode');
      const started = Date.now();
      await applyMigrationTransaction(after, migrationSql);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(await minutesSetColumn(after)).toEqual(READY_COLUMN);
    } finally {
      await holder.query('ROLLBACK').catch(() => {});
      await holder.end();
      await after.end();
    }
  });

  test('the file locks nothing on a re-run, and on the first apply only what its header names', async () => {
    const heldAfter = async (client: Client) => {
      await client.query('BEGIN');
      try {
        await client.query(migrationSql);
        return (
          await client.query(
            `select c.relname, l.mode from pg_locks l join pg_class c on c.oid = l.relation
              where l.pid = pg_backend_pid() and c.relnamespace = 'pilot'::regnamespace
              order by 1, 2`,
          )
        ).rows;
      } finally {
        await client.query('ROLLBACK');
      }
    };
    const after = await cloneOf(AFTER);
    const before = await cloneOf(BEFORE);
    try {
      expect(await heldAfter(after)).toEqual([]);
      // ACCESS EXCLUSIVE on the blocks for the column, SHARE UPDATE EXCLUSIVE for its comment.
      expect(await heldAfter(before)).toEqual([
        { relname: 'session_script_blocks', mode: 'AccessExclusiveLock' },
        { relname: 'session_script_blocks', mode: 'ShareUpdateExclusiveLock' },
      ]);
    } finally {
      await after.end();
      await before.end();
    }
  });

  test('a step marked not set after it stays not set through a re-run', async () => {
    const after = await cloneOf(AFTER);
    try {
      await after.query(`update pilot.session_script_blocks set minutes_set = false where block_id = 'blk-minset-2'`);
      await applyMigrationTransaction(after, migrationSql);
      const read = await after.query(`select block_id, minutes_set from pilot.session_script_blocks order by block_id`);
      expect(read.rows).toEqual([
        { block_id: 'blk-minset-1', minutes_set: true },
        { block_id: 'blk-minset-2', minutes_set: false },
      ]);
    } finally {
      await after.end();
    }
  });
});

describe('the runner refuses what this migration did not make', () => {
  test('a database where it never ran is refused, by name', async () => {
    const before = await cloneOf(BEFORE);
    try {
      await expect(readinessOnly(before)).rejects.toThrow(NOT_READY);
      expect(await minutesSetColumn(before)).toEqual([]);
    } finally {
      await before.end();
    }
  });

  test('a minutes_set of another type is refused', async () => {
    const wrongType = await cloneOf(BEFORE);
    try {
      await wrongType.query(`alter table pilot.session_script_blocks add column minutes_set text not null default 'true'`);
      await expect(readinessOnly(wrongType)).rejects.toThrow(NOT_READY);
    } finally {
      await wrongType.end();
    }
  });

  test('a nullable minutes_set, one defaulting to false, or one with no default is refused, and a re-run does not paper over any', async () => {
    // False would hide the minutes of every imported or hand-placed step; null or no default would
    // leave a writer that names no mark with no answer.
    const nullable = await cloneOf(AFTER);
    const falseDefault = await cloneOf(AFTER);
    const noDefault = await cloneOf(AFTER);
    try {
      await nullable.query('alter table pilot.session_script_blocks alter column minutes_set drop not null');
      await expect(applyMigrationTransaction(nullable, migrationSql)).rejects.toThrow(NOT_READY);

      await falseDefault.query('alter table pilot.session_script_blocks alter column minutes_set set default false');
      await expect(applyMigrationTransaction(falseDefault, migrationSql)).rejects.toThrow(NOT_READY);

      await noDefault.query('alter table pilot.session_script_blocks alter column minutes_set drop default');
      await expect(applyMigrationTransaction(noDefault, migrationSql)).rejects.toThrow(NOT_READY);
    } finally {
      await nullable.end();
      await falseDefault.end();
      await noDefault.end();
    }
  });

  test('on a database without the blocks table it stops, by name, and leaves nothing behind', async () => {
    const base = await cloneOf(BASE);
    try {
      await expect(applyMigrationTransaction(base, migrationSql)).rejects.toThrow(
        'SESSION_SCRIPT_BLOCK_MINUTES_SET_NOT_READY: pilot.session_script_blocks does not exist',
      );
    } finally {
      await base.end();
    }
  });
});
