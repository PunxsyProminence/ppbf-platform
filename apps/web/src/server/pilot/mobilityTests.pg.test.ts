// Real PostgreSQL-backed test for mobilityTests.ts (lane PHYS-1a, CAP-D-019;
// plan docs/current/PHYS1_PLAN.md) against the assessment-protocols migration.
// THE NAMED PASS/FAIL TEST OF PHYS-1a.
//
// What only a real database can prove:
// 1. The six starters are written once per gym, never overwritten, and never
//    revived after a coach takes one off the list.
// 2. A coach adds, takes off and puts back a test; a name already active in
//    the gym is refused (the one-active-name index), and nothing outside this
//    gym's ppbf-mobility- rows can be changed.
// 3. A left+right save is two rows written in one statement; a bad save
//    writes nothing; the result holds only value, unit, side and method, and
//    the note is the staff-only conditions_note.
// 4. The readings are ONE athlete's own: another athlete, another gym and a
//    soft-deleted athlete never appear, and neither can be written to.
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

import { ConflictError, NotFoundError, ValidationError } from './errors';
import { ensurePpbfAssessmentProtocols } from './assessmentResults';
import {
  MOBILITY_STARTER_TESTS,
  addMobilityTest,
  ensureMobilityStarterTests,
  listMobilityReadings,
  listMobilityTests,
  recordMobilityReadings,
  setMobilityTestActive,
} from './mobilityTests';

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

const STARTER_IDS = MOBILITY_STARTER_TESTS.map((t) => t.protocol_id);
const HIP_IR = 'ppbf-mobility-hip-ir';
const KNEE = 'ppbf-mobility-knee-to-wall';

function save(overrides: Record<string, unknown> = {}, writer = WRITER_A) {
  return recordMobilityReadings(writer, {
    athleteId: ATHLETE_A,
    protocolId: HIP_IR,
    method: 'goniometer',
    unit: 'deg',
    readings: [{ side: 'left', value: 38 }, { side: 'right', value: 32 }],
    administeredOn: '2026-12-01',
    note: 'after warm-up',
    today: TODAY,
    ...overrides,
  } as Parameters<typeof recordMobilityReadings>[1]);
}

