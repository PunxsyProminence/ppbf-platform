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

// The executions route as a screen calls it (slice 10): the session is the only thing stood in for.
jest.mock('./http', () => ({ ...jest.requireActual('./http'), requirePrincipal: jest.fn() }));

import { NextRequest } from 'next/server';

import { closeBody, deliveryBody, type DeliveryOption, type DeliveryRecord } from '../../../components/executionDeliveryRequest';
import { gymDayIso } from '../../lib/gymTime';
import { requirePrincipal } from './http';
import { buildEpisodes, type Episode } from './improvementEpisodes';
import { ConflictError, ValidationError } from './errors';
import {
  closeExecution,
  correctExecution,
  executionDeliveryFacts,
  getExecution,
  listExecutions,
  recordExecutionDelivery,
  recordExecutionFacts,
  type ExecutionDeliveryInput,
  type ExecutionOption,
} from './interventionExecutions';
import { FIELD_TIERS } from './privacyTiers';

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

const OTHER_ORG = 'org-iopt-other';
const OTHER_ATHLETE = 'ATH-IOPT-2';
const JAB_B: ExecutionOption = { kind: 'drill', lineage_id: 'lin-jab-ladder', version: 3, demand_level: 'B' };
const PADS: ExecutionOption = { kind: 'workout', lineage_id: 'wtp-pads', version: 1, demand_level: null };

/** This gym's library: the jab ladder at version 3 (A, B, C; since superseded) and version 4 (A and B only),
 * and the pads workout at version 1. Another gym's drill at A, B and C, and its own workout. And a second
 * athlete of this gym. */
async function seedLibrary(client: Client): Promise<void> {
  await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [OTHER_ORG]);
  for (const org of [ORG, OTHER_ORG]) {
    await client.query(
      `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
       values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`,
      [org],
    );
  }
  for (const [org, drillId, lineage, version, levels, superseded] of [
    [ORG, 'drl-jab-3', 'lin-jab-ladder', 3, ['A', 'B', 'C'], true],
    [ORG, 'drl-jab-4', 'lin-jab-ladder', 4, ['A', 'B'], false],
    [OTHER_ORG, 'drl-other-1', 'lin-other', 1, ['A', 'B', 'C'], false],
  ] as const) {
    await client.query(
      `insert into pilot.drill_library
         (organization_id, drill_id, lineage_id, version, superseded_at, name, discipline, category, difficulty,
          target_behavior, purpose, standard_setup, execution, what_good_looks_like, what_bad_looks_like, active)
       values ($1, $2, $3, $4, case when $5::boolean then now() end, 'Jab ladder ' || $2, 'boxing', 'offense',
               'intermediate', 'T.', 'P.', 'S.', 'E.', 'G.', 'B.', true)`,
      [org, drillId, lineage, version, superseded],
    );
    for (const level of levels) {
      await client.query(
        `insert into pilot.drill_scale_levels (organization_id, scale_id, drill_id, scale_level, is_starting_point, demand_description)
         values ($1, $2, $3, $4, $5, 'demand')`,
        [org, `${drillId}-${level}`, drillId, level, level === 'B'],
      );
    }
  }
  await client.query(
    `insert into pilot.workout_templates
       (organization_id, template_id, lineage_id, version, name, session_type, difficulty, age_band, active, duration_minutes, intent)
     values ($1, 'wtp-pads-1', 'wtp-pads', 1, 'Pads', 'technical', 'intermediate', 'any', true, 30, 'Pads intent'),
            ($2, 'wtp-other-1', 'wtp-other', 1, 'Pads', 'technical', 'intermediate', 'any', true, 30, 'Pads intent')`,
    [ORG, OTHER_ORG],
  );
  await client.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Second Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
    [ORG, OTHER_ATHLETE, COACH],
  );
}

async function rowVersion(client: Client, executionId: string): Promise<string> {
  return (await client.query(
    'select xmin::text as version from pilot.intervention_executions where organization_id = $1 and execution_id = $2',
    [ORG, executionId],
  )).rows[0].version as string;
}

/** The gym's today on the database's clock, read as the writer reads it (in milliseconds, whatever the DateStyle). */
async function gymToday(client: Client): Promise<string> {
  return gymDayIso(new Date((await client.query('select (extract(epoch from clock_timestamp()) * 1000)::float8 as ms')).rows[0].ms))!;
}

const dayAfter = (day: string): string => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** A save from a screen showing the record as it stands now (unless it names another version). */
async function deliver(
  client: Client,
  executionId: string,
  sent: ExecutionDeliveryInput & { athleteId?: string; expectedRowVersion?: string },
) {
  return recordExecutionDelivery({
    organizationId: ORG,
    athleteId: ATHLETE,
    executionId,
    expectedRowVersion: await rowVersion(client, executionId),
    ...sent,
  });
}

async function refusal(promise: Promise<unknown>): Promise<{ code?: string; constraint?: string; message?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as { code?: string; constraint?: string; message?: string };
  }
  throw new Error('expected the write to be refused');
}

/** The statements sent that write to the ledger: for "refused before anything was written", which the
 * table's own check (the backstop) cannot show. */
