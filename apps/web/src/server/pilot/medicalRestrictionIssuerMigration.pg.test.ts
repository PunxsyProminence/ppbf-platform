// Real PostgreSQL-backed suite for
// infra/azure/pilot_slice_postgres_medical_restriction_issuer_migration.sql
// (lane BB2-FU, PR FU-1; plan PR #2379): a fourth source for a medical
// restriction, 'usab_unsanctioned_event'.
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
// 1. Before it, the database refuses the new source; after it, the source
//    check admits exactly the four sources.
// 2. It changes no row and no other rule, and a re-run is a no-op that does
//    not wait on an ordinary write to the table.
// 3. The `all` chain re-runs P22's runner after this one on every release:
//    that re-run passes P22's readiness (which counts the check by name) and
//    leaves the four sources in place.
// 4. The runner refuses a database where it never ran, and one where the
//    check is missing, narrower, wider or not validated.
//
// Spins up the same disposable, local-only embedded Postgres the other
// migration suites use. It NEVER connects to production or staging.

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

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-medical-restriction-issuer-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const VERIFY_SCHEMA_PATH = path.resolve(__dirname, '../../../scripts/pilot-verify-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-medical-restriction-issuer-migration.mjs');
const P22_RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-medical-restrictions-migration.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_medical_restriction_issuer_migration.sql';
const P22_MIGRATION_FILE = 'pilot_slice_postgres_medical_restrictions_migration.sql';

const BEFORE = 'ppbf_test_medissuer_before';
const AFTER = 'ppbf_test_medissuer_after';
const FULL = 'ppbf_test_medissuer_full';

const ORG = 'org-medissuer';
const COACH = 'coach-medissuer';
const ADMIN = 'admin-medissuer';
const ATHLETE = 'ath-medissuer';
const TABLE = 'pilot.medical_restrictions';
const SOURCE_CHECK = 'pilot_medical_restrictions_source_check';
const NEW_SOURCE = 'usab_unsanctioned_event';
const OLD_SOURCES = ['ringside_affidavit', 'training_knockout_or_concussion', 'other'];
const FOUR_SOURCES_DEFINITION =
  "CHECK ((source = ANY (ARRAY['ringside_affidavit'::text, 'training_knockout_or_concussion'::text, 'other'::text, 'usab_unsanctioned_event'::text])))";

type Apply = (client: Client, sql: string) => Promise<void>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let p22Sql: string;
let migrationFilesInOrder: string[];
let applyMigrationTransaction: Apply;
let applyP22: Apply;
let databaseCount = 0;
let lastClone = '';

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
async function cloneOf(template: typeof BEFORE | typeof AFTER | typeof FULL): Promise<Client> {
  databaseCount += 1;
  const name = `ppbf_test_medissuer_${databaseCount}`;
  lastClone = name;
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

/** A restriction, written the way medicalRestrictions.ts records one. */
async function record(client: Client, source: string): Promise<string> {
  const id = randomUUID();
  await client.query(
    `insert into pilot.medical_restrictions
       (organization_id, restriction_id, athlete_id, source, loss_of_consciousness,
        start_date, minimum_end_date, note, recorded_by_account_id, recorded_by_role)
     values ($1, $2, $3, $4, 'none', '2026-11-01', '2026-12-01', 'seeded', $5, 'coach')`,
    [ORG, id, ATHLETE, source, COACH],
  );
  return id;
}

/** One gym, one coach, one member; a restriction of each of today's sources, one of them voided. */
async function seed(client: Client): Promise<void> {
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [ORG],
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'coach', $3, 'microsoft'), ($2, 'organization_admin', $3, 'microsoft')`,
    [COACH, ADMIN, ORG],
  );
  await client.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Restricted Athlete', '1990-01-01', '150', 'active', 'contact', true, $3, now(), now())`,
    [ORG, ATHLETE, COACH],
  );
  const ids: string[] = [];
  for (const source of OLD_SOURCES) ids.push(await record(client, source));
  await client.query(
    `update pilot.medical_restrictions
        set voided_at = clock_timestamp(), voided_by_account_id = $2, voided_by_role = 'organization_admin',
            void_reason = 'Entered against the wrong member'
      where restriction_id = $1`,
    [ids[2], ADMIN],
  );
}

