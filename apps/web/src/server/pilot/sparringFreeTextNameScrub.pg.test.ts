// Real PostgreSQL proof for pilot_slice_postgres_sparring_free_text_name_scrub_migration.sql and its
// runner (lane PURGE-1 PR b; plan PR #2690, OVERWATCH GO 2026-12-12): each sparring guard admits the
// retention purge's name scrub of its free text -- exactly what the purge's pattern makes of the old
// text, only while the pattern is set, nothing else moving, and an incident's updated_at kept (Q1 A)
// -- and still refuses, with the pattern set, a different wording, a second column moving with it,
// and a void being undone; with no pattern, any of it. The rest of each guard is unchanged. The
// runner's readiness read passes on the full schema and names each guard put back to an older one.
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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-sparring-free-text-scrub-pg-test-${process.pid}-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-sparring-free-text-name-scrub-migration.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_sparring_free_text_scrub';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-sfts';
const COACH = 'acct-sfts-coach';
const ADMIN = 'acct-sfts-admin';
const ATHLETE = 'ath-sfts';
// What namePattern(['Rosa Ortiz'], true) gives the purge, in the purge's form.
const PATTERN = '\\m(Rosa Ortiz|Ortiz|Rosa)\\M';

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

/** A voided segment whose three notes and reason all name Rosa. */
async function voidedSegment(): Promise<string> {
  sequence += 1;
  const id = `exp-sfts-${sequence}`;
  await db.query(
    `insert into pilot.sparring_exposure
       (organization_id, exposure_id, athlete_id, segment_number, sparring_type, time_under_impact_sec,
        coach_observed_intensity, coach_observed_head_contact, supervising_coach_account_id, session_date,
        coach_note, stopped_early, stop_reason, device_note)
     values ($1, $2, $3, $4, 'hard', 60, 'light', 'none', $5, (clock_timestamp() at time zone 'America/New_York')::date,
             'Paired with Rosa Ortiz', true, 'Rosa landed low', 'Rosa borrowed it')`,
    [ORG, id, ATHLETE, sequence, COACH],
  );
  await db.query(
    `update pilot.sparring_exposure
        set voided_at = now(), voided_by_account_id = $3, voided_by_role = 'organization_admin',
            void_reason = 'Logged for Rosa by mistake'
      where organization_id = $1 and exposure_id = $2`,
    [ORG, id, ADMIN],
  );
  return id;
}

/** An incident on a live segment, with notes naming Rosa; voided with a reason naming her when asked. */
async function incident(voided: boolean): Promise<string> {
  sequence += 1;
  const exposure = `exp-sfts-${sequence}`;
  await db.query(
    `insert into pilot.sparring_exposure
       (organization_id, exposure_id, athlete_id, segment_number, sparring_type, time_under_impact_sec,
        coach_observed_intensity, coach_observed_head_contact, supervising_coach_account_id, session_date)
     values ($1, $2, $3, $4, 'hard', 60, 'light', 'none', $5, (clock_timestamp() at time zone 'America/New_York')::date)`,
    [ORG, exposure, ATHLETE, sequence, COACH],
  );
  const id = (await db.query<{ id: string }>(
    `insert into pilot.sparring_incidents
       (organization_id, incident_id, exposure_id, incident_type, involved, coach_note,
        follow_up_note, follow_up_recorded_by_account_id, follow_up_recorded_at, recorded_by_account_id, recorded_by_role)
     values ($1, gen_random_uuid(), $2, 'H1_harder_than_agreed', 'partner', 'Rosa Ortiz went too hard',
             'Spoke to Rosa after', $3, now(), $3, 'coach')
     returning incident_id::text as id`,
    [ORG, exposure, COACH],
  )).rows[0].id;
  if (voided) {
    await db.query(
      `update pilot.sparring_incidents
          set voided_at = now(), voided_by_account_id = $3, voided_by_role = 'organization_admin',
              void_reason = 'Rosa was not there'
        where organization_id = $1 and incident_id = $2::uuid`,
      [ORG, id, ADMIN],
    );
  }
  return id;
}