const writesSent = (sent: jest.SpyInstance): string[] => sent.mock.calls.map(([text]) => String(text))
  .filter((text) => /^\s*(insert into|update) pilot\.intervention_executions\b/.test(text));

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
      // Each column has the comment the file gives it.
      const written = Object.fromEntries([...migrationSql.matchAll(
        /comment on column pilot\.intervention_executions\.(\w+) is\s+'((?:[^']|'')*)';/g,
      )].map(([, name, text]) => [name, text.replace(/''/g, "'")]));
      const comments = await client.query(
        `select attname, col_description(attrelid, attnum) as comment from pg_attribute
          where attrelid = 'pilot.intervention_executions'::regclass and attname = any($1::text[])`,
        [COLUMNS],
      );
      expect(Object.keys(written).sort()).toEqual([...COLUMNS].sort());
      expect(Object.fromEntries(comments.rows.map((r) => [r.attname, r.comment]))).toEqual(written);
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
  test('naming neither, and with no version, carries all six onto its new version, the recorded day too; the original keeps them', async () => {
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

  test('on a table with only some of the six, a correction is refused whole instead of dropping the rest (C-01)', async () => {
    const client = await freshDatabase('iopt_correct_some_columns');
    activeClient = client;
    try {
      const id = await insertExecution(client, { ...DRILL_B, delivered_session_days: null });
      await client.query('alter table pilot.intervention_executions drop column delivered_session_days');
      const before = await everyRow(client);
      const refused = await refusal(correctExecution({
        organizationId: ORG, executionId: id, correctionReason: 'typo', notes: 'fixed', correctedByAccountId: COACH,
      }));
      expect(refused.code).toBe('42703');
      expect(await everyRow(client)).toBe(before);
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
      // Naming the days there fails whole rather than dropping them; the record is as it was.
      const before = await everyRow(client);
      const named = await refusal(correctExecution({
        organizationId: ORG, executionId: old, correctionReason: 'typo', correctedByAccountId: COACH,
        expectedRowVersion: await rowVersion(client, old), deliveredSessionDays: null,
      }));
      expect(named.code).toBe('42703');
      expect(await everyRow(client)).toBe(before);
      await expect(correctExecution({
        organizationId: ORG, executionId: old, correctionReason: 'typo', notes: 'fixed', correctedByAccountId: COACH,
      })).resolves.toMatchObject({ version: 2, notes: 'fixed', option: null, delivered_session_days: null });
    } finally {
      await client.end();
    }
  });
});

describe('not delivered, with session days', () => {
  test('a stale or closed record is told it changed, not "not delivered"', async () => {
    const client = await freshDatabase('iopt_not_delivered_stale');
    activeClient = client;
    try {
      const id = await insertExecution(client, DRILL_B);
      const stale = await rowVersion(client, id);
      await recordExecutionFacts({ organizationId: ORG, executionId: id, notes: 'a fact since' });
      const closed = await insertExecution(client, { ...DRILL_B, status: 'completed', actual_end: '2026-12-05T23:00:00Z' });
      const before = await everyRow(client);
      for (const run of [
        () => recordExecutionFacts({ organizationId: ORG, executionId: id, adherence: 'not_delivered', expectedRowVersion: stale }),
        () => closeExecution({ organizationId: ORG, executionId: id, outcome: 'completed', adherence: 'not_delivered', expectedRowVersion: stale }),
        () => recordExecutionFacts({ organizationId: ORG, executionId: closed, adherence: 'not_delivered' }),
        () => closeExecution({ organizationId: ORG, executionId: closed, outcome: 'completed', adherence: 'not_delivered' }),
      ]) {
        expect((await refusal(run())).code).toBe('INTERVENTION_RECORD_CHANGED');
      }
      expect(await everyRow(client)).toBe(before);
    } finally {
      await client.end();
    }
  });

  test('a correction, a record and a close-out are each refused in words, before anything is written', async () => {
    const client = await freshDatabase('iopt_not_delivered_writers');
    activeClient = client;
    const sent = jest.spyOn(client, 'query');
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
        sent.mockClear();
        const refused = await refusal(run());
        expect({ write, validation: refused instanceof ValidationError, message: refused.message, written: writesSent(sent) })
          .toEqual({ write, validation: true, message: NOT_DELIVERED_REFUSAL, written: [] });
        // No day dropped and no adherence changed to make it fit; no new version.
        expect(await everyRow(client)).toBe(before);
      }
      // Other adherence still records as before.
      await expect(recordExecutionFacts({ organizationId: ORG, executionId: id, adherence: 'under_delivered' }))
        .resolves.toMatchObject({ adherence: 'under_delivered', delivered_session_days: DRILL_B.delivered_session_days });
    } finally {
      sent.mockRestore();
      await client.end();
    }
  });
});

describe('the lock order', () => {
  test('each of the four writers holds the session before it locks the record', async () => {
    const client = await freshDatabase('iopt_lock_order');
    activeClient = client;
    const sent = jest.spyOn(client, 'query');
    try {
      await seedLibrary(client);
      const order: Record<string, string[]> = {};
      const writers: Array<[string, (id: string) => Promise<unknown>]> = [
        ['record', (id) => recordExecutionFacts({ organizationId: ORG, executionId: id, adherence: 'not_delivered' })],
        ['close', (id) => closeExecution({ organizationId: ORG, executionId: id, outcome: 'completed', adherence: 'not_delivered' })],
        ['correct', (id) => correctExecution({ organizationId: ORG, executionId: id, correctionReason: 'typo', correctedByAccountId: COACH })],
        ['record_delivery', (id) => deliver(client, id, { option: JAB_B })],
      ];
      for (const [write, run] of writers) {
        const id = await insertExecution(client);
        sent.mockClear();
        await run(id);
        // Each statement that takes a lock, in the order sent: the session's row, then the record's.
        order[write] = sent.mock.calls.map(([text]) => String(text))
          .map((text) => (/session_script_runs[\s\S]*for share/.test(text) ? 'session' : /for update/.test(text) ? 'record' : null))
          .filter((lock) => lock !== null) as string[];
      }
      expect(order).toEqual({
        record: ['session', 'record'], close: ['session', 'record'], correct: ['session', 'record'], record_delivery: ['session', 'record'],
      });
    } finally {
      sent.mockRestore();
      await client.end();
    }
  });
});

