// Real PostgreSQL contract test for the medical-restriction request key (P3, OD-2026-11-19-009
// "Failed saves"; lane SAVEFAIL-P3): pilot_slice_postgres_medical_restriction_request_key_migration.sql,
// its runner, and recordMedicalRestriction (medicalRestrictions.ts) on top of it.
//
// What needs a real database to prove:
//
// THE MIGRATION AND ITS RUNNER (the athleteInjuryRequestKey.pg.test.ts cases, on this table).
// A key names at most one restriction in a gym, and the same key in another gym is a different
// key; restrictions recorded without a key are unlimited; a key is refused blank, all spaces or
// over 200 characters, and 200 is kept as sent; a restriction recorded before the migration keeps
// NULL; the file holds nothing destructive, and a re-run leaves its check as it is; the runner's
// readiness check refuses a result it did not produce.
//
// THE MODULE. A second send of one key by the same recorder, about the same athlete, with every
// recorded field the same, is answered with the restriction the first send recorded (replayed),
// as it stands now: one row and one audit row -- also when two sends of a new key race, where the
// unique index decides and the loser's transaction, audit row included, rolls back. The same key
// with any field changed, or from another recorder, is refused (409,
// MEDICAL_RESTRICTION_REQUEST_KEY_REUSED) and writes nothing. A different key records a new
// restriction. Without a key, every record is a new restriction, as before. The key is per gym.
//
// './db' is mocked to route into the embedded server: query/queryOne on one shared connection,
// and each withTransaction on a connection of its own with a real BEGIN/COMMIT (the
// sessionStaffNoteRequestKey.pg.test.ts pattern), so two sends of one key are two real
// transactions meeting at the index. Disposable, local-only embedded Postgres; it NEVER connects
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

/* ts-jest compiles a plain `await import()` down to require(), which cannot
   load an ES module here. Building it through Function keeps a real dynamic
   import in the emitted code, honored under --experimental-vm-modules. */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let activeClient: Client | null = null;
let activeConnectionString: string | null = null;

/**
 * THE RACE. While set, every transaction waits here until `parties` sends have reached it, so each
 * send has already looked its key up and found nothing before any of them writes: the unique index,
 * not the lookup, decides which one lands. It opens anyway after a few seconds, so a send that
 * never arrives fails the test's own assertion instead of hanging it.
 */
interface WriteGate {
  parties: number;
  arrived: number;
  open: () => void;
  opened: Promise<void>;
}
let writeGate: WriteGate | null = null;

jest.mock('./db', () => ({
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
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
      await own.query('BEGIN');
      try {
        const result = await fn({ query: (text: string, values: unknown[]) => own.query(text, values) });
        await own.query('COMMIT');
        return result;
      } catch (error) {
        await own.query('ROLLBACK').catch(() => {});
        throw error;
      }
    } finally {
      await own.end();
    }
  }),
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows[0] ?? null;
  }),
}));

import { type RecordedMedicalRestriction, recordMedicalRestriction } from './medicalRestrictions';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-medical-restriction-request-key-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-medical-restriction-request-key-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_medical_restriction_request_key_migration.sql';
const INDEX = 'pilot_medical_restrictions_one_per_request_key';
const CHECK = 'pilot_medical_restrictions_request_key_check';
const NOT_READY = 'MEDICAL_RESTRICTION_REQUEST_KEY_NOT_READY';
const REUSED = 'MEDICAL_RESTRICTION_REQUEST_KEY_REUSED';

const TEMPLATE_DB = 'mrkey_template';
const MODULE_DB = 'mrkey_module';

