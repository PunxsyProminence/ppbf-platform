// Real PostgreSQL contract test for pilot_slice_postgres_progression_gap_start_day_migration.sql (SHADOW U5 step 3a: a gap's
// coach-recorded start day, and the attempt table of its write; design docs/current/SHADOW_U5_DID_IT_WORK_DESIGN.md 7.3).
//
// What needs a real database to prove: the six gap columns and the check that keeps them coherent; existing gaps reading version 0
// after a first apply; the attempt table with exactly its columns; an attempt born pending under the database's id and clock; one
// pending or applied attempt per request in a gym, and a new pending once the earlier one is closed; the fingerprint and the row's
// identity written once; a closed attempt never returning to pending, and closed once; the result version exactly the expected
// version plus one; the attempts going with their gap and their athlete; an attempt naming only a gap of its own gym and athlete;
// a re-run that changes nothing; the runner's readiness refusing a weakened result with nothing committed (a regrouped check, an
// index predicate that differs inside a literal, an invalid index, a narrowed or conditional trigger, an emptied guard among
// them); the runner locking the athletes, then the attempts, then the gaps, giving up on a held lock with nothing applied,
// never holding a lock below the athletes while the retention purge waits on it or it waits on the purge, and not deadlocking
// with the start-day write's designed order; the file refusing to run before the progression migration; and no family read
// gaining the fields. Spins up the disposable local embedded Postgres
// the other migration suites use. It never connects to production or staging.

import { type ChildProcessByStdio, execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

jest.setTimeout(300_000);
// initdb alone has taken ~170 s on a loaded Windows laptop (2026-10-18); CI starts in seconds.
const STARTUP_TIMEOUT_MS = 300_000;

const DATA_DIR = path.join(os.tmpdir(), `ppbf-progression-gap-start-day-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-progression-gap-start-day-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_progression_gap_start_day_migration.sql';
const BASE_DB = 'gsd_base';

const ORG = 'org-startday';
const OTHER_ORG = 'org-startday-other';
const COACH = 'acct-startday-coach';
const OTHER_COACH = 'acct-startday-other-gym';
const ATHLETE = 'ATH-STARTDAY-1';
const OTHER_ATHLETE = 'ATH-STARTDAY-2';
const GAP = 'gap-startday-1';
const SECOND_GAP = 'gap-startday-2';
const OTHER_ATHLETE_GAP = 'gap-startday-other-athlete';
const OTHER_ORG_GAP = 'gap-startday-other-gym';

const CHECK = '23514';
const FK = '23503';
const UNIQUE = '23505';
const ATTEMPTS = 'pilot.progression_gap_start_day_attempts';
const GAP_CHECK = 'pilot_progression_gaps_start_day_check';
const FINGERPRINT = 'pilot_progression_gap_start_day_attempts_fingerprint_fixed';
const CLOSED = 'pilot_progression_gap_start_day_attempts_closed_once';
const BORN_PENDING = 'pilot_progression_gap_start_day_attempts_born_pending';
const RESULT = 'pilot_progression_gap_start_day_attempts_result_check';
const NOT_READY = 'PROGRESSION_GAP_START_DAY_NOT_READY';
const REFERENCE = 'pilot.progression_gap_start_day_readiness_reference';
const ONE_OPEN = 'pilot_progression_gap_start_day_attempts_one_open_per_request';
const CLEANUP_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/pilot-cleanup-deleted-data.mjs');

type Apply = (client: Client, sql: string) => Promise<void>;
type Retry = { attempts?: number; delayMs?: () => number; onRetry?: (attempt: number, error: { code?: string }) => Promise<void> | void };
type ApplyWithRetry = (client: Client, sql: string, options?: Retry) => Promise<number>;

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyRunner: Apply;
let applyWithRetry: ApplyWithRetry;
let lockRetry: { attempts: number; delayMs: () => number };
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

async function connect(name: string): Promise<Client> {
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

/** A copy of the seeded base database, so each test starts from the same two gyms. */
async function freshDatabase(name: string): Promise<Client> {
  const admin = await connect('postgres');
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name} template ${BASE_DB}`);
  await admin.end();
  return connect(name);
}

async function seed(client: Client): Promise<void> {
  await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active'), ($2, $2, 'active')`, [ORG, OTHER_ORG]);
  for (const [account, org] of [[COACH, ORG], [OTHER_COACH, OTHER_ORG]]) {
    await client.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`, [account, org]);
    await client.query(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`, [account, org]);
  }
  // The same athlete id in the other gym: a key that ignored the gym would let one reach the other.
  for (const [org, athlete, coach] of [[ORG, ATHLETE, COACH], [ORG, OTHER_ATHLETE, COACH], [OTHER_ORG, ATHLETE, OTHER_COACH]]) {
    await client.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Start Day Athlete', '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
      [org, athlete, coach],
    );
  }
  for (const [gap, org, athlete, coach] of [[GAP, ORG, ATHLETE, COACH], [SECOND_GAP, ORG, ATHLETE, COACH],
    [OTHER_ATHLETE_GAP, ORG, OTHER_ATHLETE, COACH], [OTHER_ORG_GAP, OTHER_ORG, ATHLETE, OTHER_COACH]]) {
    await client.query(
      `insert into pilot.progression_gaps (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from, detection_data)
       values ($1, $2, $3, $4, 'recovery', 'Load up while energy is down', 'load_up_wellness_down', '{"energy_recent_avg": 2.5, "evaluated_on": "2026-12-01"}'::jsonb)`,
      [gap, org, athlete, coach],
    );
  }
}

interface Attempt {
  attempt_id: string; request_id: string; organization_id: string; athlete_id: string; gap_id: string; account_id: string;
  day: string | null; expected_start_day_version: number; status: string; result_version: number | null; created_at: Date;
}
interface AttemptInput {
  requestId?: string; org?: string; athlete?: string; gap?: string; account?: string; day?: string | null; expected?: number;
  status?: string; result?: number | null;
}

/** Inserts one attempt (pending by default) and returns it as stored. */
async function addAttempt(client: Client, over: AttemptInput = {}): Promise<Attempt> {
  const row = await client.query<Attempt>(
    `insert into ${ATTEMPTS} (request_id, organization_id, athlete_id, gap_id, account_id, day, expected_start_day_version, status, result_version)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     returning attempt_id, request_id, organization_id, athlete_id, gap_id, account_id, day::text as day, expected_start_day_version, status, result_version, created_at`,
    [over.requestId ?? randomUUID(), over.org ?? ORG, over.athlete ?? ATHLETE, over.gap ?? GAP, over.account ?? COACH,
      over.day === undefined ? '2026-12-05' : over.day, over.expected ?? 0, over.status ?? 'pending', over.result ?? null],
  );
  return row.rows[0];
}

async function attemptById(client: Client, attemptId: string): Promise<Attempt | undefined> {
  return (await client.query<Attempt>(
    `select attempt_id, request_id, organization_id, athlete_id, gap_id, account_id, day::text as day, expected_start_day_version, status, result_version, created_at
       from ${ATTEMPTS} where attempt_id = $1`, [attemptId],
  )).rows[0];
}

/** The refusal a statement raises: its SQLSTATE and the constraint it names, or null when it succeeds. */
async function refusal(promise: Promise<unknown>): Promise<{ code?: string; constraint?: string } | null> {
  return promise.then(
    () => null,
    (error: { code?: string; constraint?: string }) => ({ code: error.code, constraint: error.constraint }),
  );
}

