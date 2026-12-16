// Real PostgreSQL contract test for pilot_slice_postgres_athlete_session_logs_migration.sql
// (lane NUTRI-1, PR 3: pilot.athlete_session_logs, the athlete's after-training log).
//
// What needs a real database to prove: the quality scale and the text lengths, absent staying
// absent with no default invented; one log per athlete per session (re-keyed by PR 3b, refusing a
// table that holds rows); the log going with its athlete and with
// its session; a log refused, by key, on a session or athlete that is not there or is another
// gym's, while pilot.sessions itself is left exactly as it was; a re-run that converges,
// including over a table that already exists without its keys; rows already stored untouched; nothing destructive in the file but PR 3b's one guarded drop of an
// empty table's two-column key; and the runner's readiness
// refusing each object it did not produce. Spins up the disposable local embedded Postgres the
// other migration suites use. It never connects to production or staging.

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
// initdb alone has taken ~170 s on a loaded Windows laptop (2026-10-18); CI starts in seconds.
const STARTUP_TIMEOUT_MS = 300_000;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-session-logs-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-athlete-session-logs-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_athlete_session_logs_migration.sql';

const ORG = 'org-session-logs';
const OTHER_ORG = 'org-session-logs-other';
const COACH = 'acct-session-logs-coach';
const OTHER_COACH = 'acct-session-logs-coach-other';
const ATHLETE = 'ATH-SESSION-LOGS-1';
const OTHER_ATHLETE = 'ATH-SESSION-LOGS-2';
const SESSION = 'sess-logs-1';
const OTHER_SESSION = 'sess-logs-2';
// An athlete who exists only in the other gym.
const OTHER_GYM_ONLY_ATHLETE = 'ATH-SESSION-LOGS-3';
const OTHER_GYM_SESSION = 'sess-logs-other-gym';

const PK = 'pilot_athlete_session_logs_pk';
const ATHLETE_FK = 'pilot_athlete_session_logs_athlete_fk';
const SESSION_FK = 'pilot_athlete_session_logs_session_fk';
const QUALITY_CHECK = 'pilot_athlete_session_logs_session_quality_check';
const FAILURE_CHECK = 'pilot_athlete_session_logs_first_technical_failure_check';
const ADJUSTMENT_CHECK = 'pilot_athlete_session_logs_next_training_adjustment_check';
const ATHLETE_INDEX = 'idx_athlete_session_logs_athlete';
const CHECK_VIOLATION = '23514';
const FK_VIOLATION = '23503';
const UNIQUE_VIOLATION = '23505';

type Apply = (client: Client, sql: string) => Promise<void>;

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let applyRunner: Apply;
let migrationSql: string;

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

async function addSession(client: Client, org: string, sessionId: string, athleteId: string): Promise<void> {
  await client.query(
    `insert into pilot.sessions (organization_id, session_id, athlete_id, date, rpe, rpe_method, notes, completed_flag,
       created_at, updated_at)
     values ($1, $2, $3, '2026-12-01', 5, 'athlete_post_session_self_report', '', true, now(), now())`,
    [org, sessionId, athleteId],
  );
}

async function freshDatabase(name: string, schema: 'full' | 'none' = 'full'): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  if (schema === 'none') return client;

  // The whole schema in the `all` order, which now includes this migration.
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  for (const [org, coach, athlete] of [[ORG, COACH, ATHLETE], [OTHER_ORG, OTHER_COACH, ATHLETE]]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [org],
    );
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
      [coach, org],
    );
    // The same athlete id in a second gym: the keys must still keep the gyms apart.
    await client.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
         emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Log Athlete', '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
      [org, athlete, coach],
    );
  }
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
       emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Other Athlete', '2011-05-06', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [ORG, OTHER_ATHLETE, COACH],
  );
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
       emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Other Gym Athlete', '2010-07-08', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [OTHER_ORG, OTHER_GYM_ONLY_ATHLETE, OTHER_COACH],
  );
  await addSession(client, ORG, SESSION, ATHLETE);
  await addSession(client, ORG, OTHER_SESSION, OTHER_ATHLETE);
  await addSession(client, OTHER_ORG, OTHER_GYM_SESSION, ATHLETE);
  return client;
}

// Stand the database where production is today: no table.
async function dropThisMigration(client: Client): Promise<void> {
  await client.query('drop table pilot.athlete_session_logs');
}

interface LogValues {
  org?: string;
  session?: string;
  athlete?: string;
  session_quality?: unknown;
  first_technical_failure?: unknown;
  next_training_adjustment?: unknown;
}

function addLog(client: Client, values: LogValues = {}) {
  return client.query(
    `insert into pilot.athlete_session_logs (organization_id, session_id, athlete_id, session_quality,
       first_technical_failure, next_training_adjustment, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, now(), now())
     returning session_quality, first_technical_failure, next_training_adjustment`,
    [
      values.org ?? ORG,
      values.session ?? SESSION,
      values.athlete ?? ATHLETE,
      values.session_quality ?? null,
      values.first_technical_failure ?? null,
      values.next_training_adjustment ?? null,
    ],
  );
}