async function rows(client: Client) {
  const { rows: found } = await client.query(`select to_jsonb(t) as row from ${TABLE} t order by restriction_id`);
  return found.map(({ row }) => row as Record<string, unknown>);
}

/** Columns, constraints (name, printed definition, validated), indexes and triggers, as PostgreSQL holds them. */
async function shape(client: Client) {
  const columns = await client.query(
    `select a.attname, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull,
            pg_get_expr(d.adbin, d.adrelid) as default_expr
       from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped order by a.attnum`,
    [TABLE],
  );
  // Not-null constraints (contype 'n') are left out: PostgreSQL 18 records each NOT NULL column as
  // a named constraint and earlier versions do not, and attnotnull above carries the same fact.
  const constraints = await client.query(
    `select conname, pg_get_constraintdef(oid) as def, convalidated from pg_constraint
      where conrelid = $1::regclass and contype <> 'n' order by conname`,
    [TABLE],
  );
  const indexes = await client.query(
    `select indexdef from pg_indexes where schemaname || '.' || tablename = $1 order by indexname`,
    [TABLE],
  );
  const triggers = await client.query(
    `select tgname, tgenabled from pg_trigger where tgrelid = $1::regclass and not tgisinternal order by tgname`,
    [TABLE],
  );
  return { columns: columns.rows, constraints: constraints.rows, indexes: indexes.rows, triggers: triggers.rows };
}

async function sourceCheck(client: Client) {
  const { rows: found } = await client.query(
    `select pg_get_constraintdef(oid) as def, convalidated from pg_constraint
      where conrelid = $1::regclass and conname = $2`,
    [TABLE, SOURCE_CHECK],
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
  applyP22 = (await nativeDynamicImport(pathToFileURL(P22_RUNNER_PATH).href)).applyMigrationTransaction as Apply;
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
  p22Sql = await fs.readFile(path.join(INFRA_DIR, P22_MIGRATION_FILE), 'utf8');
  migrationFilesInOrder = await listMigrationFiles(INFRA_DIR);

  // BEFORE: the base schema, then every migration ahead of this one, in the
  // workflow's order, each in its own transaction (as applyFullSchema does).
  const ahead = migrationFilesInOrder.slice(0, migrationFilesInOrder.indexOf(MIGRATION_FILE));
  await asAdmin(async (admin) => {
    await admin.query(`drop database if exists ${AFTER}`);
    await admin.query(`drop database if exists ${BEFORE}`);
    await admin.query(`drop database if exists ${FULL}`);
    await admin.query(`create database ${BEFORE}`);
    await admin.query(`create database ${FULL}`);
  });
  const before = new Client({ connectionString: connectionStringFor(BEFORE) });
  await before.connect();
  try {
    await before.query(await fs.readFile(path.join(INFRA_DIR, baseSchemaFile), 'utf8'));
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
  test('it is applied after the migration that creates the restrictions table', () => {
    const position = (file: string) => migrationFilesInOrder.indexOf(file);
    expect(position(MIGRATION_FILE)).toBeGreaterThan(-1);
    expect(position(P22_MIGRATION_FILE)).toBeGreaterThan(-1);
    expect(position(P22_MIGRATION_FILE)).toBeLessThan(position(MIGRATION_FILE));
  });

  test('the full schema every pg suite builds holds the four-source check the runner leaves', async () => {
    const full = await cloneOf(FULL);
    const after = await cloneOf(AFTER);
    try {
      await expect(readinessOnly(full)).resolves.toBeUndefined();
      // Only this migration's own rule is compared: a later migration may add others to the table.
      expect(await sourceCheck(full)).toEqual(await sourceCheck(after));
      expect(await sourceCheck(full)).toEqual([{ def: FOUR_SOURCES_DEFINITION, convalidated: true }]);
    } finally {
      await full.end();
      await after.end();
    }
  });

  test('the pre-deploy schema check (pilot-verify-schema.mjs) expects the check after the walk', async () => {
    process.env.PPBF_SCHEMA_VERIFY_SKIP_MAIN = 'true';
    const verify = await nativeDynamicImport(pathToFileURL(VERIFY_SCHEMA_PATH).href);
    const expectedObjectsFrom = verify.expectedObjectsFrom as (files: string[]) => Record<string, Set<string>>;
    // P22 names the check inside its create table, which the walk does not read as an add. The
    // drop and the add here are separate ALTER statements (one `drop constraint X, add constraint X`
    // would be read add-then-drop), so the walk ends with the check expected.
    expect(expectedObjectsFrom([path.join(INFRA_DIR, P22_MIGRATION_FILE)]).constraints.has(SOURCE_CHECK)).toBe(false);
    const walked = expectedObjectsFrom(migrationFilesInOrder.map((file) => path.join(INFRA_DIR, file)));
    expect(walked.constraints.has(SOURCE_CHECK)).toBe(true);
  });

  test('the file alters only pilot.medical_restrictions, drops only the source check, and writes no row', () => {
    // Comments and string literals (the error message, the printed definition) are prose, not statements.
    const sql = migrationSql.toLowerCase().replace(/--.*$/gm, '').replace(/'(?:[^']|'')*'/g, "''");
    expect([...sql.matchAll(/\balter\s+table\s+([\w.]+)/g)].map((match) => match[1])).toEqual([
      'pilot.medical_restrictions',
      'pilot.medical_restrictions',
    ]);
    expect([...sql.matchAll(/\bdrop\s+(\w+)\s+(\w+)/g)].map((match) => `${match[1]} ${match[2]}`)).toEqual([
      `constraint ${SOURCE_CHECK}`,
    ]);
    expect(sql).not.toMatch(/\b(truncate|delete\s+from|insert\s+into|update\s+pilot\.)/);
    expect(sql).not.toMatch(/\bnot\s+valid\b/);
    expect(sql).not.toMatch(/^\s*(begin|commit)\s*;/m);
  });
});