/** Everything the migration leaves in the catalog, as definitions (not oids). */
async function catalogOf(client: Client): Promise<unknown> {
  return (await client.query<{ snapshot: unknown }>(`
    with rel as (select unnest(array[to_regclass('pilot.progression_gaps'), to_regclass('${ATTEMPTS}')]) as oid)
    select json_build_object(
      'constraints', (select json_agg(json_build_array(c.conrelid::regclass::text, c.conname, pg_get_constraintdef(c.oid), c.convalidated)
                                      order by c.conrelid::regclass::text, c.conname) from pg_constraint c where c.conrelid in (select oid from rel)),
      'indexes', (select json_agg(pg_get_indexdef(i.indexrelid) order by i.indexrelid::regclass::text) from pg_index i where i.indrelid in (select oid from rel)),
      'columns', (select json_agg(json_build_array(a.attrelid::regclass::text, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull,
                                                   pg_get_expr(d.adbin, d.adrelid)) order by a.attrelid::regclass::text, a.attnum)
                    from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
                   where a.attrelid in (select oid from rel) and a.attnum > 0 and not a.attisdropped),
      'triggers', (select json_agg(json_build_array(t.tgname, t.tgtype, t.tgenabled, t.tgfoid::regprocedure::text) order by t.tgname)
                     from pg_trigger t where t.tgrelid in (select oid from rel) and not t.tgisinternal),
      'guard', (select p.prosrc from pg_proc p where p.oid = to_regprocedure('pilot.progression_gap_start_day_attempts_guard()'))
    ) as snapshot`)).rows[0].snapshot;
}

/** Takes the migration's objects back out, leaving the gap rows: the state of a database the migration has not reached. */
async function withoutMigration(client: Client): Promise<void> {
  await client.query(`drop table ${ATTEMPTS}`);
  await client.query('drop function pilot.progression_gap_start_day_attempts_guard()');
  // A later file's key onto the scoped index (improvement-drafts, after this one in the `all` order) goes first.
  await client.query('alter table if exists pilot.improvement_drafts drop constraint if exists pilot_improvement_drafts_gap_fk');
  await client.query('drop index pilot.pilot_progression_gaps_gap_athlete_scope');
  await client.query(`alter table pilot.progression_gaps drop constraint ${GAP_CHECK}, drop column delivered_on,
    drop column start_day_recorded_by_account_id, drop column start_day_recorded_by_role, drop column start_day_recorded_at,
    drop column start_day_changed, drop column start_day_version`);
}

async function migrationPresent(client: Client): Promise<{ has_table: boolean; has_column: boolean }> {
  return (await client.query<{ has_table: boolean; has_column: boolean }>(
    `select to_regclass('${ATTEMPTS}') is not null as has_table,
            exists (select 1 from pg_attribute where attrelid = 'pilot.progression_gaps'::regclass and attname = 'delivered_on' and not attisdropped) as has_column`,
  )).rows[0];
}

/** The retention purge script itself (scripts/pilot-cleanup-deleted-data.mjs), applied to one test database; its last JSON line. */
function runCleanupScript(database: string): Promise<Record<string, unknown>> {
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
      if (!line) {
        reject(new Error(`No JSON output. stdout=${stdout} stderr=${stderr}`));
        return;
      }
      resolve(JSON.parse(line) as Record<string, unknown>);
    });
  });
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
    }, STARTUP_TIMEOUT_MS);
    rl.on('line', (line) => {
      if (line.includes('EMBEDDED_PG_READY')) {
        clearTimeout(timeout);
        rl.close();
        // Keep draining the server's stdout, where its log goes (closing readline pauses it): an unread pipe fills and stalls
        // the server on Windows (#2967, round 6).
        serverProcess.stdout.resume();
        resolve();
      }
    });
    serverProcess.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Embedded Postgres process exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  const applyFullSchema = fullSchema.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
  const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
  applyRunner = runner.applyMigrationTransaction as Apply;
  applyWithRetry = runner.applyMigrationWithRetry as ApplyWithRetry;
  lockRetry = runner.LOCK_RETRY as typeof lockRetry;
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');

  const admin = await connect('postgres');
  await admin.query(`drop database if exists ${BASE_DB} with (force)`);
  await admin.query(`create database ${BASE_DB}`);
  await admin.end();
  const base = await connect(BASE_DB);
  try {
    // The full schema in the `all` order, this migration included.
    await applyFullSchema(base, { infraDir: INFRA_DIR });
    await seed(base);
  } finally {
    await base.end();
  }
}, STARTUP_TIMEOUT_MS + 240_000);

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

