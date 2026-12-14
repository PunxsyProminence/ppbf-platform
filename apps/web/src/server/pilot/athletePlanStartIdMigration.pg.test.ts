// Real PostgreSQL-backed suite for
// infra/azure/pilot_slice_postgres_athlete_plan_start_id_migration.sql (lane
// TRK-1, the W6-TRK follow-ups; READ-1 section 3b items 1 and 2): a nullable
// start_id on pilot.athlete_development_blocks, and the partial index under the
// (organization_id, issue_id) key of pilot.athlete_track_session_progress.
//
// THE MIGRATION IS TESTED ON THE SCHEMA IT WILL MEET: `before` is the base
// schema plus every migration ahead of this one in the apply workflow's own
// order (scripts/lib/full-schema.mjs); the migration is then applied THROUGH
// ITS RUNNER, so the runner's readiness gate is exercised too. A third
// database is built by applyFullSchema itself, the path every other pg suite
// takes, to show the `all` list carries this migration.
//
// What needs a real database to prove:
//
// 1. Before it there is no start_id and no issue index; after it, start_id is
//    a nullable uuid with no default and the index is the partial one READ-1
//    names.
// 2. It changes no row: every block written before it reads start_id null.
// 3. It is re-runnable: a second and third apply through the runner change
//    nothing, and the index is still there. A re-run's statements lock
//    nothing, and the whole re-run (with the readiness read) holds up no read
//    or write of either table.
// 4. The runner refuses a database where it never ran, and one where the
//    column or the index is not what this migration makes (another type, a
//    default, no predicate, other columns, left invalid).
// 5. It refuses, by name, a database missing anything it depends on.
// 6. The pre-deploy schema check reads both objects out of the file.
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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-plan-start-id-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-athlete-plan-start-id-migration.mjs');
const VERIFY_SCHEMA_PATH = path.resolve(__dirname, '../../../scripts/pilot-verify-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_athlete_plan_start_id_migration.sql';
const SOURCE_TRACK_FILE = 'pilot_slice_postgres_athlete_development_block_source_track_migration.sql';
const PROGRESS_FILE = 'pilot_slice_postgres_athlete_track_session_progress_migration.sql';

const BASE = 'ppbf_test_startid_base';
const BEFORE = 'ppbf_test_startid_before';
const AFTER = 'ppbf_test_startid_after';
const FULL = 'ppbf_test_startid_full';

const ORG = 'org-startid';
const COACH = 'coach-startid';
const ATHLETE = 'ath-startid';
const PLAN = 'trk_5a000000000001';
const PLAN_BLOCK = 'trb_5a000000000001';
const SESSION = 'tbs_5a000000000001';
const ISSUE = '00000000-0000-4000-8000-00000000a001';
const INDEX = 'idx_athlete_track_session_progress_by_issue';
const INDEX_DEFINITION =
  'CREATE INDEX idx_athlete_track_session_progress_by_issue ON pilot.athlete_track_session_progress USING btree (organization_id, issue_id) WHERE (issue_id IS NOT NULL)';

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
  const name = `ppbf_test_startid_${databaseCount}`;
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

/** One gym, one coach, one athlete started on a one-block plan, one issued workout and one mark naming it. */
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
  await client.query(
    `insert into pilot.track_block_sessions
       (organization_id, block_session_id, track_id, block_order, ordinal, week, day, template_lineage_id)
     values ($1, $2, $3, 1, 1, 1, 'Monday', 'wtp_00000000000001')`,
    [ORG, SESSION, PLAN],
  );
  for (const [blockId, source] of [['blk-startid-plan', PLAN_BLOCK], ['blk-startid-manual', null]] as const) {
    await client.query(
      `insert into pilot.athlete_development_blocks
         (organization_id, block_id, athlete_id, title, training_emphasis, starts_on, ends_on, status,
          created_by_account_id, source_track_block_id)
       values ($1, $2, $3, 'Week 1', 'Stance and balance.', '2026-01-12', '2026-01-18', 'active', $4, $5)`,
      [ORG, blockId, ATHLETE, COACH, source],
    );
  }
  await client.query(
    `insert into pilot.workout_templates
       (organization_id, template_id, lineage_id, version, name, session_type, difficulty, age_band, active, duration_minutes, intent)
     values ($1, 'wtp_startid', 'wtp_startid', 1, 'Fixture', 'technical', 'intermediate', 'any', true, 30, 'Test intent')`,
    [ORG],
  );
  await client.query(
    `insert into pilot.workout_issues
       (organization_id, issue_id, athlete_id, template_id, template_name, template_version, issued_by_account_id)
     values ($1, $2, $3, 'wtp_startid', 'Fixture', 1, $4)`,
    [ORG, ISSUE, ATHLETE, COACH],
  );
  await client.query(
    `insert into pilot.athlete_track_session_progress
       (organization_id, block_id, block_session_id, state, marked_on, marked_by_account_id, issue_id)
     values ($1, 'blk-startid-plan', $2, 'done', '2026-01-13', $3, $4)`,
    [ORG, SESSION, COACH, ISSUE],
  );
}

