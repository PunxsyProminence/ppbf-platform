// Real PostgreSQL-backed test for the request key on the test panels' saves (lane TESTPANELS-1, 5D-F2).
// THE NAMED DATABASE TEST OF TESTPANELS-1. What only a real database can prove: a keyed save has fixed
// ids and the insert skips rows already there, so a retry after a lost reply writes nothing a second
// time; the same key with other numbers is refused and writes nothing; a key can only ever find this
// gym's and this athlete's rows; a deleted athlete's retry is refused; and the unkeyed save is unchanged.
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

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows[0] ?? null;
  }),
}));

import { ConflictError, ValidationError } from './errors';
import { ensurePpbfAssessmentProtocols, recordJumpResult, recordTimedTestResult } from './assessmentResults';
import { ensureMobilityStarterTests, recordMobilityReadings } from './mobilityTests';
import { recordImportedTestResult } from './importedTestResults';
import { keyedAssessmentId, parseOptionalRequestKey } from './assessmentRequestKey';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-mobility-tests-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_assessment_protocols_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-assessment-protocols-migration.mjs',
);

const ORG_A = 'org-mobility-a';
const ORG_B = 'org-mobility-b';
const COACH_A = 'acct-mobility-coach-a';
const COACH_B = 'acct-mobility-coach-b';
const ATHLETE_A = 'athlete-mobility-a';
const ATHLETE_A2 = 'athlete-mobility-a2';
const ATHLETE_DELETED = 'athlete-mobility-deleted';
const ATHLETE_B = 'athlete-mobility-b';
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

const HIP_IR = 'ppbf-mobility-hip-ir';
const SPRINT = 'ppbf-sprint-10m';
const COD = 'ppbf-cod-505-5m';
const SKIN = 'PP-T17';

function mobility(key: string | null, overrides: Record<string, unknown> = {}, writer = WRITER_A) {
  return recordMobilityReadings(writer, {
    requestKey: key, athleteId: ATHLETE_A, protocolId: HIP_IR, method: 'goniometer', unit: 'deg',
    readings: [{ side: 'left', value: 38 }, { side: 'right', value: 32 }], administeredOn: '2026-12-01', note: 'warm', today: TODAY,
    ...overrides,
  } as Parameters<typeof recordMobilityReadings>[1]);
}
function timed(key: string | null, overrides: Record<string, unknown> = {}, writer = WRITER_A) {
  return recordTimedTestResult(writer, {
    requestKey: key, athleteId: ATHLETE_A, protocolId: COD, method: 'stopwatch',
    times: [{ side: 'left', seconds: 2.61 }, { side: 'right', seconds: 2.47 }], administeredOn: '2026-12-01', note: '', today: TODAY,
    ...overrides,
  } as Parameters<typeof recordTimedTestResult>[1]);
}
function imported(key: string | null, overrides: Record<string, unknown> = {}, writer = WRITER_A) {
  return recordImportedTestResult(writer, {
    requestKey: key, athleteId: ATHLETE_A, protocolId: SKIN, value: 88.5, administeredOn: '2026-12-01', note: '', today: TODAY,
    ...overrides,
  } as Parameters<typeof recordImportedTestResult>[1]);
}

