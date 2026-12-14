// Real PostgreSQL-backed suite for
// infra/azure/pilot_slice_postgres_athlete_plan_start_day_migration.sql (lane
// REDATE-1, 17C-F6 = 23E-F1; OVERWATCH GO on #2619, no backfill): a nullable
// start_day on pilot.athlete_development_blocks, the day a start was started
// on, so a re-sent original day after a re-date is the same start.
//
// THE MIGRATION IS TESTED ON THE SCHEMA IT WILL MEET: `before` is the base
// schema plus every migration ahead of this one in the apply workflow's own
// order (scripts/lib/full-schema.mjs); the migration is then applied THROUGH
// ITS RUNNER, so the runner's readiness gate (read under a pg_catalog
// search_path) is exercised too. A third database is built by applyFullSchema
// itself, the path every other pg suite takes, to show the `all` list carries
// this migration.
//
// What needs a real database to prove:
//
// 1. Before it there is no start_day; after it, a nullable date with no
//    default, and nothing else on the table changed.
// 2. It changes no row: every block written before it reads start_day null.
// 3. It is re-runnable: a second and third apply through the runner change
//    nothing; a re-run locks nothing and holds up no read or write.
// 4. The runner refuses a database where it never ran, and a start_day of
//    another type or with a default.
// 5. It refuses, by name, a database missing anything it depends on.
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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-plan-start-day-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-athlete-plan-start-day-migration.mjs');
const VERIFY_SCHEMA_PATH = path.resolve(__dirname, '../../../scripts/pilot-verify-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_athlete_plan_start_day_migration.sql';
const START_ID_FILE = 'pilot_slice_postgres_athlete_plan_start_id_migration.sql';

const BASE = 'ppbf_test_startday_base';
const BEFORE = 'ppbf_test_startday_before';
const AFTER = 'ppbf_test_startday_after';
const FULL = 'ppbf_test_startday_full';

const ORG = 'org-startday';
const COACH = 'coach-startday';
const ATHLETE = 'ath-startday';
const PLAN = 'trk_5b000000000001';
const PLAN_BLOCK = 'trb_5b000000000001';
const START_ID = '00000000-0000-4000-8000-00000000d001';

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
  const name = `ppbf_test_startday_${databaseCount}`;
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

/** One gym, one coach, one athlete; one block started from a plan (with a start id) and one written by hand. */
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
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Plan Athlete', '1990-01-01', '150', 'active', 'contact', true, $3, now(), now())`,
    [ORG, ATHLETE, COACH],
  );
  await client.query(
    `insert into pilot.training_tracks (organization_id, track_id, lineage_id, name, lane, status)
     values ($1, $2, $2, 'Test plan', 'standard', 'OBSERVED')`,
    [ORG, PLAN],
  );
  await client.query(
    `insert into pilot.track_blocks (organization_id, track_block_id, block_lineage_id, track_id, block_order, title, weeks, status)
     values ($1, $2, $2, $3, 1, 'Week 1', 1, 'OBSERVED')`,
    [ORG, PLAN_BLOCK, PLAN],
  );
  for (const [blockId, source, startId] of [['blk-startday-plan', PLAN_BLOCK, START_ID], ['blk-startday-manual', null, null]] as const) {
    await client.query(
      `insert into pilot.athlete_development_blocks
         (organization_id, block_id, athlete_id, title, training_emphasis, starts_on, ends_on, status,
          created_by_account_id, source_track_block_id, start_id)
       values ($1, $2, $3, 'Week 1', 'Stance and balance.', '2026-01-12', '2026-01-18', 'active', $4, $5, $6::uuid)`,
      [ORG, blockId, ATHLETE, COACH, source, startId],
    );
  }
}