/** Every row of the two tables this migration touches, as JSON. */
async function rows(client: Client) {
  const blocks = await client.query(
    `select to_jsonb(t) - 'start_id' as row, t.start_id is null as no_start_id
       from pilot.athlete_development_blocks t order by block_id`,
  ).catch(async () =>
    // Before the migration there is no start_id column: read the rows whole.
    client.query(`select to_jsonb(t) as row, true as no_start_id from pilot.athlete_development_blocks t order by block_id`));
  const marks = await client.query(
    `select to_jsonb(t) as row from pilot.athlete_track_session_progress t order by block_id, block_session_id`,
  );
  return { blocks: blocks.rows, marks: marks.rows };
}

/** The two tables' columns, constraints, indexes and comments, as PostgreSQL holds them. */
async function shape(client: Client) {
  const out: Record<string, unknown> = {};
  for (const table of ['pilot.athlete_development_blocks', 'pilot.athlete_track_session_progress']) {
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
    out[table] = { columns: columns.rows, constraints: constraints.rows, indexes: indexes.rows };
  }
  return out;
}

async function startIdColumn(client: Client) {
  const { rows: found } = await client.query(
    `select data_type, is_nullable, column_default from information_schema.columns
      where table_schema = 'pilot' and table_name = 'athlete_development_blocks' and column_name = 'start_id'`,
  );
  return found;
}

async function issueIndex(client: Client) {
  const { rows: found } = await client.query(
    `select tablename, indexdef from pg_indexes where schemaname = 'pilot' and indexname = $1`,
    [INDEX],
  );
  return found;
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
  test('it is applied after the migrations that create the column it sits beside and the table it indexes', () => {
    const position = (file: string) => migrationFilesInOrder.indexOf(file);
    expect(position(MIGRATION_FILE)).toBeGreaterThan(-1);
    expect(position(SOURCE_TRACK_FILE)).toBeGreaterThan(-1);
    expect(position(PROGRESS_FILE)).toBeGreaterThan(-1);
    expect(position(SOURCE_TRACK_FILE)).toBeLessThan(position(MIGRATION_FILE));
    expect(position(PROGRESS_FILE)).toBeLessThan(position(MIGRATION_FILE));
  });

  test('the full schema every pg suite builds holds the column and the index', async () => {
    const full = await cloneOf(FULL);
    try {
      expect(await startIdColumn(full)).toEqual([{ data_type: 'uuid', is_nullable: 'YES', column_default: null }]);
      expect(await issueIndex(full)).toEqual([{ tablename: 'athlete_track_session_progress', indexdef: INDEX_DEFINITION }]);
      await expect(readinessOnly(full)).resolves.toBeUndefined();
    } finally {
      await full.end();
    }
  });
});

