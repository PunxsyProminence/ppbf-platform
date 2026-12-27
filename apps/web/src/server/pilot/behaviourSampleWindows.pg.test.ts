// Real PostgreSQL proof of PATTERN-1d's storage (PunxsyProminence/ppbf-platform#2082;
// Q2 A): the window table and its migration. The migration applies over itself
// and its apply script finds every part ready; the table's guard holds what the
// server will rely on (no direct delete; close once; the opener's set-null and
// the purge's de-identify of a deleted athlete, and nothing else; inserts need
// a live athlete, an active opener of this gym in its role and an active
// behaviour name); a window still naming an athlete goes with the athlete row;
// the purge gives a window the same token as the child's reports. And
// PATTERN-1d-2's window functions: a window opens through the writer's run,
// presence and drill checks; a chance's episode is fixed by window and chance,
// so two coaches' taps of one chance are one attempt of one moment, even at
// once; a coach's second tap of a chance revises their first; the writer holds
// a window chance to the window and to a bare tap, and no full report joins a
// chance; a close waits for a tap in flight; only staff of this gym close or
// read back, and each coach reads back only their own taps.
//
// Spins up the disposable local-only embedded Postgres the other suites use.
// It NEVER connects to production or staging.

import { type ChildProcessByStdio, execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { NextRequest } from 'next/server';
import { Client, type PoolClient } from 'pg';

import { resolvePrincipal } from './auth';
import { readBehaviourReadingsForEvaluation } from './behaviourObservations';
import { closePool } from './db';
import { ValidationError } from './errors';
import { APPROVED_OBSERVER_CALIBRATION_V1 } from './learningPolicyApprovedV1';
import { observationFromStored } from './patterns/fromStore';
import { assessPairCalibration, pairKey } from './patterns/inference/reliability';

// The one stub, for the route tests: which session a request carries. http.ts and the routes run their own checks.
jest.mock('./auth', () => ({ ...jest.requireActual('./auth'), resolvePrincipal: jest.fn() }));
const mockResolvePrincipal = resolvePrincipal as jest.Mock;

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-behaviour-windows-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const APPLY_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-behaviour-sample-windows-migration.mjs');
const CLEANUP_SCRIPT = path.resolve(__dirname, '../../../scripts/pilot-cleanup-deleted-data.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_PATH = path.join(INFRA_DIR, 'pilot_slice_postgres_behaviour_sample_windows_migration.sql');
const TEST_DB_NAME = 'ppbf_test_behaviour_windows';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-bsw-1';
const OTHER_ORG = 'org-bsw-2';
const COACH_A = 'acct-bsw-coach-a';
const COACH_B = 'acct-bsw-coach-b';
const OTHER_GYM_COACH = 'acct-bsw-other';
const ATHLETE = 'ath-bsw-1';
const OTHER_ATHLETE = 'ath-bsw-2';
const LEAVING = 'ath-bsw-3';
const SOFT = 'ath-bsw-4';
const COACH_LAPSED = 'acct-bsw-lapsed';
const COACH_GONE = 'acct-bsw-gone';
const BOARD_MEMBER = 'acct-bsw-board';
// Coaches delivering the settle tests' live runs: one live run per coach (pilot_ssrun_one_live_per_coach).
const COACH_C = 'acct-bsw-coach-c';
const COACH_D = 'acct-bsw-coach-d';
// Coaches delivering W3-WINDOWS's take-back and settle runs.
const COACH_E = 'acct-bsw-coach-e';
const COACH_F = 'acct-bsw-coach-f';
const RETIRED_KEY = 'bk_fixture_bsw_retired';
const RUN = 'run-bsw-1';
const PLANNED_RUN = 'run-bsw-2';
const OTHER_RUN = 'run-bsw-3';
const DRILL = 'drill-bsw-1';
// A fixture key written straight to the table; keys the app makes are minted (bk_<hex>).
const KEY = 'bk_fixture_bsw_guard';
const OTHER_KEY = 'bk_fixture_bsw_other';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let windows: typeof import('./behaviourSampleWindows');
let writer: typeof import('./behaviourObservations');
let runs: typeof import('./sessionScriptRuns');
let presence: typeof import('./sessionRunAthletes');

function connectionStringFor(database: string): string {
  return `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;
}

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

function runCleanupScript(extraEnv: Record<string, string>) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    execFile(
      process.execPath,
      [CLEANUP_SCRIPT],
      {
        env: {
          ...process.env,
          AZURE_POSTGRES_CONNECTION_STRING: connectionStringFor(TEST_DB_NAME),
          PPBF_EXPECTED_POSTGRES_HOSTNAME: 'localhost',
          PPBF_EXPECTED_POSTGRES_DATABASE: TEST_DB_NAME,
          PPBF_POSTGRES_DISABLE_SSL: 'true',
          PPBF_RETENTION_STORAGE_ACCOUNT_URL: '',
          ...extraEnv,
        },
      },
      (_error, stdout, stderr) => {
        const line = `${stdout}${stderr}`.split('\n').find((entry) => entry.trim().startsWith('{'));
        if (!line) {
          reject(new Error(`No JSON output. stdout=${stdout} stderr=${stderr}`));
          return;
        }
        resolve(JSON.parse(line) as Record<string, unknown>);
      },
    );
  });
}

/** The database's refusal, as code and constraint. */
async function refusalOf(sql: string, params: unknown[]): Promise<{ code?: string; constraint?: string }> {
  try {
    await db.query(sql, params);
  } catch (error) {
    const pgError = error as { code?: string; constraint?: string };
    return { code: pgError.code, constraint: pgError.constraint };
  }
  return {};
}

/** An insert attempt with every column named; the database's refusal, or {} when it was taken. */
function tryInsert(o: {
  athlete?: string; opener?: string; role?: string; key?: string; run?: string; kind?: string; id?: string;
  closedAt?: string | null; deidentifiedAt?: string | null;
} = {}) {
  return refusalOf(
    `insert into pilot.behaviour_observations_windows
       (organization_id, athlete_id, behaviour_key, run_id, context_kind, context_id, task_constraint,
        opened_by_account_id, opened_by_role, closed_at, deidentified_at)
     values ($1, $2, $3, $4, $5, $6, 'controlled', $7, $8, $9, $10)`,
    [ORG, o.athlete ?? ATHLETE, o.key ?? KEY, o.run ?? RUN, o.kind ?? 'drill', o.id ?? DRILL, o.opener ?? COACH_A,
      o.role ?? 'coach', o.closedAt ?? null, o.deidentifiedAt ?? null],
  );
}

/** One window, written straight to the table as the window functions will. */
async function insertWindow(input: { athlete?: string; opener?: string; chances?: number } = {}): Promise<{ window_id: string; chances: number; closed_at: Date | null }> {
  const result = await db.query<{ window_id: string; chances: number; closed_at: Date | null }>(
    `insert into pilot.behaviour_observations_windows
       (organization_id, athlete_id, behaviour_key, run_id, context_kind, context_id, task_constraint,
        opened_by_account_id, opened_by_role${input.chances === undefined ? '' : ', chances'})
     values ($1, $2, $3, $4, 'drill', $5, 'controlled', $6, 'coach'${input.chances === undefined ? '' : ', $7'})
     returning window_id, chances, closed_at`,
    [ORG, input.athlete ?? ATHLETE, KEY, RUN, DRILL, input.opener ?? COACH_A, ...(input.chances === undefined ? [] : [input.chances])],
  );
  return result.rows[0];
}

beforeAll(async () => {
  PG_PORT = await freePort();
  serverProcess = spawn(
    process.execPath,
    [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  ) as ChildProcessByStdio<null, Readable, Readable>;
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
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, 'Fixture Gym', 'active'), ($2, 'Other Fixture Gym', 'active')`,
    [ORG, OTHER_ORG],
  );
  for (const [accountId, role, organizationId] of [
    [COACH_A, 'coach', ORG], [COACH_B, 'coach', ORG], [OTHER_GYM_COACH, 'coach', OTHER_ORG],
    [COACH_LAPSED, 'coach', ORG], [COACH_GONE, 'coach', ORG], [BOARD_MEMBER, 'board', ORG],
    [COACH_C, 'coach', ORG], [COACH_D, 'coach', ORG], [COACH_E, 'coach', ORG], [COACH_F, 'coach', ORG],
  ]) {
    await db.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`,
      [accountId, role, organizationId],
    );
    await db.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)`,
      [accountId, organizationId, role],
    );
  }
  for (const athleteId of [ATHLETE, OTHER_ATHLETE, LEAVING, SOFT]) {
    await db.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at, deleted_at)
       values ($1, $2, 'Fixture Athlete', '2012-04-03', 'youth-60', 'active', 'Guardian', true, $3, now(), now(), null)`,
      [ORG, athleteId, COACH_A],
    );
  }
  await db.query(
    `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
     values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`,
    [ORG],
  );
  await db.query(
    `insert into pilot.drill_library
       (organization_id, drill_id, lineage_id, name, category, target_behavior, purpose,
        standard_setup, execution, what_good_looks_like, what_bad_looks_like, contact_level, skill_id)
     values ($1, $2, 'lineage-bsw-1', 'Jab return', 'technical', 'b', 'p', 's', 'e', 'g', 'bad', 'none', 'SK-JAB-01')`,
    [ORG, DRILL],
  );
  await db.query(
    `insert into pilot.session_script_runs
       (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on,
        run_state, started_at, ended_at)
     values ($1, $2, null, null, $3, current_date, 'in_progress', now() - interval '1 hour', null),
            ($1, $4, null, null, $3, current_date, 'completed', now() - interval '1 hour', now())`,
    [ORG, RUN, COACH_A, OTHER_RUN],
  );
  // Another unplanned run the athlete was at: a report there differs from the window by its run alone.
  await db.query(
    `insert into pilot.session_run_athletes (organization_id, run_id, athlete_id, marked_by_account_id, marked_by_role)
     values ($1, $2, $3, $4, 'coach')`,
    [ORG, OTHER_RUN, ATHLETE, COACH_A],
  );
  await db.query(
    `insert into pilot.session_run_athletes (organization_id, run_id, athlete_id, marked_by_account_id, marked_by_role)
     values ($1, $2, $3, $6, 'coach'), ($1, $2, $4, $6, 'coach'), ($1, $2, $5, $6, 'coach')`,
    [ORG, RUN, ATHLETE, LEAVING, SOFT, COACH_A],
  );
  await db.query(
    'update pilot.organization_memberships set active_flag = false where account_id = $1 and organization_id = $2',
    [COACH_LAPSED, ORG],
  );
  await db.query(
    `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id)
     values ($1, $2, 'Fixture behaviour', 'SK-JAB-01', $3)`,
    [ORG, KEY, COACH_A],
  );
  await db.query(
    `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id)
     values ($1, $2, 'Fixture retired behaviour', 'SK-JAB-01', $3)`,
    [ORG, RETIRED_KEY, COACH_A],
  );
  await db.query(`update pilot.behaviour_keys set status = 'retired' where organization_id = $1 and behaviour_key = $2`, [ORG, RETIRED_KEY]);
  await db.query(
    `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id)
     values ($1, $2, 'Fixture other behaviour', 'SK-JAB-01', $3)`,
    [ORG, OTHER_KEY, COACH_A],
  );

  // A run that delivered a plan whose one block runs another drill: the window's drill was not part of it.
  await db.query(
    `insert into pilot.drill_library
       (organization_id, drill_id, lineage_id, name, category, target_behavior, purpose,
        standard_setup, execution, what_good_looks_like, what_bad_looks_like, contact_level, skill_id)
     values ($1, 'drill-bsw-2', 'lineage-bsw-2', 'Slip and counter', 'technical', 'b', 'p', 's', 'e', 'g', 'bad', 'none', 'SK-JAB-01')`,
    [ORG],
  );
  await db.query(
    `insert into pilot.session_scripts (organization_id, script_id, lineage_id, version, name, total_minutes, created_by_account_id)
     values ($1, 'scr-bsw-1', 'scr-bsw-1', 1, 'Plan', 10, $2)`,
    [ORG, COACH_A],
  );
  await db.query(
    `insert into pilot.session_script_blocks
       (organization_id, block_id, script_id, block_order, start_offset_min, end_offset_min, block_label, what_to_say, block_kind, drill_id)
     values ($1, 'blk-bsw-1', 'scr-bsw-1', 1, 0, 10, 'Block', 'say', 'drill_round', 'drill-bsw-2')`,
    [ORG],
  );
  await db.query(
    `insert into pilot.session_script_runs
       (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on,
        run_state, started_at, ended_at, current_block_id)
     values ($1, $2, 'scr-bsw-1', 1, $3, current_date, 'in_progress', now() - interval '1 hour', null, 'blk-bsw-1')`,
    [ORG, PLANNED_RUN, COACH_B],
  );
  await db.query(
    `insert into pilot.session_run_athletes (organization_id, run_id, athlete_id, marked_by_account_id, marked_by_role)
     values ($1, $2, $3, $4, 'coach')`,
    [ORG, PLANNED_RUN, ATHLETE, COACH_A],
  );

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  // db.ts only honors this when NODE_ENV is exactly 'test' (Jest sets it).
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  windows = await import('./behaviourSampleWindows');
  writer = await import('./behaviourObservations');
  runs = await import('./sessionScriptRuns');
  presence = await import('./sessionRunAthletes');

});

afterAll(async () => {
  await closePool().catch(() => {});
  await db?.end().catch(() => {});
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

describe('the migration', () => {
  test('applies again over itself, and its apply script finds every part ready', async () => {
    const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
    await db.query(sql);
    const apply = await nativeDynamicImport(pathToFileURL(APPLY_SCRIPT_PATH).href);
    await expect((apply.applyMigrationTransaction as (client: Client, sql: string) => Promise<void>)(db, sql)).resolves.toBeUndefined();
  });
});

describe('a window row', () => {
  test('opens with ten chances unless set, and the table keeps its numbers in bounds', async () => {
    expect(await insertWindow()).toEqual(expect.objectContaining({ chances: 10, closed_at: null }));
    expect((await insertWindow({ chances: 3 })).chances).toBe(3);
    expect(await refusalOf(
      `insert into pilot.behaviour_observations_windows
         (organization_id, athlete_id, behaviour_key, run_id, context_kind, context_id, task_constraint,
          opened_by_account_id, opened_by_role, chances)
       values ($1, $2, $3, $4, 'drill', $5, 'controlled', $6, 'coach', 51)`,
      [ORG, ATHLETE, KEY, RUN, DRILL, COACH_A],
    )).toEqual({ code: '23514', constraint: 'pilot_behaviour_windows_chances_check' });
  });

  test('a window is for a child marked present on that run of this gym (Q5 A)', async () => {
    expect(await tryInsert({ run: 'run-nowhere' })).toEqual({ code: '23514', constraint: 'pilot_behaviour_windows_present_on_run' });
    expect(await tryInsert({ athlete: OTHER_ATHLETE })).toEqual({ code: '23514', constraint: 'pilot_behaviour_windows_present_on_run' });
  });

  test('the drill or block is this gym\'s, and a context is one of the fixed nine: no free text', async () => {
    expect(await tryInsert({ kind: 'context', id: 'open_floor' })).toEqual({});
    expect(await tryInsert({ kind: 'context', id: 'Fixture_free_text' })).toEqual({ code: '23514', constraint: 'pilot_behaviour_windows_context_check' });
    expect(await tryInsert({ id: 'drill-nowhere' })).toEqual({ code: '23514', constraint: 'pilot_behaviour_windows_context_of_this_gym' });
    expect(await tryInsert({ kind: 'block', id: 'block-nowhere' })).toEqual({ code: '23514', constraint: 'pilot_behaviour_windows_context_of_this_gym' });
  });

  test('the open and close times are the database\'s, not the caller\'s', async () => {
    const row = await db.query<{ window_id: string; opened_at: Date }>(
      `insert into pilot.behaviour_observations_windows
         (organization_id, athlete_id, behaviour_key, run_id, context_kind, context_id, task_constraint,
          opened_by_account_id, opened_by_role, opened_at)
       values ($1, $2, $3, $4, 'drill', $5, 'controlled', $6, 'coach', '2099-01-01T00:00:00Z')
       returning window_id, opened_at`,
      [ORG, ATHLETE, KEY, RUN, DRILL, COACH_A],
    );
    expect(Math.abs(row.rows[0].opened_at.getTime() - Date.now())).toBeLessThan(60_000);
    const closed = await db.query<{ closed_at: Date }>(
      `update pilot.behaviour_observations_windows set closed_at = '9999-01-01T00:00:00Z'
        where organization_id = $1 and window_id = $2 returning closed_at`,
      [ORG, row.rows[0].window_id],
    );
    expect(Math.abs(closed.rows[0].closed_at.getTime() - Date.now())).toBeLessThan(60_000);
  });
});

describe('the table\'s guard', () => {
  let windowId: string;
  beforeAll(async () => {
    windowId = (await insertWindow()).window_id;
  });

  test.each([
    ['delete', 'delete from pilot.behaviour_observations_windows where organization_id = $1 and window_id = $2', 'pilot_behaviour_windows_no_delete'],
    ['change the number of chances', 'update pilot.behaviour_observations_windows set chances = 20 where organization_id = $1 and window_id = $2', 'pilot_behaviour_windows_append_only'],
    ['name another athlete', `update pilot.behaviour_observations_windows set athlete_id = 'ath-bsw-2' where organization_id = $1 and window_id = $2`, 'pilot_behaviour_windows_append_only'],
  ])('refuses to %s', async (_label, sql, constraint) => {
    expect(await refusalOf(sql, [ORG, windowId])).toEqual({ code: '23514', constraint });
  });

  test('closes once, and refuses to reopen or close again', async () => {
    const close = 'update pilot.behaviour_observations_windows set closed_at = now() where organization_id = $1 and window_id = $2';
    await db.query(close, [ORG, windowId]);
    expect(await refusalOf(close, [ORG, windowId])).toEqual({ code: '23514', constraint: 'pilot_behaviour_windows_append_only' });
    expect(await refusalOf(
      'update pilot.behaviour_observations_windows set closed_at = null where organization_id = $1 and window_id = $2', [ORG, windowId],
    )).toEqual({ code: '23514', constraint: 'pilot_behaviour_windows_append_only' });
  });

  test.each([
    ['an opener from another gym', { opener: OTHER_GYM_COACH }, 'pilot_behaviour_windows_opener_of_this_gym'],
    ['an athlete not on the roster', { athlete: 'ath-nowhere' }, 'pilot_behaviour_windows_live_athlete'],
    ['an anon token', { athlete: 'anon_00000000-0000-4000-8000-000000000000' }, 'pilot_behaviour_windows_live_athlete'],
    ['an athlete marked deleted', { athlete: SOFT, soft: true }, 'pilot_behaviour_windows_live_athlete'],
    ['an opener whose membership lapsed', { opener: COACH_LAPSED }, 'pilot_behaviour_windows_opener_of_this_gym'],
    ['a role the opener does not hold', { role: 'organization_admin' }, 'pilot_behaviour_windows_opener_of_this_gym'],
    ['a retired behaviour name', { key: RETIRED_KEY }, 'pilot_behaviour_windows_active_key'],
    ['a row already closed', { closedAt: '2026-01-01T00:00:00Z' }, 'pilot_behaviour_windows_live_athlete'],
    ['a row already de-identified', { deidentifiedAt: '2026-01-01T00:00:00Z' }, 'pilot_behaviour_windows_live_athlete'],
  ])('refuses a window from %s', async (_label, given, constraint) => {
    const { soft, ...overrides } = given as typeof given & { soft?: boolean };
    if (soft) await db.query('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [ORG, SOFT]);
    expect(await tryInsert(overrides)).toEqual({ code: '23514', constraint });
    if (soft) await db.query('update pilot.athletes set deleted_at = null where organization_id = $1 and athlete_id = $2', [ORG, SOFT]);
  });

  test('closing moves nothing else', async () => {
    const { window_id: other } = await insertWindow();
    expect(await refusalOf(
      'update pilot.behaviour_observations_windows set closed_at = now(), chances = 5 where organization_id = $1 and window_id = $2',
      [ORG, other],
    )).toEqual({ code: '23514', constraint: 'pilot_behaviour_windows_append_only' });
  });

  test('the opener\'s account going clears the opener and nothing else', async () => {
    const { window_id: theirs } = await insertWindow({ opener: COACH_GONE });
    await db.query('delete from pilot.organization_memberships where account_id = $1', [COACH_GONE]);
    await db.query('delete from pilot.accounts where account_id = $1', [COACH_GONE]);
    const row = await db.query<{ opened_by_account_id: string | null; athlete_id: string }>(
      'select opened_by_account_id, athlete_id from pilot.behaviour_observations_windows where organization_id = $1 and window_id = $2',
      [ORG, theirs],
    );
    expect(row.rows).toEqual([{ opened_by_account_id: null, athlete_id: ATHLETE }]);
  });

  test('refuses de-identification to anything but a token', async () => {
    const { window_id: softWindow } = await insertWindow({ athlete: SOFT });
    await db.query('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [ORG, SOFT]);
    expect(await refusalOf(
      `update pilot.behaviour_observations_windows set athlete_id = 'anon_bad', deidentified_at = now()
        where organization_id = $1 and window_id = $2`,
      [ORG, softWindow],
    )).toEqual({ code: '23514', constraint: 'pilot_behaviour_windows_append_only' });
    await db.query('update pilot.athletes set deleted_at = null where organization_id = $1 and athlete_id = $2', [ORG, SOFT]);
  });

  test('refuses de-identification while the athlete is on the roster', async () => {
    expect(await refusalOf(
      `update pilot.behaviour_observations_windows
          set athlete_id = 'anon_00000000-0000-4000-8000-000000000001', deidentified_at = now()
        where organization_id = $1 and window_id = $2`,
      [ORG, windowId],
    )).toEqual({ code: '23514', constraint: 'pilot_behaviour_windows_append_only' });
  });
});

type OpenInput = Parameters<typeof windows.openBehaviourWindow>[0];

/** Closes whatever window an earlier test left open on this athlete and behaviour, straight in the table. */
async function closeOpenWindowsOf(athleteId = ATHLETE, behaviourKey = KEY): Promise<void> {
  await db.query(
    `update pilot.behaviour_observations_windows set closed_at = now()
      where organization_id = $1 and athlete_id = $2 and behaviour_key = $3 and closed_at is null`,
    [ORG, athleteId, behaviourKey],
  );
}

/**
 * A new window: one open window per athlete and behaviour (PATTERN-2a), so a test that means to
 * open one first closes any an earlier test left open. joinOrOpen calls the function as it stands.
 */
const open = async (overrides: Partial<OpenInput> = {}) => {
  await closeOpenWindowsOf(overrides.athleteId, overrides.behaviourKey);
  return joinOrOpen(overrides);
};

const joinOrOpen = (overrides: Partial<OpenInput> = {}) => windows.openBehaviourWindow({
  organizationId: ORG,
  athleteId: ATHLETE,
  behaviourKey: KEY,
  runId: RUN,
  context: { drillId: DRILL },
  taskConstraint: 'controlled',
  openedByAccountId: COACH_A,
  openedByRole: 'coach',
  ...overrides,
});

const tap = (windowId: string, chance: number, observer: string, polarity: 'occurrence' | 'counterexample') => windows.recordWindowTap({
  organizationId: ORG, windowId, chance, polarity, observerAccountId: observer, authorRole: 'coach',
});

/** A live plain run delivered by `coach`, with the athlete marked present on it. */
async function liveRunMarked(runId: string, coach: string): Promise<void> {
  await db.query(
    `insert into pilot.session_script_runs
       (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on, run_state, started_at)
     values ($1, $2, null, null, $3, current_date, 'in_progress', now() - interval '1 minute')`,
    [ORG, runId, coach],
  );
  await db.query(
    `insert into pilot.session_run_athletes (organization_id, run_id, athlete_id, marked_by_account_id, marked_by_role)
     values ($1, $2, $3, $4, 'coach')`,
    [ORG, runId, ATHLETE, coach],
  );
}

/** A transaction on its own connection holding the lock `sql` takes, until the caller commits it. */
async function holding(sql: string, params: unknown[]): Promise<Client> {
  const holder = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await holder.connect();
  await holder.query('begin');
  await holder.query(sql, params);
  return holder;
}

describe('opening a window (PATTERN-1d-2; Q5 A, Q7 A)', () => {
  test('opens under the run, for a present athlete, with ten chances unless set', async () => {
    const row = await open();
    expect(row).toEqual(expect.objectContaining({
      athlete_id: ATHLETE, behaviour_key: KEY, run_id: RUN, context_kind: 'drill', context_id: DRILL,
      task_constraint: 'controlled', chances: 10, opened_by_account_id: COACH_A, closed_at: null,
    }));
    expect((await open({ chances: 3 })).chances).toBe(3);
  });

  test('is refused for an athlete not marked present, a drill not in the gym, or a bad number', async () => {
    await expect(open({ athleteId: OTHER_ATHLETE })).rejects.toThrow('not marked present');
    await expect(open({ context: { drillId: 'drill-nowhere' } })).rejects.toThrow('not in this gym');
    await expect(open({ chances: 51 })).rejects.toThrow('A window has 1 to 50 chances.');
    await expect(open({ taskConstraint: 'sparring' })).rejects.toThrow('taskConstraint must be one of');
    await expect(open({ behaviourKey: RETIRED_KEY })).rejects.toThrow('not on the active list');
  });

  test('a window opens only on a live run: a settled one is refused (Overwatch 7086220125)', async () => {
    await expect(open({ runId: OTHER_RUN })).rejects.toThrow('That session run has ended.');
    await expect(open({ runId: 'run-nowhere' })).rejects.toThrow('That session run is not in this gym.');
  });

  test('an open behind a settle in flight waits for it, and is then refused', async () => {
    await liveRunMarked('run-bsw-settling', COACH_C);
    // A settle on another connection, not yet committed.
    const settling = await holding(
      `update pilot.session_script_runs set run_state = 'completed', ended_at = now()
        where organization_id = $1 and run_id = 'run-bsw-settling'`,
      [ORG],
    );
    let queued = false;
    const opening = open({ runId: 'run-bsw-settling' });
    opening.catch(() => undefined);
    try {
      queued = await waiters(1);
    } finally {
      await settling.query('commit');
      await settling.end();
    }
    expect(queued).toBe(true);
    await expect(opening).rejects.toThrow('That session run has ended.');
  });

  test('a settle behind an open in flight waits for it, then closes the new window', async () => {
    await liveRunMarked('run-bsw-open-first', COACH_C);
    // Pause the open once it holds the run: hold the behaviour name it reads for share.
    const holder = await holding(
      'select 1 from pilot.behaviour_keys where organization_id = $1 and behaviour_key = $2 for update', [ORG, KEY],
    );
    const opening = open({ runId: 'run-bsw-open-first' });
    opening.catch(() => undefined);
    let finishing: Promise<unknown> = Promise.resolve();
    const queued: boolean[] = [];
    try {
      queued.push(await waiters(1));
      finishing = runs.finishSessionScriptRun(ORG, COACH_C, 'run-bsw-open-first', { runState: 'completed' });
      finishing.catch(() => undefined);
      queued.push(await waiters(2));
    } finally {
      await holder.query('commit');
      await holder.end();
    }
    expect(queued).toEqual([true, true]);
    const { window_id: windowId } = await opening;
    await finishing;
    expect((await db.query<{ closed_at: Date | null }>(
      'select closed_at from pilot.behaviour_observations_windows where organization_id = $1 and window_id = $2', [ORG, windowId],
    )).rows[0].closed_at).not.toBeNull();
  });

  test('an open behind a presence take-back holding the run waits without deadlock, then is refused (the run before the mark)', async () => {
    await liveRunMarked('run-bsw-takeback', COACH_D);
    // Pause the take-back once it holds the run: hold the athlete row it checks next.
    const holder = await holding(
      'select 1 from pilot.athletes where organization_id = $1 and athlete_id = $2 for update', [ORG, ATHLETE],
    );
    const taking = presence.setRunAthletePresent({
      actor: { accountId: COACH_D, role: 'coach', organizationId: ORG, athleteId: null },
      runId: 'run-bsw-takeback', athleteId: ATHLETE, present: false,
    });
    taking.catch(() => undefined);
    let opening: Promise<unknown> = Promise.resolve();
    const queued: boolean[] = [];
    try {
      queued.push(await waiters(1));
      opening = open({ runId: 'run-bsw-takeback' });
      opening.catch(() => undefined);
      queued.push(await waiters(2));
    } finally {
      await holder.query('commit');
      await holder.end();
    }
    expect(queued).toEqual([true, true]);
    await taking;
    await expect(opening).rejects.toThrow('not marked present');
    await runs.finishSessionScriptRun(ORG, COACH_D, 'run-bsw-takeback', { runState: 'completed' });
  });

  test('a drill that was not part of the run\'s plan is refused (the writer\'s check, which the table cannot make)', async () => {
    await expect(open({ runId: PLANNED_RUN })).rejects.toThrow('That drill was not part of that session run.');
    expect(await open({ runId: PLANNED_RUN, context: { blockId: 'blk-bsw-1' } })).toEqual(expect.objectContaining({ context_kind: 'block' }));
  });
});

describe('retiring a name against its windows (SIA-01)', () => {
  let made = 0;
  /** A name of its own, so no other test's window is on it. */
  async function freshName(): Promise<string> {
    made += 1;
    const key = `bk_fixture_bsw_retire_${made}`;
    await db.query(
      `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id)
       values ($1, $2, 'Fixture name to retire', 'SK-JAB-01', $3)`,
      [ORG, key, COACH_A],
    );
    return key;
  }
  const retire = (behaviourKey: string) => writer.retireBehaviourKey({ organizationId: ORG, behaviourKey, accountId: COACH_B, role: 'coach' });
  const state = async (key: string) => (await db.query<{ status: string; open: number }>(
    `select k.status, (select count(*)::int from pilot.behaviour_observations_windows w
                        where w.organization_id = k.organization_id and w.behaviour_key = k.behaviour_key and w.closed_at is null) as open
       from pilot.behaviour_keys k where k.organization_id = $1 and k.behaviour_key = $2`,
    [ORG, key],
  )).rows[0];

  test('refused while a window on a running session is open on it, and allowed once that window is closed', async () => {
    const key = await freshName();
    await joinOrOpen({ behaviourKey: key });
    await expect(retire(key)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('A window is open') });
    expect(await state(key)).toEqual({ status: 'active', open: 1 });
    await closeOpenWindowsOf(ATHLETE, key);
    expect(await retire(key)).toMatchObject({ status: 'retired' });
    await expect(joinOrOpen({ behaviourKey: key })).rejects.toThrow('That behaviour name is not on the active list.');
  });

  test('a window left open on a session that has ended does not hold the name', async () => {
    const key = await freshName();
    await db.query(
      `insert into pilot.behaviour_observations_windows
         (organization_id, athlete_id, behaviour_key, run_id, context_kind, context_id, task_constraint,
          opened_by_account_id, opened_by_role)
       values ($1, $2, $3, $4, 'context', 'session', 'controlled', $5, 'coach')`,
      [ORG, ATHLETE, key, OTHER_RUN, COACH_A],
    );
    expect(await retire(key)).toMatchObject({ status: 'retired' });
  });

  test('a retire behind an open in flight waits for it, sees the window, and is refused', async () => {
    const key = await freshName();
    // Pause the open at its insert, the name's row already held: writes to the window table wait, reads do not.
    const holder = await holding('lock table pilot.behaviour_observations_windows in share mode', []);
    const opening = joinOrOpen({ behaviourKey: key });
    opening.catch(() => undefined);
    let retiring: Promise<unknown> = Promise.resolve();
    const queued: boolean[] = [];
    try {
      queued.push(await waiters(1));
      retiring = retire(key);
      retiring.catch(() => undefined);
      queued.push(await waiters(2));
    } finally {
      await holder.query('commit');
      await holder.end();
    }
    expect(queued).toEqual([true, true]);
    await opening;
    await expect(retiring).rejects.toMatchObject({ status: 409 });
    expect(await state(key)).toEqual({ status: 'active', open: 1 });
    await closeOpenWindowsOf(ATHLETE, key);
  });

  test('an open behind a retire in flight waits for it, and is then refused: no window on a retired name', async () => {
    const key = await freshName();
    // Pause the retire with the name already set and not committed: at its audit row, which an open never
    // writes, so nothing but the name's row can hold the open back.
    const holder = await holding('lock table pilot.audit_events in share mode', []);
    const retiring = retire(key);
    retiring.catch(() => undefined);
    let opening: Promise<unknown> = Promise.resolve();
    const queued: boolean[] = [];
    try {
      queued.push(await waiters(1));
      opening = joinOrOpen({ behaviourKey: key });
      opening.catch(() => undefined);
      queued.push(await waiters(2));
    } finally {
      await holder.query('commit');
      await holder.end();
    }
    expect(queued).toEqual([true, true]);
    await retiring;
    await expect(opening).rejects.toThrow('That behaviour name is not on the active list.');
    expect(await state(key)).toEqual({ status: 'retired', open: 0 });
  });
});

describe('one open window per athlete and behaviour in the gym (PATTERN-2a; Overwatch 7088669068, 7090923249 A)', () => {
  const openCount = async () => (await db.query<{ n: number }>(
    `select count(*)::int as n from pilot.behaviour_observations_windows
      where organization_id = $1 and athlete_id = $2 and behaviour_key = $3 and closed_at is null`,
    [ORG, ATHLETE, KEY],
  )).rows[0].n;

  /** Fires two opens at once, both paused at the window insert until both are queued; their windows. */
  async function twoAtOnce(first: Partial<OpenInput>, second: Partial<OpenInput>) {
    await closeOpenWindowsOf();
    // Hold the behaviour name each open reads for share before it inserts: an open that gets that far waits there.
    const holder = await holding(
      'select 1 from pilot.behaviour_keys where organization_id = $1 and behaviour_key = $2 for update', [ORG, KEY],
    );
    const opens = [joinOrOpen(first), joinOrOpen(second)];
    for (const opening of opens) opening.catch(() => undefined);
    let queued = false;
    try {
      // One waits at the name, the other behind it on the athlete-and-behaviour lock.
      queued = await waiters(2);
    } finally {
      await holder.query('commit');
      await holder.end();
    }
    expect(queued).toBe(true);
    return Promise.all(opens);
  }

  test('two opens at once on one run make one window, and the second caller gets it to join', async () => {
    const [a, b] = await twoAtOnce({ openedByAccountId: COACH_A }, { openedByAccountId: COACH_B });
    expect(b.window_id).toBe(a.window_id);
    expect(await openCount()).toBe(1);
  });

  test('two opens at once from two live runs make one window too: the rule is gym-wide', async () => {
    const [a, b] = await twoAtOnce({}, { runId: PLANNED_RUN, context: { blockId: 'blk-bsw-1' }, openedByAccountId: COACH_B });
    expect(b.window_id).toBe(a.window_id);
    expect(await openCount()).toBe(1);
  });

  test('two opens at once still make one window where the database\'s default isolation is repeatable read', async () => {
    // The open sets READ COMMITTED itself; a server default must not change the answer.
    await db.query(`alter database ${TEST_DB_NAME} set default_transaction_isolation = 'repeatable read'`);
    await closePool();
    try {
      const [a, b] = await twoAtOnce({ openedByAccountId: COACH_A }, { openedByAccountId: COACH_B });
      expect(b.window_id).toBe(a.window_id);
      expect(await openCount()).toBe(1);
    } finally {
      await db.query(`alter database ${TEST_DB_NAME} reset default_transaction_isolation`);
      await closePool();
    }
  });

  test('a later open joins the open window as it stands, whatever task, context and chances were asked', async () => {
    const first = await open();
    const joined = await joinOrOpen({
      runId: PLANNED_RUN, context: { blockId: 'blk-bsw-1' }, taskConstraint: 'live', chances: 3, openedByAccountId: COACH_B,
    });
    expect(joined).toEqual(first);
    // Another behaviour, or another athlete, is another window.
    expect((await open({ behaviourKey: OTHER_KEY })).window_id).not.toBe(first.window_id);
    expect(await openCount()).toBe(1);
  });

  test('a window on a run the athlete was taken off is not joined: refused, saying what ends it (Overwatch 7091097843 A1)', async () => {
    const actor = { accountId: COACH_B, role: 'coach' as const, organizationId: ORG, athleteId: null };
    await closeOpenWindowsOf();
    const stale = await joinOrOpen({ runId: PLANNED_RUN, context: { blockId: 'blk-bsw-1' }, openedByAccountId: COACH_B });
    // Old data: since W3-WINDOWS a take-back closes the athlete's windows on its run, so the window this
    // refusal is for is one whose mark was taken back before that shipped. Stamped straight in the table.
    await db.query(
      `update pilot.session_run_athletes set removed_at = clock_timestamp(), removed_by_account_id = $4
        where organization_id = $1 and run_id = $2 and athlete_id = $3`,
      [ORG, PLANNED_RUN, ATHLETE, COACH_B],
    );
    try {
      // The whole message, as a ValidationError (the routes answer it as a 400).
      const refusal = await joinOrOpen().then(() => null, (error: unknown) => error);
      expect(refusal).toBeInstanceOf(ValidationError);
      expect((refusal as Error).message).toBe(
        'This athlete has an open window for this behaviour in another session where they are no longer marked present. '
        + 'It ends when that session is settled or its coach closes it.',
      );
      expect(windows.STALE_WINDOW).toBe(
        'This athlete has an open window for this behaviour in another session where they are no longer marked present. '
        + 'It ends when that session is settled or its coach closes it.',
      );
      // Nothing was opened beside it, and it stays open for its own run to settle or close.
      expect(await openCount()).toBe(1);
    } finally {
      await presence.setRunAthletePresent({ actor, runId: PLANNED_RUN, athleteId: ATHLETE, present: true });
    }
    // Marked present there again, that old window is joinable again (it was never closed). After a real
    // take-back the window is closed and a re-mark starts a new one: pinned in the W3-WINDOWS block.
    expect((await joinOrOpen()).window_id).toBe(stale.window_id);
  });

  test('a closed window does not hold the place: the next open is a new window', async () => {
    const first = await open();
    await windows.closeBehaviourWindow({ organizationId: ORG, windowId: first.window_id, closedByAccountId: COACH_A });
    const next = await joinOrOpen();
    expect(next.window_id).not.toBe(first.window_id);
    expect(next.closed_at).toBeNull();
  });

  test('another gym\'s open window on the same athlete id and behaviour key is not this gym\'s: the open makes a new one', async () => {
    // Athlete ids are unique per gym only, so the same id can be a child in another gym.
    await db.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at, deleted_at)
       values ($1, $2, 'Fixture Athlete', '2012-04-03', 'youth-60', 'active', 'Guardian', true, $3, now(), now(), null)`,
      [OTHER_ORG, ATHLETE, OTHER_GYM_COACH],
    );
    await db.query(
      `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id)
       values ($1, $2, 'Fixture other behaviour', 'SK-JAB-01', $3)`,
      [OTHER_ORG, OTHER_KEY, OTHER_GYM_COACH],
    );
    await db.query(
      `insert into pilot.session_script_runs
         (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on, run_state, started_at)
       values ($1, 'run-bsw-2a-othergym', null, null, $2, current_date, 'in_progress', now() - interval '1 minute')`,
      [OTHER_ORG, OTHER_GYM_COACH],
    );
    try {
      await db.query(
        `insert into pilot.session_run_athletes (organization_id, run_id, athlete_id, marked_by_account_id, marked_by_role)
         values ($1, 'run-bsw-2a-othergym', $2, $3, 'coach')`,
        [OTHER_ORG, ATHLETE, OTHER_GYM_COACH],
      );
      const theirs = await windows.openBehaviourWindow({
        organizationId: OTHER_ORG, athleteId: ATHLETE, behaviourKey: OTHER_KEY, runId: 'run-bsw-2a-othergym',
        context: { attemptContext: 'session' }, taskConstraint: 'controlled', openedByAccountId: OTHER_GYM_COACH, openedByRole: 'coach',
      });
      const ours = await open({ behaviourKey: OTHER_KEY });
      expect(ours.window_id).not.toBe(theirs.window_id);
      expect(ours.opened_by_account_id).toBe(COACH_A);
      await windows.closeBehaviourWindow({ organizationId: OTHER_ORG, windowId: theirs.window_id, closedByAccountId: OTHER_GYM_COACH });
    } finally {
      await db.query(
        `update pilot.session_script_runs set run_state = 'completed', ended_at = now()
          where organization_id = $1 and run_id = 'run-bsw-2a-othergym'`,
        [OTHER_ORG],
      );
    }
  });

  test('a caller refused by the run or presence checks learns nothing of the open window', async () => {
    await open();
    await db.query(
      `insert into pilot.session_script_runs
         (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on, run_state, started_at)
       values ($1, 'run-bsw-2a-absent', null, null, $2, current_date, 'in_progress', now() - interval '1 minute')`,
      [ORG, COACH_D],
    );
    try {
      await expect(joinOrOpen({ runId: 'run-bsw-2a-absent', openedByAccountId: COACH_D })).rejects.toThrow('not marked present');
      await expect(joinOrOpen({ runId: OTHER_RUN })).rejects.toThrow('That session run has ended.');
    } finally {
      await db.query(
        `update pilot.session_script_runs set run_state = 'completed', ended_at = now() where organization_id = $1 and run_id = 'run-bsw-2a-absent'`,
        [ORG],
      );
    }
  });
});

