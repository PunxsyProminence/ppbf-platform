// Real PostgreSQL-backed test for evaluateMedicalAdministrativeStatus (REREAD-6c): the one read that answers an
// athlete's clearance together with the database's time of that read. A mocked query cannot show that the time comes
// back when there is no record, or that it is the statement's time and not the transaction's.
//
// Spins up the same disposable, local-only embedded Postgres the other suites use. It NEVER connects to production or
// staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';

import { Client } from 'pg';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-medical-status-evaluation-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_medical_status_evaluation';

// Mirror of MIGRATION_FILES in medicalClearanceExpiry.pg.test.ts: what the table needs, in order.
const MIGRATION_FILES = [
  'pilot_slice_postgres_shadow_runtime_migration.sql',
  'pilot_slice_postgres_shadow_formula_foundation_migration.sql',
  'pilot_slice_postgres_shadow_evidence_migration.sql',
  'pilot_slice_postgres_shadow_job_lease_migration.sql',
  'pilot_slice_postgres_board_role_migration.sql',
  'pilot_slice_postgres_shadow_decision_loop_migration.sql',
  'pilot_slice_postgres_medical_clearance_expiry_migration.sql',
];

const ORG_ID = 'org-status-evaluation';
const COACH_ID = 'acct-evaluation-coach';
const ATHLETE_ID = 'ATH-SE-1';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let medical: typeof import('./shadowMedicalStatus');
let db: typeof import('./db');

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

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${TEST_DB_NAME}`);
  await admin.query(`create database ${TEST_DB_NAME}`);
  await admin.end();

  const migrateClient = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await migrateClient.connect();
  await migrateClient.query(await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8'));
  for (const file of MIGRATION_FILES) {
    await migrateClient.query(await fs.readFile(path.join(INFRA_DIR, file), 'utf8'));
  }

  await migrateClient.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, $1, 'active') on conflict do nothing`,
    [ORG_ID],
  );
  await migrateClient.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'coach', $2, 'microsoft') on conflict do nothing`,
    [COACH_ID, ORG_ID],
  );
  // pilot.athletes declares created_at/updated_at NOT NULL with no defaults.
  await migrateClient.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Status Evaluation Athlete', '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [ORG_ID, ATHLETE_ID, COACH_ID],
  );
  await migrateClient.end();

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  // db.ts only honors this when NODE_ENV is exactly 'test' (Jest sets it), so
  // production and staging can never take this path.
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';

  db = await import('./db');
  medical = await import('./shadowMedicalStatus');
});

afterAll(async () => {
  const { closePool } = await import('./db');
  await closePool();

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
});

/** Microseconds since 1970 of an `evaluatedAt`, exactly. */
const micros = (at: string) => BigInt(Date.parse(`${at.slice(0, 23)}Z`)) * BigInt(1000) + BigInt(at.slice(23, 26));
const databaseMicros = async () => BigInt((await db.query<{ us: string }>(
  'select (extract(epoch from clock_timestamp()) * 1000000)::bigint::text as us',
))[0].us);

/** Reads once, and checks that the time it gives lies between two looks at the database's own clock. */
async function evaluatedNow() {
  const before = await databaseMicros();
  const read = await medical.evaluateMedicalAdministrativeStatus(ORG_ID, ATHLETE_ID);
  const after = await databaseMicros();
  expect(read.evaluatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
  expect(micros(read.evaluatedAt)).toBeGreaterThanOrEqual(before);
  expect(micros(read.evaluatedAt)).toBeLessThanOrEqual(after);
  return read;
}

describe('the read that answers a clearance with the time it was evaluated', () => {
  test('with no record it still gives the time', async () => {
    expect((await evaluatedNow()).status).toBeNull();
  });

  test('with records it gives the latest one, the same row the gates read, and the time', async () => {
    for (const status of ['restricted', 'cleared'] as const) {
      await medical.setMedicalAdministrativeStatus({
        organizationId: ORG_ID, athleteId: ATHLETE_ID, status, setByAccountId: COACH_ID, setByRole: 'coach',
        expiresAt: status === 'cleared' ? new Date(Date.now() + 3_600_000).toISOString() : null,
      });
    }
    const { status } = await evaluatedNow();
    expect(status?.status).toBe('cleared');
    expect(status).toEqual(await medical.getLatestMedicalAdministrativeStatus(ORG_ID, ATHLETE_ID));
    expect((await medical.evaluateMedicalAdministrativeStatus('org-other', ATHLETE_ID)).status).toBeNull();
  });

  test('it keeps the microseconds: ten reads do not all end on a whole millisecond', async () => {
    const ends: string[] = [];
    for (let i = 0; i < 10; i += 1) ends.push((await evaluatedNow()).evaluatedAt.slice(23));
    expect(ends.filter((end) => end !== '000Z')).not.toEqual([]);
  });

  test('inside a transaction, after a wait, it is the time of the statement and not of the transaction', async () => {
    await db.withTransaction(async (client) => {
      const { rows: [{ began }] } = await client.query<{ began: string }>(
        `select (extract(epoch from now()) * 1000000)::bigint::text as began`,
      );
      await client.query('select pg_sleep(0.3)');
      const { evaluatedAt } = await db.readOnClient(client, () => medical.evaluateMedicalAdministrativeStatus(ORG_ID, ATHLETE_ID));
      expect(micros(evaluatedAt) - BigInt(began)).toBeGreaterThanOrEqual(BigInt(300_000));
    });
  });

  test('it is UTC in the same form whatever the session\'s time zone and date style', async () => {
    await db.withTransaction(async (client) => {
      await client.query(`set local time zone 'America/New_York'`);
      await client.query(`set local datestyle to 'SQL, DMY'`);
      const { evaluatedAt } = await db.readOnClient(client, () => medical.evaluateMedicalAdministrativeStatus(ORG_ID, ATHLETE_ID));
      const now = await client.query<{ us: string }>(`select (extract(epoch from clock_timestamp()) * 1000000)::bigint::text as us`);
      expect(evaluatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
      expect(BigInt(now.rows[0].us) - micros(evaluatedAt)).toBeLessThan(BigInt(60_000_000));
      expect(BigInt(now.rows[0].us) - micros(evaluatedAt)).toBeGreaterThanOrEqual(BigInt(0));
    });
  });
});
