// Real PostgreSQL contract test for the sparring-exposure request key (P3, OD-2026-11-19-009
// "Failed saves"; lane SAVEFAIL-P3): pilot_slice_postgres_sparring_exposure_request_key_migration.sql,
// its runner, and recordSparringExposure (sparringExposure.ts) on top of it.
//
// What needs a real database to prove:
//
// THE MIGRATION AND ITS RUNNER (the medicalRestrictionRequestKey.pg.test.ts cases, on this table).
// A key names at most one segment in a gym, and the same key in another gym is a different key;
// segments recorded without a key are unlimited; a key is refused blank, all spaces or over 200
// characters, and 200 is kept as sent; a segment recorded before the migration keeps NULL; the
// file holds nothing destructive, and a re-run leaves its check as it is; the runner's readiness
// check refuses a result it did not produce.
//
// THE MODULE. A second send of one key by the same supervising coach, about the same athlete, with
// every recorded field the same, is answered with the segment the first send recorded (replayed):
// one row, never the next round -- also when a medical restriction was recorded in between, and
// when two sends of a new key race, auto-numbered or with a segment number named, where the
// database decides. The same key with any field changed, or from another coach, is refused (409,
// SPARRING_EXPOSURE_REQUEST_KEY_REUSED) and writes nothing. A different key records a new segment.
// Without a key, every save is a new segment, as before. The key is per gym.
//
// './db' is mocked to route into the embedded server on one shared connection, except that while
// the race gate is set each insert waits there and then runs on a connection of its own, so two
// sends of one key are two real statements meeting at the indexes. Disposable, local-only embedded
// Postgres; it NEVER connects to production or staging.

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

/* ts-jest compiles a plain `await import()` down to require(), which cannot
   load an ES module here. Building it through Function keeps a real dynamic
   import in the emitted code, honored under --experimental-vm-modules. */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let activeClient: Client | null = null;
let activeConnectionString: string | null = null;

/**
 * THE RACE. While set, every insert into pilot.sparring_exposure waits here until `parties` sends
 * have reached it, so each send has already looked its key up and found nothing (and read the same
 * next segment number) before any of them writes: the indexes, not the lookup, decide which one
 * lands. It opens anyway after a few seconds, so a send that never arrives fails the test's own
 * assertion instead of hanging it.
 */
interface WriteGate {
  parties: number;
  arrived: number;
  open: () => void;
  opened: Promise<void>;
}
let writeGate: WriteGate | null = null;

async function onOwnConnection(text: string, params: unknown[]): Promise<Record<string, unknown>[]> {
  if (!activeConnectionString) throw new Error('test bug: no active embedded database');
  const gate = writeGate;
  if (gate) {
    gate.arrived += 1;
    if (gate.arrived >= gate.parties) gate.open();
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([gate.opened, new Promise<void>((resolve) => { timer = setTimeout(resolve, 5_000); })]);
    clearTimeout(timer);
  }
  const own = new Client({ connectionString: activeConnectionString });
  await own.connect();
  try {
    return (await own.query(text, params)).rows;
  } finally {
    await own.end();
  }
}

jest.mock('./db', () => {
  const run = async (text: string, params: unknown[]) => {
    if (writeGate && /^\s*insert into pilot\.sparring_exposure\b/i.test(text)) return onOwnConnection(text, params);
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows;
  };
  return {
    query: jest.fn(async (text: string, params: unknown[] = []) => run(text, params)),
    queryOne: jest.fn(async (text: string, params: unknown[] = []) => (await run(text, params))[0] ?? null),
  };
});

import { type RecordedSparringExposure, recordSparringExposure } from './sparringExposure';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-sparring-exposure-request-key-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-sparring-exposure-request-key-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_sparring_exposure_request_key_migration.sql';
const INDEX = 'pilot_sparring_exposure_one_per_request_key';
const CHECK = 'pilot_sparring_exposure_request_key_check';
const NOT_READY = 'SPARRING_EXPOSURE_REQUEST_KEY_NOT_READY';
const REUSED = 'SPARRING_EXPOSURE_REQUEST_KEY_REUSED';