/** Runs one UPDATE in its own transaction, the purge's pattern set (or not) for it. */
async function updateWith(pattern: string | null, table: 'exposure' | 'incident', id: string, set: string, values: unknown[] = []) {
  const where = table === 'exposure'
    ? 'pilot.sparring_exposure set ' + set + ' where organization_id = $1 and exposure_id = $2'
    : 'pilot.sparring_incidents set ' + set + ' where organization_id = $1 and incident_id = $2::uuid';
  await db.query('begin');
  try {
    if (pattern !== null) await db.query(`select set_config('pilot.name_scrub_pattern', $1, true)`, [pattern]);
    const result = await db.query(`update ${where}`, [ORG, id, ...values]);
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

const row = async (table: 'exposure' | 'incident', id: string) => (await db.query<{ r: Record<string, unknown> }>(
  table === 'exposure'
    ? `select to_jsonb(e) as r from pilot.sparring_exposure e where organization_id = $1 and exposure_id = $2`
    : `select to_jsonb(i) as r from pilot.sparring_incidents i where organization_id = $1 and incident_id = $2::uuid`,
  [ORG, id],
)).rows[0].r;

// The purge's own SET clauses (scrubGymNotes), with the pattern as $3.
const SEGMENT_SCRUB = `coach_note = regexp_replace(coach_note, $3, '[name]', 'gi'),
  stop_reason = regexp_replace(stop_reason, $3, '[name]', 'gi'),
  device_note = regexp_replace(device_note, $3, '[name]', 'gi')`;
const INCIDENT_SCRUB = `coach_note = case when coach_note ~* $3 then left(regexp_replace(coach_note, $3, '[name]', 'gi'), 2000) else coach_note end,
  follow_up_note = case when follow_up_note ~* $3 then left(regexp_replace(follow_up_note, $3, '[name]', 'gi'), 2000) else follow_up_note end,
  void_reason = case when void_reason ~* $3 then btrim(left(regexp_replace(void_reason, $3, '[name]', 'gi'), 500), E' \\t\\r\\n') else void_reason end`;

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
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, 'Free Text Gym', 'active')`,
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

describe("a voided segment's guard admits the purge name scrub of its notes, and nothing else", () => {
  test('with the pattern set, the three notes become exactly the scrubbed text and nothing else moves', async () => {
    const id = await voidedSegment();
    const before = await row('exposure', id);
    expect((await updateWith(PATTERN, 'exposure', id, SEGMENT_SCRUB, [PATTERN])).rowCount).toBe(1);
    expect(await row('exposure', id)).toEqual({
      ...before,
      coach_note: 'Paired with [name]',
      stop_reason: '[name] landed low',
      device_note: '[name] borrowed it',
    });
  });

  test('with the pattern set: a different wording, a second column moving with it, and a void undone are refused', async () => {
    const id = await voidedSegment();
    const before = await row('exposure', id);
    for (const [set, values] of [
      [`coach_note = 'Paired with someone'`, []],
      [`stop_reason = '[name] landed'`, []],
      [`device_note = 'Rosa borrowed it '`, []],
      [`${SEGMENT_SCRUB}, sparring_type = 'technical'`, [PATTERN]],
      [`${SEGMENT_SCRUB}, stopped_early = false`, [PATTERN]],
      [`${SEGMENT_SCRUB}, voided_at = null, voided_by_account_id = null, voided_by_role = null, void_reason = null`, [PATTERN]],
    ] as const) {
      expect(await refusal(updateWith(PATTERN, 'exposure', id, set, [...values]))).toMatch(/SPARRING_EXPOSURE_VOIDED/);
    }
    expect(await row('exposure', id)).toEqual(before);
  });

  test('with no pattern set, even the exact scrub is refused', async () => {
    const id = await voidedSegment();
    expect(await refusal(updateWith(null, 'exposure', id, SEGMENT_SCRUB, [PATTERN]))).toMatch(/SPARRING_EXPOSURE_VOIDED/);
  });
});

describe("an incident's guard admits the purge name scrub of its notes, and nothing else", () => {
  test('with the pattern set, the notes become exactly the scrubbed text; updated_at and every other column stay', async () => {
    const live = await incident(false);
    const before = await row('incident', live);
    expect((await updateWith(PATTERN, 'incident', live, INCIDENT_SCRUB, [PATTERN])).rowCount).toBe(1);
    expect(await row('incident', live)).toEqual({
      ...before, coach_note: '[name] went too hard', follow_up_note: 'Spoke to [name] after',
    });
    const voided = await incident(true);
    const beforeVoided = await row('incident', voided);
    expect((await updateWith(PATTERN, 'incident', voided, INCIDENT_SCRUB, [PATTERN])).rowCount).toBe(1);
    expect(await row('incident', voided)).toEqual({
      ...beforeVoided,
      coach_note: '[name] went too hard',
      follow_up_note: 'Spoke to [name] after',
      void_reason: '[name] was not there',
    });
  });

  test('with the pattern set: a different wording, a second column moving with it, and a void undone are refused', async () => {
    const live = await incident(false);
    const voided = await incident(true);
    const before = [await row('incident', live), await row('incident', voided)];
    for (const [id, set, values, refusalCode] of [
      [live, `coach_note = 'Someone went too hard'`, [], /SPARRING_INCIDENT_FIXED_FIELDS/],
      [live, `follow_up_note = 'Spoke to [name]'`, [], /SPARRING_INCIDENT_SET_ONCE/],
      [live, `${INCIDENT_SCRUB}, body_area = 'hand'`, [PATTERN], /SPARRING_INCIDENT_FIXED_FIELDS/],
      // The scrub moves coach_note too, so the fixed-facts check is the one that refuses.
      [live, `${INCIDENT_SCRUB}, follow_up_recorded_by_account_id = '${ADMIN}'`, [PATTERN], /SPARRING_INCIDENT_FIXED_FIELDS/],
      [live, `follow_up_note = 'Spoke to [name] after', follow_up_recorded_by_account_id = '${ADMIN}'`, [], /SPARRING_INCIDENT_SET_ONCE/],
      [voided, `void_reason = 'Someone was not there'`, [], /SPARRING_INCIDENT_VOIDED/],
      [voided, `${INCIDENT_SCRUB}, voided_at = null, voided_by_account_id = null, voided_by_role = null`, [PATTERN], /SPARRING_INCIDENT_FIXED_FIELDS/],
      [voided, `voided_at = null, voided_by_account_id = null, voided_by_role = null, void_reason = null`, [], /SPARRING_INCIDENT_VOIDED/],
      [voided, `void_reason = '[name] was not there', voided_at = null, voided_by_account_id = null, voided_by_role = null`, [], /SPARRING_INCIDENT_VOIDED/],
    ] as const) {
      expect(await refusal(updateWith(PATTERN, 'incident', id, set, [...values]))).toMatch(refusalCode);
    }
    expect([await row('incident', live), await row('incident', voided)]).toEqual(before);
  });

  test('with no pattern set, even the exact scrub is refused', async () => {
    const live = await incident(false);
    expect(await refusal(updateWith(null, 'incident', live, INCIDENT_SCRUB, [PATTERN]))).toMatch(/SPARRING_INCIDENT_FIXED_FIELDS/);
  });

  test('the rest of the incident guard is unchanged: a follow-up still lands once and bumps updated_at; never deleted', async () => {
    const live = await incident(false);
    const before = await row('incident', live);
    await updateWith(null, 'incident', live, `usab_report_filed_on = (clock_timestamp() at time zone 'America/New_York')::date, usab_report_recorded_by_account_id = '${COACH}', usab_report_recorded_at = now()`);
    const after = await row('incident', live);
    expect(after.usab_report_filed_on).not.toBeNull();
    expect(after.updated_at).not.toEqual(before.updated_at);
    expect(await refusal(db.query(
      `delete from pilot.sparring_incidents where organization_id = $1 and incident_id = $2::uuid`, [ORG, live],
    ))).toMatch(/SPARRING_INCIDENT_NOT_DELETABLE/);
  });
});

describe('the runner', () => {
  test('readiness passes on the full schema and names each guard put back to an older one', async () => {
    const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
    const apply = runner.applyMigrationTransaction as (client: Client, sql: string) => Promise<void>;
    await expect(apply(db, await migrationSql('sparring_free_text_name_scrub'))).resolves.toBeUndefined();

    await db.query(await migrationSql('sparring_exposure_void_reason_scrub'));
    await db.query(await migrationSql('sparring_incidents'));
    await db.query('begin');
    try {
      await db.query('set local search_path to pg_catalog');
      const readiness = (await db.query(runner.READINESS_QUERY as string)).rows[0];
      expect(readiness).toEqual({
        exposure_trigger_ready: true, exposure_guard_ready: false, incident_trigger_ready: true, incident_guard_ready: false,
      });
    } finally {
      await db.query('rollback');
    }
    await expect(apply(db, await migrationSql('sparring_free_text_name_scrub'))).resolves.toBeUndefined();
  });
});
