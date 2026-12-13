// Real PostgreSQL-backed test for importedTestResults.ts (TESTREC-1 PR b, D1: an AI decision under
// Jason's 2026-12-11 words, not his own ruling) against the assessment-protocols migration.
// THE NAMED DATABASE TEST OF TESTREC-1 PR b.
//
// What only a real database can prove:
// 1. A result is ONE row written against the gym's own active protocol row (its own version), with the
//    unit from the table; a test the gym has not loaded, a test taken off, another gym's athlete and a
//    soft-deleted athlete write nothing.
// 2. The list is ONE athlete's own results: another athlete, another gym and a soft-deleted athlete
//    never appear.
// 3. The family withholding clause (intake.ts ASSESSMENT_WITHHELD_CLAUSE) keeps the skinfolds row out
//    of a family read and leaves a jump row, a null-protocol row and the other two tests in.
//
// Spins up the same disposable, local-only embedded Postgres the other migration suites use. It NEVER
// connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

let activeClient: Client | null = null;
// Runs before a module statement whose text includes `when`, to change the database between
// the module's checks and its write (the race the insert's own joins exist for).
let beforeStatement: { when: string; run: (client: Client) => Promise<void> } | null = null;

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    if (beforeStatement && text.includes(beforeStatement.when)) await beforeStatement.run(activeClient);
    const result = await activeClient.query(text, params);
    return result.rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows[0] ?? null;
  }),
}));

import { ValidationError } from './errors';
import { ASSESSMENT_WITHHELD_CLAUSE, withheldAssessmentProtocolIdsForReader } from './intake';
import { listImportedTestResults, listImportedTests, recordImportedTestResult } from './importedTestResults';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-imported-tests-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_assessment_protocols_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-assessment-protocols-migration.mjs',
);

const ORG_A = 'org-imported-a';
const ORG_B = 'org-imported-b';
const COACH_A = 'acct-imported-coach-a';
const COACH_B = 'acct-imported-coach-b';
const ATHLETE_A = 'athlete-imported-a';
const ATHLETE_A2 = 'athlete-imported-a2';
const ATHLETE_DELETED = 'athlete-imported-deleted';
const ATHLETE_B = 'athlete-imported-b';
const TODAY = '2026-12-07';
const WRITER_A = { organizationId: ORG_A, accountId: COACH_A, role: 'coach' };
const WRITER_B = { organizationId: ORG_B, accountId: COACH_B, role: 'coach' };

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let baseSchemaSql: string;
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;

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