describe('the pre-deploy schema check', () => {
  test('pilot-verify-schema.mjs reads the file and expects the column and the index, and nothing else', async () => {
    // The guards return early so that each change starts a statement of its own:
    // the check reads only a statement that STARTS with `alter table` or
    // `create index`, and inside an `if` both would drop out of what it expects.
    process.env.PPBF_SCHEMA_VERIFY_SKIP_MAIN = 'true';
    const verify = await nativeDynamicImport(pathToFileURL(VERIFY_SCHEMA_PATH).href);
    const expected = (verify.expectedObjectsFrom as (files: string[]) => Record<string, Set<string>>)([
      path.join(INFRA_DIR, MIGRATION_FILE),
    ]);
    expect([...expected.columns]).toEqual(['athlete_development_blocks.start_id']);
    expect([...expected.indexes]).toEqual([INDEX]);
    expect([...expected.tables]).toEqual([]);
    expect([...expected.constraints]).toEqual([]);
    expect([...expected.views]).toEqual([]);
  });
});

describe('what it adds', () => {
  test('before it there is no start id and no issue index; after it, a nullable uuid with no default and the partial index', async () => {
    const before = await cloneOf(BEFORE);
    const after = await cloneOf(AFTER);
    try {
      expect(await startIdColumn(before)).toEqual([]);
      expect(await issueIndex(before)).toEqual([]);
      expect(await startIdColumn(after)).toEqual([{ data_type: 'uuid', is_nullable: 'YES', column_default: null }]);
      expect(await issueIndex(after)).toEqual([{ tablename: 'athlete_track_session_progress', indexdef: INDEX_DEFINITION }]);
      const comment = await after.query(
        `select col_description('pilot.athlete_development_blocks'::regclass, attnum) as comment
           from pg_attribute where attrelid = 'pilot.athlete_development_blocks'::regclass and attname = 'start_id'`,
      );
      expect(comment.rows[0].comment).toMatch(/^Optional\. One id shared by every block one start/);
    } finally {
      await before.end();
      await after.end();
    }
  });

  test('it adds nothing else: the two tables differ only by the column and the index', async () => {
    const before = await cloneOf(BEFORE);
    const after = await cloneOf(AFTER);
    try {
      const was = (await shape(before)) as Record<string, { columns: Array<{ attname: string }>; constraints: unknown[]; indexes: Array<{ indexdef: string }> }>;
      const now = (await shape(after)) as typeof was;
      const blocks = 'pilot.athlete_development_blocks';
      const marks = 'pilot.athlete_track_session_progress';
      expect(now[blocks].columns.filter((column) => column.attname !== 'start_id')).toEqual(was[blocks].columns);
      expect(now[blocks].columns.map((column) => column.attname)).toEqual([...was[blocks].columns.map((column) => column.attname), 'start_id']);
      expect(now[blocks].constraints).toEqual(was[blocks].constraints);
      expect(now[blocks].indexes).toEqual(was[blocks].indexes);
      expect(now[marks].columns).toEqual(was[marks].columns);
      expect(now[marks].constraints).toEqual(was[marks].constraints);
      expect(now[marks].indexes.filter((index) => index.indexdef !== INDEX_DEFINITION)).toEqual(was[marks].indexes);
    } finally {
      await before.end();
      await after.end();
    }
  });

  test('it changes no row: every block written before it reads no start id, and no backfill runs', async () => {
    const before = await cloneOf(BEFORE);
    const after = await cloneOf(AFTER);
    try {
      const was = await rows(before);
      const now = await rows(after);
      expect(now).toEqual(was);
      expect(now.blocks.length).toBe(2);
      expect(now.blocks.every((row) => row.no_start_id === true)).toBe(true);
      expect(now.marks.length).toBe(1);
    } finally {
      await before.end();
      await after.end();
    }
  });

  test('the index sits under the issue key: a delete on workout_issues can use it', async () => {
    const after = await cloneOf(AFTER);
    try {
      // The foreign key's own check runs `... where organization_id = $1 and issue_id = $2`; with
      // sequential scans off, the planner reaching for this index shows it fits that lookup.
      await after.query('set enable_seqscan = off');
      const plan = await after.query(
        `explain select 1 from pilot.athlete_track_session_progress where organization_id = $1 and issue_id = $2::uuid`,
        [ORG, ISSUE],
      );
      expect(plan.rows.map((row) => row['QUERY PLAN']).join('\n')).toContain(INDEX);
    } finally {
      await after.end();
    }
  });
});

