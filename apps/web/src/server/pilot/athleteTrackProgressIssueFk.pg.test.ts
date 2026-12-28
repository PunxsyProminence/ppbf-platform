// Real PostgreSQL-backed suite for
// infra/azure/pilot_slice_postgres_athlete_track_progress_issue_fk_migration.sql
// (lane ATHDEL-FK-1; App Overwatch on issue #3013, comments 8050929057 and 8051681366, answer 3 of each).
//
// Deleting an athlete cascades to their issued workouts and to their
// development blocks, in the order of the cascade triggers' names. The plan
// marks leave with the blocks, and their key onto the issued workouts had no
// delete action, so with the issued workouts first the delete was refused. It
// becomes ON DELETE SET NULL (issue_id): a deleted issued workout clears the
// pointer and leaves the mark.
//
// THE SCHEMA THE MIGRATION WILL MEET: BEFORE is the base schema plus every
// migration ahead of this one in the apply workflow's own order, seeded.
// AFTER is a copy with the migration applied through its runner. FULL is built
// by applyFullSchema, to show the `all` list carries the migration.
//
// THE ORDER IS FORCED, THEN READ BACK. forceOrder() drops and re-adds the two
// athlete keys until pg_trigger, sorted by name as PostgreSQL sorts it, says
// the wanted one is first. It never assumes that "created later" is "fires
// later": the names end in object ids and sort as text.
//
// Spins up the same disposable, local-only embedded Postgres the other
// migration suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

jest.setTimeout(300_000);
const STARTUP_TIMEOUT_MS = 300_000;

const DATA_DIR = path.join(os.tmpdir(), `ppbf-track-progress-issue-fk-pg-test-${Date.now()}`);
const SCRIPTS_DIR = path.resolve(__dirname, '../../../scripts');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_athlete_track_progress_issue_fk_migration.sql';
const CREATING_FILE = 'pilot_slice_postgres_athlete_track_session_progress_migration.sql';
const RUNNER_PATH = path.join(SCRIPTS_DIR, 'pilot-apply-athlete-track-progress-issue-fk-migration.mjs');
const CLEANUP_SCRIPT_PATH = path.join(SCRIPTS_DIR, 'pilot-cleanup-deleted-data.mjs');

const ORG = 'org-issuefk';
const OTHER_ORG = 'org-issuefk-other';
const COACH = 'acct-issuefk-coach';
const ATHLETE = 'ath-issuefk-1';
const OTHER_ATHLETE = 'ath-issuefk-2';
const BLOCK = 'blk-issuefk-1';
const OTHER_BLOCK = 'blk-issuefk-2';
const SESSION_1 = 'tbs_00000000000001';
const SESSION_2 = 'tbs_00000000000002';
const TEMPLATE = 'wtp_00000000000001';
const ISSUE = '00000000-0000-4000-8000-000000000001';
const OTHER_ISSUE = '00000000-0000-4000-8000-000000000002';
const OTHER_ORG_ISSUE = '00000000-0000-4000-8000-000000000003';

const MARKS = 'pilot.athlete_track_session_progress';
const ISSUE_FK = 'pilot_athlete_track_session_progress_issue_fk';
const NOT_READY = 'ATHLETE_TRACK_PROGRESS_ISSUE_FK_NOT_READY';
const REFUSED = { code: '23503', constraint: ISSUE_FK };

type Apply = (client: Client, sql: string) => Promise<void>;
type RetryOptions = { attempts?: number; delayMs?: () => number; onRetry?: (attempt: number) => Promise<void> | void };
type ApplyWithRetry = (client: Client, sql: string, options?: RetryOptions) => Promise<number>;

// Jest's CJS transform rewrites a bare `import()` into `require()`, which
// cannot load an ESM .mjs file; same pattern as the other pg suites.
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyRunner: Apply;
let applyWithRetry: ApplyWithRetry;
let migrationSql: string;

const connectionStringFor = (database: string) => `postgres://postgres:postgres@localhost:${PG_PORT}/${database}`;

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

async function connect(database: string): Promise<Client> {
  const client = new Client({ connectionString: connectionStringFor(database) });
  await client.connect();
  return client;
}