describe('the writer: the option, and the days it was delivered on', () => {
  test("a first save stores the option on the gym's today and the days in day order; slices 2 and 6 read them back", async () => {
    const client = await freshDatabase('iopt_writer_first');
    activeClient = client;
    try {
      await seedLibrary(client);
      const id = await insertExecution(client);
      const saved = await deliver(client, id, { option: JAB_B, deliveredSessionDays: ['2026-11-04', '2026-11-02', '2026-11-02'] });
      const today = await gymToday(client);
      expect(saved).toMatchObject({
        unchanged: false,
        item: { option: JAB_B, option_recorded_on: today, delivered_session_days: ['2026-11-02', '2026-11-02', '2026-11-04'] },
      });
      // Slice 2's RecordedOption, recordedDay and sessionDays, and slice 6's sessionDays.
      expect(executionDeliveryFacts((await getExecution(ORG, id))!)).toEqual({
        option: { kind: 'drill', lineage: 'lin-jab-ladder', version: 3, demandLevel: 'B' },
        recordedDay: today,
        sessionDays: ['2026-11-02', '2026-11-02', '2026-11-04'],
      });
      const stored = await client.query(
        `select option_recorded_on = $2::date as on_today, delivered_session_days = '{2026-11-02,2026-11-02,2026-11-04}'::date[] as days
           from pilot.intervention_executions where execution_id = $1`,
        [id, today],
      );
      expect(stored.rows).toEqual([{ on_today: true, days: true }]);
    } finally {
      await client.end();
    }
  });

  test('the same option and the same days again write nothing; more days are added, and the option keeps its day', async () => {
    const client = await freshDatabase('iopt_writer_again');
    activeClient = client;
    try {
      await seedLibrary(client);
      // Stored out of order, as PR a's fixture is: the same days in another order are the same days.
      const id = await insertExecution(client, DRILL_B);
      const version = await rowVersion(client, id);
      const before = await everyRow(client);
      for (const sent of [
        { option: JAB_B, deliveredSessionDays: ['2026-12-02', '2026-12-04', '2026-12-02'] },
        { option: { ...JAB_B } },
        { deliveredSessionDays: ['2026-12-02', '2026-12-02', '2026-12-04'] },
      ]) {
        expect(await deliver(client, id, sent)).toMatchObject({ unchanged: true, item: { option: JAB_B } });
      }
      expect({ version: await rowVersion(client, id), rows: await everyRow(client) }).toEqual({ version, rows: before });

      // Two more sessions, one of them on a day already recorded: two sessions on one day are two.
      const grown = await deliver(client, id, { option: JAB_B, deliveredSessionDays: ['2026-12-02', '2026-12-02', '2026-12-04', '2026-12-04', '2026-12-05'] });
      expect(grown).toMatchObject({
        unchanged: false,
        item: { option: JAB_B, option_recorded_on: '2026-12-01', delivered_session_days: ['2026-12-02', '2026-12-02', '2026-12-04', '2026-12-04', '2026-12-05'] },
      });
    } finally {
      await client.end();
    }
  });

  test('a stale version is refused before any list is compared; another option is refused, naming the one stored', async () => {
    const client = await freshDatabase('iopt_writer_stale');
    activeClient = client;
    try {
      await seedLibrary(client);
      const id = await insertExecution(client, DRILL_B);
      const stale = await rowVersion(client, id);
      await recordExecutionFacts({ organizationId: ORG, executionId: id, notes: 'a fact since' });
      const before = await everyRow(client);

      // The very list stored, from a screen loaded before the fact: told the record changed, not "saved".
      const old = await refusal(deliver(client, id, { expectedRowVersion: stale, deliveredSessionDays: DRILL_B.delivered_session_days }));
      expect({ conflict: old instanceof ConflictError, code: old.code }).toEqual({ conflict: true, code: 'INTERVENTION_RECORD_CHANGED' });

      const other = await refusal(deliver(client, id, { option: { ...JAB_B, demand_level: 'C' } }));
      expect({ conflict: other instanceof ConflictError, code: other.code, message: other.message }).toEqual({
        conflict: true,
        code: 'INTERVENTION_EXECUTION_OPTION_RECORDED',
        message: 'This work is recorded as drill lin-jab-ladder version 3 at B. Change it with a correction.',
      });
      // The same drill at another version is another option, not the one stored.
      const version = await refusal(deliver(client, id, { option: { ...JAB_B, version: 4 } }));
      expect({ code: version.code, message: version.message }).toEqual({
        code: 'INTERVENTION_EXECUTION_OPTION_RECORDED',
        message: 'This work is recorded as drill lin-jab-ladder version 3 at B. Change it with a correction.',
      });
      expect(await everyRow(client)).toBe(before);
    } finally {
      await client.end();
    }
  });

  test("every day recorded must stay, as many times; none after the gym's today; one before the start is allowed", async () => {
    const client = await freshDatabase('iopt_writer_days');
    activeClient = client;
    try {
      await seedLibrary(client);
      const stored = ['2026-11-12', '2026-11-12', '2026-11-14'];
      const id = await insertExecution(client, { actual_start: '2026-11-10T22:00:00Z', delivered_session_days: stored });
      const today = await gymToday(client);
      const before = await everyRow(client);
      for (const [days, code] of [
        // As long as the list stored, but one of the two sessions on the 12th is gone.
        [['2026-11-12', '2026-11-14', '2026-11-15'], 'INTERVENTION_SESSION_DAY_DROPPED'],
        [['2026-11-12', '2026-11-12'], 'INTERVENTION_SESSION_DAY_DROPPED'],
        [[...stored, dayAfter(today)], 'INTERVENTION_SESSION_DAY_IN_FUTURE'],
      ] as const) {
        const refused = await refusal(deliver(client, id, { deliveredSessionDays: [...days] }));
        expect({ days, validation: refused instanceof ValidationError, code: refused.code }).toEqual({ days, validation: true, code });
      }
      expect(await everyRow(client)).toBe(before);

      const saved = await deliver(client, id, { deliveredSessionDays: [today, ...stored, '2026-11-01'] });
      expect(saved?.item.delivered_session_days).toEqual(['2026-11-01', ...stored, today]);

      const none = await insertExecution(client);
      expect(await deliver(client, none, { deliveredSessionDays: [] })).toMatchObject({ unchanged: true, item: { delivered_session_days: null } });
    } finally {
      await client.end();
    }
  });

  test("only an option in this gym's library: a drill version at a level it has, a workout version at none", async () => {
    const client = await freshDatabase('iopt_writer_library');
    activeClient = client;
    try {
      await seedLibrary(client);
      const id = await insertExecution(client);
      const before = await everyRow(client);
      const answers = new Set<string>();
      for (const option of [
        { ...JAB_B, version: 4, demand_level: 'C' }, // version 4 has A and B only
        { kind: 'drill', lineage_id: 'lin-other', version: 1, demand_level: 'B' }, // another gym's
        { kind: 'workout', lineage_id: 'wtp-other', version: 1, demand_level: null }, // another gym's
        { kind: 'drill', lineage_id: 'lin-missing', version: 1, demand_level: 'A' },
        { ...PADS, version: 2 },
        { kind: 'workout', lineage_id: 'lin-jab-ladder', version: 3, demand_level: null }, // a drill named as a workout
      ] as ExecutionOption[]) {
        const refused = await refusal(deliver(client, id, { option }));
        expect({ option, validation: refused instanceof ValidationError }).toEqual({ option, validation: true });
        answers.add(`${refused.code}: ${refused.message}`);
      }
      // Not there and another gym's get one answer.
      expect([...answers]).toEqual(["INTERVENTION_OPTION_NOT_IN_LIBRARY: That option is not in this gym's library."]);
      expect(await everyRow(client)).toBe(before);

      expect((await deliver(client, id, { option: { ...JAB_B, version: 4, demand_level: 'A' } }))?.item.option)
        .toEqual({ kind: 'drill', lineage_id: 'lin-jab-ladder', version: 4, demand_level: 'A' });
      const workout = await insertExecution(client);
      expect((await deliver(client, workout, { option: PADS }))?.item.option).toEqual(PADS);
    } finally {
      await client.end();
    }
  });

  test('stopped work refuses a delivery, as completed work does, and is left as it was', async () => {
    const client = await freshDatabase('iopt_writer_stopped');
    activeClient = client;
    try {
      await seedLibrary(client);
      const stopped = await insertExecution(client, {
        status: 'stopped', stop_change_reason: 'the plan changed', actual_end: '2026-11-17T23:00:00Z',
      });
      const before = await everyRow(client);
      for (const sent of [{ option: JAB_B }, { deliveredSessionDays: ['2026-11-02'] }]) {
        const shut = await refusal(deliver(client, stopped, sent));
        expect({ sent, conflict: shut instanceof ConflictError, code: shut.code }).toEqual({
          sent, conflict: true, code: 'INTERVENTION_EXECUTION_CLOSED',
        });
      }
      expect(await everyRow(client)).toBe(before);
    } finally {
      await client.end();
    }
  });

  test('a delivery sets updated_at, as every other write to the record does', async () => {
    const client = await freshDatabase('iopt_writer_updated_at');
    activeClient = client;
    try {
      await seedLibrary(client);
      const id = await insertExecution(client, { created_at: '2026-11-01T12:00:00Z', updated_at: '2026-11-01T12:00:00Z' });
      const moved = async () => (await client.query(
        `select updated_at > timestamptz '2026-11-01 12:00:00+00' as moved from pilot.intervention_executions where execution_id = $1`, [id],
      )).rows[0].moved;
      await deliver(client, id, { option: JAB_B });
      expect(await moved()).toBe(true);
      await client.query(`update pilot.intervention_executions set updated_at = '2026-11-01T12:00:00Z' where execution_id = $1`, [id]);
      await deliver(client, id, { deliveredSessionDays: ['2026-11-02'] });
      expect(await moved()).toBe(true);
    } finally {
      await client.end();
    }
  });

  test("the gym's day at an evening hour, when the UTC day is already the next one", async () => {
    const client = await freshDatabase('iopt_writer_evening');
    activeClient = client;
    try {
      await seedLibrary(client);
      // 22:30 at the gym on 3 December is 03:30 on 4 December in UTC. The writers read clock_timestamp();
      // a function of that name ahead of pg_catalog on the search path stands in for the database's clock.
      await client.query('create schema iopt_clock');
      await client.query(`create function iopt_clock.clock_timestamp() returns timestamptz language sql
        as $$ select timestamptz '2026-12-04 03:30:00+00' $$`);
      await client.query('set search_path = iopt_clock, "$user", public, pg_catalog');
      expect(await gymToday(client)).toBe('2026-12-03');
      const id = await insertExecution(client);
      const ahead = await refusal(deliver(client, id, { option: JAB_B, deliveredSessionDays: ['2026-12-04'] }));
      expect(ahead.code).toBe('INTERVENTION_SESSION_DAY_IN_FUTURE');
      expect((await deliver(client, id, { option: JAB_B, deliveredSessionDays: ['2026-12-03'] }))!.item)
        .toMatchObject({ option: JAB_B, option_recorded_on: '2026-12-03', delivered_session_days: ['2026-12-03'] });
      const corrected = await correctExecution({
        organizationId: ORG, executionId: id, correctionReason: 'level', correctedByAccountId: COACH,
        expectedRowVersion: await rowVersion(client, id), option: { ...JAB_B, demand_level: 'C' },
        deliveredSessionDays: ['2026-12-03', '2026-12-03'],
      });
      expect(corrected).toMatchObject({ option_recorded_on: '2026-12-03', delivered_session_days: ['2026-12-03', '2026-12-03'] });
      const correctedAhead = await refusal(correctExecution({
        organizationId: ORG, executionId: corrected!.execution_id, correctionReason: 'day', correctedByAccountId: COACH,
        expectedRowVersion: await rowVersion(client, corrected!.execution_id), deliveredSessionDays: ['2026-12-04'],
      }));
      expect(correctedAhead.code).toBe('INTERVENTION_SESSION_DAY_IN_FUTURE');
    } finally {
      await client.end();
    }
  });

  test("another athlete's record is not found and not touched; closed work goes to a correction; corrected work changed", async () => {
    const client = await freshDatabase('iopt_writer_refusals');
    activeClient = client;
    try {
      await seedLibrary(client);
      const id = await insertExecution(client);
      const before = await everyRow(client);
      expect(await deliver(client, id, { option: JAB_B, athleteId: OTHER_ATHLETE })).toBeNull();
      expect(await everyRow(client)).toBe(before);

      const closed = await insertExecution(client, { status: 'completed', actual_end: '2026-11-17T23:00:00Z' });
      const shut = await refusal(deliver(client, closed, { option: JAB_B }));
      expect({ conflict: shut instanceof ConflictError, code: shut.code, message: shut.message }).toEqual({
        conflict: true, code: 'INTERVENTION_EXECUTION_CLOSED', message: 'This work is closed. Record its option or session days with a correction.',
      });

      await correctExecution({ organizationId: ORG, executionId: id, correctionReason: 'typo', notes: 'fixed', correctedByAccountId: COACH });
      expect((await refusal(deliver(client, id, { option: JAB_B }))).code).toBe('INTERVENTION_RECORD_CHANGED');
    } finally {
      await client.end();
    }
  });

  test('work recorded as not delivered takes an option, but no session days', async () => {
    const client = await freshDatabase('iopt_writer_not_delivered');
    activeClient = client;
    try {
      await seedLibrary(client);
      const id = await insertExecution(client, { adherence: 'not_delivered' });
      const sent = jest.spyOn(client, 'query');
      const refused = await refusal(deliver(client, id, { deliveredSessionDays: ['2026-11-02'] }));
      expect({ validation: refused instanceof ValidationError, message: refused.message, written: writesSent(sent) })
        .toEqual({ validation: true, message: NOT_DELIVERED_REFUSAL, written: [] });
      sent.mockRestore();
      expect(await deliver(client, id, { option: PADS })).toMatchObject({ unchanged: false, item: { option: PADS, delivered_session_days: null } });
    } finally {
      await client.end();
    }
  });
});