/** Every block row, as JSON, without the new column. */
async function rows(client: Client) {
  const blocks = await client.query(
    `select to_jsonb(t) - 'start_day' as row, t.start_day is null as no_start_day
       from pilot.athlete_development_blocks t order by block_id`,
  ).catch(async () =>
    // Before the migration there is no start_day column: read the rows whole.
    client.query(`select to_jsonb(t) as row, true as no_start_day from pilot.athlete_development_blocks t order by block_id`));
  return blocks.rows;
}

/** The blocks table's columns, constraints and indexes, as PostgreSQL holds them. */
async function shape(client: Client) {
  const table = 'pilot.athlete_development_blocks';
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

async function startDayColumn(client: Client) {
  const { rows: found } = await client.query(
    `select data_type, is_nullable, column_default from information_schema.columns
      where table_schema = 'pilot' and table_name = 'athlete_development_blocks' and column_name = 'start_day'`,
  );
  return found;
}

const READY_COLUMN = [{ data_type: 'date', is_nullable: 'YES', column_default: null }];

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

  // BASE: the base schema alone, which has no development blocks.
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
  test('it is applied after the start-id migration, whose column it sits beside', () => {
    const position = (file: string) => migrationFilesInOrder.indexOf(file);
    expect(position(MIGRATION_FILE)).toBeGreaterThan(-1);
    expect(position(START_ID_FILE)).toBeGreaterThan(-1);
    expect(position(START_ID_FILE)).toBeLessThan(position(MIGRATION_FILE));
  });

  test('the full schema every pg suite builds holds the column, and the runner reads it ready', async () => {
    const full = await cloneOf(FULL);
    try {
      expect(await startDayColumn(full)).toEqual(READY_COLUMN);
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
    expect([...expected.columns]).toEqual(['athlete_development_blocks.start_day']);
    expect([...expected.indexes]).toEqual([]);
    expect([...expected.tables]).toEqual([]);
    expect([...expected.constraints]).toEqual([]);
    expect([...expected.views]).toEqual([]);
  });
});

describe('what it adds', () => {
  test('before it there is no start day; after it, a nullable date with no default and its comment', async () => {
    const before = await cloneOf(BEFORE);
    const after = await cloneOf(AFTER);
    try {
      expect(await startDayColumn(before)).toEqual([]);
      expect(await startDayColumn(after)).toEqual(READY_COLUMN);
      const comment = await after.query(
        `select col_description('pilot.athlete_development_blocks'::regclass, attnum) as comment
           from pg_attribute where attrelid = 'pilot.athlete_development_blocks'::regclass and attname = 'start_day'`,
      );
      expect(comment.rows[0].comment).toMatch(/^Optional\. The day the coach sent when a start of a training plan wrote this block/);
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
      expect(now.columns.filter((column) => column.attname !== 'start_day')).toEqual(was.columns);
      expect(now.columns.map((column) => column.attname)).toEqual([...was.columns.map((column) => column.attname), 'start_day']);
      expect(now.constraints).toEqual(was.constraints);
      expect(now.indexes).toEqual(was.indexes);
    } finally {
      await before.end();
      await after.end();
    }
  });

  test('it changes no row: every block written before it reads no start day, and no backfill runs', async () => {
    const before = await cloneOf(BEFORE);
    const after = await cloneOf(AFTER);
    try {
      const was = await rows(before);
      const now = await rows(after);
      expect(now).toEqual(was);
      expect(now.length).toBe(2);
      // The started block (it has a start id) is not backfilled either.
      expect(now.every((row) => row.no_start_day === true)).toBe(true);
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
      expect(await startDayColumn(after)).toEqual(READY_COLUMN);
    } finally {
      await after.end();
    }
  });

  test('a re-run never holds up a read or a write: it finishes through the runner while another transaction holds the table in EXCLUSIVE mode', async () => {
    // EXCLUSIVE conflicts with every lock mode but ACCESS SHARE, so this
    // finishing shows the whole re-run (the file, then the readiness read)
    // takes nothing a read or a write would wait on.
    const after = await cloneOf(AFTER);
    const holder = new Client({ connectionString: connectionStringFor(after.database as string) });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('lock table pilot.athlete_development_blocks in exclusive mode');
      const started = Date.now();
      await applyMigrationTransaction(after, migrationSql);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(await startDayColumn(after)).toEqual(READY_COLUMN);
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
        { relname: 'athlete_development_blocks', mode: 'AccessExclusiveLock' },
        { relname: 'athlete_development_blocks', mode: 'ShareUpdateExclusiveLock' },
      ]);
    } finally {
      await after.end();
      await before.end();
    }
  });

  test('a start day written after it survives a re-run untouched', async () => {
    const after = await cloneOf(AFTER);
    try {
      await after.query(`update pilot.athlete_development_blocks set start_day = '2026-01-12' where block_id = 'blk-startday-plan'`);
      await applyMigrationTransaction(after, migrationSql);
      const read = await after.query(`select start_day::text as start_day from pilot.athlete_development_blocks where block_id = 'blk-startday-plan'`);
      expect(read.rows).toEqual([{ start_day: '2026-01-12' }]);
    } finally {
      await after.end();
    }
  });
});

