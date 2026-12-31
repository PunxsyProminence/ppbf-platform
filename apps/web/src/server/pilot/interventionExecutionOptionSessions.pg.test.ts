// Real PostgreSQL contract test for
// pilot_slice_postgres_intervention_execution_option_sessions_migration.sql and the reads and the
// correction carry that ship with it (WORK ITEM ALGO-IMPROVE-S9-DELIVERED, PR a).
//
// What needs a real database to prove: that every row today keeps NULL in all six columns and stays
// valid; that each of the three checks refuses what it names and nothing else; that a second run
// changes nothing and takes no lock on the table at all; that the runner's readiness refuses a
// result it did not produce; that a read returns the option, its day and the session days as stored
// (two sessions on one day are two), and the mapper gives them in the shape slices 2 and 6 take; that a correction carries
// all six onto its new version, and still corrects on a database without them; and that every
// writer answers "not delivered, with session days" with a plain refusal and writes nothing.
// Spins up the disposable local embedded Postgres the other migration suites use. It never connects
// to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

let activeClient: Client | null = null;

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows[0] ?? null;
  }),
  // Real BEGIN/COMMIT/ROLLBACK, so a refused write is shown to leave nothing behind.
  withTransaction: jest.fn(async (fn: (client: Client) => Promise<unknown>) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    await activeClient.query('begin');
    try {
      const result = await fn(activeClient);
      await activeClient.query('commit');
      return result;
    } catch (error) {
      await activeClient.query('rollback');
      throw error;
    }
  }),
}));

import { ValidationError } from './errors';
import {
  closeExecution,
  correctExecution,
  executionDeliveryFacts,
  getExecution,
  listExecutions,
  recordExecutionFacts,
} from './interventionExecutions';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-intervention-option-sessions-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-intervention-execution-option-sessions-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_intervention_execution_option_sessions_migration.sql';
const OPTION_CHECK = 'pilot_intervention_executions_option_check';
const DAYS_CHECK = 'pilot_intervention_executions_session_days_check';
const NOT_DELIVERED_CHECK = 'pilot_intervention_executions_not_delivered_days_check';
const COLUMNS = [
  'option_kind', 'option_lineage_id', 'option_version', 'option_demand_level', 'option_recorded_on', 'delivered_session_days',
];
const NOT_READY = 'INTERVENTION_EXECUTION_OPTION_SESSIONS_NOT_READY';
const NOT_DELIVERED_REFUSAL = 'Work recorded as not delivered cannot keep delivered session days.';

const ORG = 'org-iopt';
const COACH = 'acct-iopt-coach';
const ATHLETE = 'ATH-IOPT-1';
const PROTOCOL = 'proto-iopt';

type Apply = (client: Client, sql: string) => Promise<void>;

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let applyRunner: Apply;
let describeFailure: (error: unknown) => string;
let migrationSql: string;