describe('the source check, before and after', () => {
  test('before the migration the database refuses the new source', async () => {
    const client = await cloneOf(BEFORE);
    try {
      await expect(record(client, NEW_SOURCE)).rejects.toThrow(new RegExp(SOURCE_CHECK));
    } finally {
      await client.end();
    }
  });

  test('after it the check admits exactly the four sources', async () => {
    const client = await cloneOf(AFTER);
    try {
      for (const source of [...OLD_SOURCES, NEW_SOURCE]) {
        await expect(record(client, source)).resolves.toEqual(expect.any(String));
      }
      for (const bad of ['usab', 'USAB_UNSANCTIONED_EVENT', 'usab_unsanctioned_event ', 'unsanctioned_event', 'rumour', '']) {
        await expect(record(client, bad)).rejects.toThrow(new RegExp(SOURCE_CHECK));
      }
      // The guard trigger still keeps a source fixed after insert, the new one included.
      const id = await record(client, NEW_SOURCE);
      await expect(
        client.query(`update pilot.medical_restrictions set source = 'other' where restriction_id = $1`, [id]),
      ).rejects.toThrow(/MEDICAL_RESTRICTION_FIXED_FIELDS/);
    } finally {
      await client.end();
    }
  });
});

describe('the migration changes only what it says', () => {
  test('every row and every other rule is kept; a re-run is a no-op', async () => {
    const client = await cloneOf(BEFORE);
    try {
      const rowsBefore = await rows(client);
      expect(rowsBefore).toHaveLength(3);
      const shapeBefore = await shape(client);
      expect(shapeBefore.constraints.map((c: { conname: string }) => c.conname)).toContain(SOURCE_CHECK);

      await applyMigrationTransaction(client, migrationSql);
      expect(await rows(client)).toEqual(rowsBefore);
      const shapeAfter = await shape(client);
      // The source check is the one rule that changed: same name, wider definition, validated.
      const withoutSource = (s: Awaited<ReturnType<typeof shape>>) => ({
        ...s,
        constraints: s.constraints.filter((c: { conname: string }) => c.conname !== SOURCE_CHECK),
      });
      expect(withoutSource(shapeAfter)).toEqual(withoutSource(shapeBefore));
      expect(shapeAfter.constraints.filter((c: { conname: string }) => c.conname === SOURCE_CHECK)).toEqual([
        { conname: SOURCE_CHECK, def: FOUR_SOURCES_DEFINITION, convalidated: true },
      ]);

      // The `all` chain re-runs every migration on every dispatch. A restriction recorded with the
      // new source between the two runs is kept.
      await record(client, NEW_SOURCE);
      const beforeRerun = { rows: await rows(client), shape: await shape(client) };
      await applyMigrationTransaction(client, migrationSql);
      expect({ rows: await rows(client), shape: await shape(client) }).toEqual(beforeRerun);
    } finally {
      await client.end();
    }
  });

  test('a re-run does not wait on a write to the table in progress', async () => {
    const client = await cloneOf(AFTER);
    const writer = new Client({ connectionString: connectionStringFor(lastClone) });
    await writer.connect();
    try {
      // An open transaction holding ROW EXCLUSIVE on the table, as a coach's save does, and
      // SHARE UPDATE EXCLUSIVE, as a VACUUM or ANALYZE does. An unguarded drop or add would wait here.
      await writer.query('BEGIN');
      await writer.query(`update pilot.medical_restrictions set updated_at = clock_timestamp() where organization_id = $1`, [ORG]);
      await writer.query('lock table pilot.medical_restrictions in share update exclusive mode');
      // The runner's lock_timeout is 10 s: a re-run that waited for the lock would be refused here.
      await expect(applyMigrationTransaction(client, migrationSql)).resolves.toBeUndefined();
      await writer.query('ROLLBACK');
    } finally {
      await writer.end();
      await client.end();
    }
  });

  test('a three-source check put back is widened again by a re-run', async () => {
    const client = await cloneOf(AFTER);
    try {
      await client.query(
        `alter table pilot.medical_restrictions drop constraint ${SOURCE_CHECK};
         alter table pilot.medical_restrictions add constraint ${SOURCE_CHECK}
           check (source in ('ringside_affidavit', 'training_knockout_or_concussion', 'other'))`,
      );
      await applyMigrationTransaction(client, migrationSql);
      expect(await sourceCheck(client)).toEqual([{ def: FOUR_SOURCES_DEFINITION, convalidated: true }]);
    } finally {
      await client.end();
    }
  });

  test('a later widening under this name does not survive a re-run, so a later source is added in this file', async () => {
    const widen = `alter table pilot.medical_restrictions drop constraint ${SOURCE_CHECK};
       alter table pilot.medical_restrictions add constraint ${SOURCE_CHECK}
         check (source in ('ringside_affidavit', 'training_knockout_or_concussion', 'other', 'usab_unsanctioned_event', 'fifth_source'))`;
    const unused = await cloneOf(AFTER);
    try {
      await unused.query(widen);
      await applyMigrationTransaction(unused, migrationSql);
      expect(await sourceCheck(unused)).toEqual([{ def: FOUR_SOURCES_DEFINITION, convalidated: true }]);
    } finally {
      await unused.end();
    }
    const used = await cloneOf(AFTER);
    try {
      await used.query(widen);
      await record(used, 'fifth_source');
      await expect(applyMigrationTransaction(used, migrationSql)).rejects.toThrow(/is violated by some row/);
    } finally {
      await used.end();
    }
  });

  test('a database without the restrictions table is refused, and the transaction is rolled back', async () => {
    const client = await cloneOf(BEFORE);
    try {
      await client.query('drop table pilot.medical_restrictions cascade');
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toThrow(
        /pilot\.medical_restrictions is missing: apply the medical-restrictions migration first/,
      );
      // Rolled back, not left aborted: the connection takes the next statement outside any transaction.
      const { rows: state } = await client.query(`select now() = statement_timestamp() as outside_transaction`);
      expect(state).toEqual([{ outside_transaction: true }]);
    } finally {
      await client.end();
    }
  });
});