async function createDatabase(name: string, template?: string): Promise<void> {
  const admin = await connect('postgres');
  try {
    await admin.query(`create database ${name}${template ? ` template ${template}` : ''}`);
  } finally {
    await admin.end();
  }
}

let clones = 0;
/** Runs against a private copy of a built database, dropped afterwards. */
async function withClone(template: string, fn: (client: Client, database: string) => Promise<void>): Promise<void> {
  clones += 1;
  const database = `issuefk_clone_${clones}`;
  await createDatabase(database, template);
  const client = await connect(database);
  try {
    await fn(client, database);
  } finally {
    await client.end();
    const admin = await connect('postgres');
    await admin.query(`drop database if exists ${database} with (force)`);
    await admin.end();
  }
}

async function seed(client: Client): Promise<void> {
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active'), ($2, $2, 'active')`,
    [ORG, OTHER_ORG],
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
    [COACH, ORG],
  );
  for (const [org, athlete] of [[ORG, ATHLETE], [ORG, OTHER_ATHLETE], [OTHER_ORG, ATHLETE]]) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Test Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
      [org, athlete, COACH],
    );
  }
  for (const org of [ORG, OTHER_ORG]) {
    await client.query(
      `insert into pilot.workout_templates
         (organization_id, template_id, lineage_id, name, session_type, duration_minutes, intent)
       select $1, $2, $2, 'Test workout', 'technical', 60, 'Test intent'`,
      [org, TEMPLATE],
    );
  }
  await client.query(
    `insert into pilot.training_tracks (organization_id, track_id, lineage_id, name, lane, status)
     values ($1, 'trk_00000000000001', 'trk_00000000000001', 'Test plan', 'standard', 'OBSERVED')`,
    [ORG],
  );
  await client.query(
    `insert into pilot.track_blocks
       (organization_id, track_block_id, block_lineage_id, track_id, block_order, title, weeks, status)
     values ($1, 'trb_00000000000001', 'trb_00000000000001', 'trk_00000000000001', 1, 'Week 1', 1, 'OBSERVED')`,
    [ORG],
  );
  for (const [index, session] of [SESSION_1, SESSION_2].entries()) {
    await client.query(
      `insert into pilot.track_block_sessions
         (organization_id, block_session_id, track_id, block_order, ordinal, week, day, template_lineage_id)
       values ($1, $2, 'trk_00000000000001', 1, $3, 1, 'Monday', $4)`,
      [ORG, session, index + 1, TEMPLATE],
    );
  }
  for (const [athlete, block] of [[ATHLETE, BLOCK], [OTHER_ATHLETE, OTHER_BLOCK]]) {
    await client.query(
      `insert into pilot.athlete_development_blocks
         (organization_id, block_id, athlete_id, title, training_emphasis, starts_on, ends_on, status,
          created_by_account_id, source_track_block_id)
       values ($1, $2, $3, 'Week 1', 'Stance and balance, foundation build.', '2026-12-01', '2026-12-07', 'draft', $4, 'trb_00000000000001')`,
      [ORG, block, athlete, COACH],
    );
  }
  for (const [org, issue, athlete] of [
    [ORG, ISSUE, ATHLETE], [ORG, OTHER_ISSUE, OTHER_ATHLETE], [OTHER_ORG, OTHER_ORG_ISSUE, ATHLETE],
  ]) {
    await client.query(
      `insert into pilot.workout_issues
         (organization_id, issue_id, athlete_id, template_id, template_name, template_version, issued_by_account_id)
       values ($1, $2, $3, $4, 'Test workout', 1, $5)`,
      [org, issue, athlete, TEMPLATE, COACH],
    );
  }
  await insertMark(client, BLOCK, SESSION_1, ISSUE);
  await insertMark(client, BLOCK, SESSION_2, null);
  await insertMark(client, OTHER_BLOCK, SESSION_1, OTHER_ISSUE);
}

function insertMark(client: Client, block: string, session: string, issue: string | null) {
  return client.query(
    `insert into ${MARKS} (organization_id, block_id, block_session_id, state, marked_on, marked_by_account_id, issue_id)
     values ($1, $2, $3, 'done', '2026-12-02', $4, $5)`,
    [ORG, block, session, COACH, issue],
  );
}

