// Real PostgreSQL proof for the two SQL statements the account cleanup runs
// (scripts/lib/account-cleanup-plan.mjs: ACCOUNTS_READ_SQL, RETIRE_ACCOUNTS_SQL).
//
// WHAT IT PROVES
//
//   1. The read tells the planner, per account, whether a live athlete record
//      stands behind the login -- same organization, same athlete_id,
//      deleted_at null -- and says false for a deleted record, a missing
//      record, a record of the same id in another organization, and no link.
//   2. Read -> planner -> retire, end to end: the login of a child who never
//      redeemed an activation code is not retired, and is listed as skipped.
//   3. The retire statement's own locks hold when the planner is bypassed: it
//      is handed EVERY account id and still refuses a login with a live
//      athlete record, a gate fixture, a parent, and an already-deleted row.
//   4. D16-WIDEN (#2399): the cascade read says, per switched-off test parent,
//      which live athletes its cascade can reach and who else holds them; the
//      test-parent retire statement, handed EVERY parent id and EVERY athlete
//      id, retires only a test parent whose children are test records, and the
//      real pilot.cascade_parent_deletion trigger then withdraws only those
//      children. A real child, a child with a guardian record that has no
//      account, and a child whose login is switched on all stay.
//   5. The parent-row lock makes a new guardian link to a test parent wait.
//   6. The real runner, log-safe report then apply: no account id, athlete id
//      or email on stdout or stderr; the reachable athlete ids are in the
//      private report; apply retires the test parents and nothing real.
//
// WHY REAL POSTGRES. accountCleanupPlan.test.ts covers the planner as a pure
// function over rows somebody typed. Nothing there runs the join that produces
// athlete_record_live, the `not exists` lock, or the ILIKE escape in
// 'gate\_%' -- all three are text inside SQL strings, which tsc cannot check
// and a typed fixture cannot exercise.
//
// Spins up the same disposable, local-only embedded Postgres the other .pg
// suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-account-cleanup-sql-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const PLAN_MODULE_PATH = path.resolve(__dirname, '../../../scripts/lib/account-cleanup-plan.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-cleanup-accounts.mjs');
const TEST_DB_NAME = 'ppbf_test_account_cleanup_sql';
const MIGRATIONS = [
  'pilot_slice_postgres.sql',
  // pilot.accounts.deleted_at and pilot.athletes.deleted_at.
  'pilot_slice_postgres_data_retention_deletion_migration.sql',
];

const ORG = 'org-acs';
const OTHER_ORG = 'org-acs-other';

// ts-jest downlevels a plain dynamic import into require(), which cannot load
// an ESM-only .mjs file. Hiding the call inside `new Function` keeps a real
// dynamic import in the emitted code. Same trick the other .pg suites use.
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

interface ReadRow {
  account_id: string;
  athlete_id: string | null;
  athlete_record_live: boolean;
  deleted_at: Date | null;
}

interface Decision {
  account_id: string;
  disposition: string;
  reason: string;
}

interface Plan {
  decisions: Decision[];
  retire: Decision[];
  liveAthleteLogins: Decision[];
  gateFixtures: Decision[];
  cascadeAthleteIds?: string[];
}

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let client: Client;
let ACCOUNTS_READ_SQL: string;
let RETIRE_ACCOUNTS_SQL: string;
let RETIRE_ACCOUNTS_INACTIVE_ONLY_SQL: string;
let planAccountCleanup: (rows: unknown[], options?: Record<string, unknown>) => Plan;
let PARENT_CASCADE_READ_SQL: string;
let PARENT_ELSEWHERE_READ_SQL: string;
let PARENT_ROWS_LOCK_SQL: string;
let RETIRE_TEST_PARENTS_SQL: string;
let TEST_PARENT_ID_SQL_PATTERN: string;
let TEST_ID_PATTERNS: Record<string, RegExp[]> | undefined;
let testParentCandidateIds: (rows: unknown[]) => string[];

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

async function seedAccount(input: {
  accountId: string;
  role: string;
  organizationId?: string;
  active?: boolean;
  athleteId?: string;
  deleted?: boolean;
}): Promise<void> {
  // deleted_at is written by the insert itself, so no update trigger acts.
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id, active_flag, deleted_at)
     values ($1, $2, $3, 'ppbf_local', $4, $5, case when $6::boolean then now() else null end)`,
    [
      input.accountId,
      input.role,
      input.organizationId ?? ORG,
      input.athleteId ?? null,
      input.active ?? false,
      input.deleted ?? false,
    ],
  );
}

async function seedAthlete(input: { athleteId: string; organizationId?: string; deleted?: boolean }): Promise<void> {
  const organizationId = input.organizationId ?? ORG;
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
       emergency_contact, active_flag, coach_id, created_at, updated_at, deleted_at)
     values ($1, $2, 'Test Athlete', '2012-01-01', 'open', 'active', 'n/a', true, $3, now(), now(),
       case when $4::boolean then now() else null end)`,
    [organizationId, input.athleteId, organizationId === ORG ? 'acs-coach-active' : 'acs-other-coach', input.deleted ?? false],
  );
}

async function readRows(): Promise<ReadRow[]> {
  return (await client.query<ReadRow>(ACCOUNTS_READ_SQL)).rows;
}

async function deletedIds(): Promise<string[]> {
  return (await client.query<{ account_id: string }>(
    'select account_id from pilot.accounts where deleted_at is not null',
  )).rows.map((row) => row.account_id).sort();
}

// Every account id that must survive any call to the retire statement.
const PROTECTED_IDS = [
  // A child added to the roster who never redeemed an activation code.
  'acs-kid-never-activated',
  // A live athlete record behind a login that is not role 'athlete'.
  'acs-coach-with-athlete-link',
  // Gate fixtures, with and without an athlete link, and one cased differently.
  'gate_shadow_athlete',
  'gate_probe_coach',
  'GATE_Probe_Upper',
  // A parent: the statement can fire the cascade across minors' records.
  'acs-parent',
];