function connectionStringFor(database: string): string {
  return `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;
}

const FAIL_LINE = 'PILOT INTERVENTION EXECUTION OPTION SESSIONS MIGRATION FAIL';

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

/** The six columns the table has now, by name. */
async function deliveryColumns(client: Client): Promise<string[]> {
  return (await client.query<{ attname: string }>(
    `select attname from pg_attribute
      where attrelid = 'pilot.intervention_executions'::regclass and not attisdropped
        and (attname like 'option\\_%' or attname = 'delivered_session_days')
      order by attname`,
  )).rows.map((row) => row.attname);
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

async function freshDatabase(name: string, schema: 'full' | 'none' = 'full'): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  if (schema === 'none') return client;

  // The whole schema in the `all` order, which includes this migration.
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [ORG]);
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
    [COACH, ORG],
  );
  await client.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Option Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
    [ORG, ATHLETE, COACH],
  );
  await client.query(
    `insert into pilot.intervention_protocols
       (organization_id, protocol_id, lineage_id, version, title, target_problem, hypothesis,
        intervention_description, expected_outcome, created_by_account_id)
     values ($1, $2, $2, 1, 'Round-3 endurance block', 'fades in round 3',
             'aerobic capacity limits round 3 output', 'constrained 3-round intervals',
             'round-3 work rate holds', $3)`,
    [ORG, PROTOCOL, COACH],
  );
  return client;
}

/** The schema as it stood before this file: the six columns, and with them the three checks, gone. */
async function withoutTheMigration(client: Client): Promise<void> {
  await client.query(`alter table pilot.intervention_executions ${COLUMNS.map((name) => `drop column ${name}`).join(', ')}`);
}

/** One in-progress execution as startExecution writes it, with any of the new columns set directly
 * (nothing in this PR writes them: the writer is PR b). */
async function insertExecution(client: Client, columns: Record<string, unknown> = {}): Promise<string> {
  const executionId = randomUUID();
  const names = Object.keys(columns);
  await client.query(
    `insert into pilot.intervention_executions
       (organization_id, execution_id, lineage_id, version, athlete_id, protocol_id, protocol_version,
        recorded_by_account_id${names.map((name) => `, ${name}`).join('')})
     values ($1, $2, $2, 1, $3, $4, 1, $5${names.map((_, index) => `, $${index + 6}`).join('')})`,
    [ORG, executionId, ATHLETE, PROTOCOL, COACH, ...Object.values(columns)],
  );
  return executionId;
}

const DRILL_B = {
  option_kind: 'drill', option_lineage_id: 'lin-jab-ladder', option_version: 3, option_demand_level: 'B',
  // Not in day order, with a repeat: a read returns the days as stored, and two sessions on one day are two.
  option_recorded_on: '2026-12-01', delivered_session_days: ['2026-12-04', '2026-12-02', '2026-12-02'],
};

async function refusal(promise: Promise<unknown>): Promise<{ code?: string; constraint?: string; message?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as { code?: string; constraint?: string; message?: string };
  }
  throw new Error('expected the write to be refused');
}

/** Every column of every row of the table, for "a refused write changed nothing". */
async function everyRow(client: Client): Promise<string> {
  return JSON.stringify((await client.query('select * from pilot.intervention_executions order by execution_id')).rows);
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

  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = fullSchema.applyFullSchema as typeof applyFullSchema;
  const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
  applyRunner = runner.applyMigrationTransaction as Apply;
  describeFailure = runner.describeFailure as typeof describeFailure;
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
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

describe('the migration', () => {
  test('a row written before it keeps NULL in all six columns, stays valid, and reads as nothing recorded', async () => {
    const client = await freshDatabase('iopt_before');
    activeClient = client;
    try {
      await withoutTheMigration(client);
      // Work as the ledger holds it today: started, ended, three sessions counted, delivered.
      const executionId = await insertExecution(client, {
        status: 'completed', actual_start: '2026-11-03T22:00:00Z', actual_end: '2026-11-17T23:00:00Z',
        actual_exposure: '{"sessions": 3, "rounds": 9}', adherence: 'delivered_as_planned',
      });
      await applyRunner(client, migrationSql);

      const row = await client.query(
        `select ${COLUMNS.join(', ')} from pilot.intervention_executions where organization_id = $1 and execution_id = $2`,
        [ORG, executionId],
      );
      expect(row.rows).toEqual([Object.fromEntries(COLUMNS.map((name) => [name, null]))]);
      const read = await getExecution(ORG, executionId);
      expect(read).toMatchObject({ option: null, option_recorded_on: null, delivered_session_days: null });
      // Missing stays missing: no day, and no count from actual_exposure.
      expect(executionDeliveryFacts(read!)).toEqual({ option: null, recordedDay: null, sessionDays: [] });
    } finally {
      await client.end();
    }
  });

  test('a database with only some of the columns gets the rest', async () => {
    const client = await freshDatabase('iopt_partial');
    try {
      await withoutTheMigration(client);
      await client.query('alter table pilot.intervention_executions add column option_kind text null');
      await applyRunner(client, migrationSql);
      const present = await client.query(
        `select attname from pg_attribute where attrelid = 'pilot.intervention_executions'::regclass
           and attname = any($1::text[]) and not attisdropped order by attname`,
        [COLUMNS],
      );
      expect(present.rows.map((row) => row.attname)).toEqual([...COLUMNS].sort());
    } finally {
      await client.end();
    }
  });

  test('a second run changes nothing: same columns, same checks, the same rows', async () => {
    const client = await freshDatabase('iopt_rerun');
    try {
      await insertExecution(client, DRILL_B);
      const catalog = async () => (await client.query(
        `select (select json_agg(c.oid order by c.conname) from pg_constraint c
                  where c.conrelid = 'pilot.intervention_executions'::regclass and c.contype = 'c') as checks,
                (select json_agg(a.attname || ':' || a.attnum order by a.attnum) from pg_attribute a
                  where a.attrelid = 'pilot.intervention_executions'::regclass and a.attnum > 0 and not a.attisdropped) as columns`,
      )).rows;
      const before = { catalog: await catalog(), rows: await everyRow(client) };
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);
      expect({ catalog: await catalog(), rows: await everyRow(client) }).toEqual(before);
    } finally {
      await client.end();
    }
  });

  test('a second run takes no lock on the table, of any mode', async () => {
    const client = await freshDatabase('iopt_rerun_locks');
    try {
      await client.query('begin');
      await client.query(migrationSql);
      const locks = await client.query(
        `select mode from pg_locks where relation = 'pilot.intervention_executions'::regclass and pid = pg_backend_pid()`,
      );
      await client.query('rollback');
      expect(locks.rows).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test('a second run through the runner waits for no reader, writer or vacuum', async () => {
    const client = await freshDatabase('iopt_rerun_lock');
    const holder = new Client({ connectionString: connectionStringFor('iopt_rerun_lock') });
    await holder.connect();
    try {
      // EXCLUSIVE conflicts with every lock but a plain reader's: a writer's, VACUUM's, an index build's.
      // A run that took any of those would wait for the runner's lock_timeout. (Readiness, printing a
      // check, takes a reader's lock, as any SELECT does; only ACCESS EXCLUSIVE, held by DDL, blocks it.)
      await holder.query('begin');
      await holder.query('lock table pilot.intervention_executions in exclusive mode');
      const started = Date.now();
      await expect(applyRunner(client, migrationSql)).resolves.toBeUndefined();
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      await holder.query('rollback').catch(() => {});
      await holder.end();
      await client.end();
    }
  });

  test('the file holds nothing destructive and adds each check only when the table has none of that name', async () => {
    const sql = migrationSql.toLowerCase().replace(/--.*$/gm, '');
    expect(sql).not.toMatch(/\bdrop\b/);
    expect(sql).not.toMatch(/\btruncate\b/);
    expect(sql).not.toMatch(/\bdelete\b/);
    // No UPDATE in any spelling, quoted names included: nothing is backfilled.
    expect(sql).not.toMatch(/\bupdate\b/);
    expect(sql).not.toMatch(/\bdefault\b/);
    for (const check of [OPTION_CHECK, DAYS_CHECK, NOT_DELIVERED_CHECK]) {
      expect(sql).toMatch(new RegExp(
        `if not exists \\(\\s*select 1 from pg_constraint\\s+where conname = '${check}'\\s+`
        + `and conrelid = to_regclass\\('pilot\\.intervention_executions'\\)\\s*\\)`,
      ));
    }
  });
});

describe('the checks', () => {
  test('the option is all there or not at all: a drill at A, B or C, a workout at none, nothing else', async () => {
    const client = await freshDatabase('iopt_option_check');
    try {
      const drill = { ...DRILL_B, delivered_session_days: null };
      const workout = { ...drill, option_kind: 'workout', option_demand_level: null };
      for (const ok of [drill, { ...drill, option_demand_level: 'A' }, { ...drill, option_demand_level: 'C' }, workout,
        { ...drill, option_version: 1 }, { ...drill, option_lineage_id: ' lin-padded ' }]) {
        await expect(insertExecution(client, ok)).resolves.toEqual(expect.any(String));
      }
      const bad: Array<Record<string, unknown>> = [
        { option_kind: 'drill' },
        { ...drill, option_lineage_id: null },
        { ...drill, option_lineage_id: '' },
        { ...drill, option_lineage_id: '   ' },
        { ...drill, option_lineage_id: '\t' },
        { ...drill, option_lineage_id: '\n\r ' },
        { ...drill, option_version: null },
        { ...drill, option_version: 0 },
        { ...drill, option_version: -1 },
        { ...drill, option_recorded_on: null },
        // A real day, written YYYY-MM-DD: no infinity, no BC date, no five-digit year.
        { ...drill, option_recorded_on: 'infinity' },
        { ...drill, option_recorded_on: '-infinity' },
        { ...drill, option_recorded_on: '0044-03-15 BC' },
        { ...drill, option_recorded_on: '10000-01-01' },
        { ...drill, option_demand_level: null },
        { ...drill, option_demand_level: 'D' },
        { ...drill, option_demand_level: 'b' },
        { ...workout, option_demand_level: 'A' },
        // A workout is held to the same rules as a drill, the level apart.
        { ...workout, option_lineage_id: null },
        { ...workout, option_lineage_id: ' ' },
        { ...workout, option_version: null },
        { ...workout, option_version: 0 },
        { ...workout, option_recorded_on: null },
        { ...workout, option_recorded_on: 'infinity' },
        { option_kind: 'workout' },
        { ...drill, option_kind: 'nutrition' },
        { ...drill, option_kind: '' },
        { option_lineage_id: 'lin-jab-ladder' },
        { option_version: 1 },
        { option_demand_level: 'A' },
        { option_recorded_on: '2026-12-01' },
      ];
      for (const columns of bad) {
        const refused = await refusal(insertExecution(client, columns));
        expect({ columns, code: refused.code, constraint: refused.constraint })
          .toEqual({ columns, code: '23514', constraint: OPTION_CHECK });
      }
    } finally {
      await client.end();
    }
  });

  test('a day list is one-dimensional, not empty, and holds no NULL or unreal day; repeats are two sessions', async () => {
    const client = await freshDatabase('iopt_days_check');
    try {
      const id = await insertExecution(client, { delivered_session_days: ['2026-12-02', '2026-12-02'] });
      const stored = await client.query(
        `select to_jsonb(e) -> 'delivered_session_days' as days from pilot.intervention_executions e where execution_id = $1`,
        [id],
      );
      expect(stored.rows[0].days).toEqual(['2026-12-02', '2026-12-02']);
      for (const literal of ['{}', '{2026-12-02,NULL}', '{NULL}', '{{2026-12-02},{2026-12-03}}',
        '{2026-12-02,infinity}', '{-infinity}', '{0044-03-15 BC}', '{10000-01-01}']) {
        const refused = await refusal(client.query(
          `insert into pilot.intervention_executions
             (organization_id, execution_id, lineage_id, version, athlete_id, protocol_id, protocol_version,
              recorded_by_account_id, delivered_session_days)
           values ($1, $2, $2, 1, $3, $4, 1, $5, $6::date[])`,
          [ORG, randomUUID(), ATHLETE, PROTOCOL, COACH, literal],
        ));
        expect({ literal, code: refused.code, constraint: refused.constraint })
          .toEqual({ literal, code: '23514', constraint: DAYS_CHECK });
      }
    } finally {
      await client.end();
    }
  });

  test('work recorded as not delivered holds no session days; with no days it stands as before', async () => {
    const client = await freshDatabase('iopt_not_delivered_check');
    try {
      await expect(insertExecution(client, { adherence: 'not_delivered' })).resolves.toEqual(expect.any(String));
      await expect(insertExecution(client, { adherence: 'under_delivered', delivered_session_days: ['2026-12-02'] }))
        .resolves.toEqual(expect.any(String));
      const withDays = await refusal(insertExecution(client, { adherence: 'not_delivered', delivered_session_days: ['2026-12-02'] }));
      expect([withDays.code, withDays.constraint]).toEqual(['23514', NOT_DELIVERED_CHECK]);
      const id = await insertExecution(client, { adherence: 'not_delivered' });
      const laterDays = await refusal(client.query(
        `update pilot.intervention_executions set delivered_session_days = '{2026-12-02}' where execution_id = $1`,
        [id],
      ));
      expect([laterDays.code, laterDays.constraint]).toEqual(['23514', NOT_DELIVERED_CHECK]);
    } finally {
      await client.end();
    }
  });
});

describe('reads, in the shape slices 2 and 6 take', () => {
  test('a read returns the option, its day and every session as stored; the mapper gives the facts in the shape slices 2 and 6 take', async () => {
    const client = await freshDatabase('iopt_reads');
    activeClient = client;
    try {
      const drillId = await insertExecution(client, DRILL_B);
      const workoutId = await insertExecution(client, {
        option_kind: 'workout', option_lineage_id: 'lin-tpl-rounds', option_version: 1, option_recorded_on: '2026-11-30',
      });

      const drill = await getExecution(ORG, drillId);
      // Exactly these keys: nothing else rides along in the option.
      expect({ option: drill!.option, on: drill!.option_recorded_on, days: drill!.delivered_session_days }).toEqual({
        option: { kind: 'drill', lineage_id: 'lin-jab-ladder', version: 3, demand_level: 'B' },
        on: '2026-12-01',
        days: ['2026-12-04', '2026-12-02', '2026-12-02'],
      });
      // Slice 2 (EpisodeExecution's option, recordedDay and sessionDays) and slice 6 (sessionDays):
      // two sessions on one day are two entries.
      expect(executionDeliveryFacts(drill!)).toEqual({
        option: { kind: 'drill', lineage: 'lin-jab-ladder', version: 3, demandLevel: 'B' },
        recordedDay: '2026-12-01',
        sessionDays: ['2026-12-04', '2026-12-02', '2026-12-02'],
      });

      const listed = await listExecutions(ORG, ATHLETE);
      const workout = listed.find((row) => row.execution_id === workoutId);
      expect({ option: workout!.option, on: workout!.option_recorded_on, days: workout!.delivered_session_days }).toEqual({
        option: { kind: 'workout', lineage_id: 'lin-tpl-rounds', version: 1, demand_level: null },
        on: '2026-11-30',
        days: null,
      });
      expect(executionDeliveryFacts(workout!)).toEqual({
        option: { kind: 'workout', lineage: 'lin-tpl-rounds', version: 1, demandLevel: null },
        recordedDay: '2026-11-30',
        sessionDays: [],
      });
      // A day is the gym day as stored, never a Date shifted by a time zone.
      expect(typeof drill!.option_recorded_on).toBe('string');
      expect(drill!.delivered_session_days!.every((day) => typeof day === 'string')).toBe(true);
    } finally {
      await client.end();
    }
  });

  test('a database without the migration still reads, with nothing recorded', async () => {
    const client = await freshDatabase('iopt_reads_without');
    activeClient = client;
    try {
      await withoutTheMigration(client);
      const id = await insertExecution(client);
      expect(await getExecution(ORG, id)).toMatchObject({ option: null, option_recorded_on: null, delivered_session_days: null });
      expect(await listExecutions(ORG)).toHaveLength(1);
    } finally {
      await client.end();
    }
  });
});

describe('a correction', () => {
  test('carries all six onto its new version; the original keeps them; the mapper gives the same facts for both', async () => {
    const client = await freshDatabase('iopt_correct_carry');
    activeClient = client;
    try {
      const original = await insertExecution(client, DRILL_B);
      const corrected = await correctExecution({
        organizationId: ORG,
        executionId: original,
        correctionReason: 'wrong round count',
        actualExposure: { rounds: 4 },
        correctedByAccountId: COACH,
      });
      expect(corrected).toMatchObject({ version: 2, status: 'in_progress', actual_exposure: { rounds: 4 } });

      const rows = await client.query(
        `select version, status, ${COLUMNS.join(', ')} from pilot.intervention_executions
          where organization_id = $1 and lineage_id = $2 order by version`,
        [ORG, original],
      );
      const stored = Object.fromEntries(COLUMNS.map((name) => [name, expect.anything()]));
      expect(rows.rows).toEqual([
        { version: 1, status: 'superseded', ...stored },
        { version: 2, status: 'in_progress', ...stored },
      ]);
      const asStored = (row: Record<string, unknown>) => JSON.stringify(COLUMNS.map((name) => row[name]));
      expect(asStored(rows.rows[1])).toBe(asStored(rows.rows[0]));
      expect(executionDeliveryFacts(corrected!)).toEqual(executionDeliveryFacts((await getExecution(ORG, original))!));
      expect(executionDeliveryFacts(corrected!)).toEqual({
        option: { kind: 'drill', lineage: 'lin-jab-ladder', version: 3, demandLevel: 'B' },
        recordedDay: '2026-12-01',
        sessionDays: ['2026-12-04', '2026-12-02', '2026-12-02'],
      });

      // Corrected again, closed this time: still carried.
      const closed = await correctExecution({
        organizationId: ORG,
        executionId: corrected!.execution_id,
        correctionReason: 'it was completed',
        outcome: 'completed',
        correctedByAccountId: COACH,
      });
      expect(executionDeliveryFacts(closed!)).toEqual(executionDeliveryFacts(corrected!));
    } finally {
      await client.end();
    }
  });

  test('carries an option with no days, and days with no option, each as it stands', async () => {
    const client = await freshDatabase('iopt_correct_partial');
    activeClient = client;
    try {
      // A workout recorded before any session, and sessions recorded with no option.
      const optionOnly = await insertExecution(client, {
        option_kind: 'workout', option_lineage_id: 'lin-tpl', option_version: 2, option_recorded_on: '2026-11-30',
      });
      const daysOnly = await insertExecution(client, { delivered_session_days: ['2026-12-03', '2026-12-01'] });
      const fix = (executionId: string) => correctExecution({
        organizationId: ORG, executionId, correctionReason: 'typo', notes: 'fixed', correctedByAccountId: COACH,
      });
      expect(executionDeliveryFacts((await fix(optionOnly))!)).toEqual({
        option: { kind: 'workout', lineage: 'lin-tpl', version: 2, demandLevel: null }, recordedDay: '2026-11-30', sessionDays: [],
      });
      expect(executionDeliveryFacts((await fix(daysOnly))!)).toEqual({
        option: null, recordedDay: null, sessionDays: ['2026-12-03', '2026-12-01'],
      });
    } finally {
      await client.end();
    }
  });

  test('copies the version it corrects, not the first one', async () => {
    const client = await freshDatabase('iopt_correct_current');
    activeClient = client;
    try {
      const original = await insertExecution(client, DRILL_B);
      const second = await correctExecution({
        organizationId: ORG, executionId: original, correctionReason: 'typo', notes: 'one', correctedByAccountId: COACH,
      });
      // The second version now differs from the first (as PR b's writer will make it).
      await client.query(
        `update pilot.intervention_executions set option_version = 4, option_demand_level = 'C',
           delivered_session_days = '{2026-12-05}' where execution_id = $1`,
        [second!.execution_id],
      );
      const third = await correctExecution({
        organizationId: ORG, executionId: second!.execution_id, correctionReason: 'typo', notes: 'two', correctedByAccountId: COACH,
      });
      expect(executionDeliveryFacts(third!)).toEqual({
        option: { kind: 'drill', lineage: 'lin-jab-ladder', version: 4, demandLevel: 'C' }, recordedDay: '2026-12-01', sessionDays: ['2026-12-05'],
      });
    } finally {
      await client.end();
    }
  });

  test('carries nothing it did not have, and still corrects on a database without the columns', async () => {
    const client = await freshDatabase('iopt_correct_without');
    activeClient = client;
    try {
      const plain = await insertExecution(client);
      const corrected = await correctExecution({
        organizationId: ORG, executionId: plain, correctionReason: 'typo', notes: 'fixed', correctedByAccountId: COACH,
      });
      expect(corrected).toMatchObject({ version: 2, option: null, option_recorded_on: null, delivered_session_days: null });

      await withoutTheMigration(client);
      const old = await insertExecution(client);
      await expect(correctExecution({
        organizationId: ORG, executionId: old, correctionReason: 'typo', notes: 'fixed', correctedByAccountId: COACH,
      })).resolves.toMatchObject({ version: 2, notes: 'fixed', option: null, delivered_session_days: null });
    } finally {
      await client.end();
    }
  });
});

describe('not delivered, with session days', () => {
  test('a correction, a record and a close-out are each refused in words, and write nothing', async () => {
    const client = await freshDatabase('iopt_not_delivered_writers');
    activeClient = client;
    try {
      const id = await insertExecution(client, DRILL_B);
      const before = await everyRow(client);
      const writes: Array<[string, () => Promise<unknown>]> = [
        ['correct', () => correctExecution({
          organizationId: ORG, executionId: id, correctionReason: 'it never happened', adherence: 'not_delivered',
          correctedByAccountId: COACH,
        })],
        ['record', () => recordExecutionFacts({ organizationId: ORG, executionId: id, adherence: 'not_delivered' })],
        ['close', () => closeExecution({ organizationId: ORG, executionId: id, outcome: 'completed', adherence: 'not_delivered' })],
      ];
      for (const [write, run] of writes) {
        const refused = await refusal(run());
        expect({ write, validation: refused instanceof ValidationError, message: refused.message })
          .toEqual({ write, validation: true, message: NOT_DELIVERED_REFUSAL });
        // No day dropped and no adherence changed to make it fit; no new version.
        expect(await everyRow(client)).toBe(before);
      }
      // Other adherence still records as before.
      await expect(recordExecutionFacts({ organizationId: ORG, executionId: id, adherence: 'under_delivered' }))
        .resolves.toMatchObject({ adherence: 'under_delivered', delivered_session_days: DRILL_B.delivered_session_days });
    } finally {
      await client.end();
    }
  });
});

describe('the runner', () => {
  test('applies it from the command line; its failures print fixed text, never the driver\'s', async () => {
    const client = await freshDatabase('iopt_cli');
    try {
      await withoutTheMigration(client);
      const applied = await runCli(connectionStringFor('iopt_cli'), 'iopt_cli');
      expect(applied.output).toContain('PILOT INTERVENTION EXECUTION OPTION SESSIONS MIGRATION PASS');
      expect(applied.code).toBe(0);
      expect(await deliveryColumns(client)).toHaveLength(6);
      // PostgreSQL's own words here would be: database "iopt_cli_missing" does not exist.
      expect(await runCli(connectionStringFor('iopt_cli_missing'), 'iopt_cli_missing'))
        .toEqual({ code: 1, output: `${FAIL_LINE}\nINTERVENTION_EXECUTION_OPTION_SESSIONS_CONNECT_FAILED (SQLSTATE 3D000)\n` });
      // The database the workflow was told to write to is not the one the connection names.
      expect(await runCli(connectionStringFor('iopt_cli'), 'another_database'))
        .toEqual({ code: 1, output: `${FAIL_LINE}\nPOSTGRES_TARGET_MISMATCH\n` });
      expect(await runCli('', 'postgres'))
        .toEqual({ code: 1, output: `${FAIL_LINE}\nMISSING_AZURE_POSTGRES_CONNECTION_STRING\n` });
      // A failure PostgreSQL words itself: a day list of text cannot be compared with a date.
      await withoutTheMigration(client);
      await client.query('alter table pilot.intervention_executions add column delivered_session_days text[] null');
      expect(await runCli(connectionStringFor('iopt_cli'), 'iopt_cli'))
        .toEqual({ code: 1, output: `${FAIL_LINE}\nINTERVENTION_EXECUTION_OPTION_SESSIONS_APPLY_FAILED (SQLSTATE 42883)\n` });
      expect(await deliveryColumns(client)).toEqual(['delivered_session_days']);
    } finally {
      await client.end();
    }
  });

  test('a first run behind an open transaction gives up after 10 seconds and applies nothing', async () => {
    const client = await freshDatabase('iopt_cli_wait');
    const reader = new Client({ connectionString: connectionStringFor('iopt_cli_wait') });
    await reader.connect();
    try {
      await withoutTheMigration(client);
      // A read that has not finished: adding a column waits for it, and every read and write
      // queued behind the add would wait too, so the runner stops waiting instead.
      await reader.query('begin');
      await reader.query('select count(*) from pilot.intervention_executions');
      const started = Date.now();
      expect(await runCli(connectionStringFor('iopt_cli_wait'), 'iopt_cli_wait'))
        .toEqual({ code: 1, output: `${FAIL_LINE}\nINTERVENTION_EXECUTION_OPTION_SESSIONS_APPLY_FAILED (SQLSTATE 55P03)\n` });
      // About the runner's 10 seconds, not more: every read and write of the table queues behind a wait.
      const waited = Date.now() - started;
      expect(waited).toBeGreaterThanOrEqual(9_500);
      expect(waited).toBeLessThan(25_000);
      await reader.query('rollback');
      expect(await deliveryColumns(client)).toEqual([]);
    } finally {
      await reader.query('rollback').catch(() => {});
      await reader.end();
      await client.end();
    }
  });

  test('reads the checks the same whatever DateStyle the session has', async () => {
    const client = await freshDatabase('iopt_runner_datestyle');
    try {
      // The catalog would print the checks' days as 01/01/0001 here; the runner reads them in ISO.
      await client.query(`set datestyle = 'SQL, DMY'`);
      await expect(applyRunner(client, migrationSql)).resolves.toBeUndefined();
      expect((await client.query('show datestyle')).rows).toEqual([{ DateStyle: 'SQL, DMY' }]);
    } finally {
      await client.end();
    }
  });

  test('refuses a same-named check with another rule', async () => {
    const client = await freshDatabase('iopt_runner_wide_check');
    try {
      await client.query(`alter table pilot.intervention_executions drop constraint ${OPTION_CHECK}`);
      await client.query(
        `alter table pilot.intervention_executions add constraint ${OPTION_CHECK}
           check (option_demand_level is null or option_demand_level in ('A', 'B', 'C', 'D'))`,
      );
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: option_check_ready`);

      await client.query(`alter table pilot.intervention_executions drop constraint ${NOT_DELIVERED_CHECK}`);
      await client.query(`alter table pilot.intervention_executions add constraint ${NOT_DELIVERED_CHECK} check (true)`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow('not_delivered_days_check_ready');
    } finally {
      await client.end();
    }
  });

  test('refuses a same-named check left NOT VALID', async () => {
    const client = await freshDatabase('iopt_runner_not_valid');
    try {
      const definition = (await client.query(
        `select pg_get_constraintdef(oid) as def from pg_constraint where conname = $1`, [DAYS_CHECK],
      )).rows[0].def as string;
      await client.query(`alter table pilot.intervention_executions drop constraint ${DAYS_CHECK}`);
      await client.query(`alter table pilot.intervention_executions add constraint ${DAYS_CHECK} ${definition} not valid`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: session_days_check_ready`);
    } finally {
      await client.end();
    }
  });

  test('refuses a pre-existing column of another type, with a default, or NOT NULL', async () => {
    for (const [name, column, ready] of [
      ['iopt_runner_type', 'option_version bigint null', 'option_version_ready'],
      ['iopt_runner_default', "option_kind text default 'drill'", 'option_kind_ready'],
      // NOT NULL with no default (the table here has no rows), so only the NOT NULL rule can refuse it.
      ['iopt_runner_not_null', 'option_version integer not null', 'option_version_ready'],
    ] as const) {
      const client = await freshDatabase(name);
      try {
        await client.query(`alter table pilot.intervention_executions drop column ${column.split(' ')[0]}`);
        await client.query(`alter table pilot.intervention_executions add column ${column}`);
        await expect(applyRunner(client, migrationSql)).rejects.toThrow(ready);
      } finally {
        await client.end();
      }
    }
  });

  test('refuses a day list of text, and leaves it as it was', async () => {
    const client = await freshDatabase('iopt_runner_days_text');
    try {
      await client.query('alter table pilot.intervention_executions drop column delivered_session_days');
      await client.query('alter table pilot.intervention_executions add column delivered_session_days text[] null');
      // The days check compares dates, so it cannot be added over text: the run stops there, and rolls back.
      const failure = await refusal(applyRunner(client, migrationSql));
      expect(describeFailure(failure)).toMatch(/^INTERVENTION_EXECUTION_OPTION_SESSIONS_APPLY_FAILED \(SQLSTATE [0-9A-Z]{5}\)$/);
      const column = await client.query(
        `select format_type(atttypid, atttypmod) as type from pg_attribute
          where attrelid = 'pilot.intervention_executions'::regclass and attname = 'delivered_session_days'`,
      );
      expect(column.rows).toEqual([{ type: 'text[]' }]);
      expect((await client.query('select 1 from pg_constraint where conname = $1', [DAYS_CHECK])).rows).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test('refuses a result it did not produce, and words a driver failure without its text', async () => {
    const client = await freshDatabase('iopt_runner_not_ready');
    try {
      await expect(applyRunner(client, `alter table pilot.intervention_executions drop constraint ${DAYS_CHECK}`))
        .rejects.toThrow(`${NOT_READY}: session_days_check_ready`);
      // It rolled back: the check is still there.
      const still = await client.query('select 1 from pg_constraint where conname = $1', [DAYS_CHECK]);
      expect(still.rows).toHaveLength(1);
    } finally {
      await client.end();
    }
    const empty = await freshDatabase('iopt_runner_empty', 'none');
    try {
      const failure = await refusal(applyRunner(empty, migrationSql));
      expect(describeFailure(failure)).toMatch(/^INTERVENTION_EXECUTION_OPTION_SESSIONS_APPLY_FAILED \(SQLSTATE [0-9A-Z]{5}\)$/);
    } finally {
      await empty.end();
    }
  });
});