// The fixture: two gyms, each with a coach and an athlete.
const ORG = 'org-mrkey';
const OTHER_ORG = 'org-mrkey-other';
const COACH = 'acct-mrkey-coach';
const OTHER_COACH = 'acct-mrkey-other-coach';
const ATHLETE = 'ath-mrkey-1';
/** Sparring incidents of the gym, for a restriction to name: one that is not the gym's is not kept. */
const INCIDENT = [1, 2, 3, 4].map((n) => `5a6f0000-0000-4000-8000-00000000000${n}`);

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
      await client.query(
        `insert into pilot.athletes
           (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
            coach_id, created_at, updated_at)
         values ($1, $2, 'Key Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
        [org, ATHLETE, coach],
      );
    }
    await client.query(
      `insert into pilot.sparring_exposure
         (organization_id, exposure_id, athlete_id, segment_number, sparring_type, time_under_impact_sec,
          coach_observed_intensity, coach_observed_head_contact, supervising_coach_account_id, session_date)
       values ($1, 'exp-mrkey', $2, 1, 'hard', 60, 'light', 'none', $3, '2026-10-01')`,
      [ORG, ATHLETE, COACH],
    );
    await client.query(
      `insert into pilot.sparring_incidents
         (organization_id, incident_id, exposure_id, incident_type, involved, recorded_by_account_id, recorded_by_role)
       select $1, id, 'exp-mrkey', 'H2_knockdown_or_count', 'athlete', $2, 'coach' from unnest($3::uuid[]) id`,
      [ORG, COACH, INCIDENT],
    );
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

/** Inserts one restriction row directly, with the given key (or none). */
async function insertRestriction(client: Client, org: string, requestKey: string | null): Promise<string> {
  const restrictionId = randomUUID();
  const coach = org === ORG ? COACH : OTHER_COACH;
  await client.query(
    `insert into pilot.medical_restrictions
       (organization_id, restriction_id, athlete_id, source, loss_of_consciousness, start_date,
        minimum_end_date, recorded_by_account_id, recorded_by_role, request_key)
     values ($1, $2, $3, 'other', 'none', '2026-10-01', '2026-10-30', $4, 'coach', $5)`,
    [org, restrictionId, ATHLETE, coach, requestKey],
  );
  return restrictionId;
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

describe('medical restriction request key migration', () => {
  test('a key names at most one restriction in a gym; re-applying through the runner keeps it so', async () => {
    const client = await freshDatabase('mrkey_one_per_gym');
    try {
      const key = randomUUID();
      const first = await insertRestriction(client, ORG, key);
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);

      const second = await dbRefusal(insertRestriction(client, ORG, key));
      expect(second.code).toBe('23505');
      expect(second.constraint).toBe(INDEX);

      const rows = await client.query(
        'select restriction_id::text from pilot.medical_restrictions where organization_id = $1 and request_key = $2',
        [ORG, key],
      );
      expect(rows.rows).toEqual([{ restriction_id: first }]);
    } finally {
      await client.end();
    }
  });

  test('the same key in another gym is a different key; restrictions without a key are unlimited', async () => {
    const client = await freshDatabase('mrkey_other_gym');
    try {
      const key = randomUUID();
      await insertRestriction(client, ORG, key);
      await insertRestriction(client, OTHER_ORG, key);
      await insertRestriction(client, ORG, null);
      await insertRestriction(client, ORG, null);
      const keyed = await client.query('select count(*)::int as n from pilot.medical_restrictions where request_key = $1', [key]);
      expect(keyed.rows[0].n).toBe(2);
      const unkeyed = await client.query(
        'select count(*)::int as n from pilot.medical_restrictions where organization_id = $1 and request_key is null',
        [ORG],
      );
      expect(unkeyed.rows[0].n).toBe(2);
    } finally {
      await client.end();
    }
  });

  test('a key is refused blank, all spaces, or over 200 characters; 200 is kept as sent', async () => {
    const client = await freshDatabase('mrkey_limits');
    try {
      for (const bad of ['', '   ', 'k'.repeat(201)]) {
        const refused = await dbRefusal(insertRestriction(client, ORG, bad));
        expect(refused.code).toBe('23514');
        expect(refused.constraint).toBe(CHECK);
      }
      const longest = ` ${'k'.repeat(198)} `;
      const restrictionId = await insertRestriction(client, ORG, longest);
      const row = await client.query(
        'select request_key from pilot.medical_restrictions where organization_id = $1 and restriction_id = $2',
        [ORG, restrictionId],
      );
      expect(row.rows[0].request_key).toBe(longest);
    } finally {
      await client.end();
    }
  });

  test('a restriction recorded before the migration keeps a NULL key', async () => {
    const client = await freshDatabase('mrkey_before');
    try {
      // The table as it stood before this file: the column (and with it the check and the index)
      // is not there.
      await client.query('alter table pilot.medical_restrictions drop column request_key');
      const restrictionId = randomUUID();
      await client.query(
        `insert into pilot.medical_restrictions
           (organization_id, restriction_id, athlete_id, source, loss_of_consciousness, start_date,
            minimum_end_date, recorded_by_account_id, recorded_by_role)
         values ($1, $2, $3, 'other', 'none', '2026-10-01', '2026-10-30', $4, 'coach')`,
        [ORG, restrictionId, ATHLETE, COACH],
      );

      await applyRunner(client, migrationSql);

      const row = await client.query(
        'select request_key from pilot.medical_restrictions where organization_id = $1 and restriction_id = $2',
        [ORG, restrictionId],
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
      + `and conrelid = to_regclass\\('pilot\\.medical_restrictions'\\)`,
    ));
  });

  test('a re-run leaves the check as it is; the runner refuses a same-named check with a wider rule', async () => {
    const client = await freshDatabase('mrkey_check_wide');
    try {
      const checkOid = () => client.query(
        `select oid from pg_constraint where conname = $1 and conrelid = to_regclass('pilot.medical_restrictions')`,
        [CHECK],
      );
      const before = await checkOid();
      expect(before.rows).toHaveLength(1);
      await applyRunner(client, migrationSql);
      expect((await checkOid()).rows).toEqual(before.rows);

      await client.query(`alter table pilot.medical_restrictions drop constraint ${CHECK}`);
      await client.query(
        `alter table pilot.medical_restrictions add constraint ${CHECK} check (request_key is null or length(request_key) <= 2000)`,
      );
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: check_ready`);
    } finally {
      await client.end();
    }
  });

  test('the runner refuses a same-named index that is not unique, not valid, over the key alone, or without the partial predicate', async () => {
    const client = await freshDatabase('mrkey_index');
    try {
      await client.query(`drop index pilot.${INDEX}`);
      await client.query(`create index ${INDEX} on pilot.medical_restrictions(organization_id, request_key) where request_key is not null`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: index_ready`);

      await client.query(`drop index pilot.${INDEX}`);
      await client.query(`create unique index ${INDEX} on pilot.medical_restrictions(request_key) where request_key is not null`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: index_ready`);

      await client.query(`drop index pilot.${INDEX}`);
      await client.query(`create unique index ${INDEX} on pilot.medical_restrictions(organization_id, request_key)`);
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
    const client = await freshDatabase('mrkey_column');
    try {
      await expect(
        applyRunner(client, `alter table pilot.medical_restrictions drop constraint ${CHECK}`),
      ).rejects.toThrow(`${NOT_READY}: check_ready`);

      await client.query('alter table pilot.medical_restrictions drop column request_key');
      await client.query(`alter table pilot.medical_restrictions add column request_key text not null default 'k'`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: column_ready`);

      await client.query('alter table pilot.medical_restrictions drop column request_key');
      await client.query(`alter table pilot.medical_restrictions add column request_key text default 'k'`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: column_ready`);
    } finally {
      await client.end();
    }
  });

  test('the runner refuses a result it did not produce', async () => {
    const client = await freshDatabase('mrkey_not_ready', 'none');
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
    const client = await freshDatabase('mrkey_cli');
    await client.end();
    const applied = await runCli(connectionStringFor('mrkey_cli'), 'mrkey_cli');
    expect(applied.output).toContain('PILOT MEDICAL RESTRICTION REQUEST KEY MIGRATION PASS');
    expect(applied.code).toBe(0);

    // PostgreSQL's own words here would be: database "mrkey_absent" does not exist.
    const absent = await runCli(connectionStringFor('mrkey_absent'), 'mrkey_absent');
    expect(absent).toEqual({ code: 1, output: 'PILOT MEDICAL RESTRICTION REQUEST KEY MIGRATION FAIL\nMEDICAL_RESTRICTION_REQUEST_KEY_CONNECT_FAILED (SQLSTATE 3D000)\n' });

    const elsewhere = await runCli(connectionStringFor('mrkey_cli'), 'another_database');
    expect(elsewhere).toEqual({ code: 1, output: 'PILOT MEDICAL RESTRICTION REQUEST KEY MIGRATION FAIL\nPOSTGRES_TARGET_MISMATCH\n' });
  });

  test('a refusal the runner words itself is printed as worded', async () => {
    const client = await freshDatabase('mrkey_not_ready_text', 'none');
    try {
      const refused = await applyRunner(client, 'select 1').catch((error: unknown) => error);
      expect(describeFailure(refused)).toBe('MEDICAL_RESTRICTION_REQUEST_KEY_NOT_READY: table_ready, column_ready, check_ready, index_ready');
    } finally {
      await client.end();
    }

    expect(await runCli('', 'postgres')).toEqual({
      code: 1, output: 'PILOT MEDICAL RESTRICTION REQUEST KEY MIGRATION FAIL\nMISSING_AZURE_POSTGRES_CONNECTION_STRING\n',
    });
  });

  test('a connection cut while the runner waits prints a fixed message and its SQLSTATE, no driver text or stack', async () => {
    const holder = await freshDatabase('mrkey_cut');
    const admin = new Client({ connectionString: connectionStringFor('postgres') });
    await admin.connect();
    try {
      await holder.query('begin');
      await holder.query('lock table pilot.medical_restrictions in access share mode');
      const run = runCli(connectionStringFor('mrkey_cut'), 'mrkey_cut');
      let cut = 0;
      for (let i = 0; i < 300 && cut === 0; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        cut = (await admin.query(
          `select pg_terminate_backend(pid) from pg_stat_activity
            where datname = 'mrkey_cut' and wait_event_type = 'Lock' and pid <> pg_backend_pid()`,
        )).rows.length;
      }
      expect(cut).toBe(1);
      expect(await run).toEqual({ code: 1, output: 'PILOT MEDICAL RESTRICTION REQUEST KEY MIGRATION FAIL\nMEDICAL_RESTRICTION_REQUEST_KEY_APPLY_FAILED (SQLSTATE 57P01)\n' });
    } finally {
      await admin.end();
      await holder.end();
    }
  });

  test('a failure this runner did not word is never printed in its own words', () => {
    const withCode = (code: unknown) => Object.assign(new Error('postgres://user:secret@host/db refused'), { code });
    expect(describeFailure(withCode('42501'))).toBe('MEDICAL_RESTRICTION_REQUEST_KEY_APPLY_FAILED (SQLSTATE 42501)');
    for (const code of ['EPIPE', 'ECONNREFUSED', '42501 secret', '425011', 'x42501', 42501, undefined]) {
      expect(describeFailure(withCode(code))).toBe('MEDICAL_RESTRICTION_REQUEST_KEY_APPLY_FAILED (no SQLSTATE)');
    }
    expect(describeFailure('postgres://user:secret@host/db')).toBe('MEDICAL_RESTRICTION_REQUEST_KEY_APPLY_FAILED (no SQLSTATE)');
  });
});