const TEMPLATE_DB = 'sekey_template';
const MODULE_DB = 'sekey_module';

// The fixture: two gyms, each with a coach and an athlete; the first gym also has a partner.
const ORG = 'org-sekey';
const OTHER_ORG = 'org-sekey-other';
const COACH = 'acct-sekey-coach';
const OTHER_COACH = 'acct-sekey-other-coach';
const SECOND_COACH = 'acct-sekey-second-coach';
const ATHLETE = 'ath-sekey-1';
const PARTNER = 'ath-sekey-partner';
const DAY = '2026-10-05';

type Apply = (client: Client, sql: string) => Promise<void>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let applyRunner: Apply;
let describeFailure: (error: unknown) => string;
let migrationSql: string;
let moduleClient: Client;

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

async function adminQuery(statements: string[]): Promise<void> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  try {
    for (const statement of statements) await admin.query(statement);
  } finally {
    await admin.end();
  }
}

async function insertAthlete(client: Client, org: string, athleteId: string, coach: string): Promise<void> {
  await client.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
        coach_id, created_at, updated_at)
     values ($1, $2, 'Key Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
    [org, athleteId, coach],
  );
}

/** The whole schema in the `all` order (this migration last), and the fixture. */
async function buildTemplate(): Promise<void> {
  await adminQuery([`drop database if exists ${TEMPLATE_DB} with (force)`, `create database ${TEMPLATE_DB}`]);
  const client = new Client({ connectionString: connectionStringFor(TEMPLATE_DB) });
  await client.connect();
  try {
    await applyFullSchema(client, { infraDir: INFRA_DIR });
    for (const [org, coach] of [[ORG, COACH], [OTHER_ORG, OTHER_COACH]]) {
      await client.query(
        `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
        [org],
      );
      await client.query(
        `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
        [coach, org],
      );
      await insertAthlete(client, org, ATHLETE, coach);
    }
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
      [SECOND_COACH, ORG],
    );
    await insertAthlete(client, ORG, PARTNER, COACH);
  } finally {
    await client.end();
  }
}

/** A database copied from the template, or an empty one. */
async function freshDatabase(name: string, schema: 'full' | 'none' = 'full'): Promise<Client> {
  await adminQuery([
    `drop database if exists ${name} with (force)`,
    schema === 'full' ? `create database ${name} template ${TEMPLATE_DB}` : `create database ${name}`,
  ]);
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

let nextSegment = 1;

/** Inserts one unlinked segment row directly, with the given key (or none). */
async function insertSegment(client: Client, org: string, requestKey: string | null): Promise<string> {
  const exposureId = randomUUID();
  const coach = org === ORG ? COACH : OTHER_COACH;
  await client.query(
    `insert into pilot.sparring_exposure
       (organization_id, exposure_id, athlete_id, segment_number, sparring_type, time_under_impact_sec,
        coach_observed_intensity, coach_observed_head_contact, supervising_coach_account_id, session_date, request_key)
     values ($1, $2, $3, $4, 'technical', 60, 'light', 'none', $5, '2026-10-01', $6)`,
    [org, exposureId, ATHLETE, nextSegment++, coach, requestKey],
  );
  return exposureId;
}

async function dbRefusal(promise: Promise<unknown>): Promise<{ code?: string; constraint?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as { code?: string; constraint?: string };
  }
  throw new Error('expected the write to be refused');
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

  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = fullSchema.applyFullSchema as typeof applyFullSchema;
  const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
  applyRunner = runner.applyMigrationTransaction as Apply;
  describeFailure = runner.describeFailure as typeof describeFailure;
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');

  await buildTemplate();
  moduleClient = await freshDatabase(MODULE_DB);
  activeClient = moduleClient;
  activeConnectionString = connectionStringFor(MODULE_DB);
});