// Inactive, on no list, nothing live behind them: what the cleanup is for.
const RESIDUE_IDS = [
  'acs-coach-residue',
  // The athlete record is marked deleted.
  'acs-kid-record-deleted',
  // The login names an athlete_id with no athlete row at all.
  'acs-kid-record-missing',
  // A live athlete of the SAME athlete_id exists, but in another organization.
  'acs-kid-other-org-record',
  // Starts with "gate" but not "gate_": `_` must be a literal in the ILIKE.
  'gatekeeper',
];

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

  const adminClient = new Client({ connectionString: connectionStringFor('postgres') });
  await adminClient.connect();
  await adminClient.query(`drop database if exists ${TEST_DB_NAME}`);
  await adminClient.query(`create database ${TEST_DB_NAME}`);
  await adminClient.end();

  client = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await client.connect();
  for (const file of MIGRATIONS) {
    await client.query(await fs.readFile(path.join(INFRA_DIR, file), 'utf8'));
  }

  const planModule = await nativeDynamicImport(pathToFileURL(PLAN_MODULE_PATH).href);
  ACCOUNTS_READ_SQL = planModule.ACCOUNTS_READ_SQL as string;
  RETIRE_ACCOUNTS_SQL = planModule.RETIRE_ACCOUNTS_SQL as string;
  RETIRE_ACCOUNTS_INACTIVE_ONLY_SQL = planModule.RETIRE_ACCOUNTS_INACTIVE_ONLY_SQL as string;
  planAccountCleanup = planModule.planAccountCleanup as typeof planAccountCleanup;
  PARENT_CASCADE_READ_SQL = planModule.PARENT_CASCADE_READ_SQL as string;
  PARENT_ELSEWHERE_READ_SQL = planModule.PARENT_ELSEWHERE_READ_SQL as string;
  PARENT_ROWS_LOCK_SQL = planModule.PARENT_ROWS_LOCK_SQL as string;
  RETIRE_TEST_PARENTS_SQL = planModule.RETIRE_TEST_PARENTS_SQL as string;
  TEST_PARENT_ID_SQL_PATTERN = planModule.TEST_PARENT_ID_SQL_PATTERN as string;
  TEST_ID_PATTERNS = planModule.TEST_ID_PATTERNS as typeof TEST_ID_PATTERNS;
  testParentCandidateIds = planModule.testParentCandidateIds as typeof testParentCandidateIds;

  for (const organizationId of [ORG, OTHER_ORG]) {
    await client.query(
      // Not 'active': the planner holds an inactive login in a live gym
      // (INACTIVE_IN_LIVE_GYM, CL-D16), and this file's residue is meant to be
      // planned for retirement, so its gyms are not live.
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'inactive')`,
      [organizationId],
    );
  }

  // pilot.athletes.coach_id references an account. Active, so the planner
  // holds them and they stay out of every retire list below.
  await seedAccount({ accountId: 'acs-coach-active', role: 'coach', active: true });
  await seedAccount({ accountId: 'acs-other-coach', role: 'coach', organizationId: OTHER_ORG, active: true });

  await seedAthlete({ athleteId: 'ATH-LIVE-1' });
  await seedAthlete({ athleteId: 'ATH-LIVE-2' });
  await seedAthlete({ athleteId: 'ATH-LIVE-3' });
  await seedAthlete({ athleteId: 'ATH-DELETED', deleted: true });
  await seedAthlete({ athleteId: 'ATH-ELSEWHERE', organizationId: OTHER_ORG });
  // The same athlete_id live in BOTH organizations: a join that matched on
  // athlete_id alone would return acs-kid-never-activated twice.
  await seedAthlete({ athleteId: 'ATH-LIVE-1', organizationId: OTHER_ORG });

  await seedAccount({ accountId: 'acs-kid-never-activated', role: 'athlete', athleteId: 'ATH-LIVE-1' });
  await seedAccount({ accountId: 'acs-coach-with-athlete-link', role: 'coach', athleteId: 'ATH-LIVE-2' });
  await seedAccount({ accountId: 'gate_shadow_athlete', role: 'athlete', athleteId: 'ATH-LIVE-3' });
  await seedAccount({ accountId: 'gate_probe_coach', role: 'coach' });
  await seedAccount({ accountId: 'GATE_Probe_Upper', role: 'coach' });
  await seedAccount({ accountId: 'acs-parent', role: 'parent' });

  await seedAccount({ accountId: 'acs-coach-residue', role: 'coach' });
  await seedAccount({ accountId: 'acs-kid-record-deleted', role: 'athlete', athleteId: 'ATH-DELETED' });
  await seedAccount({ accountId: 'acs-kid-record-missing', role: 'athlete', athleteId: 'ATH-NO-ROW' });
  await seedAccount({ accountId: 'acs-kid-other-org-record', role: 'athlete', athleteId: 'ATH-ELSEWHERE' });
  await seedAccount({ accountId: 'gatekeeper', role: 'coach' });

  await seedAccount({ accountId: 'acs-already-deleted', role: 'coach', deleted: true });
});

afterAll(async () => {
  await client?.end();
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
  // Swallowed as most .pg suites do: on Windows the killed server can still
  // hold the folder (EBUSY), and test-embedded-pg-server.mjs sweeps leftovers.
  await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

describe('ACCOUNTS_READ_SQL', () => {
  test('returns one row per account: the athlete join never multiplies or drops a row', async () => {
    const rows = await readRows();
    const count = (await client.query<{ n: string }>('select count(*) as n from pilot.accounts')).rows[0].n;
    expect(rows).toHaveLength(Number(count));
    expect(new Set(rows.map((row) => row.account_id)).size).toBe(rows.length);
  });

  test('says which logins have a live athlete record behind them, as a boolean on every row', async () => {
    const live = Object.fromEntries((await readRows()).map((row) => [row.account_id, row.athlete_record_live]));
    expect(live).toEqual({
      'acs-coach-active': false,
      'acs-other-coach': false,
      'acs-kid-never-activated': true,
      'acs-coach-with-athlete-link': true,
      gate_shadow_athlete: true,
      gate_probe_coach: false,
      GATE_Probe_Upper: false,
      'acs-parent': false,
      'acs-coach-residue': false,
      // Record marked deleted; no record; record only in another organization.
      'acs-kid-record-deleted': false,
      'acs-kid-record-missing': false,
      'acs-kid-other-org-record': false,
      gatekeeper: false,
      'acs-already-deleted': false,
    });
  });
});

describe('read -> plan, over real rows', () => {
  test('THE POINT: the never-activated child is skipped and listed, and only residue is planned', async () => {
    const plan = planAccountCleanup(await readRows());

    expect(plan.retire.map((decision) => decision.account_id).sort()).toEqual([...RESIDUE_IDS].sort());
    expect(plan.liveAthleteLogins.map((decision) => decision.account_id).sort()).toEqual([
      'acs-coach-with-athlete-link',
      'acs-kid-never-activated',
    ]);
    expect(plan.gateFixtures.map((decision) => decision.account_id).sort()).toEqual([
      'GATE_Probe_Upper',
      'gate_probe_coach',
      'gate_shadow_athlete',
    ]);
  });
});

describe('RETIRE_ACCOUNTS_SQL', () => {
  test('handed EVERY account id, it retires only residue: each lock holds without the planner', async () => {
    const everyAccount = (await client.query<{ account_id: string; athlete_id: string | null }>(
      'select account_id, athlete_id from pilot.accounts',
    )).rows;
    const everyId = everyAccount.map((row) => row.account_id);
    const everyAthleteId = everyAccount.map((row) => row.athlete_id);

    await client.query('begin');
    try {
      const retired = (await client.query<{ account_id: string }>(RETIRE_ACCOUNTS_SQL, [everyId, everyAthleteId])).rows
        .map((row) => row.account_id)
        .sort();

      // The two active coaches are not protected by any SQL lock -- keeping
      // active accounts out is the planner's job -- so they are retired here.
      // That is the control showing the statement was really handed everything.
      expect(retired).toEqual([...RESIDUE_IDS, 'acs-coach-active', 'acs-other-coach'].sort());
      for (const accountId of PROTECTED_IDS) expect(retired).not.toContain(accountId);
      expect(retired).not.toContain('acs-already-deleted');

      const stillLive = (await client.query<{ account_id: string }>(
        'select account_id from pilot.accounts where deleted_at is null',
      )).rows.map((row) => row.account_id).sort();
      expect(stillLive).toEqual([...PROTECTED_IDS].sort());
    } finally {
      await client.query('rollback');
    }

    expect(await deletedIds()).toEqual(['acs-already-deleted']);
  });

  test('the workflow path statement, handed EVERY account id, retires only inactive residue', async () => {
    // CL-D16: unlike the plain statement above, it also refuses the two active coaches.
    const everyAccount = (await client.query<{ account_id: string; athlete_id: string | null }>(
      'select account_id, athlete_id from pilot.accounts',
    )).rows;

    await client.query('begin');
    try {
      const retired = (await client.query<{ account_id: string }>(
        RETIRE_ACCOUNTS_INACTIVE_ONLY_SQL,
        [everyAccount.map((row) => row.account_id), everyAccount.map((row) => row.athlete_id)],
      )).rows.map((row) => row.account_id).sort();

      expect(retired).toEqual([...RESIDUE_IDS].sort());
      expect(retired).not.toContain('acs-coach-active');
      expect(retired).not.toContain('acs-other-coach');
    } finally {
      await client.query('rollback');
    }
  });

  test('once the athlete record is marked deleted, the same login is no longer protected', async () => {
    // The lock follows the athlete record, not the login: this is the negative
    // control for the two tests around it.
    await client.query('begin');
    try {
      await client.query(
        `update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = 'ATH-LIVE-1'`,
        [ORG],
      );
      const live = (await readRows()).find((row) => row.account_id === 'acs-kid-never-activated');
      expect(live?.athlete_record_live).toBe(false);

      const retired = (await client.query<{ account_id: string }>(
        RETIRE_ACCOUNTS_SQL,
        [['acs-kid-never-activated'], ['ATH-LIVE-1']],
      )).rows.map((row) => row.account_id);
      expect(retired).toEqual(['acs-kid-never-activated']);
    } finally {
      await client.query('rollback');
    }
  });

  test('applying the plan retires the residue and leaves the child\'s login whole', async () => {
    const plan = planAccountCleanup(await readRows());
    const retired = (await client.query<{ account_id: string }>(
      RETIRE_ACCOUNTS_SQL,
      [
        plan.retire.map((decision) => decision.account_id),
        plan.retire.map((decision) => (decision as Decision & { athlete_id?: string | null }).athlete_id ?? null),
      ],
    )).rows.map((row) => row.account_id).sort();

    expect(retired).toEqual([...RESIDUE_IDS].sort());
    expect(await deletedIds()).toEqual([...RESIDUE_IDS, 'acs-already-deleted'].sort());

    const kid = (await client.query<{ deleted_at: Date | null; active_flag: boolean; athlete_id: string }>(
      `select deleted_at, active_flag, athlete_id from pilot.accounts where account_id = 'acs-kid-never-activated'`,
    )).rows[0];
    expect(kid).toEqual({ deleted_at: null, active_flag: false, athlete_id: 'ATH-LIVE-1' });
  });
});

// ---------------------------------------------------------------------------
// D16-WIDEN (#2399): switched-off test logins in ppbf-default-org, and the
// closed-test-household check in front of a test parent's cascade (App
// Overwatch's GO, Q1 A). Seeded and committed here, after every test above has
// run; each test below that writes rolls back, except the runner's apply,
// which is last.
// ---------------------------------------------------------------------------

const TEST_ORG = 'ppbf-default-org';

// Test parents whose children are test records, and one that reaches none.
const CLOSED_TEST_PARENTS = ['guardian_shadow', 'shadow_guardian_101', 'shadow_guardian_105'];
// Test parents held: a real co-guardian; a switched-on child login; a guardian
// record with no account.
const HELD_TEST_PARENTS = ['shadow_guardian_102', 'shadow_guardian_103', 'shadow_guardian_104'];
const TEST_CHILDREN = ['PDO-ATH-1', 'PDO-ATH-2'];
const KEPT_CHILDREN = ['PDO-ATH-3', 'PDO-ATH-4', 'PDO-ATH-5', 'PDO-ATH-6'];

interface CascadeRow {
  parent_account_id: string;
  athlete_organization_id: string;
  athlete_id: string;
  guardian_account_ids: string[];
  has_accountless_guardian: boolean;
  athlete_login_switched_on: boolean;
  athlete_login_has_email: boolean;
  athlete_login_account_ids: string[];
}

async function seedTestOrgAccount(input: {
  accountId: string;
  role: string;
  active?: boolean;
  email?: string;
  athleteId?: string;
}): Promise<void> {
  await client.query(
    `insert into pilot.accounts (account_id, login_email, role, organization_id, auth_provider, athlete_id, active_flag)
     values ($1, $2, $3, $4, 'ppbf_local', $5, $6)`,
    [input.accountId, input.email ?? null, input.role, TEST_ORG, input.athleteId ?? null, input.active ?? false],
  );
}

async function liveAthleteIds(organizationId: string): Promise<string[]> {
  return (await client.query<{ athlete_id: string }>(
    'select athlete_id from pilot.athletes where organization_id = $1 and deleted_at is null order by athlete_id',
    [organizationId],
  )).rows.map((row) => row.athlete_id);
}

async function readCascade(accountIds: string[]): Promise<CascadeRow[]> {
  return (await client.query<CascadeRow>(PARENT_CASCADE_READ_SQL, [accountIds])).rows;
}

async function readElsewhere(accountIds: string[]): Promise<string[]> {
  return (await client.query<{ account_id: string }>(PARENT_ELSEWHERE_READ_SQL, [accountIds])).rows
    .map((row) => row.account_id);
}

async function planFromDatabase(): Promise<Plan> {
  const rows = await readRows();
  const candidates = testParentCandidateIds(rows);
  return planAccountCleanup(rows, {
    parentCascade: {
      checkedAccountIds: candidates,
      rows: await readCascade(candidates),
      elsewhereAccountIds: await readElsewhere(candidates),
    },
  });
}

type RunnerResult = { code: number | null; stdout: string; stderr: string };

// Only what the runner needs: never the parent's environment.
function runnerEnv(env: Record<string, string>): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    PATH: process.env.PATH ?? '',
    SystemRoot: process.env.SystemRoot ?? '',
    AZURE_POSTGRES_CONNECTION_STRING: connectionStringFor(TEST_DB_NAME),
    PPBF_EXPECTED_POSTGRES_HOSTNAME: 'localhost',
    PPBF_EXPECTED_POSTGRES_DATABASE: TEST_DB_NAME,
    ...env,
  };
}

function runRunner(env: Record<string, string>): RunnerResult {
  const result = spawnSync(process.execPath, [RUNNER_PATH], { encoding: 'utf8', env: runnerEnv(env) });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** The runner, without blocking this process, so a test can watch it wait. */
function startRunner(env: Record<string, string>): Promise<RunnerResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUNNER_PATH], { env: runnerEnv(env), stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

describe('D16-WIDEN: switched-off test logins and the test-parent cascade', () => {
  beforeAll(async () => {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [TEST_ORG],
    );
    // pilot.athletes.coach_id references an account. Active, so it is held.
    await seedTestOrgAccount({ accountId: 'pdo-coach', role: 'coach', active: true, email: 'pdo-coach@example.org' });
    for (const athleteId of [...TEST_CHILDREN, ...KEPT_CHILDREN]) {
      await client.query(
        `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
           emergency_contact, active_flag, coach_id, created_at, updated_at)
         values ($1, $2, 'Placeholder Athlete', '2012-01-01', 'open', 'active', 'n/a', true, 'pdo-coach', now(), now())`,
        [TEST_ORG, athleteId],
      );
    }

    for (const accountId of [...CLOSED_TEST_PARENTS, ...HELD_TEST_PARENTS]) {
      await seedTestOrgAccount({ accountId, role: 'parent' });
    }
    // A real parent, and a parent whose id only looks like a test id.
    await seedTestOrgAccount({ accountId: 'pdo-real-parent', role: 'parent', active: true, email: 'family@example.org' });
    await seedTestOrgAccount({ accountId: 'shadow_guardian_106x', role: 'parent' });
    // A staff test id.
    await seedTestOrgAccount({ accountId: 'phase4_admin_145459', role: 'organization_admin' });
    // The children's own logins: one switched off (a test record), one switched on.
    await seedTestOrgAccount({ accountId: 'pdo-ath-1-login', role: 'athlete', athleteId: 'PDO-ATH-1' });
    await seedTestOrgAccount({ accountId: 'pdo-ath-4-login', role: 'athlete', athleteId: 'PDO-ATH-4', active: true });

    const guardianRecords: Array<[string, string | null]> = [
      ['PAR-GS', 'guardian_shadow'],
      ['PAR-101', 'shadow_guardian_101'],
      ['PAR-102', 'shadow_guardian_102'],
      ['PAR-103', 'shadow_guardian_103'],
      ['PAR-104', 'shadow_guardian_104'],
      ['PAR-105', 'shadow_guardian_105'],
      ['PAR-106X', 'shadow_guardian_106x'],
      ['PAR-REAL', 'pdo-real-parent'],
      ['PAR-NOACCT', null],
    ];
    for (const [parentId, accountId] of guardianRecords) {
      await client.query(
        `insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, $2, $3, 'Guardian')`,
        [TEST_ORG, parentId, accountId],
      );
    }
    const links: Array<[string, string]> = [
      ['PAR-GS', 'PDO-ATH-1'],
      ['PAR-GS', 'PDO-ATH-2'],
      ['PAR-101', 'PDO-ATH-2'],
      ['PAR-102', 'PDO-ATH-3'],
      ['PAR-REAL', 'PDO-ATH-3'],
      ['PAR-103', 'PDO-ATH-4'],
      ['PAR-104', 'PDO-ATH-5'],
      ['PAR-NOACCT', 'PDO-ATH-5'],
      ['PAR-106X', 'PDO-ATH-6'],
    ];
    for (const [parentId, athleteId] of links) {
      await client.query(
        `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete)
         values ($1, $2, $3, 'guardian')`,
        [TEST_ORG, parentId, athleteId],
      );
    }
  });

  test('the SQL parent pattern agrees with the JavaScript one, ids and near misses alike', async () => {
    const ids = [
      'guardian_shadow', 'shadow_guardian_1', 'shadow_guardian_1784426239746',
      'guardian_shadow_2', 'xguardian_shadow', 'shadow_guardian_', 'shadow_guardian_12a',
      'shadow_guardian_1\n', 'Shadow_guardian_1', 'xshadow_guardian_1', ' guardian_shadow',
    ];
    const sql = (await client.query<{ id: string; m: boolean }>(
      'select id, id ~ $2 as m from unnest($1::text[]) as id',
      [ids, TEST_PARENT_ID_SQL_PATTERN],
    )).rows;
    const js = (id: string) => (TEST_ID_PATTERNS?.parent ?? []).some((pattern) => pattern.test(id));
    expect(Object.fromEntries(sql.map((row) => [row.id, row.m]))).toEqual(Object.fromEntries(ids.map((id) => [id, js(id)])));
    expect(sql.filter((row) => row.m).map((row) => row.id).sort()).toEqual(
      ['guardian_shadow', 'shadow_guardian_1', 'shadow_guardian_1784426239746'],
    );
  });

  test('the cascade read: what each test parent reaches, who else holds it, and its logins', async () => {
    const rows = await readCascade([...CLOSED_TEST_PARENTS, ...HELD_TEST_PARENTS, 'shadow_guardian_106x']);
    const shape = rows.map((row) => [
      row.parent_account_id, row.athlete_organization_id, row.athlete_id, row.guardian_account_ids,
      row.has_accountless_guardian, row.athlete_login_switched_on, row.athlete_login_has_email,
      row.athlete_login_account_ids,
    ]);
    expect(shape).toEqual([
      ['guardian_shadow', TEST_ORG, 'PDO-ATH-1', ['guardian_shadow'], false, false, false, ['pdo-ath-1-login']],
      ['guardian_shadow', TEST_ORG, 'PDO-ATH-2', ['guardian_shadow', 'shadow_guardian_101'], false, false, false, []],
      ['shadow_guardian_101', TEST_ORG, 'PDO-ATH-2', ['guardian_shadow', 'shadow_guardian_101'], false, false, false, []],
      ['shadow_guardian_102', TEST_ORG, 'PDO-ATH-3', ['pdo-real-parent', 'shadow_guardian_102'], false, false, false, []],
      ['shadow_guardian_103', TEST_ORG, 'PDO-ATH-4', ['shadow_guardian_103'], false, true, false, ['pdo-ath-4-login']],
      ['shadow_guardian_104', TEST_ORG, 'PDO-ATH-5', ['shadow_guardian_104'], true, false, false, []],
      ['shadow_guardian_106x', TEST_ORG, 'PDO-ATH-6', ['shadow_guardian_106x'], false, false, false, []],
    ]);
  });

  test('a reached athlete\'s login given an email, or a gate login, shows in the read and refuses the statement', async () => {
    const cases: Array<[string, string, (row: CascadeRow | undefined) => boolean]> = [
      [
        `update pilot.accounts set login_email = 'set-since-the-read' where account_id = 'pdo-ath-1-login'`,
        'PDO-ATH-1',
        (row) => row?.athlete_login_has_email === true,
      ],
      [
        // One login per athlete: PDO-ATH-2 has none yet.
        `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id, active_flag)
         values ('gate_pdo_athlete', 'athlete', '${TEST_ORG}', 'ppbf_local', 'PDO-ATH-2', false)`,
        'PDO-ATH-2',
        (row) => row?.athlete_login_account_ids.includes('gate_pdo_athlete') === true,
      ],
    ];
    for (const [change, athleteId, shows] of cases) {
      await client.query('begin');
      try {
        await client.query(change);
        const reached = (await readCascade(['guardian_shadow'])).find((row) => row.athlete_id === athleteId);
        expect(shows(reached)).toBe(true);
        const plan = await planFromDatabase();
        expect(plan.decisions.find((decision) => decision.account_id === 'guardian_shadow')).toMatchObject({
          disposition: 'hold', reason: 'TEST_PARENT_REACHES_NON_TEST_ATHLETE',
        });
        const retired = (await client.query(RETIRE_TEST_PARENTS_SQL, [CLOSED_TEST_PARENTS, TEST_CHILDREN])).rows;
        expect(retired.map((row) => row.account_id)).not.toContain('guardian_shadow');
      } finally {
        await client.query('rollback');
      }
    }
    expect(await liveAthleteIds(TEST_ORG)).toEqual([...TEST_CHILDREN, ...KEPT_CHILDREN].sort());
  });

  test('a test parent with a guardian record in another gym is read, held and refused', async () => {
    await client.query('begin');
    try {
      await client.query(
        `insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'PAR-GS-ELSEWHERE', 'shadow_guardian_105', 'Guardian')`,
        [ORG],
      );
      expect(await readElsewhere([...CLOSED_TEST_PARENTS, ...HELD_TEST_PARENTS])).toEqual(['shadow_guardian_105']);
      const plan = await planFromDatabase();
      expect(plan.decisions.find((decision) => decision.account_id === 'shadow_guardian_105')).toMatchObject({
        disposition: 'hold', cascade_failed_checks: ['GUARDIAN_RECORD_IN_ANOTHER_ORGANIZATION'],
      });
      expect((await client.query(RETIRE_TEST_PARENTS_SQL, [['shadow_guardian_105'], []])).rows).toEqual([]);
    } finally {
      await client.query('rollback');
    }
  });

  test('the test-parent statement refuses a non-parent with a parent test id or one wholly in another gym, and leaves a deleted parent as it was', async () => {
    await client.query('begin');
    try {
      await seedTestOrgAccount({ accountId: 'shadow_guardian_199', role: 'organization_admin' });
      // No guardian record anywhere, so only the organization condition stops it.
      await client.query(
        `insert into pilot.accounts (account_id, role, organization_id, auth_provider, active_flag)
         values ('shadow_guardian_198', 'parent', $1, 'ppbf_local', false)`,
        [ORG],
      );
      await client.query(`update pilot.accounts set deleted_at = '2026-01-01T00:00:00Z' where account_id = 'shadow_guardian_105'`);
      const retired = (await client.query(
        RETIRE_TEST_PARENTS_SQL,
        [['shadow_guardian_199', 'shadow_guardian_198', 'shadow_guardian_105'], []],
      )).rows;
      expect(retired).toEqual([]);
      const deletedAt = (await client.query<{ d: string }>(
        `select deleted_at::text as d from pilot.accounts where account_id = 'shadow_guardian_105'`,
      )).rows[0].d;
      expect(deletedAt).toMatch(/^2026-01-01 00:00:00/);
    } finally {
      await client.query('rollback');
    }
  });

  test('read -> plan over real rows: the closed test parents and the staff test id retire; the rest hold', async () => {
    const plan = await planFromDatabase();
    const byId = Object.fromEntries(plan.decisions.map((decision) => [decision.account_id, decision]));
    for (const id of [...CLOSED_TEST_PARENTS, 'phase4_admin_145459']) {
      expect(byId[id]).toMatchObject({ disposition: 'retire', reason: 'TEST_ID_SWITCHED_OFF' });
    }
    for (const id of HELD_TEST_PARENTS) {
      expect(byId[id]).toMatchObject({ disposition: 'hold', reason: 'TEST_PARENT_REACHES_NON_TEST_ATHLETE' });
    }
    expect(byId['shadow_guardian_106x']).toMatchObject({ disposition: 'hold', reason: 'PARENT_ROLE_CASCADES_TO_ATHLETES' });
    expect(byId['pdo-real-parent']).toMatchObject({ disposition: 'hold', reason: 'PARENT_ROLE_CASCADES_TO_ATHLETES' });
    expect(plan.cascadeAthleteIds).toEqual(TEST_CHILDREN);
  });

  test('handed EVERY parent id and EVERY athlete id, the test-parent statement retires only the closed test parents', async () => {
    const everyParent = (await client.query<{ account_id: string }>(
      `select account_id from pilot.accounts where role = 'parent'`,
    )).rows.map((row) => row.account_id);
    const everyAthlete = (await client.query<{ athlete_id: string }>(
      'select distinct athlete_id from pilot.athletes',
    )).rows.map((row) => row.athlete_id);

    await client.query('begin');
    try {
      const retired = (await client.query<{ account_id: string }>(
        RETIRE_TEST_PARENTS_SQL,
        [everyParent, everyAthlete],
      )).rows.map((row) => row.account_id).sort();
      expect(retired).toEqual([...CLOSED_TEST_PARENTS].sort());

      // The real trigger withdrew the two test children and nobody else, and
      // closed the test child's own login.
      expect(await liveAthleteIds(TEST_ORG)).toEqual(KEPT_CHILDREN);
      const loginDeleted = (await client.query<{ account_id: string; deleted: boolean }>(
        `select account_id, deleted_at is not null as deleted from pilot.accounts
          where account_id in ('pdo-ath-1-login', 'pdo-ath-4-login') order by account_id`,
      )).rows;
      expect(loginDeleted).toEqual([
        { account_id: 'pdo-ath-1-login', deleted: true },
        { account_id: 'pdo-ath-4-login', deleted: false },
      ]);
    } finally {
      await client.query('rollback');
    }
    expect(await liveAthleteIds(TEST_ORG)).toEqual([...TEST_CHILDREN, ...KEPT_CHILDREN].sort());
  });

  test('refuses a test parent that reaches an athlete outside the reviewed set, even with a null in it', async () => {
    for (const reviewed of [['PDO-ATH-1'], ['PDO-ATH-1', null], []]) {
      const retired = (await client.query<{ account_id: string }>(
        RETIRE_TEST_PARENTS_SQL,
        [['guardian_shadow', 'shadow_guardian_101'], reviewed],
      )).rows;
      // shadow_guardian_101 reaches only PDO-ATH-2, also outside every set here.
      expect(retired).toEqual([]);
    }
    expect(await liveAthleteIds(TEST_ORG)).toEqual([...TEST_CHILDREN, ...KEPT_CHILDREN].sort());
  });

  test('refuses a test parent whose co-guardian is not being retired with it', async () => {
    await client.query('begin');
    try {
      const retired = (await client.query<{ account_id: string }>(
        RETIRE_TEST_PARENTS_SQL,
        [['guardian_shadow'], TEST_CHILDREN],
      )).rows;
      // PDO-ATH-2 is also held by shadow_guardian_101, which is not in $1.
      expect(retired).toEqual([]);
    } finally {
      await client.query('rollback');
    }
  });

  test.each([
    ['switched on', `update pilot.accounts set active_flag = true where account_id = 'shadow_guardian_105'`],
    ['given an email', `update pilot.accounts set login_email = 'g105@example.org' where account_id = 'shadow_guardian_105'`],
    ['linked to an athlete', `update pilot.accounts set athlete_id = 'X-1' where account_id = 'shadow_guardian_105'`],
    ['moved to another organization', `update pilot.accounts set organization_id = 'org-acs' where account_id = 'shadow_guardian_105'`],
  ])('refuses a test parent that has been %s since the read', async (_label, change) => {
    await client.query('begin');
    try {
      await client.query(change);
      const retired = (await client.query<{ account_id: string }>(
        RETIRE_TEST_PARENTS_SQL,
        [['shadow_guardian_105'], []],
      )).rows;
      expect(retired).toEqual([]);
    } finally {
      await client.query('rollback');
    }
  });

  test('the two statements that existed before still refuse every test parent', async () => {
    await client.query('begin');
    try {
      for (const statement of [RETIRE_ACCOUNTS_SQL, RETIRE_ACCOUNTS_INACTIVE_ONLY_SQL]) {
        const retired = (await client.query<{ account_id: string }>(
          statement,
          [CLOSED_TEST_PARENTS, CLOSED_TEST_PARENTS.map(() => null)],
        )).rows;
        expect(retired).toEqual([]);
      }
    } finally {
      await client.query('rollback');
    }
  });

  test('while the parent-row lock is held, a new guardian link to a test parent waits', async () => {
    const other = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
    await other.connect();
    let insert: Promise<unknown> | null = null;
    try {
      await client.query('begin');
      await client.query(PARENT_ROWS_LOCK_SQL, [['guardian_shadow']]);

      await other.query('begin');
      const otherPid = (await other.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0].pid;
      insert = other.query(
        `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete)
         values ($1, 'PAR-GS', 'PDO-ATH-3', 'guardian')`,
        [TEST_ORG],
      );
      const settled = insert.then(() => 'inserted', () => 'failed');

      let waited = false;
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline && !waited) {
        const wait = (await client.query<{ wait_event_type: string | null }>(
          'select wait_event_type from pg_stat_activity where pid = $1',
          [otherPid],
        )).rows[0]?.wait_event_type;
        waited = wait === 'Lock';
        if (!waited) await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(waited).toBe(true);

      await client.query('rollback');
      expect(await settled).toBe('inserted');
    } finally {
      await client.query('rollback').catch(() => {});
      await insert?.catch(() => {});
      await other.query('rollback').catch(() => {});
      await other.end();
    }
    const link = await client.query(
      `select 1 from pilot.guardian_links where organization_id = $1 and parent_id = 'PAR-GS' and athlete_id = 'PDO-ATH-3'`,
      [TEST_ORG],
    );
    expect(link.rows).toEqual([]);
  });

  test('the real runner in CLI mode will not retire a test parent without the reviewed fingerprint', async () => {
    const apply = runRunner({ PPBF_ACCOUNT_CLEANUP_APPLY: 'true' });
    expect(apply.code).toBe(1);
    expect(apply.stderr).toContain('"account.cleanup.refused"');
    expect(apply.stdout).toMatch(/"plan_fingerprint": "sha256:[0-9a-f]{64}"/);
    expect(await liveAthleteIds(TEST_ORG)).toEqual([...TEST_CHILDREN, ...KEPT_CHILDREN].sort());
    const deleted = (await client.query(`select 1 from pilot.accounts where organization_id = $1 and deleted_at is not null`, [TEST_ORG])).rows;
    expect(deleted).toEqual([]);
  });

  test('the real runner rolls back when the cascade withdraws or closes anything outside the reviewed set', async () => {
    const reportPath = path.join(os.tmpdir(), `ppbf-d16-widen-outside-${Date.now()}.json`);
    // Stands in for a race the locks are there to stop: when a parent is
    // retired, one more record goes than the plan listed.
    const extras = [
      `update pilot.athletes set deleted_at = new.deleted_at where organization_id = new.organization_id and athlete_id = 'PDO-ATH-6'`,
      `update pilot.accounts set deleted_at = new.deleted_at where account_id = 'pdo-ath-4-login'`,
    ];
    try {
      const report = runRunner({ PPBF_ACCOUNT_CLEANUP_APPLY: 'false', PPBF_ACCOUNT_CLEANUP_PRIVATE_REPORT_PATH: reportPath });
      const { plan_fingerprint: fingerprint } = JSON.parse(await fs.readFile(reportPath, 'utf8')) as { plan_fingerprint: string };
      for (const extra of extras) {
        await client.query(`create or replace function pilot.zz_test_one_more() returns trigger language plpgsql as $f$
          begin ${extra}; return new; end $f$`);
        await client.query(`create trigger zz_test_one_more after update of deleted_at on pilot.accounts
          for each row when (new.role = 'parent' and new.deleted_at is not null) execute function pilot.zz_test_one_more()`);
        try {
          const apply = runRunner({
            PPBF_ACCOUNT_CLEANUP_APPLY: 'true',
            PPBF_ACCOUNT_CLEANUP_PRIVATE_REPORT_PATH: reportPath,
            PPBF_ACCOUNT_CLEANUP_CONFIRM: 'RETIRE TEST LOGINS',
            PPBF_ACCOUNT_CLEANUP_EXPECT_FINGERPRINT: fingerprint,
          });
          expect({ code: apply.code, stderr: apply.stderr.trim() }).toEqual({
            code: 1, stderr: JSON.stringify({ event: 'account.cleanup.refused', reason: 'CASCADE_OUTSIDE_THE_REVIEWED_SET' }),
          });
        } finally {
          await client.query('drop trigger zz_test_one_more on pilot.accounts');
        }
        expect(await liveAthleteIds(TEST_ORG)).toEqual([...TEST_CHILDREN, ...KEPT_CHILDREN].sort());
        expect((await client.query(`select 1 from pilot.accounts where organization_id = $1 and deleted_at is not null`, [TEST_ORG])).rows).toEqual([]);
      }
      expect(report.code).toBe(0);
    } finally {
      await client.query('drop function if exists pilot.zz_test_one_more()');
      await fs.rm(reportPath, { force: true }).catch(() => {});
    }
  });

  test('the real runner: log-safe report, then apply on its fingerprint behind its four locks; nothing real is touched', async () => {
    const reportPath = path.join(os.tmpdir(), `ppbf-d16-widen-report-${Date.now()}.json`);
    try {
      const report = runRunner({ PPBF_ACCOUNT_CLEANUP_APPLY: 'false', PPBF_ACCOUNT_CLEANUP_PRIVATE_REPORT_PATH: reportPath });
      expect({ code: report.code, stderr: report.stderr }).toEqual({ code: 0, stderr: '' });

      const privateReport = JSON.parse(await fs.readFile(reportPath, 'utf8')) as {
        plan_fingerprint: string;
        cascade_athletes_reachable: number;
        accounts: Array<{ account_id: string; reason: string; cascade_athlete_ids?: string[] }>;
      };
      const reported = Object.fromEntries(privateReport.accounts.map((entry) => [entry.account_id, entry]));
      expect(reported['guardian_shadow']).toMatchObject({
        reason: 'TEST_ID_SWITCHED_OFF', cascade_athlete_ids: TEST_CHILDREN, cascade_athlete_login_ids: ['pdo-ath-1-login'],
      });
      expect(reported['shadow_guardian_102']).toMatchObject({ reason: 'TEST_PARENT_REACHES_NON_TEST_ATHLETE' });
      expect(privateReport.cascade_athletes_reachable).toBe(2);

      // The apply takes its four locks, in order, before it retires a parent.
      // Each session below is still writing something one lock must wait for;
      // each is rolled back once the apply is seen waiting on it, and the apply
      // moves on to the next. (Committed, each would make the statement refuse.)
      const blockers: Array<[string, unknown[], RegExp]> = [
        [`insert into pilot.parents (organization_id, parent_id, account_id, full_name)
          values ($1, 'PAR-GS-RACE', 'guardian_shadow', 'Guardian')`, [TEST_ORG], /from pilot\.accounts a[\s\S]*for update/i],
        [`insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete)
          values ($1, 'PAR-GS', 'PDO-ATH-3', 'guardian')`, [TEST_ORG], /from pilot\.parents p[\s\S]*for update/i],
        [`select 1 from pilot.athletes where organization_id = $1 and athlete_id = 'PDO-ATH-1' for share`, [TEST_ORG],
          /from pilot\.athletes t[\s\S]*for update/i],
        [`select 1 from pilot.accounts where account_id = 'pdo-ath-1-login' for share`, [], /from pilot\.accounts l[\s\S]*for update/i],
      ];
      const sessions: Array<{ other: Client; pid: number; pattern: RegExp }> = [];
      let running: Promise<RunnerResult> | null = null;
      let apply: RunnerResult;
      try {
        for (const [statement, params, pattern] of blockers) {
          const other = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
          await other.connect();
          await other.query('begin');
          const pid = (await other.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0].pid;
          await other.query(statement, params);
          sessions.push({ other, pid, pattern });
        }
        let finished = false;
        running = startRunner({
          PPBF_ACCOUNT_CLEANUP_APPLY: 'true',
          PPBF_ACCOUNT_CLEANUP_PRIVATE_REPORT_PATH: reportPath,
          PPBF_ACCOUNT_CLEANUP_CONFIRM: 'RETIRE TEST LOGINS',
          PPBF_ACCOUNT_CLEANUP_EXPECT_FINGERPRINT: privateReport.plan_fingerprint,
        });
        running.finally(() => { finished = true; }).catch(() => {});

        const waitedOn: boolean[] = [];
        for (const { other, pid, pattern } of sessions) {
          let waited = false;
          // Under the runner's own 10s lock_timeout.
          const deadline = Date.now() + 8_000;
          while (!waited && !finished && Date.now() < deadline) {
            const blocked = (await client.query<{ query: string }>(
              'select query from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
              [pid],
            )).rows;
            waited = blocked.some((row) => pattern.test(row.query));
            if (!waited) await new Promise((resolve) => setTimeout(resolve, 50));
          }
          waitedOn.push(waited);
          await other.query('rollback');
        }
        apply = await running;
        expect(waitedOn).toEqual([true, true, true, true]);
      } finally {
        for (const { other } of sessions) {
          await other.query('rollback').catch(() => {});
          await other.end();
        }
        await running?.catch(() => {});
      }
      expect({ code: apply.code, stderr: apply.stderr }).toEqual({ code: 0, stderr: '' });

      // Nothing on either public stream names an account, an athlete or an address.
      const everyId = [
        ...(await client.query<{ id: string }>('select account_id as id from pilot.accounts')).rows,
        ...(await client.query<{ id: string }>('select athlete_id as id from pilot.athletes')).rows,
      ].map((row) => row.id);
      for (const stream of [report.stdout, apply.stdout]) {
        expect(stream).not.toMatch(/@/);
        for (const id of everyId) expect(stream).not.toContain(id);
      }
      const plan = JSON.parse(report.stdout.split('\n').find((line) => line.includes('"account.cleanup.plan"')) ?? '{}');
      expect(plan.cascade_athletes_reachable).toBe(2);
      const completed = JSON.parse(apply.stdout.split('\n').find((line) => line.includes('"account.cleanup.completed"')) ?? '{}');
      expect(completed.cascade_athletes_withdrawn).toBe(2);
      expect(completed.cascade_athlete_logins_closed).toBe(1);

      // Applied: the closed test parents and the staff test id are retired, the
      // two test children withdrawn; every real or held record is whole.
      expect(await liveAthleteIds(TEST_ORG)).toEqual(KEPT_CHILDREN);
      const deleted = (await client.query<{ account_id: string }>(
        `select account_id from pilot.accounts where organization_id = $1 and deleted_at is not null order by account_id`,
        [TEST_ORG],
      )).rows.map((row) => row.account_id);
      expect(deleted).toEqual([...CLOSED_TEST_PARENTS, 'pdo-ath-1-login', 'phase4_admin_145459'].sort());

      const audit = (await client.query<{ details: {
        cascade_athlete_ids_withdrawn: string[]; cascade_athlete_login_ids_closed: string[]; retired_account_ids: string[];
      } }>(
        `select details from pilot.audit_events where entity_type = 'account_cleanup' order by created_at desc limit 1`,
      )).rows[0].details;
      expect(audit.cascade_athlete_ids_withdrawn).toEqual(TEST_CHILDREN);
      expect(audit.cascade_athlete_login_ids_closed).toEqual(['pdo-ath-1-login']);
      expect(audit.retired_account_ids).toEqual(expect.arrayContaining([...CLOSED_TEST_PARENTS, 'phase4_admin_145459']));
    } finally {
      await fs.rm(reportPath, { force: true }).catch(() => {});
    }
  });
});