// ---------------------------------------------------------------------------
// The order of the two cascades
// ---------------------------------------------------------------------------

const CASCADES = {
  issues: { table: 'pilot.workout_issues', key: 'pilot_workout_issues_athlete_fk' },
  blocks: { table: 'pilot.athlete_development_blocks', key: 'pilot_athlete_development_blocks_athlete_fk' },
} as const;
type Cascade = keyof typeof CASCADES;
const ORDERS: [Cascade, Cascade][] = [['blocks', 'issues'], ['issues', 'blocks']];

/** The two cascades as an athlete delete fires them: their DELETE triggers on pilot.athletes, sorted by trigger name. */
async function firingOrder(client: Client): Promise<string[]> {
  const result = await client.query<{ tgname: string; conname: string }>(
    `select t.tgname, c.conname from pg_trigger t join pg_constraint c on c.oid = t.tgconstraint
      where t.tgrelid = 'pilot.athletes'::regclass and (t.tgtype & 8) = 8 and c.conname = any($1::text[])
      order by t.tgname`,
    [Object.values(CASCADES).map((cascade) => cascade.key)],
  );
  for (const row of result.rows) expect(row.tgname).toMatch(/^RI_ConstraintTrigger_a_\d+$/);
  return result.rows.map((row) => Object.keys(CASCADES).find((name) => CASCADES[name as Cascade].key === row.conname) ?? row.conname);
}

async function readdKey(client: Client, { table, key }: { table: string; key: string }): Promise<void> {
  const { rows } = await client.query<{ definition: string }>(
    'select pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = $1::regclass and conname = $2', [table, key],
  );
  await client.query(`alter table ${table} drop constraint ${key}`);
  await client.query(`alter table ${table} add constraint ${key} ${rows[0].definition}`);
}

/** Makes `first` fire before `last`, and proves it from pg_trigger. */
async function forceOrder(client: Client, [first, last]: [Cascade, Cascade]): Promise<void> {
  // A new trigger's name sorts last unless its object id has just gained a
  // digit; then both are added again and have the same number of digits.
  await readdKey(client, CASCADES[last]);
  if ((await firingOrder(client))[0] !== first) {
    await readdKey(client, CASCADES[first]);
    await readdKey(client, CASCADES[last]);
  }
  expect(await firingOrder(client)).toEqual([first, last]);
}

// ---------------------------------------------------------------------------
// What is left of whom
// ---------------------------------------------------------------------------

/** One athlete's rows in the three tables, and their own row. */
async function rowsOf(client: Client, athlete: string, block: string) {
  const count = async (sql: string, value: string) =>
    Number((await client.query<{ n: string }>(sql, [ORG, value])).rows[0].n);
  return {
    athlete: await count('select count(*) as n from pilot.athletes where organization_id = $1 and athlete_id = $2', athlete),
    issues: await count('select count(*) as n from pilot.workout_issues where organization_id = $1 and athlete_id = $2', athlete),
    blocks: await count('select count(*) as n from pilot.athlete_development_blocks where organization_id = $1 and athlete_id = $2', athlete),
    marks: await count(`select count(*) as n from ${MARKS} where organization_id = $1 and block_id = $2`, block),
  };
}

const WHOLE = { athlete: 1, issues: 1, blocks: 1, marks: 2 };
const OTHER_WHOLE = { athlete: 1, issues: 1, blocks: 1, marks: 1 };
const GONE = { athlete: 0, issues: 0, blocks: 0, marks: 0 };

const deleteAthlete = (client: Client, athlete: string) =>
  client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2 returning athlete_id', [ORG, athlete]);

const deleteIssue = (client: Client, issue: string) =>
  client.query('delete from pilot.workout_issues where organization_id = $1 and issue_id = $2', [ORG, issue]);

/** Every mark, every column. */
const allMarks = async (client: Client) =>
  (await client.query<Record<string, unknown>>(`select * from ${MARKS} order by organization_id, block_id, block_session_id`)).rows;

/** The same marks with one mark's pointer cleared and nothing else changed. */
const withPointerCleared = (rows: Record<string, unknown>[], block: string, session: string) =>
  rows.map((row) => (row.block_id === block && row.block_session_id === session ? { ...row, issue_id: null } : row));