describe('mobility tests against real Postgres', () => {
  let client: Client;
  const count = async (sql: string, params: unknown[]) => Number((await client.query(sql, params)).rows[0].n);
  const assessmentCount = () => count('select count(*)::int as n from pilot.assessments', []);

  beforeAll(async () => {
    client = await freshDatabase('ppbf_test_mobility');
  });

  afterAll(async () => {
    activeClient = null;
    await client.end();
  });

  test('before any save the list shows the six starters, unsaved, and the database holds none', async () => {
    const tests = await listMobilityTests(ORG_A);
    expect(tests.map((t) => t.protocol_id)).toEqual(STARTER_IDS);
    expect(tests.every((t) => !t.saved && t.active)).toBe(true);
    expect(await count(`select count(*)::int as n from pilot.assessment_protocols where organization_id = $1`, [ORG_A])).toBe(0);
  });

  test('ensure writes the six starters for one gym only, with their source, and never overwrites one', async () => {
    await ensureMobilityStarterTests(ORG_A);
    await client.query(
      `update pilot.assessment_protocols set protocol_summary = 'coach note' where organization_id = $1 and protocol_id = $2`,
      [ORG_A, KNEE],
    );
    await ensureMobilityStarterTests(ORG_A);
    const rows = (await client.query(
      `select protocol_id, source_ref, protocol_summary, measure_kind from pilot.assessment_protocols
       where organization_id = $1 order by protocol_id`,
      [ORG_A],
    )).rows;
    expect(rows.map((r) => r.protocol_id).sort()).toEqual([...STARTER_IDS].sort());
    expect(rows.find((r) => r.protocol_id === KNEE)).toMatchObject({ source_ref: 'PP-T03', protocol_summary: 'coach note' });
    expect(rows.every((r) => r.measure_kind === 'physical_test')).toBe(true);
    expect(await count(`select count(*)::int as n from pilot.assessment_protocols where organization_id = $1`, [ORG_B])).toBe(0);
    const tests = await listMobilityTests(ORG_A);
    expect(tests.map((t) => t.protocol_id)).toEqual(STARTER_IDS);
    expect(tests.every((t) => t.saved)).toBe(true);
  });

  test('a left and right save is two rows from one statement, with only fixed choices in the result', async () => {
    const saved = await save({ readings: [{ side: 'right', value: 32 }, { side: 'left', value: 38 }] });
    expect(saved.map((r) => r.side)).toEqual(['left', 'right']);
    const rows = (await client.query(
      `select result, conditions_note, assessor_role, assessor_account_id, administered_on::text as d, administration_kind
       from pilot.assessments where organization_id = $1 and athlete_id = $2 order by result->>'side'`,
      [ORG_A, ATHLETE_A],
    )).rows;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      result: { value: 38, unit: 'deg', side: 'left', method: 'goniometer' },
      conditions_note: 'after warm-up', assessor_role: 'coach', assessor_account_id: COACH_A, d: '2026-12-01',
      administration_kind: 'ad_hoc',
    });
    expect(Object.keys(rows[0].result).sort()).toEqual(['method', 'side', 'unit', 'value']);
  });

  test.each([
    ['an unknown side', { readings: [{ side: 'front', value: 3 }] }],
    ['the same side twice', { readings: [{ side: 'left', value: 3 }, { side: 'left', value: 4 }] }],
    ['no side together with a side', { readings: [{ side: 'none', value: 3 }, { side: 'left', value: 4 }] }],
    ['no readings', { readings: [] }],
    ['a value above the typing-slip bound', { readings: [{ side: 'left', value: 181 }] }],
    ['a negative value', { readings: [{ side: 'left', value: -1 }] }],
    ['a small negative value that rounds to 0', { readings: [{ side: 'left', value: -0.04 }] }],
    ['a value just above 180 after rounding', { readings: [{ side: 'left', value: 180.05 }] }],
    ['a value given as text', { readings: [{ side: 'left', value: '38' }] }],
    ['a cm value above 60', { unit: 'cm', readings: [{ side: 'left', value: 61 }] }],
    ['an unknown unit', { unit: 'inch' }],
    ['an unknown method', { method: 'laser' }],
    ['a future date', { administeredOn: '2026-12-08' }],
    ['a date that does not exist', { administeredOn: '2026-02-31' }],
    ['a note that is not text', { note: 5 }],
    ['a jump protocol', { protocolId: 'ppbf-jump-cmj-height' }],
    ['a mobility id that does not exist', { protocolId: 'ppbf-mobility-nope' }],
  ])('%s is refused and writes nothing', async (_label, overrides) => {
    if ((overrides as { protocolId?: string }).protocolId === 'ppbf-jump-cmj-height') await ensurePpbfAssessmentProtocols(ORG_A);
    const before = await assessmentCount();
    await expect(save(overrides)).rejects.toBeInstanceOf(ValidationError);
    expect(await assessmentCount()).toBe(before);
  });

  test('another gym cannot write against this gym\'s test or athlete', async () => {
    const before = await assessmentCount();
    await expect(save({}, WRITER_B)).rejects.toBeInstanceOf(ValidationError);
    await ensureMobilityStarterTests(ORG_B);
    await expect(save({}, WRITER_B)).rejects.toThrow('Forbidden');
    expect(await assessmentCount()).toBe(before);
  });

  test('a soft-deleted athlete is neither written to nor read', async () => {
    await save({ athleteId: ATHLETE_DELETED });
    await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG_A, ATHLETE_DELETED]);
    const before = await assessmentCount();
    await expect(save({ athleteId: ATHLETE_DELETED })).rejects.toThrow('Forbidden');
    expect(await assessmentCount()).toBe(before);
    expect((await listMobilityReadings(ORG_A, ATHLETE_DELETED)).readings).toEqual([]);
  });

  test('the readings are one athlete\'s own, newest first, mobility rows only', async () => {
    await save({ athleteId: ATHLETE_A2, readings: [{ side: 'left', value: 20 }] });
    await recordMobilityReadings(WRITER_B, {
      athleteId: ATHLETE_B, protocolId: HIP_IR, method: 'by_eye', unit: 'deg', readings: [{ side: 'none', value: 10 }], today: TODAY,
    });
    await save({ protocolId: KNEE, unit: 'cm', method: 'tape_measure', administeredOn: '2026-12-05', readings: [{ side: 'none', value: 9.95 }] });
    await client.query(
      `insert into pilot.assessments (organization_id, assessment_id, athlete_id, assessment_type, result, protocol_id, protocol_version, administered_on)
       values ($1, gen_random_uuid(), $2, 'physical_test', '{"value": 40, "unit": "cm"}', 'ppbf-jump-cmj-height', 1, '2026-12-06')`,
      [ORG_A, ATHLETE_A],
    );
    const { readings, truncated } = await listMobilityReadings(ORG_A, ATHLETE_A);
    expect(truncated).toBe(false);
    // The two halves of one save share created_at; left comes before right every time.
    expect(readings.map((r) => [r.protocol_id, r.side, r.value])).toEqual([
      [KNEE, 'none', 10],
      [HIP_IR, 'left', 38],
      [HIP_IR, 'right', 32],
    ]);
    expect(readings[0]).toMatchObject({ unit: 'cm', method: 'tape_measure', test_name: 'Knee-to-wall (ankle)', note: 'after warm-up' });
    expect((await listMobilityReadings(ORG_B, ATHLETE_A)).readings).toEqual([]);
    expect((await listMobilityReadings(ORG_A, ATHLETE_B)).readings).toEqual([]);
  });

  test('a coach adds a test, a duplicate active name is refused, and the new test takes readings', async () => {
    const added = await addMobilityTest(ORG_A, { name: 'Wrist extension', how: 'Palm flat on the wall', equipment: '' });
    expect(added.protocol_id).toMatch(/^ppbf-mobility-c-[0-9a-f]{16}$/);
    const row = (await client.query(
      `select source_ref, measure_kind, active from pilot.assessment_protocols where organization_id = $1 and protocol_id = $2`,
      [ORG_A, added.protocol_id],
    )).rows[0];
    expect(row).toEqual({ source_ref: 'coach-added', measure_kind: 'physical_test', active: true });
    await expect(addMobilityTest(ORG_A, { name: 'Wrist extension', how: 'again' })).rejects.toBeInstanceOf(ConflictError);
    await expect(addMobilityTest(ORG_A, { name: 'Knee-to-wall (ankle)', how: 'again' })).rejects.toBeInstanceOf(ConflictError);
    await expect(addMobilityTest(ORG_A, { name: '  ', how: 'x' })).rejects.toBeInstanceOf(ValidationError);
    await expect(addMobilityTest(ORG_A, { name: 'x'.repeat(81), how: 'x' })).rejects.toBeInstanceOf(ValidationError);
    await save({ protocolId: added.protocol_id, readings: [{ side: 'right', value: 70 }] });
    expect((await listMobilityTests(ORG_B)).some((t) => t.protocol_id === added.protocol_id)).toBe(false);
  });

  test('taking a test off keeps its readings, refuses new ones, survives ensure, and it can be put back', async () => {
    const off = await setMobilityTestActive(ORG_A, HIP_IR, false);
    expect(off.active).toBe(false);
    await ensureMobilityStarterTests(ORG_A);
    const listed = (await listMobilityTests(ORG_A)).find((t) => t.protocol_id === HIP_IR);
    expect(listed).toMatchObject({ active: false, saved: true });
    const { readings } = await listMobilityReadings(ORG_A, ATHLETE_A);
    expect(readings.filter((r) => r.protocol_id === HIP_IR).every((r) => r.test_active === false)).toBe(true);
    const before = await assessmentCount();
    await expect(save()).rejects.toBeInstanceOf(ValidationError);
    expect(await assessmentCount()).toBe(before);
    expect((await setMobilityTestActive(ORG_A, HIP_IR, true)).active).toBe(true);
    await save({ administeredOn: '2026-12-02' });
  });

  test('putting a test back is refused when its name is active again; nothing outside the gym\'s mobility rows changes', async () => {
    await setMobilityTestActive(ORG_A, KNEE, false);
    await addMobilityTest(ORG_A, { name: 'Knee-to-wall (ankle)', how: 'our own wording' });
    await expect(setMobilityTestActive(ORG_A, KNEE, true)).rejects.toBeInstanceOf(ConflictError);
    await expect(setMobilityTestActive(ORG_A, 'ppbf-jump-cmj-height', false)).rejects.toBeInstanceOf(ValidationError);
    await expect(setMobilityTestActive(ORG_B, 'ppbf-mobility-c-0000000000000000', false)).rejects.toBeInstanceOf(NotFoundError);
    const foreign = (await listMobilityTests(ORG_A)).find((t) => t.source_ref === 'coach-added');
    await expect(setMobilityTestActive(ORG_B, foreign!.protocol_id, false)).rejects.toBeInstanceOf(NotFoundError);
    const jump = (await client.query(
      `select active from pilot.assessment_protocols where organization_id = $1 and protocol_id = 'ppbf-jump-cmj-height'`, [ORG_A],
    )).rows[0];
    expect(jump.active).toBe(true);
    await expect(setMobilityTestActive(ORG_A, HIP_IR, 'no')).rejects.toBeInstanceOf(ValidationError);
  });

  test('the bounds themselves are accepted: 0 and 180 degrees, 60 cm', async () => {
    const saved = await save({ athleteId: ATHLETE_A2, administeredOn: '2026-11-01', readings: [{ side: 'left', value: 0 }, { side: 'right', value: 180 }] });
    expect(saved.map((r) => r.value)).toEqual([0, 180]);
    const cm = await save({ athleteId: ATHLETE_A2, administeredOn: '2026-11-01', unit: 'cm', readings: [{ side: 'none', value: 60 }] });
    expect(cm[0]).toMatchObject({ value: 60, unit: 'cm', side: 'none' });
  });

  const RACE_ATHLETE = 'athlete-mobility-race';
  test.each([
    ['the test is taken off', 'MOBILITY_TEST_INVALID', (c: Client, protocolId: string) =>
      c.query(`update pilot.assessment_protocols set active = false where organization_id = $1 and protocol_id = $2`, [ORG_A, protocolId])],
    ['the athlete is deleted', 'Forbidden', (c: Client) =>
      c.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG_A, RACE_ATHLETE])],
  ] as const)('if %s between the checks and the write, the one statement writes nothing', async (label, expected, change) => {
    const test = await addMobilityTest(ORG_A, { name: `Race: ${label}`, how: 'x' });
    await client.query(`delete from pilot.athletes where organization_id = $1 and athlete_id = $2`, [ORG_A, RACE_ATHLETE]);
    await insertAthlete(client, ORG_A, RACE_ATHLETE, COACH_A);
    beforeStatement = { when: 'insert into pilot.assessments', run: (c) => change(c, test.protocol_id).then(() => undefined) };
    const before = await assessmentCount();
    try {
      const failure = await save({ athleteId: RACE_ATHLETE, protocolId: test.protocol_id }).then(() => null, (e: unknown) => e);
      if (expected === 'Forbidden') {
        expect(failure).not.toBeInstanceOf(ValidationError);
        expect((failure as Error).message).toMatch(/^Forbidden/);
      } else {
        expect(failure).toBeInstanceOf(ValidationError);
        expect((failure as ValidationError).code).toBe(expected);
      }
    } finally {
      beforeStatement = null;
    }
    expect(await assessmentCount()).toBe(before);
  });

  test('a mobility test cannot take a name the jump, shuttle or skill-rating rows need, so they can still be created', async () => {
    for (const name of ['Countermovement jump height', '20-m shuttle run']) {
      await expect(addMobilityTest(ORG_B, { name, how: 'x' })).rejects.toMatchObject({ code: 'MOBILITY_TEST_NAME_RESERVED' });
    }
    await expect(ensurePpbfAssessmentProtocols(ORG_B)).resolves.toBeUndefined();
  });

  test('a name held by another protocol of the gym is refused as in use, and hides a starter that wants it', async () => {
    await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ('org-mobility-c', 'c', 'active')`);
    await client.query(
      `insert into pilot.assessment_protocols (organization_id, protocol_id, name, measure_kind, quality_measured, protocol_summary)
       values ('org-mobility-c', 'PP-T06', 'Seated trunk rotation', 'physical_test', 'x', 'x')`,
    );
    await expect(addMobilityTest('org-mobility-c', { name: 'Seated trunk rotation', how: 'x' }))
      .rejects.toMatchObject({ code: 'MOBILITY_TEST_NAME_TAKEN' });
    const ids = (await listMobilityTests('org-mobility-c')).map((t) => t.protocol_id);
    expect(ids).toEqual(STARTER_IDS.filter((id) => id !== 'ppbf-mobility-trunk-rotation'));
  });

  test('past 500 readings the list is cut to the newest 500 and says so', async () => {
    await client.query(
      `insert into pilot.assessments (organization_id, assessment_id, athlete_id, assessment_type, result, protocol_id, protocol_version, administered_on)
       select $1, gen_random_uuid(), $2, 'physical_test', '{"value": 1, "unit": "deg", "side": "none", "method": "by_eye"}', $3, 1,
              date '2020-01-01' + g
       from generate_series(1, 501) g`,
      [ORG_A, ATHLETE_A2, KNEE],
    );
    const { readings, truncated } = await listMobilityReadings(ORG_A, ATHLETE_A2);
    expect(truncated).toBe(true);
    expect(readings).toHaveLength(500);
  });
});