describe('it is re-runnable', () => {
  test('a second and a third apply through the runner change nothing, and the index exists afterwards', async () => {
    const after = await cloneOf(AFTER);
    try {
      const shapeOnce = await shape(after);
      const rowsOnce = await rows(after);
      await applyMigrationTransaction(after, migrationSql);
      await applyMigrationTransaction(after, migrationSql);
      expect(await shape(after)).toEqual(shapeOnce);
      expect(await rows(after)).toEqual(rowsOnce);
      expect(await issueIndex(after)).toEqual([{ tablename: 'athlete_track_session_progress', indexdef: INDEX_DEFINITION }]);
      expect(await startIdColumn(after)).toEqual([{ data_type: 'uuid', is_nullable: 'YES', column_default: null }]);
    } finally {
      await after.end();
    }
  });

  test('a re-run never holds up a read or a write: it finishes through the runner while another transaction holds both tables in EXCLUSIVE mode', async () => {
    // EXCLUSIVE conflicts with every lock mode but ACCESS SHARE, so this
    // finishing shows the whole re-run (the file, then the readiness read)
    // takes nothing a read or a write would wait on. Unguarded, `add column if
    // not exists` takes ACCESS EXCLUSIVE and `create index if not exists`
    // SHARE before they look; every release re-runs this file, so each would
    // queue here for the runner's 10-second lock_timeout and fail the release,
    // and the blocks table's every read would queue behind it meanwhile.
    const after = await cloneOf(AFTER);
    const holder = new Client({ connectionString: connectionStringFor(after.database as string) });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('lock table pilot.athlete_development_blocks, pilot.athlete_track_session_progress in exclusive mode');
      const started = Date.now();
      await applyMigrationTransaction(after, migrationSql);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(await startIdColumn(after)).toEqual([{ data_type: 'uuid', is_nullable: 'YES', column_default: null }]);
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
      // SHARE on the marks for the index build; ACCESS EXCLUSIVE on the blocks
      // for the column, SHARE UPDATE EXCLUSIVE for its comment; and the new
      // index's own lock on itself.
      expect(await heldAfter(before)).toEqual([
        { relname: 'athlete_development_blocks', mode: 'AccessExclusiveLock' },
        { relname: 'athlete_development_blocks', mode: 'ShareUpdateExclusiveLock' },
        { relname: 'athlete_track_session_progress', mode: 'ShareLock' },
        { relname: INDEX, mode: 'AccessExclusiveLock' },
      ]);
    } finally {
      await after.end();
      await before.end();
    }
  });

  test('a start id written after it survives a re-run untouched', async () => {
    const after = await cloneOf(AFTER);
    try {
      const startId = '00000000-0000-4000-8000-00000000b001';
      await after.query(`update pilot.athlete_development_blocks set start_id = $1 where block_id = 'blk-startid-plan'`, [startId]);
      await applyMigrationTransaction(after, migrationSql);
      const read = await after.query(`select start_id from pilot.athlete_development_blocks where block_id = 'blk-startid-plan'`);
      expect(read.rows).toEqual([{ start_id: startId }]);
    } finally {
      await after.end();
    }
  });
});