async function refusal(promise: Promise<unknown>): Promise<{ code?: string; constraint?: string } | null> {
  return promise.then(
    () => null,
    (error: { code?: string; constraint?: string }) => ({ code: error.code, constraint: error.constraint }),
  );
}

async function logCount(client: Client): Promise<number> {
  return (await client.query('select count(*)::int as n from pilot.athlete_session_logs')).rows[0].n;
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
        resolve();
      }
    });
    serverProcess.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Embedded Postgres process exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = fullSchema.applyFullSchema as typeof applyFullSchema;
  applyRunner = (await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href)).applyMigrationTransaction as Apply;
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
}, STARTUP_TIMEOUT_MS + 30_000);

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

describe('athlete session logs migration (NUTRI-1 PR 3)', () => {
  test('applies on top of the full schema, and re-applying through the runner is a no-op', async () => {
    const client = await freshDatabase('logs_rerun');
    try {
      await addLog(client, { session_quality: 4, first_technical_failure: 'jab dropped', next_training_adjustment: 'hands up' });
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);

      expect((await client.query('select session_quality, first_technical_failure, next_training_adjustment from pilot.athlete_session_logs')).rows)
        .toEqual([{ session_quality: 4, first_technical_failure: 'jab dropped', next_training_adjustment: 'hands up' }]);
      const constraints = await client.query(
        `select conname from pg_constraint
          where conrelid = 'pilot.athlete_session_logs'::regclass and contype <> 'n' order by conname`,
      );
      // Exactly one of each: the re-run added no second copy.
      expect(constraints.rows.map((row) => row.conname)).toEqual(
        [ADJUSTMENT_CHECK, ATHLETE_FK, FAILURE_CHECK, PK, SESSION_FK, QUALITY_CHECK].sort(),
      );
      const indexes = await client.query(
        `select indexname from pg_indexes where schemaname = 'pilot' and indexname = any ($1::text[]) order by indexname`,
        [[ATHLETE_INDEX]],
      );
      expect(indexes.rows.map((row) => row.indexname)).toEqual([ATHLETE_INDEX]);
    } finally {
      await client.end();
    }
  });

  test('sessions and athletes stored before the migration keep every value', async () => {
    const client = await freshDatabase('logs_existing');
    try {
      await dropThisMigration(client);
      const sessionsBefore = await client.query('select * from pilot.sessions order by organization_id, session_id');
      const athletesBefore = await client.query('select * from pilot.athletes order by organization_id, athlete_id');
      const columnsBefore = await client.query(
        `select column_name, data_type, is_nullable, column_default from information_schema.columns
          where table_schema = 'pilot' and table_name = 'sessions' order by column_name`,
      );
      // pilot.sessions is not altered here (App Overwatch on #2822): same indexes, same constraints.
      const SESSIONS_SHAPE = `select 'index' as kind, indexdef as definition from pg_indexes
          where schemaname = 'pilot' and tablename = 'sessions'
        union all
        select 'constraint', conname || ' ' || pg_get_constraintdef(oid) from pg_constraint
          where conrelid = 'pilot.sessions'::regclass
        order by 1, 2`;
      const shapeBefore = await client.query(SESSIONS_SHAPE);

      await applyRunner(client, migrationSql);

      expect((await client.query('select * from pilot.sessions order by organization_id, session_id')).rows)
        .toEqual(sessionsBefore.rows);
      expect((await client.query('select * from pilot.athletes order by organization_id, athlete_id')).rows)
        .toEqual(athletesBefore.rows);
      expect((await client.query(
        `select column_name, data_type, is_nullable, column_default from information_schema.columns
          where table_schema = 'pilot' and table_name = 'sessions' order by column_name`,
      )).rows).toEqual(columnsBefore.rows);
      expect((await client.query(SESSIONS_SHAPE)).rows).toEqual(shapeBefore.rows);
      expect(await logCount(client)).toBe(0);
    } finally {
      await client.end();
    }
  });

  test('a log that names none of the reported fields stores them absent: no default is invented', async () => {
    const client = await freshDatabase('logs_no_default');
    try {
      expect((await addLog(client)).rows).toEqual([
        { session_quality: null, first_technical_failure: null, next_training_adjustment: null },
      ]);
      const columns = await client.query(
        `select column_name, column_default, is_nullable, data_type from information_schema.columns
          where table_schema = 'pilot' and table_name = 'athlete_session_logs' order by ordinal_position`,
      );
      expect(columns.rows).toEqual([
        { column_name: 'organization_id', column_default: null, is_nullable: 'NO', data_type: 'text' },
        { column_name: 'session_id', column_default: null, is_nullable: 'NO', data_type: 'text' },
        { column_name: 'athlete_id', column_default: null, is_nullable: 'NO', data_type: 'text' },
        { column_name: 'session_quality', column_default: null, is_nullable: 'YES', data_type: 'integer' },
        { column_name: 'first_technical_failure', column_default: null, is_nullable: 'YES', data_type: 'text' },
        { column_name: 'next_training_adjustment', column_default: null, is_nullable: 'YES', data_type: 'text' },
        { column_name: 'created_at', column_default: null, is_nullable: 'NO', data_type: 'timestamp with time zone' },
        { column_name: 'updated_at', column_default: null, is_nullable: 'NO', data_type: 'timestamp with time zone' },
      ]);
      // No time is invented either: the writer stamps it.
      expect(await refusal(client.query(
        `insert into pilot.athlete_session_logs (organization_id, session_id, athlete_id) values ($1, $2, $3)`,
        [ORG, OTHER_SESSION, OTHER_ATHLETE],
      ))).toEqual({ code: '23502', constraint: undefined });
    } finally {
      await client.end();
    }
  });

  test('session quality is 1-5 or absent', async () => {
    const client = await freshDatabase('logs_quality');
    try {
      for (const bad of [0, 6, -1, 47]) {
        expect({ bad, refused: await refusal(addLog(client, { session_quality: bad })) })
          .toEqual({ bad, refused: { code: CHECK_VIOLATION, constraint: QUALITY_CHECK } });
      }
      for (const good of [1, 2, 3, 4, 5]) {
        expect((await addLog(client, { session_quality: good })).rows[0].session_quality).toBe(good);
        await client.query('delete from pilot.athlete_session_logs');
      }
      expect((await addLog(client, { session_quality: null })).rows[0].session_quality).toBeNull();
      expect(await logCount(client)).toBe(1);
    } finally {
      await client.end();
    }
  });

  test('each text is 0-300 characters, counted as characters, or absent', async () => {
    const client = await freshDatabase('logs_text');
    try {
      for (const [field, constraint] of [
        ['first_technical_failure', FAILURE_CHECK],
        ['next_training_adjustment', ADJUSTMENT_CHECK],
      ] as const) {
        for (const bad of ['x'.repeat(301), 'é'.repeat(301), 'x'.repeat(5000)]) {
          expect({ field, length: bad.length, refused: await refusal(addLog(client, { [field]: bad })) })
            .toEqual({ field, length: bad.length, refused: { code: CHECK_VIOLATION, constraint } });
        }
        // 300 two-byte characters is 600 bytes and still 300 characters: accepted.
        for (const good of ['', 'x', 'x'.repeat(300), 'é'.repeat(300), null]) {
          const stored = await addLog(client, { [field]: good });
          expect({ field, stored: stored.rows[0][field] }).toEqual({ field, stored: good });
          await client.query('delete from pilot.athlete_session_logs');
        }
      }
    } finally {
      await client.end();
    }
  });

  test('one log per athlete per session', async () => {
    const client = await freshDatabase('logs_one_per_session');
    try {
      await addLog(client, { session_quality: 3 });
      expect(await refusal(addLog(client, { session_quality: 5 }))).toEqual({ code: UNIQUE_VIOLATION, constraint: PK });
      expect((await client.query(
        `select pg_get_constraintdef(oid) as def from pg_constraint where conname = $1`, [PK],
      )).rows).toEqual([{ def: 'PRIMARY KEY (organization_id, session_id, athlete_id)' }]);
      // The athlete changes their own row in place.
      await client.query(`update pilot.athlete_session_logs set session_quality = 5, updated_at = now() where session_id = $1`, [SESSION]);
      expect((await client.query('select session_quality from pilot.athlete_session_logs')).rows).toEqual([{ session_quality: 5 }]);
      // Another session of the same athlete is its own log.
      await addSession(client, ORG, 'sess-logs-3', ATHLETE);
      await addLog(client, { session: 'sess-logs-3', session_quality: 2 });
      expect(await logCount(client)).toBe(2);
    } finally {
      await client.end();
    }
  });

  test("another gym's session or athlete, or no session, is refused by key", async () => {
    const client = await freshDatabase('logs_other_session');
    try {
      // The right athlete id, but the session is in the other gym.
      expect(await refusal(addLog(client, { session: OTHER_GYM_SESSION, athlete: ATHLETE })))
        .toEqual({ code: FK_VIOLATION, constraint: SESSION_FK });
      // This gym's session, filed under the other gym.
      expect(await refusal(addLog(client, { org: OTHER_ORG, session: SESSION, athlete: ATHLETE })))
        .toEqual({ code: FK_VIOLATION, constraint: SESSION_FK });
      // An athlete who exists only in the other gym, on this gym's session.
      expect(await refusal(addLog(client, { session: SESSION, athlete: OTHER_GYM_ONLY_ATHLETE })))
        .toEqual({ code: FK_VIOLATION, constraint: ATHLETE_FK });
      // A session that does not exist.
      expect(await refusal(addLog(client, { session: 'sess-none', athlete: ATHLETE })))
        .toEqual({ code: FK_VIOLATION, constraint: SESSION_FK });
      // An athlete that is not in this gym.
      expect(await refusal(addLog(client, { session: SESSION, athlete: 'ATH-NONE' })))
        .toEqual({ code: FK_VIOLATION, constraint: ATHLETE_FK });
      // A stored log cannot be re-pointed at a session or athlete that is not there either.
      await addLog(client, { session_quality: 4 });
      expect(await refusal(client.query(
        `update pilot.athlete_session_logs set session_id = 'sess-none' where session_id = $1`, [SESSION],
      ))).toEqual({ code: FK_VIOLATION, constraint: SESSION_FK });
      expect(await refusal(client.query(
        `update pilot.athlete_session_logs set athlete_id = 'ATH-NONE' where session_id = $1`, [SESSION],
      ))).toEqual({ code: FK_VIOLATION, constraint: ATHLETE_FK });
      expect((await client.query('select organization_id, session_id, athlete_id from pilot.athlete_session_logs')).rows)
        .toEqual([{ organization_id: ORG, session_id: SESSION, athlete_id: ATHLETE }]);
    } finally {
      await client.end();
    }
  });

  test("pairing a session with its athlete is PR 4's write check, not a key; session writes are unchanged", async () => {
    // App Overwatch on #2822: pilot.sessions is not altered, as for session_staff_notes and
    // independent_executions. So the keys alone take a log naming another athlete's session in the
    // same gym, and a session that has a log still moves to another athlete. PR 4's module refuses
    // the first inside the write transaction; every reader shows a log only while
    // sessions.athlete_id still equals the log's athlete_id, so the second never shows one
    // athlete's words under another. Pinned here so that rule is not forgotten. Since PR 3b the key
    // is one log per athlete per session (App Overwatch on #2824): after a move the new owner's own
    // log stands beside the old one, and nothing has to delete the first athlete's words. Purging
    // the new owner still cascades through the session and deletes the old author's log too, as for
    // session_staff_notes.
    const client = await freshDatabase('logs_pairing');
    try {
      await addLog(client, { session: OTHER_SESSION, athlete: ATHLETE, session_quality: 2 });
      await client.query('delete from pilot.athlete_session_logs');

      await addLog(client, { first_technical_failure: 'feet crossed' });
      await client.query(`update pilot.sessions set athlete_id = $1, rpe = 6 where session_id = $2`, [ATHLETE, SESSION]);
      await client.query(`update pilot.sessions set athlete_id = $1 where organization_id = $2 and session_id = $3`,
        [OTHER_ATHLETE, ORG, SESSION]);
      // The log stays as written, under the athlete who wrote it; the reader's pairing check hides it.
      expect((await client.query(
        `select l.athlete_id, s.athlete_id as session_athlete_id from pilot.athlete_session_logs l
           join pilot.sessions s using (organization_id, session_id)`,
      )).rows).toEqual([{ athlete_id: ATHLETE, session_athlete_id: OTHER_ATHLETE }]);
      // The new owner's own log on the same session is taken; both stand, each under its author.
      await addLog(client, { athlete: OTHER_ATHLETE, session_quality: 4 });
      expect((await client.query(
        `select athlete_id, session_quality, first_technical_failure from pilot.athlete_session_logs order by athlete_id`,
      )).rows).toEqual([
        { athlete_id: ATHLETE, session_quality: null, first_technical_failure: 'feet crossed' },
        { athlete_id: OTHER_ATHLETE, session_quality: 4, first_technical_failure: null },
      ]);
    } finally {
      await client.end();
    }
  });

  test('the log goes with its athlete, and with its session', async () => {
    const client = await freshDatabase('logs_cascade');
    try {
      await addLog(client, { session_quality: 2 });
      await addLog(client, { session: OTHER_SESSION, athlete: OTHER_ATHLETE, session_quality: 3 });
      await addLog(client, { org: OTHER_ORG, session: OTHER_GYM_SESSION, athlete: ATHLETE, session_quality: 4 });

      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);
      // Only that athlete's log in that gym went; the same id in the other gym keeps its log.
      expect((await client.query('select organization_id, athlete_id from pilot.athlete_session_logs order by organization_id')).rows)
        .toEqual([
          { organization_id: ORG, athlete_id: OTHER_ATHLETE },
          { organization_id: OTHER_ORG, athlete_id: ATHLETE },
        ]);

      await client.query('delete from pilot.sessions where organization_id = $1 and session_id = $2', [ORG, OTHER_SESSION]);
      expect((await client.query('select organization_id from pilot.athlete_session_logs')).rows)
        .toEqual([{ organization_id: OTHER_ORG }]);
    } finally {
      await client.end();
    }
  });

  test("the log goes with its athlete by the athlete key alone, after its session has moved on", async () => {
    // A moved session no longer cascades from its first athlete, so the retention purge of that
    // athlete rests on the athlete key: the log goes, the session (now another athlete's) stays.
    const client = await freshDatabase('logs_cascade_moved');
    try {
      await addLog(client, { first_technical_failure: 'guard low' });
      await client.query(`update pilot.sessions set athlete_id = $1 where organization_id = $2 and session_id = $3`,
        [OTHER_ATHLETE, ORG, SESSION]);
      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);
      expect(await logCount(client)).toBe(0);
      expect((await client.query('select athlete_id from pilot.sessions where organization_id = $1 and session_id = $2',
        [ORG, SESSION])).rows).toEqual([{ athlete_id: OTHER_ATHLETE }]);
    } finally {
      await client.end();
    }
  });

  test('a re-run over a table that already exists without its keys and checks adds them', async () => {
    // `create table if not exists` adds nothing when the table is already there. The do $$ block
    // is what makes this converge.
    const client = await freshDatabase('logs_converge');
    try {
      await dropThisMigration(client);
      await client.query(`create table pilot.athlete_session_logs (
        organization_id text not null, session_id text not null, athlete_id text not null,
        session_quality integer null, first_technical_failure text null, next_training_adjustment text null,
        created_at timestamptz not null, updated_at timestamptz not null)`);
      // Without the keys, the database takes what it should not (the control for this test).
      await addLog(client, { session: 'sess-none', athlete: 'ATH-NONE', session_quality: 47 });
      await client.query('delete from pilot.athlete_session_logs');
      await addLog(client, { session_quality: 3 });

      await applyRunner(client, migrationSql);

      expect(await refusal(addLog(client, { session: 'sess-none', athlete: ATHLETE })))
        .toEqual({ code: FK_VIOLATION, constraint: SESSION_FK });
      expect(await refusal(addLog(client, { session: OTHER_SESSION, athlete: 'ATH-NONE', session_quality: 3 })))
        .toEqual({ code: FK_VIOLATION, constraint: ATHLETE_FK });
      expect(await refusal(addLog(client, { session: OTHER_SESSION, athlete: OTHER_ATHLETE, session_quality: 6 })))
        .toEqual({ code: CHECK_VIOLATION, constraint: QUALITY_CHECK });
      expect(await refusal(addLog(client))).toEqual({ code: UNIQUE_VIOLATION, constraint: PK });
      expect((await client.query('select session_quality from pilot.athlete_session_logs')).rows).toEqual([{ session_quality: 3 }]);
    } finally {
      await client.end();
    }
  });

  // PR 3b. Production's shape before it: the table as #2822 applied it, with the two-column key.
  async function standAtPr2822Key(client: Client): Promise<void> {
    await client.query(`alter table pilot.athlete_session_logs drop constraint ${PK}`);
    await client.query(`alter table pilot.athlete_session_logs add constraint ${PK} primary key (organization_id, session_id)`);
  }

  async function primaryKey(client: Client): Promise<string[]> {
    return (await client.query(
      `select pg_get_constraintdef(oid) as def from pg_constraint
        where conrelid = 'pilot.athlete_session_logs'::regclass and contype = 'p'`,
    )).rows.map((row) => row.def);
  }

  test('a fresh full schema, and the runner applied twice over it (the all order), end at the three-column key', async () => {
    const client = await freshDatabase('logs_rekey_fresh');
    try {
      expect(await primaryKey(client)).toEqual(['PRIMARY KEY (organization_id, session_id, athlete_id)']);
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);
      expect(await primaryKey(client)).toEqual(['PRIMARY KEY (organization_id, session_id, athlete_id)']);
    } finally {
      await client.end();
    }
  });

  test("production's shape (#2822's two-column key, empty) is re-keyed, and a re-run changes nothing", async () => {
    const client = await freshDatabase('logs_rekey_production');
    try {
      await standAtPr2822Key(client);
      // Control: before the run the old key refuses the second athlete's log on one session.
      await addLog(client, { session_quality: 2 });
      expect(await refusal(addLog(client, { athlete: OTHER_ATHLETE }))).toEqual({ code: UNIQUE_VIOLATION, constraint: PK });
      await client.query('delete from pilot.athlete_session_logs');

      await applyRunner(client, migrationSql);
      expect(await primaryKey(client)).toEqual(['PRIMARY KEY (organization_id, session_id, athlete_id)']);
      await applyRunner(client, migrationSql);
      expect(await primaryKey(client)).toEqual(['PRIMARY KEY (organization_id, session_id, athlete_id)']);
      await addLog(client, { session_quality: 2 });
      await addLog(client, { athlete: OTHER_ATHLETE, session_quality: 3 });
      expect(await logCount(client)).toBe(2);
    } finally {
      await client.end();
    }
  });

  test("#2822's key over a table that holds a row is refused, rolled back and left exactly as it was", async () => {
    const client = await freshDatabase('logs_rekey_refused');
    try {
      await standAtPr2822Key(client);
      await addLog(client, { session_quality: 4, first_technical_failure: 'jab dropped' });
      await expect(applyRunner(client, migrationSql)).rejects.toThrow('ATHLETE_SESSION_LOGS_REKEY_REFUSED');
      expect(await primaryKey(client)).toEqual(['PRIMARY KEY (organization_id, session_id)']);
      expect((await client.query('select session_quality, first_technical_failure from pilot.athlete_session_logs')).rows)
        .toEqual([{ session_quality: 4, first_technical_failure: 'jab dropped' }]);
    } finally {
      await client.end();
    }
  });

  test('a table already at the three-column key keeps its rows through a re-run', async () => {
    const client = await freshDatabase('logs_rekey_rows_kept');
    try {
      await addLog(client, { session_quality: 4, first_technical_failure: 'jab dropped' });
      await addLog(client, { athlete: OTHER_ATHLETE, session_quality: 1, next_training_adjustment: 'hands up' });
      const before = (await client.query('select * from pilot.athlete_session_logs order by athlete_id')).rows;
      await applyRunner(client, migrationSql);
      expect((await client.query('select * from pilot.athlete_session_logs order by athlete_id')).rows).toEqual(before);
      expect(before).toHaveLength(2);
    } finally {
      await client.end();
    }
  });

  test('the file holds nothing destructive, changes no access and opens no transaction of its own', () => {
    // One left-to-right pass: a string literal (prose, which may hold "--") becomes '', and a line
    // comment (which may hold an apostrophe) is removed, whichever starts first.
    const sql = migrationSql
      .toLowerCase()
      .replace(/'(?:[^']|'')*'|--[^\n]*/g, (token) => (token.startsWith("'") ? "''" : ''));
    // The one phrase holding a listed word that the file needs: the keys' own cascade. Counted, so
    // nothing else can hide behind it.
    expect(sql.split('on delete cascade').length - 1).toBe(2);
    // PR 3b's one guarded drop: #2822's two-column key, only on a table with no row (asserted in the
    // do block below). Counted, so no other drop can hide behind it.
    const REKEY_DROP = 'alter table pilot.athlete_session_logs\n      drop constraint pilot_athlete_session_logs_pk;';
    expect(sql.split(REKEY_DROP).length - 1).toBe(1);
    const scanned = sql.split('on delete cascade').join('').split(REKEY_DROP).join('');
    // No word that drops, rewrites, fills, renames or re-defaults anything, that changes who can
    // read or write (grant, revoke, policy, owner, security, view, trigger, function), or that
    // hides a statement from these checks (dynamic SQL, quoted identifiers).
    for (const word of [
      'drop', 'truncate', 'delete', 'update', 'insert', 'rename', 'default', 'grant', 'revoke', 'policy',
      'owner', 'security', 'view', 'trigger', 'function', 'execute', 'perform', 'begin;', 'commit', 'rollback',
      'alter column', 'not valid', 'comment on table', 'set null', 'restrict', 'concurrently', 'cascade',
      'add column',
    ]) {
      // Whole words only: updated_at is a column name, not an update.
      const found = new RegExp(`(^|[^a-z_])${word.replace(/[$;]/g, '\\$&')}($|[^a-z_])`).test(scanned);
      expect({ word, found }).toEqual({ word, found: false });
    }
    expect(sql).not.toContain('"');

    // Allow-list. Outside the do block: the table, its index and the three column comments.
    const doStart = sql.indexOf('do $$');
    const doEnd = sql.indexOf('$$;', doStart + 5);
    expect(doStart).toBeGreaterThan(0);
    expect(doEnd).toBeGreaterThan(doStart);
    const topLevel = (sql.slice(0, doStart) + sql.slice(doEnd + 3))
      .split(';')
      .map((statement) => statement.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    expect(topLevel).toEqual([
      'create table if not exists pilot.athlete_session_logs ( organization_id text not null, session_id text not null, '
        + 'athlete_id text not null, session_quality integer null, first_technical_failure text null, '
        + 'next_training_adjustment text null, created_at timestamptz not null, updated_at timestamptz not null )',
      `create index if not exists ${ATHLETE_INDEX} on pilot.athlete_session_logs (organization_id, athlete_id)`,
      "comment on column pilot.athlete_session_logs.session_quality is ''",
      "comment on column pilot.athlete_session_logs.first_technical_failure is ''",
      "comment on column pilot.athlete_session_logs.next_training_adjustment is ''",
    ]);
    // Inside it: the re-key guard (PR 3b), then six catalog-guarded `add constraint`, nothing else.
    const body = sql.slice(doStart + 5, doEnd).replace(/\s+/g, ' ').trim();
    const guarded = (name: string, definition: string) =>
      `if not exists ( select 1 from pg_constraint where conname = '' and conrelid = to_regclass('') ) then `
      + `alter table pilot.athlete_session_logs add constraint ${name} ${definition}; end if;`;
    expect(body).toBe([
      'begin',
      "if exists ( select 1 from pg_constraint where conname = '' and conrelid = to_regclass('') "
        + "and pg_get_constraintdef(oid) = '' ) then lock table pilot.athlete_session_logs in access exclusive mode; "
        + "if exists (select 1 from pilot.athlete_session_logs) then raise exception ''; end if; "
        + 'alter table pilot.athlete_session_logs drop constraint pilot_athlete_session_logs_pk; end if;',
      guarded(PK, 'primary key (organization_id, session_id, athlete_id)'),
      guarded(ATHLETE_FK, 'foreign key (organization_id, athlete_id) references pilot.athletes (organization_id, athlete_id) on delete cascade'),
      guarded(SESSION_FK, 'foreign key (organization_id, session_id) references pilot.sessions (organization_id, session_id) on delete cascade'),
      guarded(QUALITY_CHECK, 'check (session_quality is null or session_quality between 1 and 5)'),
      guarded(FAILURE_CHECK, 'check (first_technical_failure is null or char_length(first_technical_failure) <= 300)'),
      guarded(ADJUSTMENT_CHECK, 'check (next_training_adjustment is null or char_length(next_training_adjustment) <= 300)'),
      'end',
    ].join(' '));
  });

  // Each readiness probe, broken on its own, is the ONE probe named in the refusal. The runner
  // rolls back every failed attempt, so one database serves every case.
  const T = 'pilot.athlete_session_logs';
  const replaceConstraint = (name: string, definition: string) =>
    `alter table ${T} drop constraint ${name}; alter table ${T} add constraint ${name} ${definition}`;
  const BROKEN_OBJECTS: ReadonlyArray<readonly [probe: string, breakIt: string]> = [
    ['column_set_ready', `alter table ${T} add column extra text null`],
    ['organization_id_column_ready', `alter table ${T} alter column organization_id type varchar(64)`],
    ['session_id_column_ready', `alter table ${T} alter column session_id set default 'x'`],
    ['athlete_id_column_ready', `alter table ${T} alter column athlete_id type varchar(64)`],
    ['session_quality_column_ready', `alter table ${T} alter column session_quality set default 3`],
    ['first_technical_failure_column_ready', `alter table ${T} alter column first_technical_failure set not null`],
    ['next_training_adjustment_column_ready', `alter table ${T} alter column next_training_adjustment set default ''`],
    ['created_at_column_ready', `alter table ${T} alter column created_at set default now()`],
    ['updated_at_column_ready', `alter table ${T} alter column updated_at drop not null`],
    // #2822's two-column key, which production held before PR 3b, is now the wrong one.
    ['primary_key_ready', replaceConstraint(PK, 'primary key (organization_id, session_id)')],
    ['primary_key_ready', replaceConstraint(PK, 'primary key (session_id, organization_id, athlete_id)')],
    ['athlete_fk_ready', replaceConstraint(ATHLETE_FK,
      'foreign key (organization_id, athlete_id) references pilot.athletes (organization_id, athlete_id)')],
    ['session_fk_ready', replaceConstraint(SESSION_FK,
      'foreign key (organization_id, session_id) references pilot.sessions (organization_id, session_id) on delete cascade on update cascade')],
    ['session_quality_check_ready', replaceConstraint(QUALITY_CHECK, 'check (session_quality is null or session_quality between 0 and 10)')],
    ['first_technical_failure_check_ready', replaceConstraint(FAILURE_CHECK,
      'check (first_technical_failure is null or char_length(first_technical_failure) <= 3000)')],
    ['next_training_adjustment_check_ready', replaceConstraint(ADJUSTMENT_CHECK,
      'check (next_training_adjustment is null or length(next_training_adjustment) <= 300)')],
    ['constraint_set_ready', `alter table ${T} add constraint extra_check check (session_quality <> 2)`],
    ['athlete_index_ready', `drop index pilot.${ATHLETE_INDEX}; create index ${ATHLETE_INDEX} on ${T} (athlete_id)`],
    // The right columns under the right name, but not a plain ascending btree.
    ['athlete_index_ready', `drop index pilot.${ATHLETE_INDEX}; create index ${ATHLETE_INDEX} on ${T} using brin (organization_id, athlete_id)`],
    ['athlete_index_ready', `drop index pilot.${ATHLETE_INDEX}; create index ${ATHLETE_INDEX} on ${T} (organization_id desc, athlete_id)`],
    ['first_technical_failure_column_ready', `alter table ${T} alter column first_technical_failure type text collate "C"`],
    // Dropping the sessions key takes this file's session key with it (cascade), so each case puts
    // that key back on a unique index that still covers (organization_id, session_id).
    ['sessions_key_intact', `alter table pilot.sessions drop constraint pilot_sessions_pk cascade;
      alter table pilot.sessions add constraint pilot_sessions_pk unique (organization_id, session_id);
      alter table ${T} add constraint ${SESSION_FK} foreign key (organization_id, session_id)
        references pilot.sessions (organization_id, session_id) on delete cascade`],
    ['sessions_key_intact', `alter table pilot.sessions drop constraint pilot_sessions_pk cascade;
      create unique index sessions_probe_key on pilot.sessions (organization_id, session_id);
      alter table pilot.sessions add constraint pilot_sessions_pk primary key (organization_id, session_id, date);
      alter table ${T} add constraint ${SESSION_FK} foreign key (organization_id, session_id)
        references pilot.sessions (organization_id, session_id) on delete cascade`],
  ];

  test('each readiness probe refuses its own object when it alone is wrong', async () => {
    const client = await freshDatabase('logs_probes');
    try {
      for (const [probe, breakIt] of BROKEN_OBJECTS) {
        const refused = await applyRunner(client, breakIt).then(() => null, (error: Error) => error.message);
        expect({ probe, refused }).toEqual({ probe, refused: `ATHLETE_SESSION_LOGS_NOT_READY: ${probe}` });
      }
      // And the database those attempts rolled back from is still ready.
      await applyRunner(client, migrationSql);
    } finally {
      await client.end();
    }
  });

  // Review finding: pg_get_constraintdef leaves out `pilot.` on a foreign key's target while pilot
  // is on the search_path, as on the deployed databases (coachDoctrine.pg.test.ts, Codex on #2480).
  test("the runner applies and re-applies when the connection's search_path holds pilot", async () => {
    const client = await freshDatabase('logs_search_path');
    try {
      await client.query('set search_path = pilot, public');
      await expect(applyRunner(client, migrationSql)).resolves.toBeUndefined();
      await expect(applyRunner(client, migrationSql)).resolves.toBeUndefined();
      // set local ends with the transaction: the caller's search_path is left as it was.
      expect((await client.query('show search_path')).rows[0].search_path).toBe('pilot, public');
    } finally {
      await client.end();
    }
  });

  test('a same-named check or key left NOT VALID is refused, not repaired: the file drops no constraint but #2822\'s empty-table key', async () => {
    const client = await freshDatabase('logs_not_valid');
    try {
      await client.query(replaceConstraint(QUALITY_CHECK, 'check (session_quality is null or session_quality between 1 and 5) not valid'));
      await expect(applyRunner(client, migrationSql))
        .rejects.toThrow('ATHLETE_SESSION_LOGS_NOT_READY: session_quality_check_ready');
      await client.query(replaceConstraint(QUALITY_CHECK, 'check (session_quality is null or session_quality between 1 and 5)'));
      await client.query(replaceConstraint(SESSION_FK,
        'foreign key (organization_id, session_id) references pilot.sessions (organization_id, session_id) on delete cascade not valid'));
      await expect(applyRunner(client, migrationSql))
        .rejects.toThrow('ATHLETE_SESSION_LOGS_NOT_READY: session_fk_ready');
    } finally {
      await client.end();
    }
  });

  test('the pre-deploy schema check expects exactly the objects this file adds', async () => {
    // Importing the verifier runs its main() unless this is set (pilot-verify-schema.mjs).
    process.env.PPBF_SCHEMA_VERIFY_SKIP_MAIN = 'true';
    const verifier = await nativeDynamicImport(pathToFileURL(path.resolve(__dirname, '../../../scripts/pilot-verify-schema.mjs')).href);
    const expected = (verifier.expectedObjectsFrom as (files: string[]) => Record<string, Set<string>>)([
      path.join(INFRA_DIR, MIGRATION_FILE),
    ]);
    expect([...expected.tables]).toEqual(['athlete_session_logs']);
    expect([...expected.columns]).toEqual([]);
    expect([...expected.indexes]).toEqual([ATHLETE_INDEX]);
    expect([...expected.constraints].sort()).toEqual(
      [ADJUSTMENT_CHECK, ATHLETE_FK, FAILURE_CHECK, PK, QUALITY_CHECK, SESSION_FK].sort(),
    );
    expect([...expected.views]).toEqual([]);
  });

  test('the runner refuses a result it did not produce', async () => {
    // An empty database: "applying" a statement that creates nothing must not commit.
    const client = await freshDatabase('logs_not_ready', 'none');
    try {
      await expect(applyRunner(client, 'select 1')).rejects.toThrow('ATHLETE_SESSION_LOGS_NOT_READY');
    } finally {
      await client.end();
    }
  });
});
