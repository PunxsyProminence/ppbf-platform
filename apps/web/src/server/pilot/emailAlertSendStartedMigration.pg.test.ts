// Real PostgreSQL-backed suite for
// infra/azure/pilot_slice_postgres_email_alert_send_started_migration.sql (lane
// HALFSAVE-1, PR c, REVIEW-3P 19F-F1; OVERWATCH GO on #2680): claim before
// send for the email alert -- send_started_at on pilot.email_alert_sends, a
// sixth status `unsure`, and a queued row carries no stamp.
//
// THE MIGRATION IS TESTED ON THE SCHEMA IT WILL MEET: `before` is the base
// schema plus every migration ahead of this one in the apply workflow's own
// order (scripts/lib/full-schema.mjs); the migration is then applied THROUGH
// ITS RUNNER, so the runner's readiness gate (read under a pg_catalog
// search_path) is exercised too. A third database is built by applyFullSchema,
// the path every other pg suite takes, to show the `all` list carries it.
//
// What needs a real database to prove:
// 1. After it: the nullable stamp, `unsure` allowed and finished, the two
//    widened CHECKs under their _v2 names and the superseded names gone, and a
//    queued row with a stamp refused.
// 2. It changes no row: every send written before it reads no stamp.
// 3. It is re-runnable: a second apply through the runner changes nothing.
// 4. The runner refuses a database where it never ran; the SQL refuses, by
//    name, a database with no send log.
// 5. The pre-deploy schema check reads the column and the CHECKs out of the
//    file, and the superseded names are not expected after it.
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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-email-alert-send-started-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-email-alert-send-started-migration.mjs');
const SENDS_RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-email-alert-sends-migration.mjs');
const VERIFY_SCHEMA_PATH = path.resolve(__dirname, '../../../scripts/pilot-verify-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_email_alert_send_started_migration.sql';
const SENDS_FILE = 'pilot_slice_postgres_email_alert_sends_migration.sql';

const BASE = 'ppbf_test_sendstarted_base';
const BEFORE = 'ppbf_test_sendstarted_before';
const AFTER = 'ppbf_test_sendstarted_after';
const FULL = 'ppbf_test_sendstarted_full';

const ORG = 'org-sendstarted';
const STAFF = 'acct-sendstarted-staff';
const EVENT_SENT = '00000000-0000-4000-8000-00000000e001';
const EVENT_QUEUED = '00000000-0000-4000-8000-00000000e002';
const EVENT_FAILED = '00000000-0000-4000-8000-00000000e003';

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
  const name = `ppbf_test_sendstarted_${databaseCount}`;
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

/** One gym, one staff member with a membership, and three sends: sent, queued, failed. */
async function seed(client: Client): Promise<void> {
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [ORG],
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'magic_link')`,
    [STAFF, ORG],
  );
  await client.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`,
    [STAFF, ORG],
  );
  await client.query(
    `insert into pilot.email_alert_sends (organization_id, account_id, user_type, event_kind, event_id, status, tries, finished_at)
     values ($1, $2, 'staff', 'safety_escalation', $3, 'sent', 1, now()),
            ($1, $2, 'staff', 'safety_escalation', $4, 'queued', 0, null),
            ($1, $2, 'staff', 'safety_escalation', $5, 'failed', 5, now())`,
    [ORG, STAFF, EVENT_SENT, EVENT_QUEUED, EVENT_FAILED],
  );
}

async function sends(client: Client) {
  return (await client.query(
    `select event_id, status, tries, finished_at is not null as finished from pilot.email_alert_sends order by event_id`,
  )).rows;
}

async function checks(client: Client) {
  return (await client.query(
    `select c.conname, pg_get_constraintdef(c.oid) as def from pg_constraint c
      where c.conrelid = 'pilot.email_alert_sends'::regclass and c.contype = 'c' order by c.conname`,
  )).rows as Array<{ conname: string; def: string }>;
}

async function stampColumn(client: Client) {
  return (await client.query(
    `select data_type, is_nullable, column_default from information_schema.columns
      where table_schema = 'pilot' and table_name = 'email_alert_sends' and column_name = 'send_started_at'`,
  )).rows;
}