/** The retention purge script itself, applied to one test database; its last JSON line. */
function runPurge(database: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [CLEANUP_SCRIPT_PATH], {
      env: {
        ...process.env,
        AZURE_POSTGRES_CONNECTION_STRING: connectionStringFor(database),
        PPBF_EXPECTED_POSTGRES_HOSTNAME: 'localhost',
        PPBF_EXPECTED_POSTGRES_DATABASE: database,
        PPBF_POSTGRES_DISABLE_SSL: 'true',
        PPBF_RETENTION_STORAGE_ACCOUNT_URL: '',
        PPBF_RETENTION_APPLY: 'true',
      },
    }, (_error, stdout, stderr) => {
      const line = `${stdout}${stderr}`.split('\n').filter((entry) => entry.trim().startsWith('{"event":"retention.cleanup.')).pop();
      if (!line) reject(new Error(`No JSON output. stdout=${stdout} stderr=${stderr}`));
      else resolve(JSON.parse(line) as Record<string, unknown>);
    });
  });
}

/** Every key from the marks onto the issued workouts, with its object id, so a dropped and re-added key shows. */
const issueKeys = async (client: Client) =>
  (await client.query(
    `select oid::text as oid, conname, confdeltype, confdelsetcols, pg_get_constraintdef(oid) as definition from pg_constraint
      where conrelid = '${MARKS}'::regclass and confrelid = 'pilot.workout_issues'::regclass order by conname`,
  )).rows;

const pilotTableLocks = async (client: Client) =>
  (await client.query<{ held: string }>(
    `select distinct c.relname || ' ' || l.mode as held from pg_locks l join pg_class c on c.oid = l.relation
      where l.pid = pg_backend_pid() and c.relnamespace = 'pilot'::regnamespace and c.relkind = 'r' order by 1`,
  )).rows.map((row) => row.held);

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
    }, STARTUP_TIMEOUT_MS);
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

  const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
  applyRunner = runner.applyMigrationTransaction as Apply;
  applyWithRetry = runner.applyMigrationWithRetry as ApplyWithRetry;
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');

  const fullSchema = await nativeDynamicImport(pathToFileURL(path.join(SCRIPTS_DIR, 'lib/full-schema.mjs')).href);
  const listMigrationFiles = fullSchema.listMigrationFiles as (infraDir?: string) => Promise<string[]>;
  const applyFullSchema = fullSchema.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;

  const buildBefore = async () => {
    await createDatabase('issuefk_before');
    const client = await connect('issuefk_before');
    const files = await listMigrationFiles(INFRA_DIR);
    expect(files).toContain(MIGRATION_FILE);
    for (const file of ['pilot_slice_postgres.sql', ...files.slice(0, files.indexOf(MIGRATION_FILE))]) {
      await client.query('BEGIN');
      await client.query(await fs.readFile(path.join(INFRA_DIR, file), 'utf8'));
      await client.query('COMMIT');
    }
    await seed(client);
    await client.end();
  };
  const buildFull = async () => {
    await createDatabase('issuefk_full');
    const client = await connect('issuefk_full');
    await applyFullSchema(client, { infraDir: INFRA_DIR });
    await seed(client);
    await client.end();
  };
  await buildBefore();
  await buildFull();
  await createDatabase('issuefk_after', 'issuefk_before');
  const after = await connect('issuefk_after');
  await applyRunner(after, migrationSql);
  await after.end();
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