async function insertAthlete(client: Client, org: string, athleteId: string, coach: string): Promise<void> {
  await client.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
        coach_id, created_at, updated_at)
     values ($1,$2,$2,'2010-01-01','120lb','active','Contact',true,$3,now(),now())`,
    [org, athleteId, coach],
  );
}

async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await client.query(baseSchemaSql);
  await applyMigrationTransaction(client, migrationSql);
  // athletes.deleted_at is owned by the data-retention migration; added here
  // in that migration's own words so the soft-delete predicate is exercised.
  await client.query('alter table pilot.athletes add column if not exists deleted_at timestamptz null');

  for (const [org, coach] of [[ORG_A, COACH_A], [ORG_B, COACH_B]]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [org],
    );
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
      [coach, org],
    );
  }
  await insertAthlete(client, ORG_A, ATHLETE_A, COACH_A);
  await insertAthlete(client, ORG_A, ATHLETE_A2, COACH_A);
  await insertAthlete(client, ORG_A, ATHLETE_DELETED, COACH_A);
  await insertAthlete(client, ORG_B, ATHLETE_B, COACH_B);

  activeClient = client;
  return client;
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

  baseSchemaSql = await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8');
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');

  const runnerModule = await nativeDynamicImport(pathToFileURL(MIGRATION_RUNNER_PATH).href);
  applyMigrationTransaction = runnerModule.applyMigrationTransaction as (
    client: Client,
    sql: string,
  ) => Promise<void>;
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
});

const SKIN = 'PP-T17';
const RSI = 'PP-T22';

async function loadProtocol(client: Client, org: string, id: string, version: number, active = true) {
  await client.query(
    `insert into pilot.assessment_protocols
       (organization_id, protocol_id, protocol_version, name, measure_kind, source_ref, quality_measured, protocol_summary, active)
     values ($1, $2, $3, $2, 'physical_test', $2, 'q', 'protocol text', $4)`,
    [org, id, version, active],
  );
}

function save(overrides: Record<string, unknown> = {}, writer = WRITER_A) {
  return recordImportedTestResult(writer, {
    athleteId: ATHLETE_A, protocolId: SKIN, value: 88.5, administeredOn: '2026-12-01', note: 'same calipers', today: TODAY,
    ...overrides,
  } as Parameters<typeof recordImportedTestResult>[1]);
}

describe('imported tests against real Postgres', () => {
  let client: Client;
  const count = async (sql: string, params: unknown[] = []) => Number((await client.query(sql, params)).rows[0].n);
  const assessmentCount = () => count('select count(*)::int as n from pilot.assessments');

  beforeAll(async () => {
    client = await freshDatabase('ppbf_test_imported');
  });

  afterAll(async () => {
    activeClient = null;
    await client.end();
  });

  test('a gym that has loaded none of the tests lists all three as not loaded and saving writes nothing', async () => {
    expect((await listImportedTests(ORG_A)).map((t) => t.loaded)).toEqual([false, false, false]);
    await expect(save()).rejects.toMatchObject({ code: 'IMPORTED_TEST_NOT_LOADED' });
    expect(await assessmentCount()).toBe(0);
    expect(await count('select count(*)::int as n from pilot.assessment_protocols')).toBe(0);
  });

  test('a save writes one row against the gym\'s own active row and version, with the unit from the table, and only the number and unit in the result', async () => {
    await loadProtocol(client, ORG_A, SKIN, 1);
    await loadProtocol(client, ORG_A, RSI, 1);
    const saved = await save();
    expect(saved).toMatchObject({ protocol_id: SKIN, protocol_version: 1, value: 88.5, unit: 'mm', administered_on: '2026-12-01' });
    const row = (await client.query(
      `select assessment_type, administration_kind, protocol_id, protocol_version, result, assessor_account_id, assessor_role, conditions_note, administered_on::text as d
       from pilot.assessments`)).rows;
    expect(row).toHaveLength(1);
    expect(row[0]).toMatchObject({
      assessment_type: 'physical_test', administration_kind: 'ad_hoc', protocol_id: SKIN, protocol_version: 1,
      assessor_account_id: COACH_A, assessor_role: 'coach', conditions_note: 'same calipers', d: '2026-12-01',
    });
    expect(row[0].result).toEqual({ value: 88.5, unit: 'mm' });
    expect(await count('select count(*)::int as n from pilot.assessment_protocols')).toBe(2);
  });

  test('the newest active version of the gym\'s row is used; a version taken off is not', async () => {
    // Only one version of a test is active at a time (one_active_name), as the content import leaves it.
    await loadProtocol(client, ORG_A, SKIN, 2, false);
    // Deactivate first, then activate: the unique index is checked row by row.
    const only = async (version: number) => {
      await client.query(`update pilot.assessment_protocols set active = false where organization_id = $1 and protocol_id = $2 and protocol_version <> $3`, [ORG_A, SKIN, version]);
      await client.query(`update pilot.assessment_protocols set active = true where organization_id = $1 and protocol_id = $2 and protocol_version = $3`, [ORG_A, SKIN, version]);
    };
    await only(2);
    expect((await save({ value: 90 })).protocol_version).toBe(2);
    await only(1);
    expect((await save({ value: 91 })).protocol_version).toBe(1);
    await client.query(`update pilot.assessment_protocols set active = false where organization_id = $1 and protocol_id = $2`, [ORG_A, RSI]);
    const before = await assessmentCount();
    await expect(save({ protocolId: RSI, value: 1.9 })).rejects.toMatchObject({ code: 'IMPORTED_TEST_NOT_LOADED' });
    expect(await assessmentCount()).toBe(before);
    await client.query(`update pilot.assessment_protocols set active = true where organization_id = $1 and protocol_id = $2`, [ORG_A, RSI]);
  });

  test('a refused number, date or test writes nothing', async () => {
    const before = await assessmentCount();
    await expect(save({ value: 0 })).rejects.toBeInstanceOf(ValidationError);
    await expect(save({ value: 501 })).rejects.toBeInstanceOf(ValidationError);
    await expect(save({ administeredOn: '2026-12-08' })).rejects.toBeInstanceOf(ValidationError);
    await expect(save({ protocolId: 'PP-T16' })).rejects.toBeInstanceOf(ValidationError);
    expect(await assessmentCount()).toBe(before);
  });

  test('another gym\'s athlete, an athlete of this gym saved by another gym\'s coach, and a soft-deleted athlete cannot be written to', async () => {
    await client.query(`update pilot.athletes set deleted_at = now() where athlete_id = $1`, [ATHLETE_DELETED]);
    const before = await assessmentCount();
    await expect(save({ athleteId: ATHLETE_B })).rejects.toThrow('Forbidden');
    await expect(save({ athleteId: ATHLETE_A }, WRITER_B)).rejects.toThrow('Forbidden');
    await expect(save({ athleteId: ATHLETE_DELETED })).rejects.toThrow('Forbidden');
    expect(await assessmentCount()).toBe(before);
  });

  test('the athlete taken off between the check and the write writes nothing (the insert repeats the joins)', async () => {
    beforeStatement = {
      when: 'insert into pilot.assessments',
      run: async (c) => { await c.query(`update pilot.athletes set deleted_at = now() where athlete_id = $1`, [ATHLETE_A2]); },
    };
    const before = await assessmentCount();
    await expect(save({ athleteId: ATHLETE_A2 })).rejects.toMatchObject({ code: 'IMPORTED_TEST_NOT_LOADED' });
    beforeStatement = null;
    expect(await assessmentCount()).toBe(before);
    await client.query(`update pilot.athletes set deleted_at = null where athlete_id = $1`, [ATHLETE_A2]);
  });

  test('the list is one athlete\'s own results, newest first, in this gym only', async () => {
    await save({ athleteId: ATHLETE_A2, value: 70, administeredOn: '2026-11-01' });
    await loadProtocol(client, ORG_B, SKIN, 1);
    await save({ athleteId: ATHLETE_B, value: 60 }, WRITER_B);
    const a = await listImportedTestResults(ORG_A, ATHLETE_A);
    expect(a.truncated).toBe(false);
    expect(a.results.every((r) => r.unit === 'mm' || r.unit === 'm/s')).toBe(true);
    expect(a.results.map((r) => [r.value, r.protocol_version])).toEqual([[91, 1], [90, 2], [88.5, 1]]);
    expect((await listImportedTestResults(ORG_A, ATHLETE_A2)).results.map((r) => r.value)).toEqual([70]);
    expect((await listImportedTestResults(ORG_A, ATHLETE_B)).results).toEqual([]);
    expect((await listImportedTestResults(ORG_B, ATHLETE_B)).results.map((r) => r.value)).toEqual([60]);
    await client.query(`update pilot.athletes set deleted_at = now() where athlete_id = $1`, [ATHLETE_A2]);
    expect((await listImportedTestResults(ORG_A, ATHLETE_A2)).results).toEqual([]);
  });

  test('the family withholding clause keeps the skinfolds row out of a family read, and nothing else', async () => {
    await client.query(
      `insert into pilot.assessments (organization_id, assessment_id, athlete_id, assessment_type, result, protocol_id)
       values ($1, gen_random_uuid(), $2, 'physical_test', '{"value":40}'::jsonb, 'ppbf-jump-cmj-height'),
              ($1, gen_random_uuid(), $2, 'physical_test', '{"value":1.9,"unit":"m/s"}'::jsonb, $3),
              ($1, gen_random_uuid(), $2, 'physical_test', '{"level":3}'::jsonb, null)`,
      [ORG_A, ATHLETE_A, RSI],
    );
    const read = async (role: string | null) => (await client.query(
      `select protocol_id from pilot.assessments where organization_id = $1 and athlete_id = $2 ${ASSESSMENT_WITHHELD_CLAUSE}`,
      [ORG_A, ATHLETE_A, withheldAssessmentProtocolIdsForReader(role as never)],
    )).rows.map((r) => r.protocol_id as string | null);
    for (const role of ['athlete', 'parent', null]) {
      const ids = await read(role);
      expect(ids).not.toContain(SKIN);
      expect(ids).toEqual(expect.arrayContaining(['ppbf-jump-cmj-height', RSI, null]));
    }
    for (const role of ['coach', 'organization_admin', 'admin']) {
      expect((await read(role)).filter((id) => id === SKIN).length).toBeGreaterThanOrEqual(3);
    }
  });
});