const READY_COLUMN = [{ data_type: 'timestamp with time zone', is_nullable: 'YES', column_default: null }];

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

  // BASE: the base schema alone, which has no send log.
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
  test('it is applied after the email-alert-sends migration, whose table it changes', () => {
    const position = (file: string) => migrationFilesInOrder.indexOf(file);
    expect(position(MIGRATION_FILE)).toBeGreaterThan(-1);
    expect(position(SENDS_FILE)).toBeGreaterThan(-1);
    expect(position(SENDS_FILE)).toBeLessThan(position(MIGRATION_FILE));
  });

  test('the full schema every pg suite builds holds it, and the runner reads it ready', async () => {
    const full = await cloneOf(FULL);
    try {
      expect(await stampColumn(full)).toEqual(READY_COLUMN);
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
  test('pilot-verify-schema.mjs reads the column and the three CHECKs, and after it expects no superseded name', async () => {
    process.env.PPBF_SCHEMA_VERIFY_SKIP_MAIN = 'true';
    const verify = await nativeDynamicImport(pathToFileURL(VERIFY_SCHEMA_PATH).href);
    const expectedFrom = verify.expectedObjectsFrom as (files: string[]) => Record<string, Set<string>>;
    const own = expectedFrom([path.join(INFRA_DIR, MIGRATION_FILE)]);
    expect([...own.columns]).toEqual(['email_alert_sends.send_started_at']);
    expect([...own.constraints].sort()).toEqual([
      'pilot_email_alert_send_finished_v2_check',
      'pilot_email_alert_send_queued_unstarted_check',
      'pilot_email_alert_send_status_v2_check',
    ]);
    expect([...own.tables, ...own.indexes, ...own.views]).toEqual([]);
    const all = expectedFrom(migrationFilesInOrder.map((file) => path.join(INFRA_DIR, file)));
    expect(all.constraints.has('pilot_email_alert_send_status_check')).toBe(false);
    expect(all.constraints.has('pilot_email_alert_send_finished_check')).toBe(false);
    expect(all.constraints.has('pilot_email_alert_send_status_v2_check')).toBe(true);
  });
});

describe('what it makes', () => {
  test('before it there is no stamp and no unsure; after it, the nullable stamp, the _v2 CHECKs, and the old names gone', async () => {
    const before = await cloneOf(BEFORE);
    const after = await cloneOf(AFTER);
    try {
      expect(await stampColumn(before)).toEqual([]);
      expect(await stampColumn(after)).toEqual(READY_COLUMN);
      const beforeNames = (await checks(before)).map((row) => row.conname);
      const afterChecks = await checks(after);
      const afterNames = afterChecks.map((row) => row.conname);
      expect(beforeNames).toContain('pilot_email_alert_send_status_check');
      expect(afterNames).not.toContain('pilot_email_alert_send_status_check');
      expect(afterNames).not.toContain('pilot_email_alert_send_finished_check');
      // Every other CHECK is untouched.
      const untouched = (await checks(before)).filter((row) =>
        !['pilot_email_alert_send_status_check', 'pilot_email_alert_send_finished_check'].includes(row.conname));
      for (const row of untouched) expect(afterChecks).toContainEqual(row);
      const { EXPECTED_SEND_STARTED_CHECKS } = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href) as {
        EXPECTED_SEND_STARTED_CHECKS: Record<string, string>;
      };
      for (const [conname, def] of Object.entries(EXPECTED_SEND_STARTED_CHECKS)) {
        expect(afterChecks).toContainEqual({ conname, def });
      }
      expect(afterChecks).toHaveLength(untouched.length + 3);
    } finally {
      await before.end();
      await after.end();
    }
  });

  test('it changes no row: every send written before it reads the same and has no stamp', async () => {
    const before = await cloneOf(BEFORE);
    const after = await cloneOf(AFTER);
    try {
      expect(await sends(after)).toEqual(await sends(before));
      expect((await after.query('select count(*)::int as n from pilot.email_alert_sends where send_started_at is not null')).rows[0].n).toBe(0);
    } finally {
      await before.end();
      await after.end();
    }
  });

  test('the database refuses a queued row with a stamp, an unsure row not finished, and an unknown status; an unsure finished row is accepted', async () => {
    const after = await cloneOf(AFTER);
    try {
      const update = (set: string) => after.query(`update pilot.email_alert_sends set ${set} where event_id = $1`, [EVENT_QUEUED]);
      await expect(update('send_started_at = now()')).rejects.toThrow(/pilot_email_alert_send_queued_unstarted_check/);
      await expect(update(`status = 'unsure'`)).rejects.toThrow(/pilot_email_alert_send_finished_v2_check/);
      await expect(update(`status = 'lost'`)).rejects.toThrow(/pilot_email_alert_send_status_v2_check/);
      await expect(update(`status = 'unsure', finished_at = now(), send_started_at = now(), tries = 1`)).resolves.toBeDefined();
      // A sent row may keep its stamp.
      await expect(after.query(`update pilot.email_alert_sends set send_started_at = now() where event_id = $1`, [EVENT_SENT]))
        .resolves.toBeDefined();
    } finally {
      await after.end();
    }
  });
});