/* ------------------------------------------------------------------ the module -- */

/** One restriction entry, by the gym's coach about the fixture athlete unless told otherwise. */
function record(over: Record<string, unknown> = {}): Promise<RecordedMedicalRestriction> {
  return recordMedicalRestriction({
    organizationId: ORG,
    athleteId: ATHLETE,
    source: 'other',
    lossOfConsciousness: 'none',
    startDate: '2026-10-01',
    minimumEndDate: '2026-10-30',
    linkedIncidentId: null,
    note: 'Resting after a knockdown.',
    actorAccountId: COACH,
    actorRole: 'coach',
    ...over,
  });
}

async function rowsOfKey(org: string, key: string): Promise<string[]> {
  const rows = await moduleClient.query<{ restriction_id: string }>(
    'select restriction_id::text from pilot.medical_restrictions where organization_id = $1 and request_key = $2',
    [org, key],
  );
  return rows.rows.map((r) => r.restriction_id);
}

async function countFor(org: string): Promise<number> {
  const rows = await moduleClient.query<{ n: number }>(
    'select count(*)::int as n from pilot.medical_restrictions where organization_id = $1',
    [org],
  );
  return rows.rows[0].n;
}

/** The audit rows a restriction has, in the gym. */
async function auditRowsFor(org: string, restrictionId: string): Promise<Array<{ event_type: string; action: string }>> {
  const rows = await moduleClient.query<{ event_type: string; action: string }>(
    `select event_type, details->>'action' as action from pilot.audit_events
      where organization_id = $1 and entity_type = 'medical_restriction' and entity_id = $2
      order by created_at, event_type`,
    [org, restrictionId],
  );
  return rows.rows;
}

