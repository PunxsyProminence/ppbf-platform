// Real PostgreSQL proof for pilot_slice_postgres_sparring_exposure_void_reason_scrub_migration.sql
// and its runner (lane PURGE-1 PR a, R-B; plan PR #2668, OVERWATCH GO check 2): the void guard
// admits the retention purge's name scrub of a voided segment's reason -- exactly what the purge's
// pattern makes of the old reason, nothing else moving -- and still refuses every other change to a
// voided segment: with the pattern set, another column changing, or a reason that is not exactly
// the scrubbed one; and with no pattern set, any change at all. The rest of the guard is unchanged.
// The runner's readiness read passes on the full schema and fails when the older guard is put back.
//
// Spins up the disposable local-only embedded Postgres the other suites use.
// It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-void-reason-scrub-pg-test-${process.pid}-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-sparring-exposure-void-reason-scrub-migration.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_void_reason_scrub';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-vrs';
const COACH = 'acct-vrs-coach';
const ADMIN = 'acct-vrs-admin';
const ATHLETE = 'ath-vrs';
// What namePattern(['Rosa Ortiz'], true) gives the purge, in the purge's form.
const PATTERN = '\\m(Rosa Ortiz|Ortiz|Rosa)\\M';
const REASON = 'Logged for Rosa Ortiz by mistake, not Rosa';
const SCRUBBED = 'Logged for [name] by mistake, not [name]';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let sequence = 0;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') {
        const { port } = address;
        server.close(() => resolve(port));
        return;
      }
      server.close(() => reject(new Error('Could not determine a free port')));
    });
  });
}