describe('re-running and refusing', () => {
  test('a second apply through the runner changes nothing', async () => {
    const after = await cloneOf(AFTER);
    try {
      const shape = async () => ({
        checks: (await after.query(
          `select oid::text, conname from pg_constraint where conrelid = 'pilot.email_alert_sends'::regclass order by conname`,
        )).rows,
        column: await stampColumn(after),
        rows: await sends(after),
      });
      const first = await shape();
      await applyMigrationTransaction(after, migrationSql);
      expect(await shape()).toEqual(first);
    } finally {
      await after.end();
    }
  });

  test('the runner refuses a database where the migration never ran', async () => {
    const before = await cloneOf(BEFORE);
    try {
      await expect(readinessOnly(before)).rejects.toThrow(/EMAIL_ALERT_SEND_STARTED_NOT_READY: .*send_started_at_ready/);
    } finally {
      await before.end();
    }
  });

  test('the SQL refuses, by name, a database with no send log', async () => {
    const base = await cloneOf(BASE);
    try {
      await expect(applyMigrationTransaction(base, migrationSql))
        .rejects.toThrow(/EMAIL_ALERT_SEND_STARTED_NOT_READY: pilot.email_alert_sends does not exist/);
    } finally {
      await base.end();
    }
  });
});

// OVERWATCH on #2680 (Q5 A): show the whole `all` order running twice on one
// database. Pass one is the full schema in the workflow's order; pass two
// re-applies every migration file in that order, each in its own transaction,
// on the same database; then both email runners run through their own
// transactions (readiness included) in `all` order, twice. Rows written
// between the passes are kept.
describe('the whole `all` order, twice, on one database', () => {
  test('every migration re-applies cleanly, and both email send-log runners stay ready', async () => {
    const db = await cloneOf(FULL);
    try {
      await seed(db);
      await db.query(
        `update pilot.email_alert_sends set status = 'unsure', finished_at = now(), send_started_at = now(), tries = 1
          where event_id = $1`,
        [EVENT_QUEUED],
      );
      const rowsBefore = await sends(db);
      const shapeBefore = await checks(db);

      for (const file of migrationFilesInOrder) {
        await db.query('BEGIN');
        try {
          await db.query(await fs.readFile(path.join(INFRA_DIR, file), 'utf8'));
          await db.query('COMMIT');
        } catch (error) {
          await db.query('ROLLBACK').catch(() => {});
          throw new Error(`second pass stopped at ${file}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }

      const sendsRunner = (await nativeDynamicImport(pathToFileURL(SENDS_RUNNER_PATH).href)).applyMigrationTransaction as Apply;
      const sendsSql = await fs.readFile(path.join(INFRA_DIR, SENDS_FILE), 'utf8');
      for (let pass = 0; pass < 2; pass += 1) {
        await expect(sendsRunner(db, sendsSql)).resolves.toBeUndefined();
        await expect(applyMigrationTransaction(db, migrationSql)).resolves.toBeUndefined();
      }

      expect(await sends(db)).toEqual(rowsBefore);
      expect(await checks(db)).toEqual(shapeBefore);
      expect(await stampColumn(db)).toEqual(READY_COLUMN);
    } finally {
      await db.end();
    }
  });
});