describe('deleting an athlete whose plan mark names an issued workout', () => {
  test('NEGATIVE CONTROL, before the migration: refused with the issued workouts first, allowed with the blocks first', async () => {
    await withClone('issuefk_before', async (client) => {
      await forceOrder(client, ['issues', 'blocks']);
      await expect(deleteAthlete(client, ATHLETE)).rejects.toMatchObject(REFUSED);
      expect(await rowsOf(client, ATHLETE, BLOCK)).toEqual(WHOLE);

      await forceOrder(client, ['blocks', 'issues']);
      expect((await deleteAthlete(client, ATHLETE)).rowCount).toBe(1);
      expect(await rowsOf(client, ATHLETE, BLOCK)).toEqual(GONE);
    });
  });

  test.each(
    (['issuefk_after', 'issuefk_full'] as const).flatMap((database) => ORDERS.map((order) => [database, order[0], order[1]] as const)),
  )('%s: deleted with the %s cascade before the %s cascade, nothing of theirs left, another athlete untouched', async (database, first, last) => {
    await withClone(database, async (client) => {
      await forceOrder(client, [first, last]);
      expect(await rowsOf(client, ATHLETE, BLOCK)).toEqual(WHOLE);
      expect((await deleteAthlete(client, ATHLETE)).rowCount).toBe(1);
      expect(await rowsOf(client, ATHLETE, BLOCK)).toEqual(GONE);
      expect(await rowsOf(client, OTHER_ATHLETE, OTHER_BLOCK)).toEqual(OTHER_WHOLE);
    });
  });

  test('the migration leaves the two cascades in the order it found them', async () => {
    for (const order of ORDERS) {
      await withClone('issuefk_before', async (client) => {
        await forceOrder(client, order);
        await applyRunner(client, migrationSql);
        expect(await firingOrder(client)).toEqual(order);
      });
    }
  });
});

describe('the retention purge (the script itself)', () => {
  const due = (client: Client) =>
    client.query(`update pilot.athletes set deleted_at = now() - interval '3 years' where organization_id = $1 and athlete_id = $2`, [ORG, ATHLETE]);

  test('NEGATIVE CONTROL, before the migration: with the issued workouts first it cannot purge the athlete', async () => {
    await withClone('issuefk_before', async (client, database) => {
      await due(client);
      await forceOrder(client, ['issues', 'blocks']);
      const event = await runPurge(database);
      expect(event).toMatchObject({ event: 'retention.cleanup.incomplete', athletes: 0, blocked: 1 });
      expect(JSON.stringify(event.blocked_by)).toContain(ISSUE_FK);
      expect(await rowsOf(client, ATHLETE, BLOCK)).toEqual(WHOLE);
    });
  });

  test.each(ORDERS)('after the migration it purges the athlete with the %s cascade before the %s cascade', async (first, last) => {
    await withClone('issuefk_after', async (client, database) => {
      await due(client);
      await forceOrder(client, [first, last]);
      expect(await runPurge(database)).toMatchObject({ event: 'retention.cleanup.completed', athletes: 1, blocked: 0 });
      expect(await rowsOf(client, ATHLETE, BLOCK)).toEqual(GONE);
      expect(await rowsOf(client, OTHER_ATHLETE, OTHER_BLOCK)).toEqual(OTHER_WHOLE);
    });
  });
});

describe('what happens to a mark when the issued workout it names is deleted', () => {
  // No app path deletes an issued workout on its own; this states the outcome if one ever does.
  test('before: the delete is refused', async () => {
    await withClone('issuefk_before', async (client) => {
      await expect(deleteIssue(client, ISSUE)).rejects.toMatchObject(REFUSED);
    });
  });

  test('after: the mark stays with its issue null, and every other column of every mark is unchanged', async () => {
    await withClone('issuefk_after', async (client) => {
      const before = await allMarks(client);
      expect(before.find((row) => row.block_id === BLOCK && row.block_session_id === SESSION_1)).toMatchObject({ organization_id: ORG, state: 'done', issue_id: ISSUE });
      expect((await deleteIssue(client, ISSUE)).rowCount).toBe(1);
      expect(await allMarks(client)).toEqual(withPointerCleared(before, BLOCK, SESSION_1));
    });
  });
});