describe('a correction that names the option or the days', () => {
  const correctNaming = async (client: Client, executionId: string, named: ExecutionDeliveryInput & { adherence?: 'not_delivered' }) =>
    correctExecution({
      organizationId: ORG,
      executionId,
      correctionReason: 'the coach picked another option',
      correctedByAccountId: COACH,
      expectedRowVersion: await rowVersion(client, executionId),
      ...named,
    });

  test('needs the version it was made against', async () => {
    const client = await freshDatabase('iopt_correct_named_version');
    activeClient = client;
    try {
      await seedLibrary(client);
      const id = await insertExecution(client, DRILL_B);
      const before = await everyRow(client);
      for (const named of [{ option: JAB_B }, { option: null }, { deliveredSessionDays: null }, { deliveredSessionDays: ['2026-12-02'] }]) {
        const refused = await refusal(correctExecution({
          organizationId: ORG, executionId: id, correctionReason: 'fix', correctedByAccountId: COACH, ...named,
        }));
        expect({ named, validation: refused instanceof ValidationError, message: refused.message }).toEqual({
          named, validation: true, message: 'A correction of the option or the session days needs expected_row_version.',
        });
      }
      expect(await everyRow(client)).toBe(before);
    } finally {
      await client.end();
    }
  });

  test('left out keeps, null clears: the option as one, the days by themselves; days may be dropped', async () => {
    const client = await freshDatabase('iopt_correct_named_clear');
    activeClient = client;
    try {
      await seedLibrary(client);
      const facts = async (named: ExecutionDeliveryInput) => {
        const id = await insertExecution(client, DRILL_B);
        return executionDeliveryFacts((await correctNaming(client, id, named))!);
      };
      const drill = { kind: 'drill', lineage: 'lin-jab-ladder', version: 3, demandLevel: 'B' };
      expect(await facts({ option: null })).toEqual({ option: null, recordedDay: null, sessionDays: DRILL_B.delivered_session_days });
      expect(await facts({ deliveredSessionDays: null })).toEqual({ option: drill, recordedDay: '2026-12-01', sessionDays: [] });
      expect(await facts({ deliveredSessionDays: [] })).toEqual({ option: drill, recordedDay: '2026-12-01', sessionDays: [] });
      expect(await facts({ deliveredSessionDays: ['2026-12-04', '2026-12-02'] }))
        .toEqual({ option: drill, recordedDay: '2026-12-01', sessionDays: ['2026-12-02', '2026-12-04'] });
      const cleared = await client.query(
        `select count(*)::int as n from pilot.intervention_executions
          where status <> 'superseded' and delivered_session_days is null and option_kind is not null`,
      );
      expect(cleared.rows).toEqual([{ n: 2 }]);
    } finally {
      await client.end();
    }
  });

  test("the recorded day: the same option restated keeps it; a first or changed option, the level alone too, takes today", async () => {
    const client = await freshDatabase('iopt_correct_named_day');
    activeClient = client;
    try {
      await seedLibrary(client);
      const recorded = async (start: Record<string, unknown>, option: ExecutionOption) => {
        const id = await insertExecution(client, start);
        return (await correctNaming(client, id, { option }))!;
      };
      const today = await gymToday(client);
      expect((await recorded(DRILL_B, { ...JAB_B })).option_recorded_on).toBe('2026-12-01');
      expect(await recorded(DRILL_B, { ...JAB_B, demand_level: 'C' })).toMatchObject({ option: { ...JAB_B, demand_level: 'C' }, option_recorded_on: today });
      expect(await recorded(DRILL_B, { ...JAB_B, version: 4 })).toMatchObject({ option: { ...JAB_B, version: 4 }, option_recorded_on: today });
      expect(await recorded({}, JAB_B)).toMatchObject({ option: JAB_B, option_recorded_on: today });
      expect(await recorded(DRILL_B, PADS)).toMatchObject({ option: PADS, option_recorded_on: today, delivered_session_days: DRILL_B.delivered_session_days });

      const id = await insertExecution(client, DRILL_B);
      const before = await everyRow(client);
      for (const [named, code] of [
        [{ option: { ...JAB_B, version: 4, demand_level: 'C' } }, 'INTERVENTION_OPTION_NOT_IN_LIBRARY'],
        [{ option: { kind: 'drill', lineage_id: 'lin-other', version: 1, demand_level: 'B' } }, 'INTERVENTION_OPTION_NOT_IN_LIBRARY'],
        [{ deliveredSessionDays: [dayAfter(today)] }, 'INTERVENTION_SESSION_DAY_IN_FUTURE'],
      ] as const) {
        const refused = await refusal(correctNaming(client, id, named as ExecutionDeliveryInput));
        expect({ named, code: refused.code }).toEqual({ named, code });
      }
      expect(await everyRow(client)).toBe(before);
    } finally {
      await client.end();
    }
  });

  test("days named on work the record holds as not delivered are refused, before anything is written", async () => {
    const client = await freshDatabase('iopt_correct_named_kept_not_delivered');
    activeClient = client;
    try {
      await seedLibrary(client);
      // The correction does not name adherence: it keeps the record's not delivered, and that is what is judged.
      const id = await insertExecution(client, { adherence: 'not_delivered' });
      const sent = jest.spyOn(client, 'query');
      try {
        const refused = await refusal(correctNaming(client, id, { deliveredSessionDays: ['2026-11-02'] }));
        expect({ validation: refused instanceof ValidationError, message: refused.message, written: writesSent(sent) })
          .toEqual({ validation: true, message: NOT_DELIVERED_REFUSAL, written: [] });
      } finally {
        sent.mockRestore();
      }
    } finally {
      await client.end();
    }
  });

  test('to not delivered: refused while days stay, and stands with the days cleared in the same correction', async () => {
    const client = await freshDatabase('iopt_correct_named_not_delivered');
    activeClient = client;
    try {
      await seedLibrary(client);
      const id = await insertExecution(client, DRILL_B);
      const refused = await refusal(correctNaming(client, id, { adherence: 'not_delivered', option: JAB_B }));
      expect(refused.message).toBe(NOT_DELIVERED_REFUSAL);
      expect(await correctNaming(client, id, { adherence: 'not_delivered', deliveredSessionDays: null }))
        .toMatchObject({ adherence: 'not_delivered', delivered_session_days: null, option: JAB_B, option_recorded_on: '2026-12-01' });
    } finally {
      await client.end();
    }
  });
});