async function auditCountFor(org: string): Promise<number> {
  const rows = await moduleClient.query<{ n: number }>(
    `select count(*)::int as n from pilot.audit_events where organization_id = $1 and entity_type = 'medical_restriction'`,
    [org],
  );
  return rows.rows[0].n;
}

async function refusalOf(promise: Promise<unknown>): Promise<{ status?: number; code?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as { status?: number; code?: string };
  }
  throw new Error('expected the record to be refused');
}

describe('recordMedicalRestriction with a request key', () => {
  test('the same key twice records one restriction and one audit row, and the second send is answered with the first', async () => {
    const key = randomUUID();
    const first = await record({ requestKey: key });
    expect(first.replayed).toBeUndefined();
    const audits = await auditCountFor(ORG);
    const second = await record({ requestKey: key });
    expect(second.replayed).toBe(true);
    expect(second.restriction_id).toBe(first.restriction_id);
    expect({ ...second, replayed: undefined }).toEqual({ ...first, replayed: undefined });
    expect(await rowsOfKey(ORG, key)).toEqual([first.restriction_id]);
    expect(await auditCountFor(ORG)).toBe(audits);
    expect(await auditRowsFor(ORG, first.restriction_id)).toEqual([{ event_type: 'create', action: 'record' }]);
  });

  test('a different key records a new restriction, and each key names its own', async () => {
    const before = await countFor(ORG);
    const keyA = randomUUID();
    const keyB = randomUUID();
    const a = await record({ requestKey: keyA });
    const b = await record({ requestKey: keyB });
    expect(b.restriction_id).not.toBe(a.restriction_id);
    expect(b.replayed).toBeUndefined();
    expect(await countFor(ORG)).toBe(before + 2);
    expect(await rowsOfKey(ORG, keyA)).toEqual([a.restriction_id]);
    expect(await rowsOfKey(ORG, keyB)).toEqual([b.restriction_id]);
  });

  test('without a key, every record is a new restriction, as before', async () => {
    const before = await countFor(ORG);
    const a = await record();
    const b = await record();
    expect(b.restriction_id).not.toBe(a.restriction_id);
    expect(await countFor(ORG)).toBe(before + 2);
  });

  test('an incident link and no note: the same key twice is one restriction', async () => {
    const key = randomUUID();
    const full = { requestKey: key, linkedIncidentId: INCIDENT[0], note: '', lossOfConsciousness: 'under_1_min' };
    const first = await record(full);
    const second = await record(full);
    expect(second.replayed).toBe(true);
    expect(second.restriction_id).toBe(first.restriction_id);
    expect(await rowsOfKey(ORG, key)).toEqual([first.restriction_id]);
    expect([first.linked_incident_id, second.linked_incident_id]).toEqual([INCIDENT[0], INCIDENT[0]]);
  });

  test('an incident id typed in capitals is the gym\'s incident: kept, and the same key again, in capitals or not, is one restriction', async () => {
    const key = randomUUID();
    const inCapitals = INCIDENT[0].toUpperCase();
    expect(inCapitals).not.toBe(INCIDENT[0]);
    const first = await record({ requestKey: key, linkedIncidentId: inCapitals });
    expect(first.linked_incident_id).toBe(INCIDENT[0]);
    for (const again of [inCapitals, INCIDENT[0]]) {
      expect(await record({ requestKey: key, linkedIncidentId: again })).toMatchObject({ replayed: true, restriction_id: first.restriction_id, linked_incident_id: INCIDENT[0] });
    }
    expect(await rowsOfKey(ORG, key)).toEqual([first.restriction_id]);
  });

  test('an incident that is not this gym\'s is not kept, and the same key twice is still one restriction', async () => {
    const key = randomUUID();
    const audits = await auditCountFor(ORG);
    const first = await record({ requestKey: key, linkedIncidentId: 'incident-nobody-holds' });
    const second = await record({ requestKey: key, linkedIncidentId: 'incident-nobody-holds' });
    expect(first.linked_incident_id).toBeNull();
    expect(second).toMatchObject({ replayed: true, restriction_id: first.restriction_id, linked_incident_id: null });
    expect(await rowsOfKey(ORG, key)).toEqual([first.restriction_id]);
    expect(await auditCountFor(ORG)).toBe(audits + 1);
  });

  test('the same key with any recorded field changed is refused and writes nothing, no audit row either', async () => {
    const key = randomUUID();
    const first = await record({ requestKey: key, linkedIncidentId: INCIDENT[1] });
    const before = await countFor(ORG);
    const audits = await auditCountFor(ORG);
    for (const changed of [
      { source: 'ringside_affidavit' },
      { lossOfConsciousness: 'unknown' },
      { startDate: '2026-10-02' },
      { minimumEndDate: '2026-10-31' },
      { linkedIncidentId: INCIDENT[2] },
      { linkedIncidentId: null },
      { note: 'Another note.' },
      { athleteId: 'ath-mrkey-unknown' },
    ]) {
      const refused = await refusalOf(record({ requestKey: key, linkedIncidentId: INCIDENT[1], ...changed }));
      expect(refused).toMatchObject({ status: 409, code: REUSED });
    }
    expect(await countFor(ORG)).toBe(before);
    expect(await auditCountFor(ORG)).toBe(audits);
    expect(await rowsOfKey(ORG, key)).toEqual([first.restriction_id]);
  });

  test('NULL against a value: a key first sent without an incident link is refused with one', async () => {
    const key = randomUUID();
    const first = await record({ requestKey: key });
    const refused = await refusalOf(record({ requestKey: key, linkedIncidentId: INCIDENT[3] }));
    expect(refused).toMatchObject({ status: 409, code: REUSED });
    expect(await rowsOfKey(ORG, key)).toEqual([first.restriction_id]);
  });

  test('the same key from another recorder is refused and writes nothing', async () => {
    const key = randomUUID();
    await record({ requestKey: key });
    const before = await countFor(ORG);
    const refused = await refusalOf(record({ requestKey: key, actorAccountId: 'acct-someone-else', actorRole: 'organization_admin' }));
    expect(refused).toMatchObject({ status: 409, code: REUSED });
    expect(await countFor(ORG)).toBe(before);
  });

  test('a release recorded since does not change the entry: the restriction is answered as it stands now', async () => {
    const key = randomUUID();
    const first = await record({ requestKey: key });
    await moduleClient.query(
      `update pilot.medical_restrictions
          set release_signed_on = '2026-10-20', release_recorded_by_account_id = $3,
              release_recorded_by_role = 'coach', release_recorded_at = clock_timestamp()
        where organization_id = $1 and restriction_id = $2`,
      [ORG, first.restriction_id, COACH],
    );
    const before = await countFor(ORG);
    const second = await record({ requestKey: key });
    expect(second.replayed).toBe(true);
    expect(second.restriction_id).toBe(first.restriction_id);
    expect(second.release_signed_on).toBe('2026-10-20');
    expect(await countFor(ORG)).toBe(before);
  });

  test('the key is per gym: the same key in another gym records that gym its own restriction', async () => {
    const key = randomUUID();
    const here = await record({ requestKey: key });
    const there = await record({ requestKey: key, organizationId: OTHER_ORG, actorAccountId: OTHER_COACH });
    expect(there.replayed).toBeUndefined();
    expect(there.restriction_id).not.toBe(here.restriction_id);
    expect(await rowsOfKey(OTHER_ORG, key)).toEqual([there.restriction_id]);
    expect(await rowsOfKey(ORG, key)).toEqual([here.restriction_id]);
  });

  test('two sends of one new key at once record one restriction and one audit row; both are answered with it', async () => {
    const key = randomUUID();
    let open!: () => void;
    const opened = new Promise<void>((resolve) => { open = resolve; });
    writeGate = { parties: 2, arrived: 0, open, opened };
    const [a, b] = await Promise.all([record({ requestKey: key }), record({ requestKey: key })]);
    expect(a.restriction_id).toBe(b.restriction_id);
    expect([a.replayed, b.replayed].filter(Boolean)).toHaveLength(1);
    expect(await rowsOfKey(ORG, key)).toEqual([a.restriction_id]);
    expect(await auditRowsFor(ORG, a.restriction_id)).toEqual([{ event_type: 'create', action: 'record' }]);
  });
});