const connectionStringFor = (database: string) => `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;
const migrationSql = (name: string) => readFile(path.join(INFRA_DIR, `pilot_slice_postgres_${name}_migration.sql`), 'utf8');

/** A new segment, voided by the gym admin with REASON (or left live). */
async function segment(voided = true): Promise<string> {
  sequence += 1;
  const id = `exp-vrs-${sequence}`;
  await db.query(
    `insert into pilot.sparring_exposure
       (organization_id, exposure_id, athlete_id, segment_number, sparring_type, time_under_impact_sec,
        coach_observed_intensity, coach_observed_head_contact, supervising_coach_account_id, session_date)
     values ($1, $2, $3, $4, 'hard', 60, 'light', 'none', $5, current_date)`,
    [ORG, id, ATHLETE, sequence, COACH],
  );
  if (voided) {
    await db.query(
      `update pilot.sparring_exposure
          set voided_at = now(), voided_by_account_id = $3, voided_by_role = 'organization_admin', void_reason = $4
        where organization_id = $1 and exposure_id = $2`,
      [ORG, id, ADMIN, REASON],
    );
  }
  return id;
}

/** Runs one UPDATE on a segment in its own transaction, the purge's pattern set (or not) for it. */
async function updateWith(pattern: string | null, id: string, set: string, values: unknown[] = []) {
  await db.query('begin');
  try {
    if (pattern !== null) await db.query(`select set_config('pilot.name_scrub_pattern', $1, true)`, [pattern]);
    const result = await db.query(
      `update pilot.sparring_exposure set ${set} where organization_id = $1 and exposure_id = $2`,
      [ORG, id, ...values],
    );
    await db.query('commit');
    return result;
  } catch (error) {
    await db.query('rollback');
    throw error;
  }
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('expected the write to be refused');
}

const row = async (id: string) => (await db.query<{ r: Record<string, unknown> }>(
  `select to_jsonb(e) as r from pilot.sparring_exposure e where organization_id = $1 and exposure_id = $2`,
  [ORG, id],
)).rows[0].r;

const PURGE_SET = `void_reason = btrim(left(regexp_replace(void_reason, $3, '[name]', 'gi'), 500), E' \\t\\r\\n')`;

beforeAll(async () => {
  PG_PORT = await freePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  }) as ChildProcessByStdio<null, Readable, Readable>;
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => {
    stderrOutput += String(chunk);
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

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${TEST_DB_NAME}`);
  await admin.query(`create database ${TEST_DB_NAME}`);
  await admin.end();

  db = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await db.connect();
  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  await (helper.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>)(db, {
    infraDir: INFRA_DIR,
  });

  await db.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, 'Void Reason Gym', 'active')`,
    [ORG],
  );
  for (const [accountId, role] of [[COACH, 'coach'], [ADMIN, 'organization_admin']]) {
    await db.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`,
      [accountId, role, ORG],
    );
  }
  await db.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id,
        created_at, updated_at)
     values ($1, $2, 'Sam Rivera', '2011-02-09', 'youth-65', 'active', 'Guardian', true, $3, now(), now())`,
    [ORG, ATHLETE, COACH],
  );
});

afterAll(async () => {
  await db?.end().catch(() => {});
  await new Promise<void>((resolve) => {
    const safetyTimer = setTimeout(resolve, 15_000);
    safetyTimer.unref();
    serverProcess.once('exit', () => {
      clearTimeout(safetyTimer);
      resolve();
    });
    serverProcess.kill('SIGTERM');
  });
});

describe('the void guard admits the purge name scrub of a void reason, and nothing else', () => {
  test("with the purge's pattern set, the reason becomes exactly the scrubbed reason and nothing else moves", async () => {
    const id = await segment();
    const before = await row(id);
    expect((await updateWith(PATTERN, id, PURGE_SET, [PATTERN])).rowCount).toBe(1);
    const after = await row(id);
    expect(after.void_reason).toBe(SCRUBBED);
    expect({ ...after, void_reason: null }).toEqual({ ...before, void_reason: null });
  });

  test('with the pattern set, changing any other column is still refused, with or without the reason', async () => {
    const id = await segment();
    const before = await row(id);
    for (const [set, values] of [
      [`coach_note = 'edited'`, []],
      [`${PURGE_SET}, coach_note = 'edited'`, [PATTERN]],
      [`${PURGE_SET}, voided_at = null, voided_by_account_id = null, voided_by_role = null`, [PATTERN]],
      [`${PURGE_SET}, voided_by_account_id = 'someone-else'`, [PATTERN]],
      [`${PURGE_SET}, sparring_type = 'technical'`, [PATTERN]],
    ] as const) {
      expect(await refusal(updateWith(PATTERN, id, set, [...values]))).toMatch(/SPARRING_EXPOSURE_VOIDED/);
    }
    expect(await row(id)).toEqual(before);
  });

  test('with the pattern set, a reason that is not exactly what the pattern makes of the old one is refused', async () => {
    const id = await segment();
    const before = await row(id);
    for (const reason of [
      'Logged for [name] by mistake, not Rosa', // only part scrubbed
      'Logged for [name] by mistake', // more than the name removed
      'Some other reason entirely',
      `${SCRUBBED} `, // the scrubbed reason, untrimmed
    ]) {
      expect(await refusal(updateWith(PATTERN, id, 'void_reason = $3', [reason]))).toMatch(/SPARRING_EXPOSURE_VOIDED/);
    }
    // A different pattern from the one set: its result is not what the set pattern makes.
    expect(await refusal(updateWith('\\m(sam)\\M', id, PURGE_SET, [PATTERN]))).toMatch(/SPARRING_EXPOSURE_VOIDED/);
    expect(await row(id)).toEqual(before);
  });

  test('with no pattern set (or an empty one), even the exact scrub is refused', async () => {
    const id = await segment();
    expect(await refusal(updateWith(null, id, PURGE_SET, [PATTERN]))).toMatch(/SPARRING_EXPOSURE_VOIDED/);
    expect(await refusal(updateWith('', id, PURGE_SET, [PATTERN]))).toMatch(/SPARRING_EXPOSURE_VOIDED/);
    expect((await row(id)).void_reason).toBe(REASON);
  });

  test('the rest of the guard is unchanged: voided on insert, a void with another edit, and a no-op update', async () => {
    const live = await segment(false);
    expect(await refusal(updateWith(
      null, live,
      `voided_at = now(), voided_by_account_id = $3, voided_by_role = 'admin', void_reason = 'x', coach_note = 'edited'`,
      [ADMIN],
    ))).toMatch(/SPARRING_EXPOSURE_VOID_ONLY/);
    expect(await refusal(db.query(
      `insert into pilot.sparring_exposure
         (organization_id, exposure_id, athlete_id, segment_number, sparring_type, time_under_impact_sec,
          coach_observed_intensity, coach_observed_head_contact, supervising_coach_account_id, session_date,
          voided_at, voided_by_account_id, voided_by_role, void_reason)
       values ($1, 'exp-vrs-insert', $2, 999, 'hard', 60, 'light', 'none', $3, current_date, now(), $4, 'admin', 'wrong')`,
      [ORG, ATHLETE, COACH, ADMIN],
    ))).toMatch(/SPARRING_EXPOSURE_INSERT_VOIDED/);
    const voided = await segment();
    expect((await updateWith(null, voided, 'coach_note = coach_note')).rowCount).toBe(1);
  });
});

describe('the runner', () => {
  test('readiness passes on the full schema and fails once the older guard is put back', async () => {
    const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
    const apply = runner.applyMigrationTransaction as (client: Client, sql: string) => Promise<void>;
    await expect(apply(db, await migrationSql('sparring_exposure_void_reason_scrub'))).resolves.toBeUndefined();

    await db.query(await migrationSql('sparring_exposure_void'));
    await db.query('begin');
    try {
      await db.query('set local search_path to pg_catalog');
      const readiness = (await db.query(runner.READINESS_QUERY as string)).rows[0];
      expect(readiness).toEqual({ table_ready: true, trigger_ready: true, guard_ready: false });
    } finally {
      await db.query('rollback');
    }
    await expect(apply(db, await migrationSql('sparring_exposure_void_reason_scrub'))).resolves.toBeUndefined();
  });
});