describe('SHADOW U5 start-day storage (step 3a)', () => {
  test('the full schema has it, and the runner re-applies it twice with the catalog and the rows unchanged', async () => {
    const client = await freshDatabase('gsd_rerun');
    try {
      await client.query(`update pilot.progression_gaps set delivered_on = '2026-12-04', start_day_recorded_by_account_id = $1,
        start_day_recorded_by_role = 'coach', start_day_recorded_at = now(), start_day_version = 1 where gap_id = $2`, [COACH, GAP]);
      const pending = await addAttempt(client);
      const rows = async () => (await client.query(`select gap_id, delivered_on::text, start_day_version, start_day_changed,
        start_day_recorded_by_account_id, start_day_recorded_by_role from pilot.progression_gaps order by gap_id`)).rows;
      const gapsBefore = await rows();
      const before = await catalogOf(client);
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);
      expect(await catalogOf(client)).toEqual(before);
      expect(await rows()).toEqual(gapsBefore);
      expect(await attemptById(client, pending.attempt_id)).toEqual(pending);
      // The readiness reference was rolled back with its savepoint: the commit carries none of it.
      expect((await client.query(`select to_regclass('${REFERENCE}') as reference`)).rows[0].reference).toBeNull();
    } finally {
      await client.end();
    }
  });

  test('a first apply over existing gaps: each reads version 0, unchanged, nothing recorded; the attempt table has only ids, a day and versions', async () => {
    const client = await freshDatabase('gsd_first');
    try {
      await withoutMigration(client);
      expect(await migrationPresent(client)).toEqual({ has_table: false, has_column: false });
      await applyRunner(client, migrationSql);
      const gaps = (await client.query(`select gap_id, delivered_on, start_day_recorded_by_account_id, start_day_recorded_by_role,
        start_day_recorded_at, start_day_changed, start_day_version from pilot.progression_gaps order by gap_id`)).rows;
      expect(gaps).toHaveLength(4);
      for (const gap of gaps) {
        expect(gap).toEqual({ gap_id: gap.gap_id, delivered_on: null, start_day_recorded_by_account_id: null, start_day_recorded_by_role: null,
          start_day_recorded_at: null, start_day_changed: false, start_day_version: 0 });
      }
      const columns = (await client.query<{ attname: string }>(
        `select attname from pg_attribute where attrelid = '${ATTEMPTS}'::regclass and attnum > 0 and not attisdropped order by attnum`,
      )).rows.map((row) => row.attname);
      expect(columns).toEqual(['attempt_id', 'request_id', 'organization_id', 'athlete_id', 'gap_id', 'account_id', 'day',
        'expected_start_day_version', 'status', 'result_version', 'created_at']);
      const once = await catalogOf(client);
      await applyRunner(client, migrationSql);
      expect(await catalogOf(client)).toEqual(once);
    } finally {
      await client.end();
    }
  });

  test.each<[string, string | RegExp, string, string]>([
    ['the partial unique index without its WHERE', "where status in ('pending', 'applied');", ';', 'gap_start_day_attempts_one_open_per_request_index_ready'],
    ['the partial unique index matching a status with a trailing space', "where status in ('pending', 'applied');", "where status in ('pending ', 'applied');",
      'gap_start_day_attempts_one_open_per_request_index_ready'],
    ['the one-open index without UNIQUE', 'create unique index if not exists pilot_progression_gap_start_day_attempts_one_open_per_request',
      'create index if not exists pilot_progression_gap_start_day_attempts_one_open_per_request', 'gap_start_day_attempts_one_open_per_request_index_ready'],
    ['the gap key without its cascade', 'references pilot.progression_gaps(gap_id, organization_id, athlete_id) on delete cascade',
      'references pilot.progression_gaps(gap_id, organization_id, athlete_id)', 'gap_start_day_attempts_gap_fk_ready'],
    ['the guard on insert only', 'before insert or update on', 'before insert on', 'attempts_guard_ready'],
    ['the guard on updates of status and result_version only', 'before insert or update on', 'before insert or update of status, result_version on',
      'attempts_guard_ready'],
    ['the guard with a WHEN (false)', 'for each row execute function', 'for each row when (false) execute function', 'attempts_guard_ready'],
    ['a guard function that only returns the row', /(as \$progression_gap_start_day_attempts_guard\$)[\s\S]*?(\$progression_gap_start_day_attempts_guard\$;)/,
      '$1\nbegin\n  return new;\nend;\n$2', 'attempts_guard_function_ready'],
    ['a gap check that admits any role', "or start_day_recorded_by_role in ('coach', 'admin', 'organization_admin'))", 'or true)', 'gaps_start_day_check_ready'],
  ])("the runner's readiness refuses %s, and nothing commits", async (_label, from, to, missing) => {
    const client = await freshDatabase('gsd_weak');
    try {
      await withoutMigration(client);
      const weakened = migrationSql.replace(from, to);
      expect(weakened).not.toBe(migrationSql);
      await expect(applyRunner(client, weakened)).rejects.toThrow(new RegExp(`^${NOT_READY}: ${missing}$`));
      expect(await migrationPresent(client)).toEqual({ has_table: false, has_column: false });
    } finally {
      await client.end();
    }
  });

  test('a same-named gap check already in place with its OR regrouped: the file keeps it, readiness refuses it, nothing commits', async () => {
    const client = await freshDatabase('gsd_regrouped');
    try {
      const definition = async () => (await client.query<{ def: string }>(
        `select pg_get_constraintdef(oid) as def from pg_constraint where conrelid = 'pilot.progression_gaps'::regclass and conname = $1`, [GAP_CHECK],
      )).rows[0]?.def;
      const migrations = await definition();
      await withoutMigration(client);
      // The migration's six columns, and under its check's name a check whose OR is regrouped: a version 1 with a role but no
      // recorder or time passes it.
      await client.query(`alter table pilot.progression_gaps add column delivered_on date null, add column start_day_recorded_by_account_id text null,
        add column start_day_recorded_by_role text null, add column start_day_recorded_at timestamptz null,
        add column start_day_changed boolean not null default false, add column start_day_version integer not null default 0,
        add constraint ${GAP_CHECK} check ((start_day_version >= 0 and (start_day_version = 0) = (start_day_recorded_at is null)
          and (start_day_recorded_at is null) = (start_day_recorded_by_account_id is null)
          and (start_day_recorded_at is null) = (start_day_recorded_by_role is null) and start_day_recorded_by_role is null)
          or (start_day_recorded_by_role in ('coach', 'admin', 'organization_admin')
          and (start_day_version > 0 or (delivered_on is null and not start_day_changed)) and (not start_day_changed or start_day_version >= 2)))`);
      const regrouped = await definition();
      expect(regrouped).not.toBe(migrations);
      // With parentheses and spaces removed, as round 1's readiness compared it, the two read the same.
      const stripped = (await client.query<{ same: boolean }>(
        `select regexp_replace($1::text, '[[:space:]()]+', '', 'g') = regexp_replace($2::text, '[[:space:]()]+', '', 'g') as same`, [regrouped, migrations],
      )).rows[0].same;
      expect(stripped).toBe(true);
      await client.query('begin');
      await client.query(`update pilot.progression_gaps set start_day_version = 1, start_day_recorded_by_role = 'coach' where gap_id = $1`, [GAP]);
      await client.query('rollback');

      await expect(applyRunner(client, migrationSql)).rejects.toThrow(new RegExp(`^${NOT_READY}: gaps_start_day_check_ready$`));
      expect(await migrationPresent(client)).toEqual({ has_table: false, has_column: true });
      expect(await definition()).toBe(regrouped);
      const left = (await client.query(`select to_regclass('pilot.pilot_progression_gaps_gap_athlete_scope') as scope_index,
        to_regprocedure('pilot.progression_gap_start_day_attempts_guard()') as guard, to_regclass('${REFERENCE}') as reference`)).rows[0];
      expect(left).toEqual({ scope_index: null, guard: null, reference: null });
    } finally {
      await client.end();
    }
  });

  /** Polls until the backend `pid` waits for a lock on `relation`; then returns every lock it holds or waits for. */
  async function waitingOn(observer: Client, pid: number, relation: string): Promise<Array<{ relation: string; mode: string; granted: boolean }>> {
    for (let tries = 0; tries < 200; tries += 1) {
      const locks = await relationLocks(observer, pid);
      if (locks.some((lock) => lock.relation === relation && !lock.granted)) return locks;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`backend ${pid} never waited on ${relation}`);
  }

  /** Every relation lock `pid` holds or waits for on the athletes, the gaps or the attempts. */
  async function relationLocks(observer: Client, pid: number): Promise<Array<{ relation: string; mode: string; granted: boolean }>> {
    return (await observer.query<{ relation: string; mode: string; granted: boolean }>(
      `select relation::regclass::text as relation, mode, granted from pg_locks where pid = $1 and locktype = 'relation'
        and relation in ('pilot.athletes'::regclass, 'pilot.progression_gaps'::regclass, to_regclass('${ATTEMPTS}'))`, [pid],
    )).rows;
  }

  /** Polls until some backend other than `besides` waits for a lock on `relation`; returns its pid. */
  async function waiterOn(observer: Client, relation: string, besides: number[]): Promise<number> {
    for (let tries = 0; tries < 1200; tries += 1) {
      const found = (await observer.query<{ pid: number }>(
        `select pid from pg_locks where locktype = 'relation' and relation = $1::regclass and not granted and pid <> all($2::int[])`,
        [relation, besides],
      )).rows[0];
      if (found) return found.pid;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`no backend waited on ${relation}`);
  }

  test('a first apply waits for the athletes table before it locks the gaps; a held athlete write times it out with nothing applied', async () => {
    const client = await freshDatabase('gsd_lock_first');
    await withoutMigration(client);
    const holder = await connect('gsd_lock_first');
    const observer = await connect('gsd_lock_first');
    try {
      await holder.query('begin');
      await holder.query('lock table pilot.athletes in row exclusive mode'); // an athlete write in flight
      const pid = (await client.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0].pid;
      const started = Date.now();
      const run = applyRunner(client, migrationSql).then(() => null, (error: { code?: string }) => error);
      // While it waits it holds nothing on the gaps, so a gap write goes through.
      expect(await waitingOn(observer, pid, 'pilot.athletes')).toEqual([{ relation: 'pilot.athletes', mode: 'ShareRowExclusiveLock', granted: false }]);
      await observer.query("set statement_timeout = '2s'");
      await observer.query('update pilot.progression_gaps set gap_description = gap_description where gap_id = $1', [GAP]);
      expect((await run)?.code).toBe('55P03');
      expect(Date.now() - started).toBeGreaterThanOrEqual(9_000);
      await holder.query('rollback');
      expect(await migrationPresent(client)).toEqual({ has_table: false, has_column: false });
      // Once the write is gone, the same run applies.
      await applyRunner(client, migrationSql);
      expect(await migrationPresent(client)).toEqual({ has_table: true, has_column: true });
    } finally {
      await Promise.all([client.end(), holder.end(), observer.end()]);
    }
  });

  const LOCK_BUSY = '55P03';
  const settled = (promise: Promise<unknown>) => promise.then(() => 'done', (error: { code?: string }) => error.code ?? String(error));
  const backend = async (client: Client) => (await client.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0].pid;

  /** Polls until backend `pid` waits for a lock, or `outcome` settles first. */
  async function waitsOrSettles(observer: Client, pid: number, outcome: Promise<unknown>): Promise<void> {
    let done = false;
    void outcome.finally(() => { done = true; });
    for (let tries = 0; tries < 200 && !done; tries += 1) {
      if ((await observer.query('select 1 from pg_locks where pid = $1 and not granted', [pid])).rowCount) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (!done) throw new Error(`backend ${pid} neither waited nor finished`);
  }

  test('a re-run takes the athletes, then the attempts, then the gaps, the last two without waiting: each held one ends the attempt at once, nothing changes', async () => {
    const client = await freshDatabase('gsd_lock_order');
    const attemptWriter = await connect('gsd_lock_order');
    const gapWriter = await connect('gsd_lock_order');
    try {
      const before = await catalogOf(client);
      await attemptWriter.query('begin');
      await attemptWriter.query(`lock table ${ATTEMPTS} in row exclusive mode`); // the table lock an attempt write holds
      await gapWriter.query('begin');
      await gapWriter.query('lock table pilot.progression_gaps in row exclusive mode'); // and a gap write's
      const started = Date.now();
      // NOWAIT's own message, which names the relation as the LOCK statement does; a lock_timeout's message does not.
      const refused = async () => applyRunner(client, migrationSql)
        .then(() => null, (error: { code?: string; message: string }) => [error.code, error.message.replace('"pilot.', '"')]);
      expect(await refused()).toEqual([LOCK_BUSY, 'could not obtain lock on relation "progression_gap_start_day_attempts"']);
      await attemptWriter.query('rollback');
      expect(await refused()).toEqual([LOCK_BUSY, 'could not obtain lock on relation "progression_gaps"']);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(await catalogOf(client)).toEqual(before);
      await gapWriter.query('rollback');
      await applyRunner(client, migrationSql);
    } finally {
      await Promise.all([client.end(), attemptWriter.end(), gapWriter.end()]);
    }
  });

  test('behind an open gap write a first apply gives way at once with nothing applied; the runner retries the whole transaction and applies once it is gone', async () => {
    const client = await freshDatabase('gsd_retry');
    await withoutMigration(client);
    const gapWriter = await connect('gsd_retry');
    try {
      await gapWriter.query('begin');
      await gapWriter.query('lock table pilot.progression_gaps in row exclusive mode');
      const retries: string[] = [];
      const attempts = await applyWithRetry(client, migrationSql, {
        delayMs: () => 100,
        onRetry: async (attempt, error) => {
          retries.push(`${attempt} ${error.code}`);
          expect(await migrationPresent(client)).toEqual({ has_table: false, has_column: false });
          if (attempt === 2) await gapWriter.query('rollback');
        },
      });
      expect({ attempts, retries }).toEqual({ attempts: 3, retries: [`1 ${LOCK_BUSY}`, `2 ${LOCK_BUSY}`] });
      expect(await migrationPresent(client)).toEqual({ has_table: true, has_column: true });
    } finally {
      await Promise.all([client.end(), gapWriter.end()]);
    }
  });

  test('a lock still held after the last attempt fails the run with a plain message and nothing applied; the release runs 5 attempts 2 to 5 s apart', async () => {
    const client = await freshDatabase('gsd_busy');
    await withoutMigration(client);
    const gapWriter = await connect('gsd_busy');
    try {
      await gapWriter.query('begin');
      await gapWriter.query('lock table pilot.progression_gaps in row exclusive mode');
      let retries = 0;
      const count = { delayMs: () => 50, onRetry: () => { retries += 1; } };
      await expect(applyWithRetry(client, migrationSql, { attempts: 3, ...count }))
        .rejects.toThrow(/^PROGRESSION_GAP_START_DAY_LOCK_BUSY: a lock was still held after 3 attempts \(could not obtain lock on relation "(pilot\.)?progression_gaps"\)/);
      expect(await migrationPresent(client)).toEqual({ has_table: false, has_column: false });
      // Only a busy lock is tried again: any other failure (here readiness) ends the run at once.
      await expect(applyWithRetry(client, 'select 1', { attempts: 3, ...count })).rejects.toThrow(new RegExp(`^${NOT_READY}: `));
      expect(retries).toBe(2);
      const delays = Array.from({ length: 200 }, () => lockRetry.delayMs());
      expect({ attempts: lockRetry.attempts, min: Math.min(...delays) >= 2_000, max: Math.max(...delays) <= 5_000 }).toEqual({ attempts: 5, min: true, max: true });
    } finally {
      await Promise.all([client.end(), gapWriter.end()]);
    }
  });

  // Stand-ins for the start-day write and its registration, which part b builds, in the order design 7.3 gives them
  // (SHADOW_U5_DID_IT_WORK_DESIGN.md:181, :190, :198) and with its 2 s lock wait (:197): the athlete FOR SHARE, then the
  // attempt, then the gap. Registration's attempt insert checks its gap key at the end of the same statement, so the stand-in
  // holds that window open by taking the insert's own table lock first.
  test.each<[string, (writer: Client, attemptId: string) => Promise<unknown>, (writer: Client) => Promise<unknown>]>([
    ['the write: its attempt FOR UPDATE, then the gap FOR UPDATE',
      (writer, attemptId) => writer.query(`select 1 from ${ATTEMPTS} where attempt_id = $1 for update`, [attemptId]),
      (writer) => writer.query('select 1 from pilot.progression_gaps where gap_id = $1 and organization_id = $2 and athlete_id = $3 for update',
        [GAP, ORG, ATHLETE])],
    ['registration: the attempt insert, whose key check then reads the gap',
      (writer) => writer.query(`lock table ${ATTEMPTS} in row exclusive mode`),
      (writer) => addAttempt(writer, { day: '2026-12-06' })],
  ])('a re-run beside %s gives way at once, the writer finishes, and the next re-run applies', async (_label, first, then) => {
    const client = await freshDatabase('gsd_part_b');
    const writer = await connect('gsd_part_b');
    const observer = await connect('gsd_part_b');
    try {
      const attempt = await addAttempt(client);
      await writer.query('begin');
      await writer.query("set local lock_timeout = '2s'");
      await writer.query('select 1 from pilot.athletes where organization_id = $1 and athlete_id = $2 and deleted_at is null for share', [ORG, ATHLETE]);
      await first(writer, attempt.attempt_id);
      const runnerPid = await backend(client);
      const run = settled(applyRunner(client, migrationSql));
      await waitsOrSettles(observer, runnerPid, run);
      const step = await settled(then(writer));
      await writer.query(step === 'done' ? 'commit' : 'rollback');
      expect({ step, run: await run }).toEqual({ step: 'done', run: LOCK_BUSY });
      await applyRunner(client, migrationSql);
    } finally {
      await Promise.all([client.end(), writer.end(), observer.end()]);
    }
  });

  // Three transactions (ChatGPT review, comment 8038591816): the soft delete as deleteAthleteRecord runs it (dataDeletion.ts:371-387:
  // the athlete row FOR UPDATE, then its update), gap creation as createProgressionGap runs it (progression.ts:271-275) inside a
  // transaction (one insert, whose key check on its athlete comes at the end of the statement), and one attempt of a re-run.
  // Before NOWAIT, with the gap for the athlete being deleted, the insert waited on the delete's row lock holding the gaps, the
  // run waited on the gaps holding the athletes, and the delete's update waited on the run: a cycle, ended by aborting whichever
  // waiter's deadlock_timeout ran out first. With the spacing, each wait is checked before the next one starts.
  test.each<[string, string, number]>([
    ['for the athlete being deleted, back to back', ATHLETE, 0],
    ['for the athlete being deleted, each step after the last wait passed deadlock_timeout', ATHLETE, 1_500],
    ['for another athlete', OTHER_ATHLETE, 0],
  ])('a soft delete, a gap insert %s, and a re-run between them: no deadlock, the re-run gives way at once', async (_label, gapAthlete, spacing) => {
    const client = await freshDatabase('gsd_three');
    const deleter = await connect('gsd_three');
    const creator = await connect('gsd_three');
    const observer = await connect('gsd_three');
    const pause = () => new Promise((resolve) => setTimeout(resolve, spacing));
    const finish = async (session: Client, outcome: Promise<string>) => {
      const result = await outcome;
      await session.query(result === 'done' ? 'commit' : 'rollback');
      return result;
    };
    try {
      const before = await catalogOf(client);
      const [creatorPid, runnerPid] = [await backend(creator), await backend(client)]; // asked first: a busy session queues its queries
      await deleter.query('begin');
      await deleter.query('select athlete_id, deleted_at::text as deleted_at from pilot.athletes where athlete_id = $1 and organization_id = $2 for update',
        [ATHLETE, ORG]);
      await creator.query('begin');
      const gapId = `gap_three_${randomUUID().substring(0, 8)}`;
      const insert = settled(creator.query(
        `insert into pilot.progression_gaps (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description,
           severity, detected_from, detected_from_id, detection_data, status)
         values ($1, $2, $3, $4, 'recovery', 'Three-way', 'medium', 'coach_observation', null, '{}', 'identified') returning gap_id`,
        [gapId, ORG, gapAthlete, COACH]));
      await waitsOrSettles(observer, creatorPid, insert);
      await pause();
      const run = settled(applyRunner(client, migrationSql));
      await waitsOrSettles(observer, runnerPid, run);
      await pause();
      const update = settled(deleter.query(
        'update pilot.athletes set deleted_at = now(), updated_at = now() where athlete_id = $1 and organization_id = $2 returning deleted_at::text as deleted_at',
        [ATHLETE, ORG]));
      const [deleted, created, ran] = await Promise.all([finish(deleter, update), finish(creator, insert), run]);
      expect({ deleted, created, ran }).toEqual({ deleted: 'done', created: 'done', ran: LOCK_BUSY });
      expect((await client.query(`select (select deleted_at is not null from pilot.athletes where organization_id = $1 and athlete_id = $2) as deleted,
        exists (select 1 from pilot.progression_gaps where gap_id = $3) as gap`, [ORG, ATHLETE, gapId])).rows).toEqual([{ deleted: true, gap: true }]);
      expect(await catalogOf(client)).toEqual(before);
      await applyRunner(client, migrationSql);
    } finally {
      await Promise.all([client.end(), deleter.end(), creator.end(), observer.end()]);
    }
  });

  /** A deleted athlete past retention, as the purge lists one, with an attempt on their gap; and an attempt that must stay. */
  async function purgeable(client: Client): Promise<{ gone: Attempt; kept: Attempt }> {
    const gone = await addAttempt(client, { athlete: OTHER_ATHLETE, gap: OTHER_ATHLETE_GAP });
    const kept = await addAttempt(client);
    await client.query(`update pilot.athletes set active_flag = false, deleted_at = now() - interval '3 years'
      where organization_id = $1 and athlete_id = $2`, [ORG, OTHER_ATHLETE]);
    return { gone, kept };
  }

  async function purged(client: Client, { gone, kept }: { gone: Attempt; kept: Attempt }): Promise<void> {
    expect(await attemptById(client, gone.attempt_id)).toBeUndefined();
    expect((await client.query('select gap_id from pilot.progression_gaps where organization_id = $1 and athlete_id = $2', [ORG, OTHER_ATHLETE])).rows).toEqual([]);
    expect(await attemptById(client, kept.attempt_id)).toEqual(kept);
  }

  // A committing transaction frees its locks one lock-table partition at a time, waking each lock's waiters as it goes, so a run
  // woken at the athletes can reach a NOWAIT while the purge still holds the attempt or gap table: that attempt then gives way at
  // once (CI saw it at 82cc1650) and the next applies. So the release's runner retries; the test allows one retry.
  test("a re-run behind the purge's athlete delete (its own statements, held open) waits on the athletes holding nothing below, then applies", async () => {
    const client = await freshDatabase('gsd_purge_held');
    const purge = await connect('gsd_purge_held');
    const observer = await connect('gsd_purge_held');
    try {
      const rows = await purgeable(client);
      const key = [ORG, OTHER_ATHLETE];
      await purge.query('begin');
      // pilot-cleanup-deleted-data.mjs:1625-1631, then :1718-1721: the athlete row locked, then deleted, its gaps and attempts
      // going by cascade.
      await purge.query(`select 1 from pilot.athletes where organization_id = $1 and athlete_id = $2
        and deleted_at is not null and deleted_at < (now() - interval '2 years') for update`, key);
      expect((await purge.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2 returning athlete_id', key)).rowCount).toBe(1);
      const pid = (await client.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0].pid;
      const retries: string[] = [];
      const run = applyWithRetry(client, migrationSql, { delayMs: () => 100, onRetry: (attempt, error) => { retries.push(`${error.code}`); } })
        .then((attempts) => attempts, (error: unknown) => error);
      expect(await waitingOn(observer, pid, 'pilot.athletes')).toEqual([{ relation: 'pilot.athletes', mode: 'ShareRowExclusiveLock', granted: false }]);
      await purge.query('commit');
      expect([1, 2]).toContain(await run);
      expect(retries.every((code) => code === LOCK_BUSY)).toBe(true);
      expect(await migrationPresent(client)).toEqual({ has_table: true, has_column: true });
      await purged(client, rows);
    } finally {
      await Promise.all([client.end(), purge.end(), observer.end()]);
    }
  });

  test('the real retention purge, run while a re-run holds its locks, waits at the athletes holding nothing below them; both then finish', async () => {
    const client = await freshDatabase('gsd_purge_real');
    const observer = await connect('gsd_purge_real');
    try {
      const rows = await purgeable(client);
      const runnerPid = (await client.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0].pid;
      // The re-run, paused once the file has run and holds every lock, before readiness.
      let reach!: () => void;
      let release!: () => void;
      const reached = new Promise<void>((resolve) => { reach = resolve; });
      const released = new Promise<void>((resolve) => { release = resolve; });
      const paused = {
        query: async (text: string) => {
          if (text === 'savepoint progression_gap_start_day_reference') { reach(); await released; }
          return client.query(text);
        },
      };
      const run = applyRunner(paused as unknown as Client, migrationSql).then(() => null, (error: unknown) => error);
      await reached;
      const purge = runCleanupScript('gsd_purge_real');
      const purgePid = await waiterOn(observer, 'pilot.athletes', [runnerPid]);
      const purgeLocks = await relationLocks(observer, purgePid);
      expect(purgeLocks.filter((lock) => lock.relation !== 'pilot.athletes')).toEqual([]);
      expect(purgeLocks).toContainEqual({ relation: 'pilot.athletes', mode: 'RowExclusiveLock', granted: false });
      release();
      expect(await run).toBeNull();
      const event = await purge;
      expect({ event: event.event, athletes: event.athletes, blocked: event.blocked }).toEqual({ event: 'retention.cleanup.completed', athletes: 1, blocked: 0 });
      await purged(client, rows);
    } finally {
      await Promise.all([client.end(), observer.end()]);
    }
  });

  test("a same-named partial index already in place whose predicate differs only inside a literal: readiness refuses it, nothing changes", async () => {
    const client = await freshDatabase('gsd_literal');
    try {
      const definition = async () => (await client.query<{ def: string }>(
        `select pg_get_indexdef('pilot.${ONE_OPEN}'::regclass) as def`)).rows[0].def;
      const migrations = await definition();
      await client.query(`drop index pilot.${ONE_OPEN}`);
      await client.query(`create unique index ${ONE_OPEN} on ${ATTEMPTS} (organization_id, request_id) where status in ('pending ', 'applied')`);
      const spaced = await definition();
      expect(spaced).not.toBe(migrations);
      // Round 2 compared the two with spaces and parentheses removed, literals included, and read them as one.
      expect((await client.query<{ same: boolean }>(
        `select regexp_replace($1::text, '[[:space:]()]+', '', 'g') = regexp_replace($2::text, '[[:space:]()]+', '', 'g') as same`, [spaced, migrations],
      )).rows[0].same).toBe(true);
      // It is weaker: two pending attempts of one request both go in.
      const requestId = randomUUID();
      await addAttempt(client, { requestId });
      await addAttempt(client, { requestId });
      const before = await catalogOf(client);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(new RegExp(`^${NOT_READY}: gap_start_day_attempts_one_open_per_request_index_ready$`));
      expect(await catalogOf(client)).toEqual(before);
    } finally {
      await client.end();
    }
  });

  test('a same-named index already in place on the gaps, with the attempt index\'s columns: readiness refuses it, nothing commits', async () => {
    const client = await freshDatabase('gsd_elsewhere');
    try {
      await withoutMigration(client);
      await client.query('create index idx_progression_gap_start_day_attempts_gap on pilot.progression_gaps (organization_id, athlete_id, gap_id)');
      const before = await catalogOf(client);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(new RegExp(`^${NOT_READY}: gap_start_day_attempts_gap_index_ready$`));
      expect(await catalogOf(client)).toEqual(before);
      expect(await migrationPresent(client)).toEqual({ has_table: false, has_column: false });
    } finally {
      await client.end();
    }
  });

  const flags = async (client: Client, index: string) => (await client.query<{ indisvalid: boolean; indisready: boolean; indislive: boolean }>(
    `select indisvalid, indisready, indislive from pg_index where indexrelid = 'pilot.${index}'::regclass`)).rows[0];

  test('a same-named index left invalid by a failed concurrent build: readiness refuses it, nothing changes', async () => {
    const client = await freshDatabase('gsd_invalid');
    try {
      await client.query(`drop index pilot.${ONE_OPEN}`);
      const requestId = randomUUID();
      await addAttempt(client, { requestId });
      await addAttempt(client, { requestId });
      // The migration's own definition, built concurrently over two open attempts of one request: the build fails and leaves
      // the index behind, invalid, where CREATE INDEX IF NOT EXISTS finds its name and keeps it.
      expect(await refusal(client.query(`create unique index concurrently ${ONE_OPEN} on ${ATTEMPTS} (organization_id, request_id)
        where status in ('pending', 'applied')`))).toMatchObject({ code: UNIQUE });
      expect((await flags(client, ONE_OPEN)).indisvalid).toBe(false);
      const before = await catalogOf(client);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(new RegExp(`^${NOT_READY}: gap_start_day_attempts_one_open_per_request_index_ready$`));
      expect(await catalogOf(client)).toEqual(before);
      expect((await flags(client, ONE_OPEN)).indisvalid).toBe(false);
    } finally {
      await client.end();
    }
  });

  test.each([
    ['pilot_progression_gaps_gap_athlete_scope', 'indisvalid', 'gaps_gap_athlete_scope_index_ready'],
    [ONE_OPEN, 'indisvalid', 'gap_start_day_attempts_one_open_per_request_index_ready'],
    ['idx_progression_gap_start_day_attempts_pending', 'indisvalid', 'gap_start_day_attempts_pending_index_ready'],
    ['idx_progression_gap_start_day_attempts_gap', 'indisvalid', 'gap_start_day_attempts_gap_index_ready'],
    ['idx_progression_gap_start_day_attempts_pending', 'indisready', 'gap_start_day_attempts_pending_index_ready'],
    ['idx_progression_gap_start_day_attempts_pending', 'indislive', 'gap_start_day_attempts_pending_index_ready'],
  ])('readiness refuses %s with %s false (set in the catalog of a disposable copy), and nothing changes', async (index, flag, missing) => {
    const client = await freshDatabase('gsd_flag');
    try {
      await client.query(`update pg_index set ${flag} = false where indexrelid = 'pilot.${index}'::regclass`);
      const before = await catalogOf(client);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(new RegExp(`^${NOT_READY}: ${missing}$`));
      expect(await catalogOf(client)).toEqual(before);
      expect((await flags(client, index))[flag as 'indisvalid']).toBe(false);
    } finally {
      await client.end();
    }
  });

  test('the runner bounds each lock wait at 10 s and each statement at 30 s before the migration runs, and rolls back a miss', async () => {
    const sent: string[] = [];
    const recording = { query: async (text: string) => { sent.push(text); return { rows: [] }; } };
    await expect(applyRunner(recording as unknown as Client, 'select 1')).rejects.toThrow(new RegExp(`^${NOT_READY}: readiness$`));
    expect(sent.slice(0, 4)).toEqual(['BEGIN', "set local lock_timeout = '10s'", "set local statement_timeout = '30s'", 'select 1']);
    expect(sent.at(-1)).toBe('ROLLBACK');
    expect(sent).not.toContain('COMMIT');
  });

  test('the file refuses to run before the progression migration', async () => {
    const admin = await connect('postgres');
    await admin.query('drop database if exists gsd_empty with (force)');
    await admin.query('create database gsd_empty');
    await admin.end();
    const client = await connect('gsd_empty');
    try {
      await client.query('create schema pilot');
      await expect(client.query(migrationSql)).rejects.toThrow(/PROGRESSION_GAP_START_DAY_NOT_READY: pilot\.progression_gaps does not exist/);
    } finally {
      await client.end();
    }
  });

  test('the gap check admits a set, a change, a clear and a clear of nothing, and refuses every incoherent state', async () => {
    const client = await freshDatabase('gsd_gap_check');
    try {
      const write = (state: Record<string, unknown>) => {
        const full = { delivered_on: null, start_day_recorded_by_account_id: null, start_day_recorded_by_role: null,
          start_day_recorded_at: null, start_day_changed: false, start_day_version: 0, ...state };
        return client.query(
          `update pilot.progression_gaps set delivered_on = $1, start_day_recorded_by_account_id = $2, start_day_recorded_by_role = $3,
             start_day_recorded_at = $4, start_day_changed = $5, start_day_version = $6 where gap_id = $7`,
          [full.delivered_on, full.start_day_recorded_by_account_id, full.start_day_recorded_by_role, full.start_day_recorded_at,
            full.start_day_changed, full.start_day_version, GAP],
        );
      };
      const recorded = { start_day_recorded_by_account_id: COACH, start_day_recorded_by_role: 'coach', start_day_recorded_at: '2026-12-06T15:00:00Z' };
      for (const ok of [
        { ...recorded, delivered_on: '2026-12-04', start_day_version: 1 },
        { ...recorded, delivered_on: '2026-12-05', start_day_version: 2, start_day_changed: true },
        { ...recorded, delivered_on: null, start_day_version: 3, start_day_changed: true },
        { ...recorded, delivered_on: null, start_day_version: 1 },
        { ...recorded, start_day_recorded_by_role: 'organization_admin', delivered_on: '2026-12-04', start_day_version: 1 },
        { ...recorded, start_day_recorded_by_role: 'admin', delivered_on: '2026-12-04', start_day_version: 1 },
        {},
      ]) {
        expect(await refusal(write(ok))).toBeNull();
      }
      for (const bad of [
        { delivered_on: '2026-12-04' },
        { start_day_changed: true },
        { start_day_version: 1 },
        { ...recorded },
        { ...recorded, start_day_version: 1, start_day_recorded_by_role: null },
        { ...recorded, start_day_version: 1, start_day_recorded_by_account_id: null },
        { ...recorded, start_day_version: 1, start_day_recorded_by_role: 'athlete' },
        { ...recorded, start_day_version: 1, start_day_recorded_by_role: 'parent' },
        { ...recorded, start_day_version: 1, start_day_changed: true },
        { ...recorded, start_day_version: -1 },
      ]) {
        expect({ bad, refused: await refusal(write(bad)) }).toEqual({ bad, refused: { code: CHECK, constraint: GAP_CHECK } });
      }
    } finally {
      await client.end();
    }
  });

  test("an attempt is born pending, under the database's id and clock", async () => {
    const client = await freshDatabase('gsd_born');
    try {
      const chosenId = randomUUID();
      const row = (await client.query<{ attempt_id: string; created_at: Date; drift: number }>(
        `insert into ${ATTEMPTS} (attempt_id, created_at, request_id, organization_id, athlete_id, gap_id, account_id, day, expected_start_day_version)
         values ($1, '2000-01-01T00:00:00Z', $2, $3, $4, $5, $6, null, 0)
         returning attempt_id, created_at, abs(extract(epoch from clock_timestamp() - created_at))::float8 as drift`,
        [chosenId, randomUUID(), ORG, ATHLETE, GAP, COACH],
      )).rows[0];
      expect(row.attempt_id).not.toBe(chosenId);
      expect(row.drift).toBeLessThan(5);
      for (const [status, result] of [['applied', 1], ['refused', null], ['expired', null], ['pending', 1]] as const) {
        expect(await refusal(addAttempt(client, { status, result }))).toEqual({ code: CHECK, constraint: BORN_PENDING });
      }
    } finally {
      await client.end();
    }
  });

  test('one pending or applied attempt per request in a gym; a new pending only once the earlier one is closed', async () => {
    const client = await freshDatabase('gsd_unique');
    try {
      const requestId = randomUUID();
      const first = await addAttempt(client, { requestId });
      expect(await refusal(addAttempt(client, { requestId }))).toMatchObject({ code: UNIQUE });
      // The registration insert: ON CONFLICT DO NOTHING inserts nothing while an attempt of the request is open.
      const quiet = await client.query(
        `insert into ${ATTEMPTS} (request_id, organization_id, athlete_id, gap_id, account_id, day, expected_start_day_version)
         values ($1, $2, $3, $4, $5, '2026-12-05', 0) on conflict do nothing`, [requestId, ORG, ATHLETE, GAP, COACH],
      );
      expect(quiet.rowCount).toBe(0);
      await client.query(`update ${ATTEMPTS} set status = 'expired' where attempt_id = $1`, [first.attempt_id]);
      const second = await addAttempt(client, { requestId });
      await client.query(`update ${ATTEMPTS} set status = 'refused' where attempt_id = $1`, [second.attempt_id]);
      const third = await addAttempt(client, { requestId });
      await client.query(`update ${ATTEMPTS} set status = 'applied', result_version = 1 where attempt_id = $1`, [third.attempt_id]);
      // An applied attempt holds the request: an old retry is recognized, never applied again.
      expect(await refusal(addAttempt(client, { requestId }))).toMatchObject({ code: UNIQUE });
      // The same request id in another gym, and another request in this one, are their own.
      await addAttempt(client, { requestId, org: OTHER_ORG, gap: OTHER_ORG_GAP, account: OTHER_COACH });
      await addAttempt(client);
      const statuses = (await client.query<{ status: string }>(
        `select status from ${ATTEMPTS} where organization_id = $1 and request_id = $2 order by created_at`, [ORG, requestId],
      )).rows.map((row) => row.status);
      expect(statuses).toEqual(['expired', 'refused', 'applied']);
    } finally {
      await client.end();
    }
  });

  test.each([
    ['account_id', `account_id = '${OTHER_COACH}'`],
    ['athlete_id', `athlete_id = '${OTHER_ATHLETE}'`],
    ['gap_id', `gap_id = '${SECOND_GAP}'`],
    ['day, to another day', "day = '2026-12-06'"],
    ['day, to a clear', 'day = null'],
    ['expected_start_day_version', 'expected_start_day_version = 1'],
    ['request_id', `request_id = '${randomUUID()}'`],
    ['organization_id', `organization_id = '${OTHER_ORG}'`],
    ['attempt_id', `attempt_id = '${randomUUID()}'`],
    ['created_at', "created_at = created_at - interval '1 minute'"],
  ])('%s is written once: an update is refused, on an open and on a closed attempt', async (_column, assignment) => {
    const client = await freshDatabase('gsd_fingerprint');
    try {
      const open = await addAttempt(client);
      const applied = await addAttempt(client);
      await client.query(`update ${ATTEMPTS} set status = 'applied', result_version = 1 where attempt_id = $1`, [applied.attempt_id]);
      const appliedRow = await attemptById(client, applied.attempt_id);
      for (const row of [open, appliedRow!]) {
        expect(await refusal(client.query(`update ${ATTEMPTS} set ${assignment} where attempt_id = $1`, [row.attempt_id])))
          .toEqual({ code: CHECK, constraint: FINGERPRINT });
        expect(await attemptById(client, row.attempt_id)).toEqual(row);
      }
      // The same from a clear: a clear never becomes a set.
      const clear = await addAttempt(client, { day: null });
      expect(await refusal(client.query(`update ${ATTEMPTS} set day = '2026-12-05' where attempt_id = $1`, [clear.attempt_id])))
        .toEqual({ code: CHECK, constraint: FINGERPRINT });
    } finally {
      await client.end();
    }
  });

  test('a closed attempt never returns to pending and is closed once; applied carries exactly the next version', async () => {
    const client = await freshDatabase('gsd_closed');
    try {
      const set = (attemptId: string, status: string, result: number | null) =>
        client.query(`update ${ATTEMPTS} set status = $2, result_version = $3 where attempt_id = $1`, [attemptId, status, result]);
      // From pending: applied needs result_version = expected + 1; refused and expired carry none.
      const pending = await addAttempt(client, { expected: 2 });
      expect(await refusal(set(pending.attempt_id, 'applied', null))).toEqual({ code: CHECK, constraint: RESULT });
      expect(await refusal(set(pending.attempt_id, 'applied', 2))).toEqual({ code: CHECK, constraint: RESULT });
      expect(await refusal(set(pending.attempt_id, 'applied', 4))).toEqual({ code: CHECK, constraint: RESULT });
      expect(await refusal(set(pending.attempt_id, 'refused', 3))).toEqual({ code: CHECK, constraint: RESULT });
      expect(await refusal(set(pending.attempt_id, 'pending', 3))).toEqual({ code: CHECK, constraint: RESULT });
      expect(await refusal(set(pending.attempt_id, 'pending', null))).toBeNull();

      for (const [closed, result] of [['applied', 3], ['refused', null], ['expired', null]] as const) {
        const attempt = await addAttempt(client, { expected: 2 });
        expect(await refusal(set(attempt.attempt_id, closed, result))).toBeNull();
        const stored = await attemptById(client, attempt.attempt_id);
        for (const [status, version] of [['pending', null], ['applied', 3], ['refused', null], ['expired', null]] as const) {
          if (status === closed) continue;
          expect({ closed, to: status, refused: await refusal(set(attempt.attempt_id, status, version)) })
            .toEqual({ closed, to: status, refused: { code: CHECK, constraint: CLOSED } });
        }
        if (closed === 'applied') {
          expect(await refusal(set(attempt.attempt_id, 'applied', 4))).toEqual({ code: CHECK, constraint: CLOSED });
        }
        // Writing back what it already holds changes nothing and is not a status change.
        expect(await refusal(set(attempt.attempt_id, closed, result))).toBeNull();
        expect(await attemptById(client, attempt.attempt_id)).toEqual(stored);
      }
    } finally {
      await client.end();
    }
  });

  test('deleting a gap or an athlete takes its attempts, and only theirs; both keys cascade', async () => {
    const client = await freshDatabase('gsd_cascade');
    try {
      const onGap = await addAttempt(client);
      const onSecondGap = await addAttempt(client, { gap: SECOND_GAP });
      const onOtherAthlete = await addAttempt(client, { athlete: OTHER_ATHLETE, gap: OTHER_ATHLETE_GAP });
      const otherGym = await addAttempt(client, { org: OTHER_ORG, gap: OTHER_ORG_GAP, account: OTHER_COACH });
      const left = async () => (await client.query<{ attempt_id: string }>(`select attempt_id from ${ATTEMPTS}`))
        .rows.map((row) => row.attempt_id).sort();
      expect(await left()).toEqual([onGap, onSecondGap, onOtherAthlete, otherGym].map((a) => a.attempt_id).sort());

      await client.query('delete from pilot.progression_gaps where gap_id = $1', [GAP]);
      expect(await left()).toEqual([onSecondGap, onOtherAthlete, otherGym].map((a) => a.attempt_id).sort());

      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, OTHER_ATHLETE]);
      expect(await left()).toEqual([onSecondGap, otherGym].map((a) => a.attempt_id).sort());

      // The other gym's athlete of the same id goes with its own gym's attempts only.
      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [OTHER_ORG, ATHLETE]);
      expect(await left()).toEqual([onSecondGap.attempt_id]);

      // The athlete key's cascade is shadowed by the gap's (each attempt's gap is its athlete's, and gaps cascade with the athlete),
      // so both keys' delete actions are read from the catalog too.
      const actions = (await client.query<{ conname: string; confdeltype: string }>(
        `select conname, confdeltype from pg_constraint where conrelid = '${ATTEMPTS}'::regclass and contype = 'f' order by conname`,
      )).rows;
      expect(actions).toEqual([
        { conname: 'pilot_progression_gap_start_day_attempts_athlete_fk', confdeltype: 'c' },
        { conname: 'pilot_progression_gap_start_day_attempts_gap_fk', confdeltype: 'c' },
      ]);
    } finally {
      await client.end();
    }
  });

  test('an attempt names only a gap of its own gym and athlete, and an athlete of its own gym', async () => {
    const client = await freshDatabase('gsd_scope');
    try {
      const gapKey = 'pilot_progression_gap_start_day_attempts_gap_fk';
      const athleteKey = 'pilot_progression_gap_start_day_attempts_athlete_fk';
      // Another gym's gap, under this gym and athlete.
      expect(await refusal(addAttempt(client, { gap: OTHER_ORG_GAP }))).toEqual({ code: FK, constraint: gapKey });
      // Another athlete's gap in this gym.
      expect(await refusal(addAttempt(client, { gap: OTHER_ATHLETE_GAP }))).toEqual({ code: FK, constraint: gapKey });
      // This gym's gap, under the other gym (whose athlete has the same id).
      expect(await refusal(addAttempt(client, { org: OTHER_ORG, account: OTHER_COACH }))).toEqual({ code: FK, constraint: gapKey });
      // An athlete id no athlete of this gym has.
      // (The gap key implies the athlete key, since a gap is keyed to its athlete; either may report it.)
      const nowhere = await refusal(addAttempt(client, { athlete: 'ATH-NOWHERE' }));
      expect(nowhere?.code).toBe(FK);
      expect([athleteKey, gapKey]).toContain(nowhere?.constraint);
      expect((await client.query(`select count(*)::int as n from ${ATTEMPTS}`)).rows[0].n).toBe(0);
    } finally {
      await client.end();
    }
  });

  test('no family read gains the start day: passbook.ts names its gap columns and none of these', async () => {
    const passbook = await fs.readFile(path.resolve(__dirname, 'passbook.ts'), 'utf8');
    for (const name of ['delivered_on', 'start_day_', 'progression_gap_start_day_attempts']) {
      expect({ name, found: passbook.includes(name) }).toEqual({ name, found: false });
    }
    expect(passbook).toMatch(/from pilot\.progression_gaps/);
    expect(passbook).not.toMatch(/select\s+(\w+\.)?\*[^;`]*from\s+pilot\.progression_gaps/i);
  });
});