afterEach(() => {
  writeGate = null;
});

afterAll(async () => {
  activeClient = null;
  activeConnectionString = null;
  await moduleClient?.end().catch(() => {});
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

describe('sparring exposure request key migration', () => {
  test('a key names at most one segment in a gym; re-applying through the runner keeps it so', async () => {
    const client = await freshDatabase('sekey_one_per_gym');
    try {
      const key = randomUUID();
      const first = await insertSegment(client, ORG, key);
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);

      const second = await dbRefusal(insertSegment(client, ORG, key));
      expect(second.code).toBe('23505');
      expect(second.constraint).toBe(INDEX);

      const rows = await client.query(
        'select exposure_id from pilot.sparring_exposure where organization_id = $1 and request_key = $2',
        [ORG, key],
      );
      expect(rows.rows).toEqual([{ exposure_id: first }]);
    } finally {
      await client.end();
    }
  });

  test('the same key in another gym is a different key; segments without a key are unlimited', async () => {
    const client = await freshDatabase('sekey_other_gym');
    try {
      const key = randomUUID();
      await insertSegment(client, ORG, key);
      await insertSegment(client, OTHER_ORG, key);
      await insertSegment(client, ORG, null);
      await insertSegment(client, ORG, null);
      const keyed = await client.query('select count(*)::int as n from pilot.sparring_exposure where request_key = $1', [key]);
      expect(keyed.rows[0].n).toBe(2);
      const unkeyed = await client.query(
        'select count(*)::int as n from pilot.sparring_exposure where organization_id = $1 and request_key is null',
        [ORG],
      );
      expect(unkeyed.rows[0].n).toBe(2);
    } finally {
      await client.end();
    }
  });

  test('a key is refused blank, all spaces, or over 200 characters; 200 is kept as sent', async () => {
    const client = await freshDatabase('sekey_limits');
    try {
      for (const bad of ['', '   ', 'k'.repeat(201)]) {
        const refused = await dbRefusal(insertSegment(client, ORG, bad));
        expect(refused.code).toBe('23514');
        expect(refused.constraint).toBe(CHECK);
      }
      const longest = ` ${'k'.repeat(198)} `;
      const exposureId = await insertSegment(client, ORG, longest);
      const row = await client.query(
        'select request_key from pilot.sparring_exposure where organization_id = $1 and exposure_id = $2',
        [ORG, exposureId],
      );
      expect(row.rows[0].request_key).toBe(longest);
    } finally {
      await client.end();
    }
  });

  test('a segment recorded before the migration keeps a NULL key', async () => {
    const client = await freshDatabase('sekey_before');
    try {
      // The table as it stood before this file: the column (and with it the check and the index)
      // is not there.
      await client.query('alter table pilot.sparring_exposure drop column request_key');
      const exposureId = randomUUID();
      await client.query(
        `insert into pilot.sparring_exposure
           (organization_id, exposure_id, athlete_id, segment_number, sparring_type, time_under_impact_sec,
            coach_observed_intensity, coach_observed_head_contact, supervising_coach_account_id, session_date)
         values ($1, $2, $3, 1, 'technical', 60, 'light', 'none', $4, '2026-10-01')`,
        [ORG, exposureId, ATHLETE, COACH],
      );

      await applyRunner(client, migrationSql);

      const row = await client.query(
        'select request_key from pilot.sparring_exposure where organization_id = $1 and exposure_id = $2',
        [ORG, exposureId],
      );
      expect(row.rows).toEqual([{ request_key: null }]);
    } finally {
      await client.end();
    }
  });

  test('the file holds nothing destructive and adds its check only when this table has none of that name', () => {
    const sql = migrationSql.toLowerCase().replace(/--.*$/gm, '');
    expect(sql).not.toMatch(/\bdrop\b/);
    expect(sql).not.toMatch(/\btruncate\b/);
    expect(sql).not.toMatch(/\bdelete\s+from\b/);
    expect(sql).not.toMatch(/\bupdate\s+pilot\./);
    // A re-run (the `all` chain) must not re-validate the check under an exclusive lock.
    expect(sql).toMatch(new RegExp(
      `if not exists \\(\\s*select 1 from pg_constraint\\s+where conname = '${CHECK}'\\s+`
      + `and conrelid = to_regclass\\('pilot\\.sparring_exposure'\\)`,
    ));
  });

  test('a re-run leaves the check as it is; the runner refuses a same-named check with a wider rule', async () => {
    const client = await freshDatabase('sekey_check_wide');
    try {
      const checkOid = () => client.query(
        `select oid from pg_constraint where conname = $1 and conrelid = to_regclass('pilot.sparring_exposure')`,
        [CHECK],
      );
      const before = await checkOid();
      expect(before.rows).toHaveLength(1);
      await applyRunner(client, migrationSql);
      expect((await checkOid()).rows).toEqual(before.rows);

      await client.query(`alter table pilot.sparring_exposure drop constraint ${CHECK}`);
      await client.query(
        `alter table pilot.sparring_exposure add constraint ${CHECK} check (request_key is null or length(request_key) <= 2000)`,
      );
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: check_ready`);
    } finally {
      await client.end();
    }
  });

  test('the runner refuses a same-named index that is not unique, not valid, over the key alone, or without the partial predicate', async () => {
    const client = await freshDatabase('sekey_index');
    try {
      await client.query(`drop index pilot.${INDEX}`);
      await client.query(`create index ${INDEX} on pilot.sparring_exposure(organization_id, request_key) where request_key is not null`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: index_ready`);

      await client.query(`drop index pilot.${INDEX}`);
      await client.query(`create unique index ${INDEX} on pilot.sparring_exposure(request_key) where request_key is not null`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: index_ready`);

      await client.query(`drop index pilot.${INDEX}`);
      await client.query(`create unique index ${INDEX} on pilot.sparring_exposure(organization_id, request_key)`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: index_ready`);

      // What a failed concurrent build leaves behind: the right name and definition, enforcing nothing.
      await client.query(`drop index pilot.${INDEX}`);
      await applyRunner(client, migrationSql);
      await client.query(`update pg_index set indisvalid = false where indexrelid = to_regclass('pilot.${INDEX}')`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: index_ready`);
    } finally {
      await client.end();
    }
  });

  test('the runner refuses a result without the check, and a pre-existing column that is NOT NULL or has a default', async () => {
    const client = await freshDatabase('sekey_column');
    try {
      await expect(
        applyRunner(client, `alter table pilot.sparring_exposure drop constraint ${CHECK}`),
      ).rejects.toThrow(`${NOT_READY}: check_ready`);

      await client.query('alter table pilot.sparring_exposure drop column request_key');
      await client.query(`alter table pilot.sparring_exposure add column request_key text not null default 'k'`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: column_ready`);

      await client.query('alter table pilot.sparring_exposure drop column request_key');
      await client.query(`alter table pilot.sparring_exposure add column request_key text default 'k'`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: column_ready`);
    } finally {
      await client.end();
    }
  });

  test('the runner refuses a result it did not produce', async () => {
    const client = await freshDatabase('sekey_not_ready', 'none');
    try {
      await expect(applyRunner(client, 'select 1')).rejects.toThrow(NOT_READY);
    } finally {
      await client.end();
    }
  });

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

  test('the runner applies it from the command line, and a failed connect prints a fixed message and its SQLSTATE', async () => {
    const client = await freshDatabase('sekey_cli');
    await client.end();
    const applied = await runCli(connectionStringFor('sekey_cli'), 'sekey_cli');
    expect(applied.output).toContain('PILOT SPARRING EXPOSURE REQUEST KEY MIGRATION PASS');
    expect(applied.code).toBe(0);

    // PostgreSQL's own words here would be: database "sekey_absent" does not exist.
    const absent = await runCli(connectionStringFor('sekey_absent'), 'sekey_absent');
    expect(absent).toEqual({ code: 1, output: 'PILOT SPARRING EXPOSURE REQUEST KEY MIGRATION FAIL\nSPARRING_EXPOSURE_REQUEST_KEY_CONNECT_FAILED (SQLSTATE 3D000)\n' });

    const elsewhere = await runCli(connectionStringFor('sekey_cli'), 'another_database');
    expect(elsewhere).toEqual({ code: 1, output: 'PILOT SPARRING EXPOSURE REQUEST KEY MIGRATION FAIL\nPOSTGRES_TARGET_MISMATCH\n' });
  });

  test('a refusal the runner words itself is printed as worded', async () => {
    const client = await freshDatabase('sekey_not_ready_text', 'none');
    try {
      const refused = await applyRunner(client, 'select 1').catch((error: unknown) => error);
      expect(describeFailure(refused)).toBe('SPARRING_EXPOSURE_REQUEST_KEY_NOT_READY: table_ready, column_ready, check_ready, index_ready');
    } finally {
      await client.end();
    }

    expect(await runCli('', 'postgres')).toEqual({
      code: 1, output: 'PILOT SPARRING EXPOSURE REQUEST KEY MIGRATION FAIL\nMISSING_AZURE_POSTGRES_CONNECTION_STRING\n',
    });
  });

  test('a connection cut while the runner waits prints a fixed message and its SQLSTATE, no driver text or stack', async () => {
    const holder = await freshDatabase('sekey_cut');
    const admin = new Client({ connectionString: connectionStringFor('postgres') });
    await admin.connect();
    try {
      await holder.query('begin');
      await holder.query('lock table pilot.sparring_exposure in access share mode');
      const run = runCli(connectionStringFor('sekey_cut'), 'sekey_cut');
      let cut = 0;
      for (let i = 0; i < 300 && cut === 0; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        cut = (await admin.query(
          `select pg_terminate_backend(pid) from pg_stat_activity
            where datname = 'sekey_cut' and wait_event_type = 'Lock' and pid <> pg_backend_pid()`,
        )).rows.length;
      }
      expect(cut).toBe(1);
      expect(await run).toEqual({ code: 1, output: 'PILOT SPARRING EXPOSURE REQUEST KEY MIGRATION FAIL\nSPARRING_EXPOSURE_REQUEST_KEY_APPLY_FAILED (SQLSTATE 57P01)\n' });
    } finally {
      await admin.end();
      await holder.end();
    }
  });

  test('a failure this runner did not word is never printed in its own words', () => {
    const withCode = (code: unknown) => Object.assign(new Error('postgres://user:secret@host/db refused'), { code });
    expect(describeFailure(withCode('42501'))).toBe('SPARRING_EXPOSURE_REQUEST_KEY_APPLY_FAILED (SQLSTATE 42501)');
    for (const code of ['EPIPE', 'ECONNREFUSED', '42501 secret', '425011', 'x42501', 42501, undefined]) {
      expect(describeFailure(withCode(code))).toBe('SPARRING_EXPOSURE_REQUEST_KEY_APPLY_FAILED (no SQLSTATE)');
    }
    expect(describeFailure('postgres://user:secret@host/db')).toBe('SPARRING_EXPOSURE_REQUEST_KEY_APPLY_FAILED (no SQLSTATE)');
  });
});

/* ------------------------------------------------------------------ the module -- */

/**
 * One unlinked segment entry, by the gym's coach about the fixture athlete on DAY, auto-numbered,
 * unless told otherwise -- every field the screen can send, set.
 */
function save(over: Record<string, unknown> = {}): Promise<RecordedSparringExposure> {
  return recordSparringExposure({
    organizationId: ORG,
    athleteId: ATHLETE,
    sessionDate: DAY,
    sparringType: 'technical',
    contactStage: 'light_technical',
    timeUnderImpactSec: 75,
    roundEquivalent: 2,
    partnerAthleteId: PARTNER,
    headgearWorn: true,
    gloveOz: 16,
    mouthpieceWorn: 'yes',
    coachObservedIntensity: 'light',
    coachObservedHeadContact: 'incidental',
    athletePresentation: 'normal',
    coachNote: 'Kept the hands up.',
    stoppedEarly: false,
    stopRuleId: null,
    stopReason: null,
    supervisingCoachAccountId: COACH,
    ...over,
  } as Parameters<typeof recordSparringExposure>[0]);
}

async function rowsOfKey(org: string, key: string): Promise<string[]> {
  const rows = await moduleClient.query<{ exposure_id: string }>(
    'select exposure_id from pilot.sparring_exposure where organization_id = $1 and request_key = $2',
    [org, key],
  );
  return rows.rows.map((r) => r.exposure_id);
}

async function countFor(org: string): Promise<number> {
  const rows = await moduleClient.query<{ n: number }>(
    'select count(*)::int as n from pilot.sparring_exposure where organization_id = $1',
    [org],
  );
  return rows.rows[0].n;
}

/** Every segment on a day, in round order: each its own round, never a gap or a repeat. */
async function roundsOn(org: string, day: string): Promise<number[]> {
  const rows = await moduleClient.query<{ segment_number: number }>(
    `select segment_number from pilot.sparring_exposure
      where organization_id = $1 and athlete_id = $2 and activity_id is null and session_date = $3::date
      order by segment_number`,
    [org, ATHLETE, day],
  );
  return rows.rows.map((r) => r.segment_number);
}

async function refusalOf(promise: Promise<unknown>): Promise<{ status?: number; code?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as { status?: number; code?: string };
  }
  throw new Error('expected the save to be refused');
}

function raceGate(parties: number): void {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  writeGate = { parties, arrived: 0, open, opened };
}

describe('recordSparringExposure with a request key', () => {
  test('the same key twice records one segment, and the second send is answered with the first, not as the next round', async () => {
    const day = '2026-10-06';
    const key = randomUUID();
    const first = await save({ requestKey: key, sessionDate: day });
    expect(first.replayed).toBeUndefined();
    const second = await save({ requestKey: key, sessionDate: day });
    expect(second.replayed).toBe(true);
    expect(second.exposure_id).toBe(first.exposure_id);
    expect({ ...second, replayed: undefined }).toEqual({ ...first, replayed: undefined });
    expect(await rowsOfKey(ORG, key)).toEqual([first.exposure_id]);
    expect(await roundsOn(ORG, day)).toEqual([1]);
  });

  test('a different key records a new segment as the next round, and each key names its own', async () => {
    const day = '2026-10-07';
    const keyA = randomUUID();
    const keyB = randomUUID();
    const a = await save({ requestKey: keyA, sessionDate: day });
    const b = await save({ requestKey: keyB, sessionDate: day });
    expect(b.exposure_id).not.toBe(a.exposure_id);
    expect(b.replayed).toBeUndefined();
    expect(await roundsOn(ORG, day)).toEqual([1, 2]);
    expect(await rowsOfKey(ORG, keyA)).toEqual([a.exposure_id]);
    expect(await rowsOfKey(ORG, keyB)).toEqual([b.exposure_id]);
  });

  test('without a key, every save is a new segment, as before', async () => {
    const day = '2026-10-08';
    const a = await save({ sessionDate: day });
    const b = await save({ sessionDate: day });
    expect(b.exposure_id).not.toBe(a.exposure_id);
    expect(await roundsOn(ORG, day)).toEqual([1, 2]);
  });

  test('the fewest fields the screen sends: the same key twice is one segment', async () => {
    const day = '2026-10-09';
    const key = randomUUID();
    const bare = {
      requestKey: key, sessionDate: day, contactStage: undefined, roundEquivalent: undefined, partnerAthleteId: undefined,
      headgearWorn: undefined, gloveOz: undefined, mouthpieceWorn: undefined, athletePresentation: undefined,
      coachNote: undefined, stoppedEarly: undefined,
    };
    const first = await save(bare);
    const second = await save(bare);
    expect(second.replayed).toBe(true);
    expect(second.exposure_id).toBe(first.exposure_id);
    expect(await roundsOn(ORG, day)).toEqual([1]);
  });

  test('rounds sent past two places are stored rounded, as the column holds them; the same send again is the same entry', async () => {
    const day = '2026-10-13';
    const key = randomUUID();
    // The route accepts a value within 1e-9 of whole hundredths; 0.1 + 0.2 is one.
    const first = await save({ requestKey: key, sessionDate: day, roundEquivalent: 0.1 + 0.2 });
    expect(first.round_equivalent).toBe('0.30');
    const second = await save({ requestKey: key, sessionDate: day, roundEquivalent: 0.1 + 0.2 });
    expect(second.replayed).toBe(true);
    expect(second.exposure_id).toBe(first.exposure_id);
    expect(await roundsOn(ORG, day)).toEqual([1]);
  });

  test('the same key with any recorded field changed is refused and writes nothing', async () => {
    const day = '2026-10-10';
    const key = randomUUID();
    const first = await save({ requestKey: key, sessionDate: day });
    const before = await countFor(ORG);
    for (const changed of [
      { sessionDate: '2026-10-11' },
      { sparringType: 'play' },
      { contactStage: 'none' },
      { contactStage: null },
      { timeUnderImpactSec: 76 },
      { roundEquivalent: 2.5 },
      { roundEquivalent: null },
      { partnerAthleteId: null },
      { headgearWorn: false },
      { headgearWorn: null },
      { gloveOz: 14 },
      { mouthpieceWorn: 'no' },
      { coachObservedIntensity: 'moderate' },
      { coachObservedHeadContact: 'none' },
      { athletePresentation: 'slowed' },
      { athletePresentation: null },
      { coachNote: 'Another note.' },
      { stoppedEarly: true, stopReason: 'Nose bleed' },
      { stopRuleId: 'ust_bleeding' },
      { athleteId: PARTNER, partnerAthleteId: ATHLETE },
      { segmentNumber: 2 },
    ]) {
      const refused = await refusalOf(save({ requestKey: key, sessionDate: day, ...changed }));
      expect(refused).toMatchObject({ status: 409, code: REUSED });
    }
    expect(await countFor(ORG)).toBe(before);
    expect(await rowsOfKey(ORG, key)).toEqual([first.exposure_id]);
  });

  test('a segment number named the first time is matched; the same entry auto-numbered is the same entry', async () => {
    const day = '2026-10-12';
    const key = randomUUID();
    const first = await save({ requestKey: key, sessionDate: day, segmentNumber: 3 });
    const named = await save({ requestKey: key, sessionDate: day, segmentNumber: 3 });
    const auto = await save({ requestKey: key, sessionDate: day });
    expect([named.replayed, auto.replayed]).toEqual([true, true]);
    expect([named.exposure_id, auto.exposure_id]).toEqual([first.exposure_id, first.exposure_id]);
    expect(await roundsOn(ORG, day)).toEqual([3]);
  });

  test('the same key from another coach is refused and writes nothing', async () => {
    const day = '2026-10-13';
    const key = randomUUID();
    await save({ requestKey: key, sessionDate: day });
    const before = await countFor(ORG);
    const refused = await refusalOf(save({ requestKey: key, sessionDate: day, supervisingCoachAccountId: SECOND_COACH }));
    expect(refused).toMatchObject({ status: 409, code: REUSED });
    expect(await countFor(ORG)).toBe(before);
  });

  test('a medical restriction recorded since: the segment that already saved is answered as saved; a new entry is refused by the gate', async () => {
    const day = '2026-10-14';
    const key = randomUUID();
    const gated = { requestKey: key, sessionDate: day, contactStage: 'controlled_sparring', partnerAthleteId: null };
    const first = await save(gated);
    // A restriction is never deleted; the tests after this one save only entries its gate does not
    // hold (a light technical stage).
    await moduleClient.query(
      `insert into pilot.medical_restrictions
         (organization_id, restriction_id, athlete_id, source, loss_of_consciousness, start_date,
          minimum_end_date, recorded_by_account_id, recorded_by_role)
       values ($1, $2, $3, 'other', 'none', $4::date, $4::date, $5, 'coach')`,
      [ORG, randomUUID(), ATHLETE, day, COACH],
    );
    const second = await save(gated);
    expect(second.replayed).toBe(true);
    expect(second.exposure_id).toBe(first.exposure_id);
    const refused = await refusalOf(save({ ...gated, requestKey: randomUUID() }));
    expect(refused).toMatchObject({ status: 403 });
    expect(await roundsOn(ORG, day)).toEqual([1]);
  });

  test("a deleted athlete's segment is never answered as a replay: the lookup leaves it out, and the save is refused", async () => {
    const gone = `ath-sekey-gone-${randomUUID()}`;
    await moduleClient.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
          coach_id, created_at, updated_at)
       values ($1, $2, 'Gone Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
      [ORG, gone, COACH],
    );
    const key = randomUUID();
    const first = await save({ requestKey: key, athleteId: gone, sessionDate: '2026-10-18' });
    await moduleClient.query(
      'update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2',
      [ORG, gone],
    );
    // The route refuses a deleted athlete before the module is reached; here the key's index does.
    const refused = await dbRefusal(save({ requestKey: key, athleteId: gone, sessionDate: '2026-10-18' }));
    expect(refused).toMatchObject({ code: '23505', constraint: INDEX });
    expect(await rowsOfKey(ORG, key)).toEqual([first.exposure_id]);
  });

  test('the key is per gym: the same key in another gym records that gym its own segment', async () => {
    const key = randomUUID();
    const here = await save({ requestKey: key, sessionDate: '2026-10-15' });
    const there = await save({
      requestKey: key, sessionDate: '2026-10-15', organizationId: OTHER_ORG, supervisingCoachAccountId: OTHER_COACH,
      partnerAthleteId: null,
    });
    expect(there.replayed).toBeUndefined();
    expect(there.exposure_id).not.toBe(here.exposure_id);
    expect(await rowsOfKey(OTHER_ORG, key)).toEqual([there.exposure_id]);
    expect(await rowsOfKey(ORG, key)).toEqual([here.exposure_id]);
  });

  test('two sends of one new key at once, auto-numbered: one segment, both answered with it, never two rounds', async () => {
    const day = '2026-10-16';
    const key = randomUUID();
    raceGate(2);
    const [a, b] = await Promise.all([save({ requestKey: key, sessionDate: day }), save({ requestKey: key, sessionDate: day })]);
    expect(a.exposure_id).toBe(b.exposure_id);
    expect([a.replayed, b.replayed].filter(Boolean)).toHaveLength(1);
    expect(await rowsOfKey(ORG, key)).toEqual([a.exposure_id]);
    expect(await roundsOn(ORG, day)).toEqual([1]);
  });

  test('two sends of one new key at once, with a segment number named: one segment, both answered with it', async () => {
    const day = '2026-10-17';
    const key = randomUUID();
    raceGate(2);
    const [a, b] = await Promise.all([
      save({ requestKey: key, sessionDate: day, segmentNumber: 1 }),
      save({ requestKey: key, sessionDate: day, segmentNumber: 1 }),
    ]);
    expect(a.exposure_id).toBe(b.exposure_id);
    expect([a.replayed, b.replayed].filter(Boolean)).toHaveLength(1);
    expect(await roundsOn(ORG, day)).toEqual([1]);
  });
});