describe('P22 re-run after this one, as the `all` chain does on every release', () => {
  test('P22 readiness passes, the four sources stay, and a new-source row is kept', async () => {
    const client = await cloneOf(AFTER);
    try {
      await record(client, NEW_SOURCE);
      const rowsBefore = await rows(client);
      await expect(applyP22(client, p22Sql)).resolves.toBeUndefined();
      expect(await sourceCheck(client)).toEqual([{ def: FOUR_SOURCES_DEFINITION, convalidated: true }]);
      expect(await rows(client)).toEqual(rowsBefore);
      await expect(readinessOnly(client)).resolves.toBeUndefined();
      // And this one again after P22: still a no-op.
      await expect(applyMigrationTransaction(client, migrationSql)).resolves.toBeUndefined();
      expect(await rows(client)).toEqual(rowsBefore);
    } finally {
      await client.end();
    }
  });
});

describe('the runner refuses a database that does not hold the four-source check', () => {
  test('a database where it never ran', async () => {
    const client = await cloneOf(BEFORE);
    try {
      await expect(readinessOnly(client)).rejects.toThrow(/^MEDICAL_RESTRICTION_ISSUER_NOT_READY: source_check_ready$/);
    } finally {
      await client.end();
    }
  });

  const loosened: Array<[string, string]> = [
    ['the check dropped', `alter table pilot.medical_restrictions drop constraint ${SOURCE_CHECK}`],
    [
      'the check narrowed back to three',
      `alter table pilot.medical_restrictions drop constraint ${SOURCE_CHECK};
       alter table pilot.medical_restrictions add constraint ${SOURCE_CHECK}
         check (source in ('ringside_affidavit', 'training_knockout_or_concussion', 'other'))`,
    ],
    [
      // The seed holds one row per old source; the one this narrower check leaves out is removed
      // first (triggers off, as only a test may), so the narrowed check can validate.
      'the check narrowed to three that keep the new source',
      `set session_replication_role = replica;
       delete from pilot.medical_restrictions where source = 'ringside_affidavit';
       set session_replication_role = origin;
       alter table pilot.medical_restrictions drop constraint ${SOURCE_CHECK};
       alter table pilot.medical_restrictions add constraint ${SOURCE_CHECK}
         check (source in ('training_knockout_or_concussion', 'other', 'usab_unsanctioned_event'))`,
    ],
    [
      'the check widened to a fifth source',
      `alter table pilot.medical_restrictions drop constraint ${SOURCE_CHECK};
       alter table pilot.medical_restrictions add constraint ${SOURCE_CHECK}
         check (source in ('ringside_affidavit', 'training_knockout_or_concussion', 'other', 'usab_unsanctioned_event', 'rumour'))`,
    ],
    [
      'the check left NOT VALID',
      `alter table pilot.medical_restrictions drop constraint ${SOURCE_CHECK};
       alter table pilot.medical_restrictions add constraint ${SOURCE_CHECK}
         check (source in ('ringside_affidavit', 'training_knockout_or_concussion', 'other', 'usab_unsanctioned_event')) not valid`,
    ],
    [
      'the check under another name',
      `alter table pilot.medical_restrictions rename constraint ${SOURCE_CHECK} to pilot_medical_restrictions_source_check_v2`,
    ],
  ];

  test.each(loosened)('%s', async (_label, loosen) => {
    const client = await cloneOf(AFTER);
    try {
      await expect(readinessOnly(client)).resolves.toBeUndefined();
      await client.query(loosen);
      await expect(readinessOnly(client)).rejects.toThrow(/^MEDICAL_RESTRICTION_ISSUER_NOT_READY: source_check_ready$/);
    } finally {
      await client.end();
    }
  });

  test('a NOT VALID check fails both halves of readiness: it prints differently and is not validated', async () => {
    // Either half refuses it alone; `convalidated` is kept as the other runners keep it.
    const client = await cloneOf(AFTER);
    try {
      await client.query(loosened.find(([label]) => label === 'the check left NOT VALID')![1]);
      expect(await sourceCheck(client)).toEqual([{ def: `${FOUR_SOURCES_DEFINITION} NOT VALID`, convalidated: false }]);
    } finally {
      await client.end();
    }
  });
});