describe('test panel saves with a request key, against real Postgres', () => {
  let client: Client;
  const count = async (sql: string, params: unknown[] = []) => Number((await client.query(sql, params)).rows[0].n);
  const assessmentCount = () => count('select count(*)::int as n from pilot.assessments');

  beforeAll(async () => {
    client = await freshDatabase('ppbf_test_panel_keys');
    for (const org of [ORG_A, ORG_B]) {
      await ensurePpbfAssessmentProtocols(org);
      await ensureMobilityStarterTests(org);
      await client.query(
        `insert into pilot.assessment_protocols
           (organization_id, protocol_id, protocol_version, name, measure_kind, source_ref, quality_measured, protocol_summary, active)
         values ($1, $2, 1, $2, 'physical_test', $2, 'q', 'protocol text', true)`,
        [org, SKIN],
      );
    }
  });

  afterAll(async () => {
    activeClient = null;
    await client.end();
  });

  test('a mobility retry with the same key writes nothing more and returns the same rows', async () => {
    const before = await assessmentCount();
    const first = await mobility('press-1');
    expect(await assessmentCount()).toBe(before + 2);
    const retry = await mobility('press-1');
    expect(await assessmentCount()).toBe(before + 2);
    expect(retry.map((r) => r.assessment_id).sort()).toEqual(first.map((r) => r.assessment_id).sort());
    expect(retry.map((r) => [r.side, r.value, r.unit])).toEqual(first.map((r) => [r.side, r.value, r.unit]));
  });

  test('a timed 505 retry writes nothing more; another press with the same numbers is a second result', async () => {
    const before = await assessmentCount();
    const first = await timed('press-2');
    const retry = await timed('press-2');
    expect(await assessmentCount()).toBe(before + 2);
    expect(retry.map((r) => r.assessment_id).sort()).toEqual(first.map((r) => r.assessment_id).sort());
    await timed('press-3');
    expect(await assessmentCount()).toBe(before + 4);
  });

  test('an imported retry writes nothing more; two presses with the same number are two results', async () => {
    const before = await assessmentCount();
    const first = await imported('press-4');
    const retry = await imported('press-4');
    expect(retry.assessment_id).toBe(first.assessment_id);
    expect(await assessmentCount()).toBe(before + 1);
    await imported('press-5');
    expect(await assessmentCount()).toBe(before + 2);
  });

  test('the same key with another number, date, unit, note or test is refused and writes nothing', async () => {
    await timed('press-6', { protocolId: SPRINT, times: [{ side: 'none', seconds: 2.1 }] });
    const before = await assessmentCount();
    await expect(timed('press-6', { protocolId: SPRINT, times: [{ side: 'none', seconds: 2.2 }] })).rejects.toBeInstanceOf(ConflictError);
    await expect(timed('press-6', { protocolId: SPRINT, times: [{ side: 'none', seconds: 2.1 }], administeredOn: '2026-12-02' })).rejects.toBeInstanceOf(ConflictError);
    await expect(timed('press-6', { protocolId: SPRINT, times: [{ side: 'none', seconds: 2.1 }], note: 'other' })).rejects.toBeInstanceOf(ConflictError);
    await mobility('press-7');
    await expect(mobility('press-7', { unit: 'cm', readings: [{ side: 'left', value: 38 }, { side: 'right', value: 32 }] })).rejects.toBeInstanceOf(ConflictError);
    await expect(mobility('press-7', { readings: [{ side: 'left', value: 39 }, { side: 'right', value: 32 }] })).rejects.toBeInstanceOf(ConflictError);
    await imported('press-8');
    await expect(imported('press-8', { value: 90 })).rejects.toBeInstanceOf(ConflictError);
    expect(await assessmentCount()).toBe(before + 2 + 1);
  });

  // TESTPANELS-2 (36-F9): a save sent with no date takes the server's gym day; a retry after gym
  // midnight (the server's `today` is the next day) must still find its own rows, store nothing twice
  // and keep the first day. A changed number or note on the same key is still refused.
  const NEXT_DAY = '2026-12-08';
  const storedDays = async (ids: string[]) => (await client.query(
    'select administered_on::text as d from pilot.assessments where assessment_id = any($1::uuid[]) order by assessment_id', [ids],
  )).rows.map((r) => r.d);

  test('a blank-date retry after gym midnight finds its own rows: mobility, timed, imported and jump', async () => {
    const before = await assessmentCount();
    const m1 = await mobility('blank-1', { administeredOn: undefined });
    const m2 = await mobility('blank-1', { administeredOn: undefined, today: NEXT_DAY });
    const t1 = await timed('blank-2', { administeredOn: undefined });
    const t2 = await timed('blank-2', { administeredOn: undefined, today: NEXT_DAY });
    const i1 = await imported('blank-3', { administeredOn: undefined });
    const i2 = await imported('blank-3', { administeredOn: undefined, today: NEXT_DAY });
    const jump = (today: string) => recordJumpResult(WRITER_A, {
      requestKey: 'blank-4', athleteId: ATHLETE_A, protocolId: 'ppbf-jump-cmj-height', valueCm: 41.5, note: '', today,
    } as Parameters<typeof recordJumpResult>[1]);
    const j1 = await jump(TODAY);
    const j2 = await jump(NEXT_DAY);
    // 2 mobility rows, 2 timed rows, 1 imported, 1 jump: nothing written by the retries.
    expect(await assessmentCount()).toBe(before + 6);
    expect(m2.map((r) => r.assessment_id).sort()).toEqual(m1.map((r) => r.assessment_id).sort());
    expect(t2.map((r) => r.assessment_id).sort()).toEqual(t1.map((r) => r.assessment_id).sort());
    expect(i2.assessment_id).toBe(i1.assessment_id);
    expect(j2.assessment_id).toBe(j1.assessment_id);
    // The day stored is the day of the first try, not the retry's.
    expect(await storedDays([...m1.map((r) => r.assessment_id), ...t1.map((r) => r.assessment_id), i1.assessment_id, j1.assessment_id]))
      .toEqual(Array(6).fill(TODAY));
  });

  test('a blank-date save stores the server day, and a typed date is stored as typed', async () => {
    const blank = await imported('blank-5', { administeredOn: undefined });
    const typed = await imported('blank-6', { administeredOn: '2026-12-01' });
    expect(await storedDays([blank.assessment_id, typed.assessment_id])).toEqual(expect.arrayContaining([TODAY, '2026-12-01']));
  });

  test('a blank-date retry with another number or note is still refused and writes nothing', async () => {
    await imported('blank-7', { administeredOn: undefined });
    await timed('blank-8', { administeredOn: undefined, protocolId: SPRINT, times: [{ side: 'none', seconds: 2.1 }] });
    await mobility('blank-9', { administeredOn: undefined });
    const before = await assessmentCount();
    await expect(imported('blank-7', { administeredOn: undefined, today: NEXT_DAY, value: 90 })).rejects.toBeInstanceOf(ConflictError);
    await expect(timed('blank-8', { administeredOn: undefined, today: NEXT_DAY, protocolId: SPRINT, times: [{ side: 'none', seconds: 2.1 }], note: 'other' })).rejects.toBeInstanceOf(ConflictError);
    await expect(mobility('blank-9', { administeredOn: undefined, today: NEXT_DAY, readings: [{ side: 'left', value: 39 }, { side: 'right', value: 32 }] })).rejects.toBeInstanceOf(ConflictError);
    expect(await assessmentCount()).toBe(before);
  });

  test("a key never finds another athlete's or another gym's rows, and the refusal names no one", async () => {
    const first = await imported('press-9');
    const before = await assessmentCount();
    // Another athlete of the same gym: the ids differ, so this is simply that athlete's own save.
    const other = await imported('press-9', { athleteId: ATHLETE_A2 });
    expect(other.assessment_id).not.toBe(first.assessment_id);
    // Another gym, same key: its own row, the first gym's row is untouched.
    const otherGym = await imported('press-9', { athleteId: ATHLETE_B }, WRITER_B);
    expect(otherGym.assessment_id).not.toBe(first.assessment_id);
    expect(await assessmentCount()).toBe(before + 2);
    expect(await count('select count(*)::int as n from pilot.assessments where organization_id = $1 and athlete_id = $2', [ORG_A, ATHLETE_A])).toBeGreaterThan(0);
    // Forcing the first athlete's row id under another athlete's save is refused with words that name no one.
    const taken = keyedAssessmentId(ORG_A, 'press-10', ATHLETE_A2, SKIN, 'none');
    await client.query(
      `insert into pilot.assessments (organization_id, assessment_id, athlete_id, assessment_type, result, protocol_id, protocol_version,
         administration_kind, administered_on, assessor_role, conditions_note)
       values ($1, $2, $3, 'physical_test', '{"value": 5, "unit": "mm"}', $4, 1, 'ad_hoc', '2026-12-01', 'coach', '')`,
      [ORG_A, taken, ATHLETE_A, SKIN],
    );
    await expect(imported('press-10', { athleteId: ATHLETE_A2 })).rejects.toMatchObject({
      status: 409,
      message: expect.not.stringMatching(/athlete-mobility/),
    });
  });

  test("a deleted athlete's retry is refused and brings nothing back", async () => {
    await imported('press-11', { athleteId: ATHLETE_DELETED });
    await client.query(`update pilot.athletes set deleted_at = now() where athlete_id = $1`, [ATHLETE_DELETED]);
    const before = await assessmentCount();
    await expect(imported('press-11', { athleteId: ATHLETE_DELETED })).rejects.toThrow(/Forbidden/);
    expect(await assessmentCount()).toBe(before);
  });

  test('without a key the save is the old save: two identical presses are two results', async () => {
    const before = await assessmentCount();
    await imported(null);
    await imported(null);
    expect(await assessmentCount()).toBe(before + 2);
  });

  test('the key is checked: absent is allowed, empty or too long is refused', () => {
    expect(parseOptionalRequestKey(undefined)).toBeNull();
    expect(parseOptionalRequestKey(' abc ')).toBe('abc');
    expect(() => parseOptionalRequestKey('')).toThrow(ValidationError);
    expect(() => parseOptionalRequestKey(5)).toThrow(ValidationError);
    expect(() => parseOptionalRequestKey('x'.repeat(201))).toThrow(ValidationError);
  });
});