// The writer refuses to store one (athleteTrackProgress.ts), so it can only come from outside the app.
describe('a mark that names another athlete\'s issued workout, when that other athlete is deleted', () => {
  const crossed = (client: Client) =>
    client.query(`update ${MARKS} set issue_id = $1 where organization_id = $2 and block_id = $3 and block_session_id = $4`, [OTHER_ISSUE, ORG, BLOCK, SESSION_1]);

  test.each(ORDERS)('before: refused, with the %s cascade before the %s cascade', async (first, last) => {
    await withClone('issuefk_before', async (client) => {
      await crossed(client);
      await forceOrder(client, [first, last]);
      await expect(deleteAthlete(client, OTHER_ATHLETE)).rejects.toMatchObject(REFUSED);
    });
  });

  test.each(ORDERS)('after: the delete succeeds and the mark of the athlete who stays loses only its pointer, with the %s cascade before the %s cascade', async (first, last) => {
    await withClone('issuefk_after', async (client) => {
      await crossed(client);
      await forceOrder(client, [first, last]);
      const kept = (await allMarks(client)).filter((row) => row.block_id === BLOCK);
      expect((await deleteAthlete(client, OTHER_ATHLETE)).rowCount).toBe(1);
      expect(await rowsOf(client, OTHER_ATHLETE, OTHER_BLOCK)).toEqual(GONE);
      expect(await allMarks(client)).toEqual(withPointerCleared(kept, BLOCK, SESSION_1));
    });
  });
});