/** The reports on one chance of a window, oldest first, as written. */
async function readingsOf(windowId: string, chance: number) {
  return (await db.query<{
    observation_id: string; observer_account_id: string; episode_id: string; session_key: string; task_constraint: string;
    attribution_target: string; attribution_certainty: string; polarity: string; supersedes_observation_id: string | null;
    observed_at: Date; created_at: Date;
  }>(
    `select observation_id, observer_account_id, episode_id, session_key, task_constraint, attribution_target,
            attribution_certainty, polarity, supersedes_observation_id, observed_at, created_at
       from pilot.behaviour_observations where organization_id = $1 and episode_id = $2
      order by created_at, observation_id`,
    [ORG, writer.windowEpisodeId(ORG, windowId, chance)],
  )).rows;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits (up to 10 s) until `count` lock requests are queued; false if they never are. */
async function waiters(count: number): Promise<boolean> {
  for (let tries = 0; tries < 200; tries += 1) {
    const { rows } = await db.query<{ n: number }>('select count(*)::int as n from pg_locks where not granted');
    if (rows[0].n >= count) return true;
    await sleep(50);
  }
  return false;
}

/** Holds a chance's episode lock from another connection, as a tap in flight would. */
async function holdEpisode(windowId: string, chance: number): Promise<Client> {
  const holder = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await holder.connect();
  await holder.query('begin');
  await holder.query(
    `select pg_advisory_xact_lock(hashtextextended('pilot.behaviour_observations|' || $1 || '|' || $2, 0))`,
    [ORG, writer.windowEpisodeId(ORG, windowId, chance)],
  );
  return holder;
}

async function release(holder: Client): Promise<void> {
  await holder.query('commit');
  await holder.end();
}

const close = (windowId: string, by = COACH_A) => windows.closeBehaviourWindow({ organizationId: ORG, windowId, closedByAccountId: by });

/** A report straight through the writer on a window chance: a bare tap unless overridden. */
const direct = (windowId: string, chance: number, overrides: Partial<import('./behaviourObservations').RecordBehaviourObservationInput> = {}) =>
  writer.recordBehaviourObservation({
    organizationId: ORG, athleteId: ATHLETE, behaviourKey: KEY, observerAccountId: COACH_A, authorRole: 'coach',
    session: { runId: RUN }, context: { drillId: DRILL }, windowChance: { windowId, chance }, taskConstraint: 'controlled',
    polarity: 'occurrence', attributionTarget: 'unresolved', attributionCertainty: 'uncertain', ...overrides,
  });

describe('a presence mark taken back closes that athlete\'s open windows on that run (W3-WINDOWS; Overwatch 7091097843, 7111507024)', () => {
  const TB_RUN = 'run-bsw-w3-takeback';
  const SETTLE_RUN = 'run-bsw-w3-settle';
  const THIRD_KEY = 'bk_fixture_bsw_third';
  const actorOf = (accountId: string) => ({ accountId, role: 'coach' as const, organizationId: ORG, athleteId: null });
  const mark = (athleteId: string, present: boolean, runId = TB_RUN, coach = COACH_E) =>
    presence.setRunAthletePresent({ actor: actorOf(coach), runId, athleteId, present });
  const closedAtOf = async (windowId: string) => (await db.query<{ closed_at: Date | null }>(
    'select closed_at from pilot.behaviour_observations_windows where organization_id = $1 and window_id = $2', [ORG, windowId],
  )).rows[0].closed_at;
  const markRemovedAt = async (athleteId: string, runId = TB_RUN) => (await db.query<{ removed_at: Date | null }>(
    'select removed_at from pilot.session_run_athletes where organization_id = $1 and run_id = $2 and athlete_id = $3',
    [ORG, runId, athleteId],
  )).rows[0].removed_at;
  const lastAudit = async (athleteId: string) => (await db.query<{ details: Record<string, unknown> }>(
    `select details from pilot.audit_events
      where organization_id = $1 and entity_type = 'session_run_athlete' and entity_id = $2
      order by audit_id desc limit 1`,
    [ORG, `${TB_RUN}:${athleteId}`],
  )).rows[0]?.details;
  /** ATHLETE marked on TB_RUN, with no open window of theirs on KEY anywhere, then a new one on TB_RUN. */
  // The race tests count queued lock requests database-wide (waiters): none may be queued before they start.
  const nothingQueued = async () => (await db.query<{ n: number }>(
    'select count(*)::int as n from pg_locks where not granted',
  )).rows[0].n === 0;
  const freshWindow = async (behaviourKey = KEY) => {
    await mark(ATHLETE, true);
    return (await open({ runId: TB_RUN, behaviourKey, openedByAccountId: COACH_E })).window_id;
  };

  beforeAll(async () => {
    for (const runId of [TB_RUN, SETTLE_RUN]) {
      await db.query(
        `insert into pilot.session_script_runs
           (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on, run_state, started_at)
         values ($1, $2, null, null, $3, current_date, 'in_progress', now() - interval '1 minute')`,
        [ORG, runId, runId === TB_RUN ? COACH_E : COACH_F],
      );
      await db.query(
        `insert into pilot.session_run_athletes (organization_id, run_id, athlete_id, marked_by_account_id, marked_by_role)
         values ($1, $2, $3, $5, 'coach'), ($1, $2, $4, $5, 'coach')`,
        [ORG, runId, ATHLETE, OTHER_ATHLETE, runId === TB_RUN ? COACH_E : COACH_F],
      );
    }
    await db.query(
      `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id)
       values ($1, $2, 'Fixture third behaviour', 'SK-JAB-01', $3)`,
      [ORG, THIRD_KEY, COACH_A],
    );
  });

  afterAll(async () => {
    await closeOpenWindowsOf(ATHLETE, THIRD_KEY);
    await closeOpenWindowsOf(OTHER_ATHLETE, KEY);
    await runs.finishSessionScriptRun(ORG, COACH_E, TB_RUN, { runState: 'completed' });
  });

  test('closes every open window of that athlete on that run, and nothing else; the audit names them', async () => {
    // Closed before the take-back: its close time must not move.
    const closedBefore = await freshWindow();
    await close(closedBefore);
    const closedBeforeAt = (await closedAtOf(closedBefore))?.toISOString();
    const mine = await freshWindow();
    const mineOther = await freshWindow(OTHER_KEY);
    const theirs = (await open({ runId: TB_RUN, athleteId: OTHER_ATHLETE, openedByAccountId: COACH_E })).window_id;
    // The same athlete on another live run, on a third behaviour (one open window per athlete and behaviour).
    const elsewhere = (await open({ behaviourKey: THIRD_KEY })).window_id;

    expect((await mark(ATHLETE, false)).outcome).toBe('unmarked');

    expect(await closedAtOf(mine)).not.toBeNull();
    expect(await closedAtOf(mineOther)).not.toBeNull();
    expect(await closedAtOf(theirs)).toBeNull();
    expect(await closedAtOf(elsewhere)).toBeNull();
    expect((await closedAtOf(closedBefore))?.toISOString()).toBe(closedBeforeAt);
    expect(await lastAudit(ATHLETE)).toEqual({
      run_id: TB_RUN, athlete_id: ATHLETE, present: false, closed_window_ids: [mine, mineOther].sort(),
    });
    await expect(tap(mine, 1, COACH_E, 'occurrence')).rejects.toThrow('not marked present');
    await close(theirs);
    await close(elsewhere);
  });

  test('a take-back that takes no mark away closes nothing and writes nothing (an old window stays open)', async () => {
    const old = await freshWindow();
    // Old data: a mark taken back before W3-WINDOWS shipped, its window left open.
    await db.query(
      `update pilot.session_run_athletes set removed_at = clock_timestamp(), removed_by_account_id = $4
        where organization_id = $1 and run_id = $2 and athlete_id = $3`,
      [ORG, TB_RUN, ATHLETE, COACH_E],
    );
    const auditsBefore = (await db.query<{ n: number }>('select count(*)::int as n from pilot.audit_events')).rows[0].n;
    expect((await mark(ATHLETE, false)).outcome).toBe('unchanged');
    expect(await closedAtOf(old)).toBeNull();
    expect((await db.query<{ n: number }>('select count(*)::int as n from pilot.audit_events')).rows[0].n).toBe(auditsBefore);
    await close(old);
  });

  test('closing is once: a re-mark does not bring the window back, and the next open is a new window (behaviour change)', async () => {
    const ended = await freshWindow();
    await mark(ATHLETE, false);
    expect((await mark(ATHLETE, true)).outcome).toBe('marked');
    expect(await closedAtOf(ended)).not.toBeNull();
    const next = await joinOrOpen({ runId: TB_RUN, openedByAccountId: COACH_E });
    expect(next.window_id).not.toBe(ended);
    expect(next.closed_at).toBeNull();
    await close(next.window_id);
  });

  test('the close is in the take-back\'s transaction: while it waits on the window, the mark still stands', async () => {
    const windowId = await freshWindow();
    expect(await nothingQueued()).toBe(true);
    const holder = await holding(
      'select 1 from pilot.behaviour_observations_windows where organization_id = $1 and window_id = $2 for update',
      [ORG, windowId],
    );
    const taking = mark(ATHLETE, false);
    taking.catch(() => undefined);
    let queued = false;
    let standingWhileWaiting: Date | null | undefined;
    try {
      queued = await waiters(1);
      standingWhileWaiting = await markRemovedAt(ATHLETE);
    } finally {
      await release(holder);
    }
    expect(queued).toBe(true);
    expect(standingWhileWaiting).toBeNull();
    expect((await taking).outcome).toBe('unmarked');
    expect(await markRemovedAt(ATHLETE)).not.toBeNull();
    expect(await closedAtOf(windowId)).not.toBeNull();
  });

  test('a tap in flight and a take-back: no deadlock; the tap lands, then the window closes', async () => {
    const windowId = await freshWindow();
    expect(await nothingQueued()).toBe(true);
    // This interleaving only: the tap already holds the mark and the window when the take-back starts.
    // The take-back's own order (mark before window) is held by its comment in sessionRunAthletes.ts.
    // Pause the tap once it holds the mark and the window (for share): hold its chance's episode lock.
    const holder = await holdEpisode(windowId, 1);
    const tapping = tap(windowId, 1, COACH_E, 'occurrence');
    tapping.catch(() => undefined);
    let taking: Promise<{ outcome: string }> = Promise.resolve({ outcome: 'none' });
    const queued: boolean[] = [];
    try {
      queued.push(await waiters(1));
      taking = mark(ATHLETE, false);
      taking.catch(() => undefined);
      // The take-back queues on the mark the tap holds.
      queued.push(await waiters(2));
    } finally {
      await release(holder);
    }
    expect(queued).toEqual([true, true]);
    expect(await tapping).toEqual({ chance: 1, polarity: 'occurrence' });
    expect((await taking).outcome).toBe('unmarked');
    expect(await closedAtOf(windowId)).not.toBeNull();
    expect((await readingsOf(windowId, 1)).map((row) => row.observer_account_id)).toEqual([COACH_E]);
  });

  test('a join from another run behind a take-back in flight looks once more, and opens a new window (Q3 A)', async () => {
    const stale = await freshWindow();
    expect(await nothingQueued()).toBe(true);
    // Pause the take-back after its mark update, at the window close: hold the window row.
    const holder = await holding(
      'select 1 from pilot.behaviour_observations_windows where organization_id = $1 and window_id = $2 for update',
      [ORG, stale],
    );
    const taking = mark(ATHLETE, false);
    taking.catch(() => undefined);
    let joining: Promise<{ window_id: string; run_id: string }> = Promise.resolve({ window_id: '', run_id: '' });
    const queued: boolean[] = [];
    try {
      queued.push(await waiters(1));
      // From RUN, where the athlete is marked: it reads the window open, then waits on the mark on TB_RUN.
      joining = joinOrOpen();
      joining.catch(() => undefined);
      queued.push(await waiters(2));
    } finally {
      await release(holder);
    }
    expect(queued).toEqual([true, true]);
    expect((await taking).outcome).toBe('unmarked');
    const joined = await joining;
    expect(joined.window_id).not.toBe(stale);
    expect(joined.run_id).toBe(RUN);
    expect(await closedAtOf(stale)).not.toBeNull();
    await close(joined.window_id);
  });

  test('a settle with no athlete id still closes every open window on its run, every athlete\'s (Q1 A)', async () => {
    const mine = (await open({ runId: SETTLE_RUN, openedByAccountId: COACH_F })).window_id;
    const theirs = (await open({ runId: SETTLE_RUN, athleteId: OTHER_ATHLETE, openedByAccountId: COACH_F })).window_id;
    await runs.finishSessionScriptRun(ORG, COACH_F, SETTLE_RUN, { runState: 'completed' });
    expect(await closedAtOf(mine)).not.toBeNull();
    expect(await closedAtOf(theirs)).not.toBeNull();
  });
});

describe('taps (PATTERN-1d-2; Q2 A, Q3 A, Q8 A)', () => {
  let windowId: string;
  beforeAll(async () => {
    windowId = (await open()).window_id;
  });

  test('two coaches\' taps of one chance are one episode, fixed by window and chance, with the window\'s task and an unsaid cause', async () => {
    // A tap returns what was tapped and nothing else: not the chance's time, which may be another coach's.
    expect(await tap(windowId, 1, COACH_A, 'occurrence')).toEqual({ chance: 1, polarity: 'occurrence' });
    expect(await tap(windowId, 1, COACH_B, 'counterexample')).toEqual({ chance: 1, polarity: 'counterexample' });
    const [first, second] = await readingsOf(windowId, 1);
    expect([first.observer_account_id, second.observer_account_id]).toEqual([COACH_A, COACH_B]);
    expect(first.episode_id).toMatch(/^ep:[0-9a-f]{8}-[0-9a-f]{4}-5/);
    expect(first).toEqual(expect.objectContaining({
      session_key: `run:${RUN}`, task_constraint: 'controlled',
      attribution_target: 'unresolved', attribution_certainty: 'uncertain',
    }));
    expect(second.observed_at.toISOString()).toBe(first.observed_at.toISOString());
  });

  test('a coach\'s second tap of a chance revises their first and keeps its moment', async () => {
    const [before] = (await readingsOf(windowId, 1)).filter((row) => row.observer_account_id === COACH_A);
    await tap(windowId, 1, COACH_A, 'counterexample');
    const changed = (await readingsOf(windowId, 1)).slice(-1)[0];
    expect(changed).toEqual(expect.objectContaining({
      observer_account_id: COACH_A, supersedes_observation_id: before.observation_id, polarity: 'counterexample',
    }));
    expect(changed.observed_at.toISOString()).toBe(before.observed_at.toISOString());
  });

  test('each coach reads back only their own taps, as they stand; only staff of this gym read back', async () => {
    await tap(windowId, 2, COACH_B, 'occurrence');
    expect(await windows.listMyWindowTaps({ organizationId: ORG, windowId, observerAccountId: COACH_A }))
      .toEqual([{ chance: 1, polarity: 'counterexample' }]);
    expect(await windows.listMyWindowTaps({ organizationId: ORG, windowId, observerAccountId: COACH_B }))
      .toEqual([{ chance: 1, polarity: 'counterexample' }, { chance: 2, polarity: 'occurrence' }]);
    for (const outsider of [COACH_LAPSED, OTHER_GYM_COACH, BOARD_MEMBER]) {
      await expect(windows.listMyWindowTaps({ organizationId: ORG, windowId, observerAccountId: outsider }))
        .rejects.toThrow('Only staff of this gym can read back window taps.');
    }
  });

  test('a chance outside the window, or another gym\'s window, is refused', async () => {
    await expect(tap(windowId, 11, COACH_A, 'occurrence')).rejects.toThrow('A chance in this window is 1 to 10.');
    await expect(tap(windowId, 0, COACH_A, 'occurrence')).rejects.toThrow('A chance in this window is 1 to 10.');
    await expect(windows.recordWindowTap({
      organizationId: OTHER_ORG, windowId, chance: 1, polarity: 'occurrence', observerAccountId: OTHER_GYM_COACH, authorRole: 'coach',
    })).rejects.toThrow('That window is not in this gym.');
  });

  test('the writer holds a window chance to the window (athlete, behaviour, run, drill, task) and to a bare tap', async () => {
    const mismatch = 'That window is about another athlete, behaviour, session, drill or task.';
    await expect(direct(windowId, 4, { athleteId: LEAVING })).rejects.toThrow(mismatch);
    await expect(direct(windowId, 4, { behaviourKey: OTHER_KEY })).rejects.toThrow(mismatch);
    // Another live unplanned run the athlete is at: it differs from the window's by the run alone.
    await liveRunMarked('run-bsw-elsewhere', COACH_D);
    try {
      await expect(direct(windowId, 4, { session: { runId: 'run-bsw-elsewhere' } })).rejects.toThrow(mismatch);
    } finally {
      await runs.finishSessionScriptRun(ORG, COACH_D, 'run-bsw-elsewhere', { runState: 'completed' });
    }
    // An ended run is refused before the window is read (SWEEP-RACE-1).
    await expect(direct(windowId, 4, { session: { runId: OTHER_RUN } })).rejects.toThrow('That session run has ended.');
    await expect(direct(windowId, 4, { session: { runId: PLANNED_RUN }, context: { blockId: 'blk-bsw-1' } })).rejects.toThrow(mismatch);
    await expect(direct(windowId, 4, { context: { attemptContext: 'open_floor' } })).rejects.toThrow(mismatch);
    await expect(direct(windowId, 4, { taskConstraint: 'live' })).rejects.toThrow(mismatch);
    const bare = 'A window tap is shown or not shown, with no cause, note, time, fatigue or view.';
    await expect(direct(windowId, 4, { attributionTarget: 'athlete', attributionCertainty: 'stated' })).rejects.toThrow(bare);
    await expect(direct(windowId, 4, { note: 'free text' })).rejects.toThrow(bare);
    await expect(direct(windowId, 4, { observedAt: new Date(Date.now() - 3_600_000).toISOString() })).rejects.toThrow(bare);
    await expect(direct(windowId, 4, { sameMomentAs: '00000000-0000-4000-8000-000000000000' }))
      .rejects.toThrow('A window tap names its window chance and no other moment.');
    expect(await readingsOf(windowId, 4)).toEqual([]);
  });

  test('a full report cannot join a tap\'s chance as a report of the same moment', async () => {
    const [tapped] = await readingsOf(windowId, 2);
    await expect(writer.recordBehaviourObservation({
      organizationId: ORG, athleteId: ATHLETE, behaviourKey: KEY, observerAccountId: COACH_A, authorRole: 'coach',
      session: { runId: RUN }, context: { drillId: DRILL }, sameMomentAs: tapped.observation_id, taskConstraint: 'live',
      polarity: 'counterexample', attributionTarget: 'athlete', attributionCertainty: 'stated',
    })).rejects.toThrow('That report is a tap in a sampled window or a draft; tap it there instead.');
    expect(await readingsOf(windowId, 2)).toHaveLength(1);
  });

  test('two first taps of one chance at once still take one moment', async () => {
    const holder = await holdEpisode(windowId, 5);
    const first = tap(windowId, 5, COACH_A, 'occurrence');
    const second = tap(windowId, 5, COACH_B, 'counterexample');
    // Both taps queued on the chance's lock before it is let go; let go whatever happens, so a failure cannot hang.
    let queued = false;
    try {
      queued = await waiters(2);
    } finally {
      await release(holder);
    }
    await Promise.all([first, second]);
    expect(queued).toBe(true);
    const readings = await readingsOf(windowId, 5);
    expect(readings).toHaveLength(2);
    expect(readings[1].observed_at.toISOString()).toBe(readings[0].observed_at.toISOString());
  });

  test('a close waits for a tap in flight, so the tap lands while the window is open', async () => {
    const other = (await open()).window_id;
    const holder = await holdEpisode(other, 1);
    let closedEarly = false;
    let tapQueued = false;
    let closedWhileTapping = true;
    let letGo = new Date(0);
    const tapping = tap(other, 1, COACH_A, 'occurrence');
    let closing: ReturnType<typeof close> = Promise.reject(new Error('the close never started'));
    closing.catch(() => undefined);
    try {
      // The tap holds the window and waits on the chance's lock; then the close queues behind the tap.
      tapQueued = await waiters(1);
      closing = close(other).then((row) => {
        closedEarly = true;
        return row;
      });
      await waiters(2);
      closedWhileTapping = closedEarly;
      letGo = (await db.query<{ at: Date }>('select clock_timestamp() as at')).rows[0].at;
    } finally {
      // Let go whatever happens, so a failure cannot hang the run.
      await release(holder);
    }
    const [, closed] = await Promise.all([tapping, closing]);
    expect(tapQueued).toBe(true);
    expect(closedWhileTapping).toBe(false);
    // The close is stamped when it takes the row, after the tap it waited for, not when it began.
    const [reading] = await readingsOf(other, 1);
    expect(new Date(closed.closed_at as string).getTime()).toBeGreaterThanOrEqual(letGo.getTime());
    expect(new Date(closed.closed_at as string).getTime()).toBeGreaterThanOrEqual(reading.created_at.getTime());
  });

  test('a closed window takes no tap; only staff of this gym close it, and only once', async () => {
    // Its own window: an open in an earlier test of this block closed the shared one (one per athlete and behaviour).
    const windowId = (await open()).window_id;
    await expect(windows.closeBehaviourWindow({ organizationId: OTHER_ORG, windowId, closedByAccountId: OTHER_GYM_COACH }))
      .rejects.toThrow('That window is not in this gym.');
    for (const outsider of [COACH_LAPSED, BOARD_MEMBER]) {
      await expect(close(windowId, outsider)).rejects.toThrow('Only staff of this gym can close a window.');
    }
    expect((await close(windowId)).closed_at).not.toBeNull();
    await expect(tap(windowId, 3, COACH_A, 'occurrence')).rejects.toThrow('That window is closed.');
    await expect(close(windowId)).rejects.toThrow('That window is already closed.');
  });
});

describe('joining a window, and the reports route (PATTERN-1e; Overwatch 7084899452 points 1 and 2)', () => {
  const change = (windowId: string, polarity: 'occurrence' | 'counterexample', observer = COACH_A) => windows.changeLastWindowTap({
    organizationId: ORG, windowId, polarity, observerAccountId: observer, authorRole: 'coach',
  });

  test('the open windows of a run, for a second coach to join: that run\'s open ones only; staff of this gym only', async () => {
    const joinable = (await open()).window_id;
    // Another behaviour: one window per athlete and behaviour is open at a time (PATTERN-2a).
    const closedOne = (await open({ behaviourKey: OTHER_KEY })).window_id;
    await close(closedOne);
    const elsewhere = (await open({ behaviourKey: OTHER_KEY, runId: PLANNED_RUN, context: { blockId: 'blk-bsw-1' } })).window_id;
    const listed = (await windows.listOpenBehaviourWindows({ organizationId: ORG, runId: RUN, readerAccountId: COACH_B }))
      .map((row) => row.window_id);
    expect(listed).toContain(joinable);
    expect(listed).not.toContain(closedOne);
    expect(listed).not.toContain(elsewhere);
    expect(await windows.listOpenBehaviourWindows({ organizationId: OTHER_ORG, runId: RUN, readerAccountId: OTHER_GYM_COACH }))
      .toEqual([]);
    for (const outsider of [COACH_LAPSED, OTHER_GYM_COACH, BOARD_MEMBER]) {
      await expect(windows.listOpenBehaviourWindows({ organizationId: ORG, runId: RUN, readerAccountId: outsider }))
        .rejects.toThrow('Only staff of this gym can read a window.');
    }
  });

  test('a joining coach gets the chance the count stands at -- the highest anyone has tapped, plus one -- and nothing of the taps', async () => {
    const windowId = (await open()).window_id;
    const current = (reader = COACH_B) => windows.currentWindowChance({ organizationId: ORG, windowId, readerAccountId: reader });
    expect(await current()).toBe(1);
    await tap(windowId, 1, COACH_A, 'occurrence');
    await tap(windowId, 3, COACH_A, 'counterexample');
    expect(await current()).toBe(4);
    // A later tap of a lower chance, or a revision, does not move it back.
    await tap(windowId, 2, COACH_B, 'occurrence');
    await tap(windowId, 3, COACH_A, 'occurrence');
    expect(await current(COACH_A)).toBe(4);
    // Point 2 as ruled: past the last chance it reads chances + 1; the screen (1f) shows the window full.
    await tap(windowId, 10, COACH_B, 'occurrence');
    expect(await current()).toBe(11);
    await expect(current(BOARD_MEMBER)).rejects.toThrow('Only staff of this gym can read a window.');
    await expect(windows.currentWindowChance({ organizationId: OTHER_ORG, windowId, readerAccountId: OTHER_GYM_COACH }))
      .rejects.toThrow('That window is not in this gym.');
  });

  test('change last tap revises the coach\'s most recent tap (Q8 A), not their highest chance nor another coach\'s', async () => {
    const windowId = (await open()).window_id;
    await expect(change(windowId, 'occurrence')).rejects.toThrow('You have no tap on this window to change.');
    await tap(windowId, 2, COACH_A, 'occurrence');
    await tap(windowId, 1, COACH_A, 'occurrence');
    await tap(windowId, 3, COACH_B, 'occurrence');
    expect(await change(windowId, 'counterexample')).toEqual({ chance: 1, polarity: 'counterexample' });
    expect(await windows.listMyWindowTaps({ organizationId: ORG, windowId, observerAccountId: COACH_A }))
      .toEqual([{ chance: 1, polarity: 'counterexample' }, { chance: 2, polarity: 'occurrence' }]);
    // Changed again, the same tap is still the last; it revises, never adds.
    expect(await change(windowId, 'occurrence')).toEqual({ chance: 1, polarity: 'occurrence' });
    expect(await readingsOf(windowId, 1)).toHaveLength(3);
    await close(windowId);
    await expect(change(windowId, 'counterexample')).rejects.toThrow('That window is closed.');
  });

  test('the reports route leaves out the taps of a window still open, every chance and coach, and shows them once it closes', async () => {
    const windowId = (await open()).window_id;
    await tap(windowId, 1, COACH_A, 'occurrence');
    await tap(windowId, 5, COACH_B, 'counterexample');
    await tap(windowId, 10, COACH_A, 'occurrence');
    await tap(windowId, 10, COACH_B, 'occurrence');
    const tappedAll = [1, 5, 10].map((chance) => writer.windowEpisodeId(ORG, windowId, chance));
    const tapped = tappedAll[0];
    const plain = await writer.recordBehaviourObservation({
      organizationId: ORG, athleteId: ATHLETE, behaviourKey: KEY, observerAccountId: COACH_B, authorRole: 'coach',
      session: { runId: RUN }, context: { drillId: DRILL }, taskConstraint: 'live',
      polarity: 'occurrence', attributionTarget: 'athlete', attributionCertainty: 'probable',
    });
    const listed = async () => (await writer.listBehaviourObservations(ORG, ATHLETE, 500)).map((row) => row.episode_id);
    for (const episode of tappedAll) expect(await listed()).not.toContain(episode);
    expect(await listed()).toContain(plain.episode_id);
    await close(windowId);
    for (const episode of tappedAll) expect(await listed()).toContain(episode);
    expect(await listed()).toContain(tapped);
  });

  test('the reports route still answers where the window table is not yet applied', async () => {
    await db.query('alter table pilot.behaviour_observations_windows rename to behaviour_observations_windows_away');
    try {
      expect((await writer.listBehaviourObservations(ORG, ATHLETE, 500)).length).toBeGreaterThan(0);
    } finally {
      await db.query('alter table pilot.behaviour_observations_windows_away rename to behaviour_observations_windows');
    }
  });
});

describe('a settling run closes its windows; the tier engine reads no open window (PATTERN-1e-2; Overwatch 7085598624 points 1 and 2)', () => {
  const LIVE_RUN = 'run-bsw-live';
  const IDLE_RUN = 'run-bsw-idle';
  const closedAtOf = async (windowId: string) => (await db.query<{ closed_at: Date | null }>(
    'select closed_at from pilot.behaviour_observations_windows where organization_id = $1 and window_id = $2', [ORG, windowId],
  )).rows[0].closed_at;
  const liveRun = async (runId: string, coach: string) => {
    await db.query(
      `insert into pilot.session_script_runs
         (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on, run_state, started_at)
       values ($1, $2, null, null, $3, current_date, 'in_progress', now() - interval '1 minute')`,
      [ORG, runId, coach],
    );
    await db.query(
      `insert into pilot.session_run_athletes (organization_id, run_id, athlete_id, marked_by_account_id, marked_by_role)
       values ($1, $2, $3, $4, 'coach')`,
      [ORG, runId, ATHLETE, coach],
    );
  };

  let otherGymWindow: string;

  beforeAll(async () => {
    await liveRun(LIVE_RUN, COACH_C);
    await liveRun(IDLE_RUN, COACH_D);
    // Another gym with a run of the same id, and an open window on it: a settle here must not touch it.
    await db.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at, deleted_at)
       values ($1, 'ath-bsw-elsewhere', 'Fixture Athlete', '2012-04-03', 'youth-60', 'active', 'Guardian', true, $2, now(), now(), null)`,
      [OTHER_ORG, OTHER_GYM_COACH],
    );
    await db.query(
      `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id)
       values ($1, $2, 'Fixture behaviour', 'SK-JAB-01', $3)`,
      [OTHER_ORG, KEY, OTHER_GYM_COACH],
    );
    await db.query(
      `insert into pilot.session_script_runs
         (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on, run_state, started_at)
       values ($1, $2, null, null, $3, current_date, 'in_progress', now() - interval '1 minute')`,
      [OTHER_ORG, LIVE_RUN, OTHER_GYM_COACH],
    );
    await db.query(
      `insert into pilot.session_run_athletes (organization_id, run_id, athlete_id, marked_by_account_id, marked_by_role)
       values ($1, $2, 'ath-bsw-elsewhere', $3, 'coach')`,
      [OTHER_ORG, LIVE_RUN, OTHER_GYM_COACH],
    );
    otherGymWindow = (await db.query<{ window_id: string }>(
      `insert into pilot.behaviour_observations_windows
         (organization_id, athlete_id, behaviour_key, run_id, context_kind, context_id, task_constraint,
          opened_by_account_id, opened_by_role)
       values ($1, 'ath-bsw-elsewhere', $2, $3, 'context', 'session', 'controlled', $4, 'coach')
       returning window_id`,
      [OTHER_ORG, KEY, LIVE_RUN, OTHER_GYM_COACH],
    )).rows[0].window_id;
  });

  const otherGymWindowOpen = async () => (await db.query<{ closed_at: Date | null }>(
    'select closed_at from pilot.behaviour_observations_windows where organization_id = $1 and window_id = $2',
    [OTHER_ORG, otherGymWindow],
  )).rows[0].closed_at === null;

  test('a coach finishing the run closes its open windows, and only its own; a tap is then refused and the taps show', async () => {
    const windowId = (await open({ runId: LIVE_RUN })).window_id;
    // Another behaviour, closed before the third opens on it: one open window per athlete and behaviour (PATTERN-2a).
    const closedFirst = (await open({ runId: LIVE_RUN, behaviourKey: OTHER_KEY })).window_id;
    await close(closedFirst);
    const firstClose = await closedAtOf(closedFirst);
    const elsewhere = (await open({ behaviourKey: OTHER_KEY })).window_id;
    await tap(windowId, 1, COACH_A, 'occurrence');
    await runs.finishSessionScriptRun(ORG, COACH_C, LIVE_RUN, { runState: 'completed' });
    expect(await closedAtOf(windowId)).not.toBeNull();
    expect((await closedAtOf(closedFirst))?.toISOString()).toBe(firstClose?.toISOString());
    expect(await closedAtOf(elsewhere)).toBeNull();
    expect(await otherGymWindowOpen()).toBe(true);
    // Told the session has ended, not only that the window is closed (SWEEP-RACE-1).
    await expect(tap(windowId, 2, COACH_A, 'occurrence')).rejects.toThrow('That session run has ended.');
    expect((await writer.listBehaviourObservations(ORG, ATHLETE, 500)).map((row) => row.episode_id))
      .toContain(writer.windowEpisodeId(ORG, windowId, 1));
    await close(elsewhere);
  });

  test('the tier engine reads no tap of a window still open, and every tap once it closes', async () => {
    const windowId = (await open({ chances: 50 })).window_id;
    await tap(windowId, 2, COACH_A, 'occurrence');
    await tap(windowId, 7, COACH_B, 'counterexample');
    await tap(windowId, 50, COACH_A, 'occurrence');
    const tapped = [2, 7, 50].map((chance) => writer.windowEpisodeId(ORG, windowId, chance));
    const read = async () => (await writer.listBehaviourReadingsForEvaluation(ORG, KEY)).map((row) => row.episode_id);
    const before = await read();
    expect(before.length).toBeGreaterThan(0);
    for (const episode of tapped) expect(before).not.toContain(episode);
    await close(windowId);
    const after = await read();
    for (const episode of tapped) expect(after).toContain(episode);
  });

  // With a future `now` the sweep settles every live run of the gym, the suite's own fixture runs too,
  // so it runs after the last test that opens a window on them.
  test('the idle sweep settling a forgotten run closes its open windows too', async () => {
    const windowId = (await open({ runId: IDLE_RUN })).window_id;
    await tap(windowId, 1, COACH_B, 'occurrence');
    expect(await runs.closeIdleSessionRuns(ORG, { now: new Date(Date.now() + 4 * 3_600_000) })).toContain(IDLE_RUN);
    expect(await closedAtOf(windowId)).not.toBeNull();
    expect(await otherGymWindowOpen()).toBe(true);
  });

  test('settling a run and the tier engine still work where the window table is not yet applied', async () => {
    await liveRun('run-bsw-away', COACH_C);
    await liveRun('run-bsw-away-idle', COACH_D);
    await db.query('alter table pilot.behaviour_observations_windows rename to behaviour_observations_windows_away');
    try {
      expect((await runs.finishSessionScriptRun(ORG, COACH_C, 'run-bsw-away', { runState: 'abandoned' })).run_state).toBe('abandoned');
      // Relies on the earlier idle-sweep test having settled the gym's other live runs (COACH_D's among them).
      expect(await runs.closeIdleSessionRuns(ORG, { now: new Date(Date.now() + 4 * 3_600_000) })).toContain('run-bsw-away-idle');
      expect((await writer.listBehaviourReadingsForEvaluation(ORG, KEY)).length).toBeGreaterThan(0);
    } finally {
      await db.query('alter table pilot.behaviour_observations_windows_away rename to behaviour_observations_windows');
    }
  });

  test('the run settles and its windows close together, or neither happens', async () => {
    await liveRun('run-bsw-atomic', COACH_C);
    const windowId = (await open({ runId: 'run-bsw-atomic' })).window_id;
    const runState = async () => (await db.query<{ run_state: string }>(
      'select run_state from pilot.session_script_runs where organization_id = $1 and run_id = $2', [ORG, 'run-bsw-atomic'],
    )).rows[0].run_state;
    // A window close that fails: the settle around it must roll back with it.
    await db.query(`create function pilot.test_refuse_window_close() returns trigger language plpgsql as $f$
      begin raise exception 'TEST_REFUSES_WINDOW_CLOSE'; end $f$`);
    await db.query(`create trigger test_refuse_window_close before update on pilot.behaviour_observations_windows
      for each row execute function pilot.test_refuse_window_close()`);
    try {
      await expect(runs.finishSessionScriptRun(ORG, COACH_C, 'run-bsw-atomic', { runState: 'completed' }))
        .rejects.toThrow('TEST_REFUSES_WINDOW_CLOSE');
      expect(await runState()).toBe('in_progress');
      await expect(runs.closeIdleSessionRuns(ORG, { now: new Date(Date.now() + 4 * 3_600_000) }))
        .rejects.toThrow('TEST_REFUSES_WINDOW_CLOSE');
      expect(await runState()).toBe('in_progress');
      expect(await closedAtOf(windowId)).toBeNull();
    } finally {
      await db.query('drop trigger test_refuse_window_close on pilot.behaviour_observations_windows');
      await db.query('drop function pilot.test_refuse_window_close()');
    }
    await runs.finishSessionScriptRun(ORG, COACH_C, 'run-bsw-atomic', { runState: 'completed' });
    expect(await runState()).toBe('completed');
    expect(await closedAtOf(windowId)).not.toBeNull();
  });
});

// SHADOW-JOIN-1 (audit SIA-18): through the route handlers the screens call, against this database.
describe('a second coach joins a colleague\'s window from the Join list, with no session of their own', () => {
  const JOIN_RUN = 'run-bsw-join';
  const OTHER_GYM_RUN = 'run-bsw-other-gym';
  const WINDOWS_URL = 'http://localhost/api/pilot/coach/behaviour-windows';
  const CHANCES = APPROVED_OBSERVER_CALIBRATION_V1.minimumPairedJudgments;
  let listRoute: typeof import('../../../app/api/pilot/coach/behaviour-windows/route');
  let windowRoute: typeof import('../../../app/api/pilot/coach/behaviour-windows/[windowId]/route');
  // Accounts of this block's own: a coach has at most one live run, and earlier tests leave some running.
  const JOIN_A = 'acct-bsw-join-a';
  const JOIN_B = 'acct-bsw-join-b';
  const JOIN_OTHER = 'acct-bsw-join-other';
  let otherGymWindow: string;

  const signIn = (accountId: string, role: string, organizationId = ORG, athleteId?: string) => {
    mockResolvePrincipal.mockResolvedValue({
      accountId, role, organizationId, athleteId, sessionToken: 'token', authProvider: 'microsoft',
    });
  };
  const answerOf = async (response: Response) => ({ status: response.status, json: await response.json() as Record<string, unknown> });
  const request = (url: string, method: string, body?: unknown) => {
    const made = new NextRequest(url, body === undefined ? { method } : { method, body: JSON.stringify(body) });
    if (body !== undefined) made.json = async () => body;
    return made;
  };
  const context = (windowId: string) => ({ params: Promise.resolve({ windowId }) });
  const list = async () => answerOf(await listRoute.GET(request(`${WINDOWS_URL}?open=gym`, 'GET')));
  const listedIds = async () => ((await list()).json.windows as { window_id: string }[]).map((row) => row.window_id);
  const join = async (windowId: string) => answerOf(await windowRoute.GET(request(`${WINDOWS_URL}/${windowId}`, 'GET'), context(windowId)));
  const patch = async (windowId: string, body: unknown) => answerOf(
    await windowRoute.PATCH(request(`${WINDOWS_URL}/${windowId}`, 'PATCH', body), context(windowId)),
  );
  const openFromOwnScreen = async () => answerOf(await listRoute.POST(request(WINDOWS_URL, 'POST', {
    athleteId: ATHLETE, behaviourKey: KEY, sessionRunId: JOIN_RUN, attemptContext: 'technical_sparring',
    taskConstraint: 'controlled', chances: CHANCES,
  })));

  beforeAll(async () => {
    listRoute = await import('../../../app/api/pilot/coach/behaviour-windows/route');
    windowRoute = await import('../../../app/api/pilot/coach/behaviour-windows/[windowId]/route');
    for (const [accountId, organizationId] of [[JOIN_A, ORG], [JOIN_B, ORG], [JOIN_OTHER, OTHER_ORG]]) {
      await db.query(
        `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
        [accountId, organizationId],
      );
      await db.query(
        `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`,
        [accountId, organizationId],
      );
    }
    // Whatever earlier tests left open, so the list below is this block's.
    await db.query('update pilot.behaviour_observations_windows set closed_at = now() where closed_at is null');
    // JOIN_A runs the class. JOIN_B, who joins, delivers no run at all.
    await liveRunMarked(JOIN_RUN, JOIN_A);
    // A real open window in the other gym, on the same athlete id and behaviour key.
    await db.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Other Gym Fixture Athlete', '2012-04-03', 'youth-60', 'active', 'Guardian', true, $3, now(), now())
       on conflict do nothing`,
      [OTHER_ORG, ATHLETE, JOIN_OTHER],
    );
    await db.query(
      `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id)
       values ($1, $2, 'Fixture behaviour', 'SK-JAB-01', $3) on conflict do nothing`,
      [OTHER_ORG, KEY, JOIN_OTHER],
    );
    await db.query(
      `insert into pilot.session_script_runs
         (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on, run_state, started_at)
       values ($1, $2, null, null, $3, current_date, 'in_progress', now() - interval '1 minute')`,
      [OTHER_ORG, OTHER_GYM_RUN, JOIN_OTHER],
    );
    await db.query(
      `insert into pilot.session_run_athletes (organization_id, run_id, athlete_id, marked_by_account_id, marked_by_role)
       values ($1, $2, $3, $4, 'coach')`,
      [OTHER_ORG, OTHER_GYM_RUN, ATHLETE, JOIN_OTHER],
    );
    otherGymWindow = (await windows.openBehaviourWindow({
      organizationId: OTHER_ORG, athleteId: ATHLETE, behaviourKey: KEY, runId: OTHER_GYM_RUN,
      context: { attemptContext: 'session' }, taskConstraint: 'controlled',
      openedByAccountId: JOIN_OTHER, openedByRole: 'coach',
    })).window_id;
  });

  test('coach B finds coach A\'s window on the list, joins it, both tap the same chances, and the taps are a calibrated pair', async () => {
    signIn(JOIN_A, 'coach');
    const opened = await openFromOwnScreen();
    expect(opened.status).toBe(201);
    const windowId = (opened.json.window as { window_id: string }).window_id;

    signIn(JOIN_B, 'coach');
    const listed = await list();
    expect(listed.status).toBe(200);
    // The window, the athlete's name, and no account id; this gym's only.
    expect(listed.json.windows).toEqual([{
      window_id: windowId, athlete_id: ATHLETE, athlete_name: 'Fixture Athlete', behaviour_key: KEY, context_kind: 'context',
      context_id: 'technical_sparring', task_constraint: 'controlled', chances: CHANCES, closed_at: null,
    }]);
    expect(await join(windowId)).toMatchObject({ status: 200, json: { currentChance: 1, myTaps: [] } });

    for (let chance = 1; chance <= CHANCES; chance += 1) {
      const polarity = chance % 2 === 0 ? 'occurrence' : 'counterexample';
      for (const coach of [JOIN_A, JOIN_B]) {
        signIn(coach, 'coach');
        expect((await patch(windowId, { action: 'tap', chance, polarity })).status).toBe(200);
      }
    }
    // Both coaches' taps are in the one window, under coach A's session; coach B started none.
    const filed = await db.query(
      `select session_key, observer_account_id, count(*)::int as taps from pilot.behaviour_observations
        where organization_id = $1 and session_key = $2 group by 1, 2 order by 2`,
      [ORG, `run:${JOIN_RUN}`],
    );
    expect(filed.rows).toEqual([JOIN_A, JOIN_B].sort().map((coach) => (
      { session_key: `run:${JOIN_RUN}`, observer_account_id: coach, taps: CHANCES })));
    expect((await db.query('select 1 from pilot.session_script_runs where delivered_by_account_id = $1', [JOIN_B])).rows).toEqual([]);

    signIn(JOIN_B, 'coach');
    expect((await patch(windowId, { action: 'close' })).status).toBe(200);
    // Read as the tier engine reads them, then the approved calibration bar.
    await db.query('begin');
    const stored = await readBehaviourReadingsForEvaluation(db as unknown as PoolClient, ORG, KEY);
    await db.query('commit');
    const readings = stored.map(observationFromStored).filter((reading) => reading.sessionId === `run:${JOIN_RUN}`);
    const pair = assessPairCalibration(readings, APPROVED_OBSERVER_CALIBRATION_V1).get(pairKey(JOIN_A, JOIN_B));
    expect(pair).toMatchObject({ pairedJudgments: CHANCES, calibrated: true });
  });

  test('another gym, an athlete and a parent see nothing, and on a join or a tap get the answer a window that does not exist gets', async () => {
    signIn(JOIN_A, 'coach');
    const windowId = ((await openFromOwnScreen()).json.window as { window_id: string }).window_id;
    const missing = '00000000-0000-4000-8000-00000000dead';
    const taps = async () => (await db.query<{ n: number }>('select count(*)::int as n from pilot.behaviour_observations')).rows[0].n;
    const before = await taps();
    const bodies = [{ action: 'tap', chance: 1, polarity: 'occurrence' }, { action: 'change_last', polarity: 'occurrence' }, { action: 'close' }];
    const probe = async (id: string) => [await join(id), ...await Promise.all(bodies.map((body) => patch(id, body)))];

    // The other gym's coach, with this gym's real window id.
    signIn(JOIN_OTHER, 'coach', OTHER_ORG);
    expect(await listedIds()).toEqual([otherGymWindow]);
    expect(await probe(windowId)).toEqual(await probe(missing));
    expect((await join(windowId)).status).toBe(404);
    // This gym's coach, with the other gym's real window id.
    signIn(JOIN_B, 'coach');
    expect(await listedIds()).toEqual([windowId]);
    expect(await probe(otherGymWindow)).toEqual(await probe(missing));
    expect((await join(otherGymWindow)).status).toBe(404);
    // An athlete (the window's own) and a parent: refused before anything is read.
    for (const [account, role, athleteId] of [['acct-athlete', 'athlete', ATHLETE], ['acct-parent', 'parent', undefined]] as const) {
      signIn(account, role, ORG, athleteId);
      const listed = await list();
      expect(listed.status).toBe(403);
      expect(listed.json.windows).toBeUndefined();
      const onReal = await probe(windowId);
      expect(onReal).toEqual(await probe(missing));
      expect(onReal.map((answer) => answer.status)).toEqual([403, 403, 403, 403]);
    }
    expect(await taps()).toBe(before);
    expect((await db.query('select closed_at from pilot.behaviour_observations_windows where window_id::text = any($1::text[])', [[windowId, otherGymWindow]])).rows)
      .toEqual([{ closed_at: null }, { closed_at: null }]);
  });

  // The route's role check reads the session; this is the membership behind it.
  test('the gym list is for an active staff member of this gym only', async () => {
    for (const outsider of [COACH_LAPSED, JOIN_OTHER, BOARD_MEMBER]) {
      await expect(windows.listOpenGymBehaviourWindows({ organizationId: ORG, readerAccountId: outsider }))
        .rejects.toThrow('Only staff of this gym can read a window.');
    }
  });

  test('a deleted athlete, an ended session and a closed window leave the list; a closed window takes no tap', async () => {
    signIn(JOIN_A, 'coach');
    const windowId = ((await openFromOwnScreen()).json.window as { window_id: string }).window_id;
    signIn(JOIN_B, 'coach');
    expect(await listedIds()).toContain(windowId);
    await db.query('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);
    expect(await windows.listOpenGymBehaviourWindows({ organizationId: ORG, readerAccountId: JOIN_B })).toEqual([]);
    await db.query('update pilot.athletes set deleted_at = null where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);
    // Ended without the settle that closes windows: the list still leaves it out.
    await db.query(`update pilot.session_script_runs set run_state = 'completed', ended_at = now() where run_id = $1`, [JOIN_RUN]);
    expect(await listedIds()).not.toContain(windowId);
    await db.query(`update pilot.session_script_runs set run_state = 'in_progress', ended_at = null where run_id = $1`, [JOIN_RUN]);
    expect((await patch(windowId, { action: 'close' })).status).toBe(200);
    expect(await listedIds()).not.toContain(windowId);
    expect(await patch(windowId, { action: 'tap', chance: 1, polarity: 'occurrence' }))
      .toEqual({ status: 400, json: expect.objectContaining({ error: 'That window is closed.' }) });
  });
});

describe('when the athlete goes', () => {
  test('a window still naming an athlete goes with the athlete row', async () => {
    const { window_id: windowId } = await insertWindow({ athlete: LEAVING });
    await db.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, LEAVING]);
    const left = await db.query(
      'select 1 from pilot.behaviour_observations_windows where organization_id = $1 and window_id = $2', [ORG, windowId],
    );
    expect(left.rows).toHaveLength(0);
  });

  test('the purge keeps the athlete\'s windows under the same token as their reports', async () => {
    await db.query(
      `insert into pilot.behaviour_observations
         (organization_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint,
          polarity, attribution_target, attribution_certainty, source_type, source_quality, interpretation,
          observer_account_id, author_role, observed_at)
       values ($1, $2, $3, 'ep:00000000-0000-4000-8000-0000000000a1', $4, 'drill:lineage-bsw-1', 'controlled',
               'occurrence', 'unresolved', 'uncertain', 'coach_tag', 'moderate', 'human_observed', $5, 'coach', now())`,
      [ORG, ATHLETE, KEY, `run:${RUN}`, COACH_A],
    );
    await db.query(
      `update pilot.athletes set active_flag = false, deleted_at = now() - interval '3 years'
        where organization_id = $1 and athlete_id = $2`,
      [ORG, ATHLETE],
    );
    const before = await db.query<{ n: number; ids: string[] }>(
      `select count(*)::int as n, array_agg(window_id::text) as ids from pilot.behaviour_observations_windows
        where organization_id = $1 and athlete_id = $2`, [ORG, ATHLETE],
    );
    const dry = await runCleanupScript({ PPBF_RETENTION_APPLY: 'false' });
    expect(dry.event).toBe('retention.cleanup.dry-run');
    expect(dry.would_deidentify_behaviour_observations_windows).toBe(before.rows[0].n);
    const event = await runCleanupScript({ PPBF_RETENTION_APPLY: 'true' });
    expect(event.event).toBe('retention.cleanup.completed');
    expect(event.behaviour_observations_windows_deidentified).toBe(before.rows[0].n);
    const tokens = await db.query<{ athlete_id: string; stamped: boolean }>(
      `select distinct athlete_id, deidentified_at is not null as stamped from pilot.behaviour_observations_windows
        where organization_id = $1 and window_id::text = any($2::text[])
       union
       select distinct athlete_id, deidentified_at is not null as stamped from pilot.behaviour_observations
        where organization_id = $1 and behaviour_key = $3`,
      [ORG, before.rows[0].ids, KEY],
    );
    expect(tokens.rows).toHaveLength(1);
    expect(tokens.rows[0].athlete_id).toMatch(/^anon_[0-9a-f-]{36}$/);
    expect(tokens.rows[0].stamped).toBe(true);
    // Once only.
    expect(await refusalOf(
      `update pilot.behaviour_observations_windows
          set athlete_id = 'anon_00000000-0000-4000-8000-000000000002', deidentified_at = now()
        where organization_id = $1 and athlete_id = $2`,
      [ORG, tokens.rows[0].athlete_id],
    )).toEqual({ code: '23514', constraint: 'pilot_behaviour_windows_append_only' });
  });
});

// ── Golden file for the simulation lane (research/sim/ppbf_sim/pattern_tiers.py, readings_for_evaluation) ──
// Which reports the tier engine's read returns, step by step in made-up gyms, answered here by the real SQL. Regenerate after a
// deliberate change to the read:  PPBF_WRITE_GOLDEN=1 npm run test:migrations:behaviour-sample-windows
// then run `python3 -m pytest research/sim` and commit both.
describe('golden steps for the simulation lane', () => {
  const GOLDEN_FILE = path.resolve(__dirname, '../../../../../research/sim/golden/report_read.json');
  const GYM = 'fake-gym-read';
  const NEXT_GYM = 'fake-gym-read-2';
  const LOW_GUARD = 'fake_low_guard';
  const SQUARE_FEET = 'fake_square_feet';
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  /** One report; `chance` puts it in a window, else its episode is its own (a revision keeps its report's). */
  const report = async (n: number, minute: number, o: {
    gym?: string; athlete?: string; behaviour?: string; coach?: string; window?: number; windowGym?: string; chance?: number; revises?: number; episodeOf?: number;
  } = {}) => {
    const gym = o.gym ?? GYM;
    await db.query(
      `insert into pilot.behaviour_observations
         (organization_id, observation_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint, polarity,
          attribution_target, attribution_certainty, source_type, source_quality, observer_account_id, author_role, observed_at, supersedes_observation_id)
       values ($1, $2, $3, $4, $5, 'run:fake-run', 'context:session', 'controlled', 'occurrence', 'unresolved', 'uncertain', 'coach_tag', 'moderate', $6, 'coach', $7, $8)`,
      [gym, id(n), o.athlete ?? 'fake-r1', o.behaviour ?? LOW_GUARD,
        o.window ? writer.windowEpisodeId(o.windowGym ?? gym, id(o.window), o.chance!) : `ep:${id(o.episodeOf ?? n)}`,
        o.coach ?? (gym === GYM ? 'fake-read-coach-1' : 'fake-read-coach-3'), `2026-05-04T22:${String(minute).padStart(2, '0')}:00.000Z`,
        o.revises ? id(o.revises) : null],
    );
  };
  const openWindow = (n: number, chances: number, gym = GYM, behaviour = LOW_GUARD) => db.query(
    `insert into pilot.behaviour_observations_windows
       (organization_id, window_id, athlete_id, behaviour_key, run_id, context_kind, context_id, task_constraint, chances, opened_by_account_id, opened_by_role)
     values ($1, $2, 'fake-r1', $3, 'fake-run', 'context', 'session', 'controlled', $4, $5, 'coach')`,
    [gym, id(n), behaviour, chances, gym === GYM ? 'fake-read-coach-1' : 'fake-read-coach-3']);

  const STEPS: { id: string; covers: string; change: () => Promise<unknown> }[] = [
    { id: 'plain', covers: 'oldest first, and by id at one instant; every athlete, one behaviour, one gym', change: async () => {
      await report(3, 5); await report(2, 5, { athlete: 'fake-r2' }); await report(1, 9); await report(4, 1);
      await report(5, 2, { behaviour: SQUARE_FEET }); await report(6, 3, { gym: NEXT_GYM });
    } },
    { id: 'revised', covers: 'a replaced report is not read, nor the middle of a chain of revisions', change: async () => {
      await report(7, 5, { revises: 3, episodeOf: 3 }); await report(8, 1, { revises: 4, episodeOf: 4 }); await report(9, 1, { revises: 8, episodeOf: 4 });
    } },
    { id: 'open-window', covers: 'no tap of an open window is read, first chance to last, of either coach, revised or not', change: async () => {
      await openWindow(101, 3);
      await report(10, 20, { window: 101, chance: 1 }); await report(11, 20, { window: 101, chance: 1, coach: 'fake-read-coach-2' });
      await report(19, 21, { window: 101, chance: 2 });
      await report(12, 22, { window: 101, chance: 3 }); await report(13, 22, { window: 101, chance: 3, revises: 12 });
    } },
    { id: 'other-windows', covers: 'an open window hides only its own behaviour in its own gym, even from reports the writer would never file in it', change: async () => {
      await openWindow(102, 2, GYM, SQUARE_FEET); await openWindow(103, 2, NEXT_GYM);
      await report(14, 30, { window: 102, chance: 2, behaviour: SQUARE_FEET }); await report(15, 31, { window: 103, chance: 1, gym: NEXT_GYM });
      await report(16, 32); await report(17, 33, { window: 102, chance: 1 }); await report(18, 34, { window: 103, chance: 2, windowGym: NEXT_GYM });
    } },
    { id: 'closed-window', covers: 'once closed, its taps are read; the other two stay open', change: () => db.query(
      'update pilot.behaviour_observations_windows set closed_at = now() where organization_id = $1 and window_id = $2', [GYM, id(101)]) },
    { id: 'purged', covers: 'the reports of a purged athlete are not read', change: async () => {
      await db.query(`update pilot.athletes set active_flag = false, deleted_at = now() where organization_id = $1 and athlete_id = 'fake-r2'`, [GYM]);
      await db.query(`update pilot.behaviour_observations set athlete_id = $2, deidentified_at = now() where organization_id = $1 and athlete_id = 'fake-r2'`, [GYM, `anon_${id(1)}`]);
    } },
  ];

  test('the committed golden file is what the tier engine\'s read returns', async () => {
    for (const [gym, coaches, athletes] of [[GYM, ['fake-read-coach-1', 'fake-read-coach-2'], ['fake-r1', 'fake-r2']], [NEXT_GYM, ['fake-read-coach-3'], ['fake-r1']]] as const) {
      await db.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, 'Fake Gym', 'active')`, [gym]);
      for (const coach of coaches) {
        await db.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`, [coach, gym]);
        await db.query(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`, [coach, gym]);
      }
      await db.query(
        `insert into pilot.session_script_runs (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on, run_state, started_at)
         values ($1, 'fake-run', null, null, $2, current_date, 'in_progress', now())`, [gym, coaches[0]]);
      for (const athlete of athletes) {
        await db.query(
          `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
           values ($1, $2, $2, '2000-01-01', '75', 'active', 'contact', true, $3, now(), now())`, [gym, athlete, coaches[0]]);
        await db.query(
          `insert into pilot.session_run_athletes (organization_id, run_id, athlete_id, marked_by_account_id, marked_by_role) values ($1, 'fake-run', $2, $3, 'coach')`,
          [gym, athlete, coaches[0]]);
      }
      for (const key of [LOW_GUARD, SQUARE_FEET]) {
        await db.query(`insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, $2, 'Fake behaviour', 'SK-JAB-01', $3)`, [gym, key, coaches[0]]);
      }
    }
    const steps: unknown[] = [];
    for (const step of STEPS) {
      await step.change();
      const reports = (await db.query(
        `select observation_id, organization_id, behaviour_key, episode_id, observed_at, supersedes_observation_id, deidentified_at is not null as deidentified
           from pilot.behaviour_observations where organization_id = any($1) order by organization_id, observation_id`, [[GYM, NEXT_GYM]])).rows
        .map((row) => [row.observation_id, row.organization_id, row.behaviour_key, row.episode_id, row.observed_at.toISOString(), row.supersedes_observation_id, row.deidentified]);
      const opened = (await db.query(
        `select organization_id, window_id, behaviour_key, chances, closed_at is not null as closed from pilot.behaviour_observations_windows
          where organization_id = any($1) order by window_id`, [[GYM, NEXT_GYM]])).rows
        .map((row) => ({ organization_id: row.organization_id, behaviour_key: row.behaviour_key, closed: row.closed,
          episode_ids: Array.from({ length: row.chances }, (_, index) => writer.windowEpisodeId(row.organization_id, row.window_id, index + 1)) }));
      const read = [];
      for (const [gym, behaviour] of [[GYM, LOW_GUARD], [GYM, SQUARE_FEET], [NEXT_GYM, LOW_GUARD]]) {
        read.push({ gym, behaviour, ids: (await writer.listBehaviourReadingsForEvaluation(gym, behaviour)).map((row) => row.observation_id) });
      }
      steps.push({ id: step.id, covers: step.covers, input: { reports, windows: opened }, expected: read });
    }
    const head = {
      schema: 1,
      sources: ['apps/web/src/server/pilot/behaviourObservations.ts'],
      generatedBy: 'apps/web/src/server/pilot/behaviourSampleWindows.pg.test.ts',
      note: 'Synthetic parity fixtures: made-up reports and windows as they stand after each step, and the ids the real read returns.',
      reportFields: ['observation_id', 'organization_id', 'behaviour_key', 'episode_id', 'observed_at', 'supersedes_observation_id', 'deidentified'],
    };
    const text = `${JSON.stringify(head, null, 1).slice(0, -2)},\n "steps": [\n${steps.map((entry) => `  ${JSON.stringify(entry)}`).join(',\n')}\n ]\n}\n`;
    const committed = fs.existsSync(GOLDEN_FILE) ? fs.readFileSync(GOLDEN_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
    // Read before anything is written, and never written in CI, as readersGolden.test.ts does.
    if (process.env.PPBF_WRITE_GOLDEN === '1' && !process.env.CI) fs.writeFileSync(GOLDEN_FILE, text);
    else expect(committed).toBe(text);
  });
});