describe('the runner refuses what this migration did not make', () => {
  test('a database where it never ran is refused, naming both', async () => {
    const before = await cloneOf(BEFORE);
    try {
      await expect(readinessOnly(before)).rejects.toThrow('ATHLETE_PLAN_START_ID_NOT_READY: start_id_ready, issue_index_ready');
      expect(await startIdColumn(before)).toEqual([]);
    } finally {
      await before.end();
    }
  });

  test('a start_id of another type, or an index without the predicate or on other columns, is refused', async () => {
    const wrongType = await cloneOf(BEFORE);
    const noPredicate = await cloneOf(BEFORE);
    const otherColumns = await cloneOf(BEFORE);
    try {
      await wrongType.query('alter table pilot.athlete_development_blocks add column start_id text null');
      await wrongType.query(`create index ${INDEX} on pilot.athlete_track_session_progress(organization_id, issue_id) where issue_id is not null`);
      await expect(readinessOnly(wrongType)).rejects.toThrow('ATHLETE_PLAN_START_ID_NOT_READY: start_id_ready');

      await noPredicate.query('alter table pilot.athlete_development_blocks add column start_id uuid null');
      await noPredicate.query(`create index ${INDEX} on pilot.athlete_track_session_progress(organization_id, issue_id)`);
      await expect(readinessOnly(noPredicate)).rejects.toThrow('ATHLETE_PLAN_START_ID_NOT_READY: issue_index_ready');

      await otherColumns.query('alter table pilot.athlete_development_blocks add column start_id uuid null');
      await otherColumns.query(`create index ${INDEX} on pilot.athlete_track_session_progress(issue_id) where issue_id is not null`);
      await expect(readinessOnly(otherColumns)).rejects.toThrow('ATHLETE_PLAN_START_ID_NOT_READY: issue_index_ready');
    } finally {
      await wrongType.end();
      await noPredicate.end();
      await otherColumns.end();
    }
  });

  test('a start_id with a default, or an index left invalid, is refused, and a re-run does not paper over either', async () => {
    // A default would give every block written by hand or by older code a start
    // id of its own, so each would read as a start by itself. An invalid index
    // (a failed concurrent build) is never used by the planner.
    const withDefault = await cloneOf(AFTER);
    const invalidIndex = await cloneOf(AFTER);
    try {
      await withDefault.query(
        `alter table pilot.athlete_development_blocks alter column start_id set default '00000000-0000-4000-8000-00000000c001'::uuid`,
      );
      await expect(applyMigrationTransaction(withDefault, migrationSql)).rejects.toThrow('ATHLETE_PLAN_START_ID_NOT_READY: start_id_ready');

      await invalidIndex.query(`update pg_catalog.pg_index set indisvalid = false where indexrelid = to_regclass('pilot.${INDEX}')`);
      await expect(applyMigrationTransaction(invalidIndex, migrationSql)).rejects.toThrow('ATHLETE_PLAN_START_ID_NOT_READY: issue_index_ready');
    } finally {
      await withDefault.end();
      await invalidIndex.end();
    }
  });

  test('without the source-track column it stops, by name, and leaves nothing behind', async () => {
    const before = await cloneOf(BEFORE);
    try {
      await before.query('alter table pilot.athlete_development_blocks drop column source_track_block_id cascade');
      await expect(applyMigrationTransaction(before, migrationSql)).rejects.toThrow(
        'ATHLETE_PLAN_START_ID_NOT_READY: pilot.athlete_development_blocks.source_track_block_id does not exist',
      );
      expect(await issueIndex(before)).toEqual([]);
      expect(await startIdColumn(before)).toEqual([]);
    } finally {
      await before.end();
    }
  });

  test('without the marks table it stops, by name, and leaves nothing behind', async () => {
    const before = await cloneOf(BEFORE);
    try {
      await before.query('drop table pilot.athlete_track_session_progress cascade');
      await expect(applyMigrationTransaction(before, migrationSql)).rejects.toThrow(
        'ATHLETE_PLAN_START_ID_NOT_READY: pilot.athlete_track_session_progress does not exist',
      );
      expect(await startIdColumn(before)).toEqual([]);
    } finally {
      await before.end();
    }
  });

  test('on a database without the tables it depends on it stops, by name, and leaves nothing behind', async () => {
    const base = await cloneOf(BASE);
    try {
      await expect(applyMigrationTransaction(base, migrationSql)).rejects.toThrow(/ATHLETE_PLAN_START_ID_NOT_READY: pilot\.athlete_development_blocks/);
      expect(await issueIndex(base)).toEqual([]);
    } finally {
      await base.end();
    }
  });
});