describe('the migration and its runner', () => {
  test('changes the delete action and nothing else: same rows, and a mark still cannot name another gym\'s issue', async () => {
    await withClone('issuefk_before', async (client) => {
      const rows = await allMarks(client);
      const [before] = await issueKeys(client);
      expect(before.confdeltype).toBe('a');
      await applyRunner(client, migrationSql);
      const after = await issueKeys(client);
      expect(after).toHaveLength(1);
      expect(after[0].definition).toBe(`${before.definition} ON DELETE SET NULL (issue_id)`);
      expect(await allMarks(client)).toEqual(rows);
      await expect(client.query(`update ${MARKS} set issue_id = $1 where block_id = $2`, [OTHER_ORG_ISSUE, BLOCK])).rejects.toMatchObject(REFUSED);
    });
  });

  test('a second apply, and the table\'s own migration run again, keep the same key; the second apply locks no pilot table', async () => {
    await withClone('issuefk_after', async (client) => {
      const keys = await issueKeys(client);
      await client.query('BEGIN');
      await client.query(migrationSql);
      expect(await pilotTableLocks(client)).toEqual([]);
      await client.query('ROLLBACK');
      await applyRunner(client, migrationSql);
      await client.query(await fs.readFile(path.join(INFRA_DIR, CREATING_FILE), 'utf8'));
      await applyRunner(client, migrationSql);
      expect(await issueKeys(client)).toEqual(keys);
      expect((await client.query('show lock_timeout')).rows[0].lock_timeout).toBe('0');
      expect((await client.query('show statement_timeout')).rows[0].statement_timeout).toBe('0');
    });
  });

  test('the first apply locks the marks and the issued workouts, and no other pilot table', async () => {
    await withClone('issuefk_before', async (client) => {
      await client.query('BEGIN');
      await client.query(migrationSql);
      const held = await pilotTableLocks(client);
      await client.query('ROLLBACK');
      expect([...new Set(held.map((lock) => lock.split(' ')[0]))]).toEqual(['athlete_track_session_progress', 'workout_issues']);
      expect(held).toEqual(expect.arrayContaining(['athlete_track_session_progress AccessExclusiveLock', 'workout_issues AccessExclusiveLock']));
    });
  });

  test.each(['pilot.workout_issues', MARKS])('does not wait for a busy %s: nothing is applied, and a retry succeeds once it is free', async (table) => {
    await withClone('issuefk_before', async (client, database) => {
      const keys = await issueKeys(client);
      const reader = await connect(database);
      try {
        // An open read is enough to be in the way.
        await reader.query('BEGIN');
        await reader.query(`select count(*) from ${table}`);
        const started = Date.now();
        await expect(applyRunner(client, migrationSql)).rejects.toMatchObject({ code: '55P03', message: expect.stringMatching(/could not obtain lock/) });
        expect(Date.now() - started).toBeLessThan(5_000);
        await expect(applyWithRetry(client, migrationSql, { attempts: 2, delayMs: () => 1 })).rejects.toThrow(/ISSUE_FK_LOCK_BUSY.*after 2 attempts/);
        expect(await issueKeys(client)).toEqual(keys);

        const attempts = await applyWithRetry(client, migrationSql, { delayMs: () => 1, onRetry: async () => { await reader.query('ROLLBACK'); } });
        expect(attempts).toBe(2);
        expect((await issueKeys(client))[0].confdeltype).toBe('n');
      } finally {
        await reader.end();
      }
    });
  });

  test('adds the key where it is missing, and leaves another shape alone for readiness to refuse', async () => {
    await withClone('issuefk_before', async (client) => {
      await client.query(`alter table ${MARKS} drop constraint ${ISSUE_FK}`);
      await applyRunner(client, migrationSql);
      expect((await issueKeys(client))[0].confdeltype).toBe('n');

      const target = 'foreign key (organization_id, issue_id) references pilot.workout_issues(organization_id, issue_id)';
      for (const shape of [`${target} on delete restrict`, `${target} on delete cascade`, `${target} on delete set null`,
        `${target} on delete set null (issue_id) not valid`, `${target} on delete set null (issue_id) deferrable`]) {
        await client.query(`alter table ${MARKS} drop constraint ${ISSUE_FK}, add constraint ${ISSUE_FK} ${shape}`);
        const keys = await issueKeys(client);
        await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: issue_key_ready`);
        expect(await issueKeys(client)).toEqual(keys);
      }
    });
  });

  test('readiness refuses a second key onto the issued workouts, which could still refuse the delete', async () => {
    await withClone('issuefk_before', async (client) => {
      await client.query(`alter table ${MARKS} add constraint issuefk_test_second foreign key (organization_id, issue_id)
        references pilot.workout_issues(organization_id, issue_id)`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: only_issue_key_ready`);
      // Rolled back whole: the first key still has no action.
      expect((await issueKeys(client)).map((key) => key.confdeltype)).toEqual(['a', 'a']);
    });
  });

  test('the runner bounds the migration\'s waits, and reads the key the same with pilot on the search_path', async () => {
    await withClone('issuefk_before', async (client) => {
      const bounded = `do $$ begin
        if current_setting('lock_timeout') <> '10s' or current_setting('statement_timeout') <> '30s' then raise exception 'UNBOUNDED'; end if;
      end $$;`;
      await client.query('set search_path to pilot, public');
      await applyRunner(client, `${bounded}\n${migrationSql}`);
      expect((await client.query('show search_path')).rows[0].search_path).toBe('pilot, public');
    });
  });

  test('below PostgreSQL 15 the named refusal runs before PostgreSQL reads the column list', async () => {
    // Simulated: the bound raised past any real version, and the list broken as an older parser would read it.
    const swap = (text: string, from: string, to: string) => {
      expect(text.split(from)).toHaveLength(2);
      return text.replace(from, to);
    };
    const older = swap(swap(migrationSql, '::int < 150000', '::int < 99999999'), 'on delete set null (issue_id);', 'on delete set null !;');
    await withClone('issuefk_before', async (client) => {
      await expect(applyRunner(client, older)).rejects.toThrow(/ISSUE_FK_REQUIRES_PG15/);
      expect((await issueKeys(client))[0].confdeltype).toBe('a');
    });
  });

  test('refuses by name when the marks table or the issued workouts are absent', async () => {
    await withClone('issuefk_before', async (client) => {
      await client.query('drop table pilot.workout_issues cascade');
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: pilot.workout_issues does not exist`);
      await client.query(`drop table ${MARKS}`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: ${MARKS} does not exist`);
    });
  });

  test('the runner as a release runs it prints its PASS line', async () => {
    await withClone('issuefk_before', async (client, database) => {
      const output = await new Promise<string>((resolve, reject) => {
        execFile(process.execPath, [RUNNER_PATH], {
          env: {
            ...process.env,
            NODE_ENV: 'test',
            PPBF_POSTGRES_DISABLE_SSL: 'true',
            AZURE_POSTGRES_CONNECTION_STRING: connectionStringFor(database),
            PPBF_EXPECTED_POSTGRES_HOSTNAME: 'localhost',
            PPBF_EXPECTED_POSTGRES_DATABASE: database,
          },
        }, (error, stdout, stderr) => (error ? reject(new Error(`${stdout}${stderr}`)) : resolve(stdout)));
      });
      expect(output).toMatch(/^attempts: 1$/m);
      expect(output).toMatch(/^PILOT ATHLETE TRACK PROGRESS ISSUE FK MIGRATION PASS$/m);
      expect((await issueKeys(client))[0].confdeltype).toBe('n');
    });
  });
});