describe('dates, words and the privacy list', () => {
  test('reads and writes the same under DateStyle SQL, DMY and a far time zone', async () => {
    const client = await freshDatabase('iopt_writer_datestyle');
    activeClient = client;
    try {
      await seedLibrary(client);
      await client.query(`set datestyle = 'SQL, DMY'`);
      await client.query(`set timezone = 'Pacific/Kiritimati'`);
      const id = await insertExecution(client);
      const today = await gymToday(client);
      const saved = await deliver(client, id, { option: JAB_B, deliveredSessionDays: ['2026-11-04', '2026-11-02'] });
      expect(saved?.item).toMatchObject({ option_recorded_on: today, delivered_session_days: ['2026-11-02', '2026-11-04'] });
      // The list under the lock reads the stored days in ISO too: the same list again changes nothing.
      expect(await deliver(client, id, { deliveredSessionDays: ['2026-11-02', '2026-11-04'] })).toMatchObject({ unchanged: true });
      const [listed] = await listExecutions(ORG, ATHLETE);
      expect(executionDeliveryFacts(listed)).toEqual(executionDeliveryFacts(saved!.item));
      const restated = await correctExecution({
        organizationId: ORG, executionId: id, correctionReason: 'restated', correctedByAccountId: COACH,
        expectedRowVersion: await rowVersion(client, id), option: JAB_B, deliveredSessionDays: ['2026-11-04', '2026-11-02', '2026-11-03'],
      });
      expect(restated).toMatchObject({ option_recorded_on: today, delivered_session_days: ['2026-11-02', '2026-11-03', '2026-11-04'] });
      await client.query(`set datestyle = 'ISO, MDY'`);
      const stored = await client.query(
        `select option_recorded_on::text as day, delivered_session_days::text as days from pilot.intervention_executions
          where status <> 'superseded'`,
      );
      expect(stored.rows).toEqual([{ day: today, days: '{2026-11-02,2026-11-03,2026-11-04}' }]);
    } finally {
      await client.end();
    }
  });

  test('another check that fails is answered in its own words, or not at all, never as "not delivered"', async () => {
    const client = await freshDatabase('iopt_writer_other_check');
    activeClient = client;
    try {
      const id = await insertExecution(client, { actual_start: '2026-11-10T22:00:00Z', delivered_session_days: ['2026-11-12'] });
      const before = await everyRow(client);
      const deviations = await refusal(closeExecution({
        organizationId: ORG, executionId: id, outcome: 'completed', adherence: 'delivered_with_deviations', deviations: '',
      }));
      expect({ validation: deviations instanceof ValidationError, code: deviations.code, constraint: deviations.constraint })
        .toEqual({ validation: false, code: '23514', constraint: 'pilot_intervention_executions_deviations_check' });
      const interval = await refusal(closeExecution({
        organizationId: ORG, executionId: id, outcome: 'completed', actualEnd: '2026-11-09T22:00:00Z',
      }));
      expect({ validation: interval instanceof ValidationError, message: interval.message })
        .toEqual({ validation: true, message: 'The start time must not be after the recorded end.' });
      expect(await everyRow(client)).toBe(before);
    } finally {
      await client.end();
    }
  });

  test('the privacy list holds exactly the six columns the migration adds, each at the organization tier', async () => {
    const client = await freshDatabase('iopt_privacy_columns');
    try {
      const columns = async () => (await client.query(
        `select attname from pg_attribute where attrelid = 'pilot.intervention_executions'::regclass
           and attnum > 0 and not attisdropped`,
      )).rows.map((row) => row.attname as string);
      const all = await columns();
      await withoutTheMigration(client);
      const without = new Set(await columns());
      const added = all.filter((name) => !without.has(name)).sort();
      expect(added).toEqual([...COLUMNS].sort());

      const listed = Object.entries(FIELD_TIERS).filter(([key]) => key.startsWith('intervention_executions.'));
      // Every listed field of the table is a column of it.
      expect(listed.map(([key]) => key.split('.')[1]).filter((name) => !all.includes(name))).toEqual([]);
      const entry = FIELD_TIERS['intervention_executions.delivered_session_days'];
      expect(entry?.tier).toBe('organization');
      expect(listed.filter(([, tier]) => tier === entry).map(([key]) => key.split('.')[1]).sort()).toEqual(added);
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
      expect(waited).toBeLessThan(14_000);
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
      ['iopt_runner_recorded_type', 'option_recorded_on timestamptz null', 'option_recorded_on_ready'],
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

describe("The Work's own requests, through the route, read by slice 2 (slice 10)", () => {
  // Slice 2's golden energy readings (strict-chosen-after-sessions): five before the sessions of 21 and 23 April, five after.
  const READINGS = [['04-12', 2], ['04-13', 2], ['04-14', 3], ['04-15', 2], ['04-16', 3], ['04-24', 4], ['04-25', 4], ['04-26', 3], ['04-27', 4], ['04-28', 5]]
    .map(([day, value]) => ({ day: `2026-${day}`, value: value as number, observers: null }));
  const JAB_4_B: DeliveryOption = { kind: 'drill', lineage_id: 'lin-jab-ladder', version: 4, demand_level: 'B' };
  const SESSIONS = ['2026-04-21', '2026-04-23'];
  const FACTS = { outcome: 'completed', trained_context: 'unknown', deviations: '', deviation_reason: '', stop_change_reason: '', notes: '' };

  test('the option alone on an earlier day, the days later, the close-out as delivered: usable; on the first session day, or at unknown, not', async () => {
    const client = await freshDatabase('iopt_screen_requests');
    activeClient = client;
    try {
      await seedLibrary(client);
      // The database's clock, set for each request (the evening test's stand-in, read from a table).
      await client.query('create schema iopt_clock');
      await client.query('create table iopt_clock.at (t timestamptz not null)');
      await client.query(`insert into iopt_clock.at values (now())`);
      await client.query('create function iopt_clock.clock_timestamp() returns timestamptz language sql stable as $$ select t from iopt_clock.at $$');
      await client.query('set search_path = iopt_clock, "$user", public, pg_catalog');
      const onDay = async (day: string) => {
        await client.query('update iopt_clock.at set t = $1', [`${day} 16:00:00+00`]);
        expect(await gymToday(client)).toBe(day);
      };
      (requirePrincipal as jest.Mock).mockResolvedValue({
        accountId: COACH, role: 'coach', organizationId: ORG, athleteId: null, sessionToken: 'token-iopt', authProvider: 'microsoft',
      });
      const route = await import('@/app/api/pilot/coach/intervention-executions/route');
      const URL = 'http://localhost/api/pilot/coach/intervention-executions';
      const record = async (id: string) => {
        const { items } = await (await route.GET(new NextRequest(`${URL}?athlete_id=${ATHLETE}`))).json() as { items: Array<DeliveryRecord & Record<string, unknown>> };
        return items.find((item) => item.execution_id === id)!;
      };
      const send = async (body: object) => {
        const response = await route.PATCH(new NextRequest(URL, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
        expect(response.status).toBe(200);
      };

      /** Work started on 11 April, its drill picked on `pickedOn`, its sessions recorded on the 23rd, then closed. */
      const episode = async (pickedOn: string, adherence: string): Promise<Episode> => {
        const id = await insertExecution(client, { actual_start: '2026-04-11T16:00:00Z' });
        await onDay(pickedOn);
        await send(deliveryBody(await record(id), JAB_4_B, [])!);
        await onDay('2026-04-23');
        const picked = await record(id);
        expect(picked).toMatchObject({ option: JAB_4_B, option_recorded_on: pickedOn, delivered_session_days: null });
        await send(deliveryBody(picked, null, SESSIONS)!);
        const delivered = await record(id);
        await send(closeBody(id, delivered.row_version, { ...FACTS, adherence }, { sessions: 2 }, {}));
        const closed = await record(id);
        expect(closed).toMatchObject({ status: 'completed', adherence, option: JAB_4_B, option_recorded_on: pickedOn, delivered_session_days: SESSIONS });
        const execution = {
          id, adherence: closed.adherence as never, startDay: gymDayIso(closed.actual_start as string), acceptance: null, confounded: false,
          ...executionDeliveryFacts(closed as never),
        };
        const read = buildEpisodes({
          target: { kind: 'energy', better: 'increase', chosenDay: null, askDays: [], trigger: null },
          readings: READINGS, executions: [execution], splitSessions: [], allDisputedSessions: [],
        }, { rule2: { version: 'strict' }, afterWithinDays: null });
        return read.episodes[0];
      };

      expect(await episode('2026-04-11', 'delivered_as_planned')).toMatchObject({ usable: true, reasons: [], sessions: 2, before: [0, 1, 2, 3, 4], after: [5, 6, 7, 8, 9] });
      // The two that show the test turns on the day and the adherence: picked on the first session's day, nothing before
      // counts (rule 2, strict); left at unknown, it was not delivered (improvementEpisodes.ts DELIVERED_ADHERENCE).
      expect(await episode('2026-04-21', 'delivered_as_planned')).toMatchObject({ usable: false, reasons: ['TOO_FEW_BEFORE'] });
      expect(await episode('2026-04-11', 'unknown')).toMatchObject({ usable: false, reasons: ['NOT_DELIVERED'] });
    } finally {
      await client.end();
    }
  });

  // Overwatch 8258238934: a save whose answer was lost may land after the list read just after it.
  test('a form opened before the save landed is refused by its version, also when the save lands late; a form opened after it lists that day', async () => {
    const client = await freshDatabase('iopt_screen_versions');
    activeClient = client;
    try {
      await seedLibrary(client);
      (requirePrincipal as jest.Mock).mockResolvedValue({
        accountId: COACH, role: 'coach', organizationId: ORG, athleteId: null, sessionToken: 'token-iopt', authProvider: 'microsoft',
      });
      const route = await import('@/app/api/pilot/coach/intervention-executions/route');
      const URL = 'http://localhost/api/pilot/coach/intervention-executions';
      const record = async (id: string) => {
        const { items } = await (await route.GET(new NextRequest(`${URL}?athlete_id=${ATHLETE}`))).json() as { items: DeliveryRecord[] };
        return items.find((item) => item.execution_id === id)!;
      };
      const send = async (body: object) => {
        const response = await route.PATCH(new NextRequest(URL, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
        return { status: response.status, code: ((await response.json()) as { code?: string }).code };
      };
      const JAB_4_B: DeliveryOption = { kind: 'drill', lineage_id: 'lin-jab-ladder', version: 4, demand_level: 'B' };
      const today = await gymToday(client);
      const id = await insertExecution(client);

      // Both forms open on the same read; the first one's save lands (its answer lost on the way), late or not.
      const read = await record(id);
      expect(await send(deliveryBody(read, JAB_4_B, [today])!)).toEqual({ status: 200, code: undefined });
      const landed = await everyRow(client);
      // The form opened before it landed, sending the same again or only the day: refused by its version, never doubled.
      for (const body of [deliveryBody(read, JAB_4_B, [today])!, deliveryBody(read, null, [today])!]) {
        expect(await send(body)).toEqual({ status: 409, code: 'INTERVENTION_RECORD_CHANGED' });
      }
      expect(await everyRow(client)).toBe(landed);

      // A form opened after it landed lists that day and adds to it: a second session on the same day.
      const after = await record(id);
      expect(after).toMatchObject({ option: JAB_4_B, delivered_session_days: [today] });
      const next = deliveryBody(after, null, [today])!;
      expect(next).toMatchObject({ expected_row_version: after.row_version, delivered_session_days: [today, today] });
      expect(next.expected_row_version).not.toBe(read.row_version);
      expect(await send(next)).toEqual({ status: 200, code: undefined });
      expect(await record(id)).toMatchObject({ option: JAB_4_B, delivered_session_days: [today, today] });
    } finally {
      await client.end();
    }
  });
});