describe('the runner refuses what this migration did not make', () => {
  test('a database where it never ran is refused, by name', async () => {
    const before = await cloneOf(BEFORE);
    try {
      await expect(readinessOnly(before)).rejects.toThrow('ATHLETE_PLAN_START_DAY_NOT_READY: start_day_ready');
      expect(await startDayColumn(before)).toEqual([]);
    } finally {
      await before.end();
    }
  });

  test('a start_day of another type is refused', async () => {
    const wrongType = await cloneOf(BEFORE);
    try {
      await wrongType.query('alter table pilot.athlete_development_blocks add column start_day text null');
      await expect(readinessOnly(wrongType)).rejects.toThrow('ATHLETE_PLAN_START_DAY_NOT_READY: start_day_ready');
    } finally {
      await wrongType.end();
    }
  });

  test('a start_day with a default, or not null, is refused, and a re-run does not paper over either', async () => {
    // A default would give every block written by hand or by older code a start
    // day, and a later start on that day would read as a repeat of it.
    const withDefault = await cloneOf(AFTER);
    const notNull = await cloneOf(AFTER);
    try {
      await withDefault.query(`alter table pilot.athlete_development_blocks alter column start_day set default current_date`);
      await expect(applyMigrationTransaction(withDefault, migrationSql)).rejects.toThrow('ATHLETE_PLAN_START_DAY_NOT_READY: start_day_ready');

      await notNull.query(`update pilot.athlete_development_blocks set start_day = '2026-01-12'`);
      await notNull.query(`alter table pilot.athlete_development_blocks alter column start_day set not null`);
      await expect(applyMigrationTransaction(notNull, migrationSql)).rejects.toThrow('ATHLETE_PLAN_START_DAY_NOT_READY: start_day_ready');
    } finally {
      await withDefault.end();
      await notNull.end();
    }
  });

  test('without the start-id column it stops, by name, and leaves nothing behind', async () => {
    const before = await cloneOf(BEFORE);
    try {
      await before.query('alter table pilot.athlete_development_blocks drop column start_id cascade');
      await expect(applyMigrationTransaction(before, migrationSql)).rejects.toThrow(
        'ATHLETE_PLAN_START_DAY_NOT_READY: pilot.athlete_development_blocks.start_id does not exist',
      );
      expect(await startDayColumn(before)).toEqual([]);
    } finally {
      await before.end();
    }
  });

  test('on a database without the blocks table it stops, by name, and leaves nothing behind', async () => {
    const base = await cloneOf(BASE);
    try {
      await expect(applyMigrationTransaction(base, migrationSql)).rejects.toThrow(
        'ATHLETE_PLAN_START_DAY_NOT_READY: pilot.athlete_development_blocks does not exist',
      );
    } finally {
      await base.end();
    }
  });
});
