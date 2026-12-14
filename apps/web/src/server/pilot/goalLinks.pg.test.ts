// Real PostgreSQL-backed test for the goal-links migration and goalLinks.ts
// (lane GOAL-1, PR GOAL-1a; plan docs/current/GOAL1_PLAN.md sections 3, 4, 6).
// './db' is mocked to route into the embedded server (the appNotes.pg.test.ts
// pattern), so the module's real SQL runs against pilot.goal_links as the full
// schema builds it.
//
// What needs a real database to prove:
//   * a row names exactly one goal, and only this athlete's goal in this gym;
//     a link never spans two athletes, and an ended link takes no new goal;
//   * the writer holds an active coach seat in the gym (not an admin's, not
//     another gym's coach's, not a switched-off seat);
//   * nothing is deleted by hand; unlinking is final; only the lead mark and
//     the unlink change after insert; a goal going takes its link rows along;
//   * one live link per goal, one live lead per link;
//   * goalLinks.ts links, joins, leads and unlinks, refuses closed goals and
//     other children's and gyms' goals with one 404, and NEVER writes a goal;
//   * the migration re-applies as a no-op, and the real runner's readiness
//     refuses a database where it never ran or a table made another way.
//
// Disposable, local-only embedded Postgres. It NEVER connects to production
// or staging.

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
    return (await activeClient.query(text, params)).rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows[0] ?? null;
  }),
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const c = activeClient;
    await c.query('BEGIN');
    try {
      const result = await fn({ query: (text: string, values?: unknown[]) => c.query(text, values) });
      await c.query('COMMIT');
      return result;
    } catch (error) {
      await c.query('ROLLBACK').catch(() => {});
      throw error;
    }
  }),
}));

import { GOAL_LINK_LOCK_SQL, type GoalLinkWriter, linkGoals, listGoalLinks, setGoalLinkLead, unlinkGoalLink } from './goalLinks';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from './errors';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-goal-links-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-goal-links-migration.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_goal_links_migration.sql';
const DATABASE_NAME = 'ppbf_test_goal_links';
const T = 'pilot.goal_links';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const GYM_A = 'org-links-a';
const GYM_B = 'org-links-b';
const COACH_A = 'acct-links-coach-a';
const COACH_A2 = 'acct-links-coach-a2';
const ADMIN_A = 'acct-links-admin-a';
const GUARDIAN_A = 'acct-links-guardian-a';
const COACH_B = 'acct-links-coach-b';
const KID = 'ath-links-kid';
const SIBLING = 'ath-links-sibling';

const coachA: GoalLinkWriter = { organizationId: GYM_A, accountId: COACH_A, role: 'coach' };
const coachB: GoalLinkWriter = { organizationId: GYM_B, accountId: COACH_B, role: 'coach' };

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let client: Client;
let migrationSql: string;

// Goal ids filled in by seeding.
let familyStaffGoal: string; // coach-written family goal, KID, active
let familyGuardianGoal: string; // guardian-written family goal, KID, active
let familyRetired: string; // KID, retired
let familyDone: string; // KID, completed
let familySibling: string; // SIBLING
let familyOtherGym: string; // GYM_B, KID

const connectionStringFor = (database: string) => `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;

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

async function recreateDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const c = new Client({ connectionString: connectionStringFor(name) });
  await c.connect();
  return c;
}

async function athleteGoal(org: string, athleteId: string, goalId: string, status = 'active', category: string | null = 'Boxing') {
  await client.query(
    `insert into pilot.goals (organization_id, goal_id, athlete_id, title, target_date, metric, status, category,
       created_at, updated_at, goal_kind, set_by_role)
     values ($1, $2, $3, $4, '2027-01-01', 'm', $5, $6, now(), now(), 'smart', 'athlete')`,
    [org, goalId, athleteId, `Goal ${goalId}`, status, category],
  );
}

async function familyGoal(org: string, athleteId: string, author: string, role: string, extra = ''): Promise<string> {
  const { rows } = await client.query(
    `insert into pilot.family_goals (organization_id, athlete_id, title, support_action, created_by_account_id, created_by_role)
     values ($1, $2, 'Practise the jab at home', 'Hold pads', $3, $4) returning goal_id::text as goal_id`,
    [org, athleteId, author, role],
  );
  const id = rows[0].goal_id as string;
  if (extra) {
    await client.query(`update pilot.family_goals set ${extra}, updated_by_account_id = $3, updated_by_role = $4 where organization_id = $1 and goal_id = $2`,
      [org, id, author, role]);
  }
  return id;
}

/** Every goal row of both tables, whole, to prove no link write touches one. */
async function goalSnapshot(): Promise<string> {
  const a = (await client.query('select * from pilot.goals order by organization_id, goal_id')).rows;
  const f = (await client.query('select * from pilot.family_goals order by organization_id, goal_id')).rows;
  return JSON.stringify([a, f]);
}

/** A raw insert, bypassing the module, to reach the table's own checks. Autocommit. */
async function rawInsert(overrides: Record<string, unknown> = {}) {
  const row = {
    organization_id: GYM_A, link_id: '00000000-0000-4000-8000-000000000001', athlete_id: KID,
    athlete_goal_id: 'g-a1', family_goal_id: null, created_by_account_id: COACH_A, created_by_role: 'coach',
    ...overrides,
  };
  const keys = Object.keys(row);
  const { rows } = await client.query(
    `insert into ${T} (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning member_id::text as member_id`,
    Object.values(row),
  );
  return rows[0].member_id as string;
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

  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
  client = await recreateDatabase(DATABASE_NAME);
  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  await (fullSchema.applyFullSchema as (c: Client, o: { infraDir: string }) => Promise<unknown>)(client, { infraDir: INFRA_DIR });

  for (const org of [GYM_A, GYM_B]) {
    await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
  }
  for (const [accountId, role, org] of [
    [COACH_A, 'coach', GYM_A], [COACH_A2, 'coach', GYM_A], [ADMIN_A, 'organization_admin', GYM_A],
    [GUARDIAN_A, 'parent', GYM_A], [COACH_B, 'coach', GYM_B],
  ] as const) {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider, login_email) values ($1, $2, $3, 'microsoft', $4)`,
      [accountId, role, org, `${accountId}@example.test`],
    );
    await client.query(`insert into pilot.organization_memberships (account_id, organization_id, role) values ($1, $2, $3)`, [accountId, org, role]);
  }
  for (const [org, athleteId, coach] of [[GYM_A, KID, COACH_A], [GYM_A, SIBLING, COACH_A], [GYM_B, KID, COACH_B]] as const) {
    await client.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
         emergency_contact, active_flag, coach_id, created_at, updated_at, deleted_at)
       values ($1, $2, 'Goal Athlete', '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now(), null)`,
      [org, athleteId, coach],
    );
  }
  for (const id of ['g-a1', 'g-a2', 'g-a3', 'g-a4', 'g-gone']) await athleteGoal(GYM_A, KID, id);
  await athleteGoal(GYM_A, KID, 'g-done', 'completed');
  await athleteGoal(GYM_A, SIBLING, 'g-sib');
  await athleteGoal(GYM_B, KID, 'g-a1'); // same id, another gym's child
  familyStaffGoal = await familyGoal(GYM_A, KID, COACH_A, 'coach');
  familyGuardianGoal = await familyGoal(GYM_A, KID, GUARDIAN_A, 'parent');
  familyRetired = await familyGoal(GYM_A, KID, COACH_A, 'coach', 'retired_at = now()');
  familyDone = await familyGoal(GYM_A, KID, COACH_A, 'coach', `state = 'completed', completed_at = now()`);
  familySibling = await familyGoal(GYM_A, SIBLING, COACH_A, 'coach');
  familyOtherGym = await familyGoal(GYM_B, KID, COACH_B, 'coach');
  activeClient = client;
});

afterAll(async () => {
  activeClient = null;
  await client?.end().catch(() => {});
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
  await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

// Each test starts from no links. A direct DELETE is refused by the guard (that
// is tested below), so the cleanup runs it from inside a trigger-free session.
beforeEach(async () => {
  // set local: the replica role (triggers off) cannot outlive this cleanup,
  // even if the delete fails, so no later test runs with the guard switched off.
  await client.query('BEGIN');
  try {
    await client.query(`set local session_replication_role = replica`);
    await client.query(`delete from ${T}`);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
});

describe('the goal-links table', () => {
  test('names exactly one goal per row', async () => {
    await expect(rawInsert({ athlete_goal_id: null, family_goal_id: null })).rejects.toThrow(/pilot_goal_links_one_goal_check/);
    await expect(rawInsert({ family_goal_id: familyStaffGoal })).rejects.toThrow(/pilot_goal_links_one_goal_check/);
  });

  test("refuses another gym's goal or child, another child's goal, and a retired family goal", async () => {
    // GYM_B has no goal g-a2 and no family goal familyStaffGoal. The guard (a
    // BEFORE trigger) refuses first; the composite FKs behind it are asserted
    // whole by the runner's readiness (EXPECTED_CONSTRAINTS).
    await expect(rawInsert({ organization_id: GYM_B, created_by_account_id: COACH_B, athlete_goal_id: 'g-a2' }))
      .rejects.toThrow(/GOAL_LINK_GOAL_OF_THIS_ATHLETE/);
    await expect(rawInsert({ organization_id: GYM_B, created_by_account_id: COACH_B, athlete_goal_id: null, family_goal_id: familyStaffGoal }))
      .rejects.toThrow(/GOAL_LINK_GOAL_OF_THIS_ATHLETE/);
    await expect(rawInsert({ athlete_goal_id: 'g-sib' })).rejects.toThrow(/GOAL_LINK_GOAL_OF_THIS_ATHLETE/);
    await expect(rawInsert({ athlete_goal_id: null, family_goal_id: familySibling })).rejects.toThrow(/GOAL_LINK_GOAL_OF_THIS_ATHLETE/);
    await expect(rawInsert({ athlete_goal_id: null, family_goal_id: familyRetired })).rejects.toThrow(/GOAL_LINK_GOAL_OF_THIS_ATHLETE/);
  });

  test('a link is one athlete\'s, and an ended link takes no new goal', async () => {
    const link = '00000000-0000-4000-8000-0000000000aa';
    await rawInsert({ link_id: link, athlete_goal_id: 'g-a1' });
    await expect(rawInsert({ link_id: link, athlete_id: SIBLING, athlete_goal_id: 'g-sib' })).rejects.toThrow(/GOAL_LINK_ONE_LIVE_LINK/);
    await client.query(`update ${T} set unlinked_at = now(), updated_by_account_id = $1 where link_id = $2`, [COACH_A, link]);
    await expect(rawInsert({ link_id: link, athlete_goal_id: 'g-a2' })).rejects.toThrow(/GOAL_LINK_ONE_LIVE_LINK/);
  });

  test('the writer holds an active coach seat in this gym', async () => {
    for (const writer of [ADMIN_A, GUARDIAN_A, COACH_B, null]) {
      await expect(rawInsert({ created_by_account_id: writer })).rejects.toThrow(/GOAL_LINK_WRITER_OF_THIS_GYM/);
    }
    await expect(rawInsert({ created_by_role: 'organization_admin', created_by_account_id: COACH_A })).rejects.toThrow(/created_by_role_check/);
    const member = await rawInsert();
    await expect(client.query(`update ${T} set is_lead = true, updated_by_account_id = $1 where member_id = $2`, [ADMIN_A, member]))
      .rejects.toThrow(/GOAL_LINK_WRITER_OF_THIS_GYM/);
    await expect(client.query(`update ${T} set is_lead = true where member_id = $1`, [member]))
      .rejects.toThrow(/GOAL_LINK_WRITER_OF_THIS_GYM/);
    // Another gym's coach, on a change.
    await expect(client.query(`update ${T} set is_lead = true, updated_by_account_id = $1 where member_id = $2`, [COACH_B, member]))
      .rejects.toThrow(/GOAL_LINK_WRITER_OF_THIS_GYM/);
    // A switched-off seat, and a switched-off or deleted account on a live seat.
    for (const [off, on] of [
      [`update pilot.organization_memberships set active_flag = false where account_id = $1`, `update pilot.organization_memberships set active_flag = true where account_id = $1`],
      [`update pilot.accounts set active_flag = false where account_id = $1`, `update pilot.accounts set active_flag = true where account_id = $1`],
      [`update pilot.accounts set deleted_at = now() where account_id = $1`, `update pilot.accounts set deleted_at = null where account_id = $1`],
    ]) {
      await client.query(off, [COACH_A2]);
      try {
        await expect(client.query(`update ${T} set is_lead = true, updated_by_account_id = $1 where member_id = $2`, [COACH_A2, member]))
          .rejects.toThrow(/GOAL_LINK_WRITER_OF_THIS_GYM/);
        await expect(rawInsert({ athlete_goal_id: 'g-a2', created_by_account_id: COACH_A2 })).rejects.toThrow(/GOAL_LINK_WRITER_OF_THIS_GYM/);
      } finally {
        await client.query(on, [COACH_A2]);
      }
    }
  });

  test('is born live, keeps its times, and only the lead mark and the unlink change', async () => {
    await expect(rawInsert({ unlinked_at: new Date().toISOString() })).rejects.toThrow(/GOAL_LINK_IS_BORN_LIVE/);
    const member = await rawInsert({ created_at: '2001-01-01T00:00:00Z' } as Record<string, unknown>);
    const row = (await client.query(`select created_at from ${T} where member_id = $1`, [member])).rows[0];
    expect(new Date(row.created_at).getUTCFullYear()).toBeGreaterThan(2001);
    for (const set of [`athlete_goal_id = 'g-a2'`, `athlete_id = '${SIBLING}'`, `link_id = gen_random_uuid()`, `created_by_account_id = '${COACH_A2}'`]) {
      await expect(client.query(`update ${T} set ${set}, updated_by_account_id = $1 where member_id = $2`, [COACH_A, member]))
        .rejects.toThrow(/GOAL_LINK_IS_FIXED/);
    }
    await client.query(`update ${T} set is_lead = true, updated_by_account_id = $1 where member_id = $2`, [COACH_A2, member]);
    await client.query(`update ${T} set unlinked_at = '2001-01-01', updated_by_account_id = $1 where member_id = $2`, [COACH_A, member]);
    const ended = (await client.query(`select unlinked_at, updated_at from ${T} where member_id = $1`, [member])).rows[0];
    expect(new Date(ended.unlinked_at).getUTCFullYear()).toBeGreaterThan(2001);
    expect(ended.updated_at).not.toBeNull();
    await expect(client.query(`update ${T} set is_lead = false, updated_by_account_id = $1 where member_id = $2`, [COACH_A, member]))
      .rejects.toThrow(/GOAL_LINK_UNLINK_IS_FINAL/);
  });

  test('refuses a direct delete; a goal going takes its rows along; an account going only detaches', async () => {
    const member = await rawInsert({ athlete_goal_id: 'g-gone' });
    await expect(client.query(`delete from ${T} where member_id = $1`, [member])).rejects.toThrow(/GOAL_LINK_IS_NOT_DELETED/);
    await client.query(`delete from pilot.goals where organization_id = $1 and goal_id = 'g-gone'`, [GYM_A]);
    expect((await client.query(`select count(*)::int as n from ${T} where member_id = $1`, [member])).rows[0].n).toBe(0);
    await athleteGoal(GYM_A, KID, 'g-gone');

    const kept = await rawInsert({ created_by_account_id: COACH_A2 });
    await client.query(`update ${T} set is_lead = true, updated_by_account_id = $1 where member_id = $2`, [COACH_A2, kept]);
    try {
      await client.query(`delete from pilot.organization_memberships where account_id = $1`, [COACH_A2]);
      await client.query(`delete from pilot.accounts where account_id = $1`, [COACH_A2]);
      const row = (await client.query(`select created_by_account_id, updated_by_account_id, athlete_goal_id, is_lead from ${T} where member_id = $1`, [kept])).rows[0];
      expect(row).toEqual({ created_by_account_id: null, updated_by_account_id: null, athlete_goal_id: 'g-a1', is_lead: true });
    } finally {
      await client.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider, login_email) values ($1, 'coach', $2, 'microsoft', $3)
        on conflict (account_id) do nothing`, [COACH_A2, GYM_A, `${COACH_A2}@example.test`]);
      await client.query(`insert into pilot.organization_memberships (account_id, organization_id, role)
        select $1, $2, 'coach' where not exists (select 1 from pilot.organization_memberships where account_id = $1)`, [COACH_A2, GYM_A]);
    }
  });

  test('one live link per goal, one live lead per link', async () => {
    await rawInsert({ link_id: '00000000-0000-4000-8000-000000000001', athlete_goal_id: 'g-a1' });
    await expect(rawInsert({ link_id: '00000000-0000-4000-8000-000000000002', athlete_goal_id: 'g-a1' }))
      .rejects.toThrow(/uq_goal_links_live_athlete_goal/);
    const a = await rawInsert({ link_id: '00000000-0000-4000-8000-000000000001', athlete_goal_id: null, family_goal_id: familyStaffGoal });
    await expect(rawInsert({ link_id: '00000000-0000-4000-8000-000000000003', athlete_goal_id: null, family_goal_id: familyStaffGoal }))
      .rejects.toThrow(/uq_goal_links_live_family_goal/);
    await rawInsert({ link_id: '00000000-0000-4000-8000-000000000001', athlete_goal_id: 'g-a2', is_lead: true });
    await expect(client.query(`update ${T} set is_lead = true, updated_by_account_id = $1 where member_id = $2`, [COACH_A, a]))
      .rejects.toThrow(/uq_goal_links_live_lead/);
  });

  test('the migration re-applies as a no-op and the real runner accepts the result', async () => {
    await rawInsert();
    const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
    const apply = runner.applyMigrationTransaction as (c: Client, sql: string) => Promise<void>;
    await apply(client, migrationSql);
    await apply(client, migrationSql);
    expect((await client.query(`select count(*)::int as n from ${T}`)).rows[0].n).toBe(1);
  });

  test("the real runner's readiness refuses a database where the migration never ran", async () => {
    const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
    const apply = runner.applyMigrationTransaction as (c: Client, sql: string) => Promise<void>;
    const bare = await recreateDatabase(`${DATABASE_NAME}_bare`);
    try {
      await bare.query(await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8'));
      await expect(apply(bare, 'select 1')).rejects.toThrow(/^GOAL_LINKS_NOT_READY:table_ready/);
    } finally {
      await bare.end();
    }
  });

  // OVERWATCH merge check on #2486: on the deployed databases pilot is on the
  // connection's search_path, where the catalog prints `REFERENCES athletes(...)`,
  // `ON goal_links` and `EXECUTE FUNCTION goal_links_guard()` without `pilot.`.
  test("the real runner applies and re-applies when the connection's search_path holds pilot", async () => {
    const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
    const apply = runner.applyMigrationTransaction as (c: Client, sql: string) => Promise<void>;
    const scoped = await recreateDatabase(`${DATABASE_NAME}_search_path`);
    try {
      await (fullSchemaApply())(scoped, 'select 1');
      await scoped.query('set search_path = pilot, public');
      await expect(apply(scoped, migrationSql)).resolves.toBeUndefined();
      await expect(apply(scoped, migrationSql)).resolves.toBeUndefined();
      // set local ends with the transaction: the caller's search_path is left as it was.
      expect((await scoped.query('show search_path')).rows[0].search_path).toBe('pilot, public');
    } finally {
      await scoped.end();
    }
  });

  // A table or guard of this name made some other way survives `if not exists`
  // and `create or replace`; readiness must refuse it rather than report it migrated.
  test.each([
    ['no one-goal check', (sql: string) => sql.replace(/  -- Exactly one goal per row\.\n  constraint pilot_goal_links_one_goal_check\n.*\n/, ''), 'constraints_ready'],
    ['a lead index that does not look at the lead', (sql: string) => sql.replace('where unlinked_at is null and is_lead;', 'where unlinked_at is null;'), 'indexes_ready'],
    ['a guard that never refuses', (sql: string) => sql.replace(/as \$goal_links_guard\$[\s\S]*\$goal_links_guard\$;/,
      `as $goal_links_guard$ begin if tg_op = 'DELETE' then return old; end if; return new; end; $goal_links_guard$;`), 'guard_ready'],
    ['the guard switched to replica-only', (sql: string) => `${sql}\nalter table pilot.goal_links enable replica trigger trg_goal_links_guard;\n`, 'trigger_ready'],
  ])("the real runner's readiness refuses a database made with %s", async (_label, sabotage, failing) => {
    const sabotaged = sabotage(migrationSql);
    expect(sabotaged).not.toBe(migrationSql);
    const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
    const apply = runner.applyMigrationTransaction as (c: Client, sql: string) => Promise<void>;
    const bare = await recreateDatabase(`${DATABASE_NAME}_sabotaged`);
    try {
      await (fullSchemaApply())(bare, sabotaged);
      // The real migration replaces the guard and re-creates the trigger, so
      // only the table and index sabotages survive applying it; the guard and
      // trigger sabotages are checked as made.
      const real = failing === 'guard_ready' || failing === 'trigger_ready' ? 'select 1' : migrationSql;
      await expect(apply(bare, real)).rejects.toThrow(new RegExp(`^GOAL_LINKS_NOT_READY:.*${failing}`));
    } finally {
      await bare.end();
    }
  });
});

/** Base schema plus everything the goal-links migration depends on, then the given SQL in its place. */
function fullSchemaApply() {
  return async (bare: Client, sql: string) => {
    const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
    const files = await (fullSchema.listMigrationFiles as (dir: string) => Promise<string[]>)(INFRA_DIR);
    await bare.query(await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8'));
    for (const file of files) {
      await bare.query(file === MIGRATION_FILE ? sql : await fs.readFile(path.join(INFRA_DIR, file), 'utf8'));
    }
  };
}

describe('goalLinks.ts', () => {
  const ref = (source: 'athlete' | 'family', goal_id: string) => ({ source, goal_id });

  test("links the athlete's and the family's goals, marks a lead, lists it, and writes no goal", async () => {
    const before = await goalSnapshot();
    const link = await linkGoals({
      writer: coachA, athleteId: KID,
      goals: [ref('athlete', 'g-a1'), ref('family', familyGuardianGoal), ref('family', familyStaffGoal.toUpperCase())],
      lead: ref('family', familyGuardianGoal),
    });
    expect(link.members).toHaveLength(3);
    expect(link.members.filter((m) => m.is_lead)).toEqual([{ source: 'family', goal_id: familyGuardianGoal, is_lead: true }]);
    expect(await listGoalLinks(GYM_A, KID)).toEqual([link]);
    expect(await listGoalLinks(GYM_A, SIBLING)).toEqual([]);
    expect(await listGoalLinks(GYM_B, KID)).toEqual([]);

    const moved = await setGoalLinkLead({ writer: coachA, athleteId: KID, linkId: link.link_id, goal: ref('athlete', 'g-a1') });
    expect(moved.members.filter((m) => m.is_lead).map((m) => m.goal_id)).toEqual(['g-a1']);
    // Making the lead the lead again changes nothing and is not an error.
    await setGoalLinkLead({ writer: coachA, athleteId: KID, linkId: link.link_id, goal: ref('athlete', 'g-a1') });

    await unlinkGoalLink({ writer: coachA, athleteId: KID, linkId: link.link_id });
    expect(await listGoalLinks(GYM_A, KID)).toEqual([]);
    expect((await client.query(`select count(*)::int as n from ${T} where unlinked_at is not null`)).rows[0].n).toBe(3);
    await expect(unlinkGoalLink({ writer: coachA, athleteId: KID, linkId: link.link_id })).rejects.toThrow(NotFoundError);
    // The same goals can be linked again once unlinked.
    await linkGoals({ writer: coachA, athleteId: KID, goals: [ref('athlete', 'g-a1'), ref('athlete', 'g-a2')] });
    expect(await goalSnapshot()).toBe(before);
  });

  test('an unlink waits for a join of the same child in flight, so no goal is left live in an ended link', async () => {
    const link = await linkGoals({ writer: coachA, athleteId: KID, goals: [ref('athlete', 'g-a1'), ref('athlete', 'g-a2')] });
    const other = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
    await other.connect();
    try {
      // A second writer, holding the child's lock as linkGoals does, joins g-a3 to the link.
      await other.query('BEGIN');
      await other.query(GOAL_LINK_LOCK_SQL, [GYM_A, KID]);
      await other.query(
        `insert into ${T} (organization_id, link_id, athlete_id, athlete_goal_id, created_by_account_id, created_by_role)
         values ($1, $2::uuid, $3, 'g-a3', $4, 'coach')`, [GYM_A, link.link_id, KID, COACH_A2]);
      let settled = false;
      const unlink = unlinkGoalLink({ writer: coachA, athleteId: KID, linkId: link.link_id }).finally(() => { settled = true; });
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(settled).toBe(false);
      await other.query('COMMIT');
      await unlink;
    } finally {
      await other.query('ROLLBACK').catch(() => {});
      await other.end();
    }
    const left = (await client.query(`select count(*)::int as n from ${T} where link_id = $1 and unlinked_at is null`, [link.link_id])).rows[0].n;
    expect(left).toBe(0);
    expect(await listGoalLinks(GYM_A, KID)).toEqual([]);
  });

  test('goals already in one link join it; goals in two links are refused with 409', async () => {
    const first = await linkGoals({ writer: coachA, athleteId: KID, goals: [ref('athlete', 'g-a1'), ref('athlete', 'g-a2')] });
    const joined = await linkGoals({ writer: coachA, athleteId: KID, goals: [ref('athlete', 'g-a2'), ref('family', familyStaffGoal)] });
    expect(joined.link_id).toBe(first.link_id);
    expect(joined.members.map((m) => m.goal_id).sort()).toEqual(['g-a1', 'g-a2', familyStaffGoal].sort());
    await linkGoals({ writer: coachA, athleteId: KID, goals: [ref('athlete', 'g-a3'), ref('athlete', 'g-a4')] });
    const before = JSON.stringify(await listGoalLinks(GYM_A, KID));
    // The app's own answer (not only the unique index behind it), and nothing moved.
    const refused = linkGoals({ writer: coachA, athleteId: KID, goals: [ref('athlete', 'g-a1'), ref('athlete', 'g-a3')] });
    await expect(refused).rejects.toThrow(ConflictError);
    await expect(refused).rejects.toThrow(/two different links\. Unlink one first/);
    expect(JSON.stringify(await listGoalLinks(GYM_A, KID))).toBe(before);
  });

  test("one 404 for a closed goal, another child's, another gym's, a forged id, or a link that is not this child's", async () => {
    const before = await goalSnapshot();
    for (const other of [
      ref('athlete', 'g-done'), ref('family', familyRetired), ref('family', familyDone),
      ref('athlete', 'g-sib'), ref('family', familySibling), ref('family', familyOtherGym),
      ref('athlete', 'no-such-goal'), ref('family', 'not-a-uuid'),
    ]) {
      await expect(linkGoals({ writer: coachA, athleteId: KID, goals: [ref('athlete', 'g-a1'), other] })).rejects.toThrow(NotFoundError);
    }
    // GYM_B's coach naming GYM_A's goal ids gets the same answer: g-a2 is not in GYM_B.
    await expect(linkGoals({ writer: coachB, athleteId: KID, goals: [ref('athlete', 'g-a1'), ref('athlete', 'g-a2')] })).rejects.toThrow(NotFoundError);
    const link = await linkGoals({ writer: coachA, athleteId: KID, goals: [ref('athlete', 'g-a1'), ref('athlete', 'g-a2')] });
    await expect(setGoalLinkLead({ writer: coachA, athleteId: SIBLING, linkId: link.link_id, goal: ref('athlete', 'g-a1') })).rejects.toThrow(NotFoundError);
    await expect(setGoalLinkLead({ writer: coachB, athleteId: KID, linkId: link.link_id, goal: ref('athlete', 'g-a1') })).rejects.toThrow(NotFoundError);
    await expect(setGoalLinkLead({ writer: coachA, athleteId: KID, linkId: link.link_id, goal: ref('athlete', 'g-a3') })).rejects.toThrow(NotFoundError);
    await expect(unlinkGoalLink({ writer: coachB, athleteId: KID, linkId: link.link_id })).rejects.toThrow(NotFoundError);
    // The same gym, the wrong child: the link is KID's, so naming SIBLING ends nothing.
    await expect(unlinkGoalLink({ writer: coachA, athleteId: SIBLING, linkId: link.link_id })).rejects.toThrow(NotFoundError);
    await expect(unlinkGoalLink({ writer: coachA, athleteId: KID, linkId: 'nope' })).rejects.toThrow(NotFoundError);
    expect((await listGoalLinks(GYM_A, KID))[0].members).toHaveLength(2);
    expect(await goalSnapshot()).toBe(before);
  });

  test('refuses a non-coach role before any read, and a coach whose seat is off at the database', async () => {
    // A live link, so a role check removed would let a write through (the
    // forged role rides on a real coach account, whose seat the database admits).
    const link = await linkGoals({ writer: coachA, athleteId: KID, goals: [ref('athlete', 'g-a3'), ref('athlete', 'g-a4')] });
    for (const role of ['organization_admin', 'admin', 'parent', 'athlete']) {
      const writer = { ...coachA, role };
      await expect(linkGoals({ writer, athleteId: KID, goals: [ref('athlete', 'g-a1'), ref('athlete', 'g-a2')] })).rejects.toThrow(ForbiddenError);
      await expect(setGoalLinkLead({ writer, athleteId: KID, linkId: link.link_id, goal: ref('athlete', 'g-a3') })).rejects.toThrow(ForbiddenError);
      await expect(unlinkGoalLink({ writer, athleteId: KID, linkId: link.link_id })).rejects.toThrow(ForbiddenError);
    }
    expect(await listGoalLinks(GYM_A, KID)).toEqual([link]);
    await unlinkGoalLink({ writer: coachA, athleteId: KID, linkId: link.link_id });
    await client.query(`update pilot.organization_memberships set active_flag = false where account_id = $1`, [COACH_A2]);
    try {
      await expect(linkGoals({ writer: { ...coachA, accountId: COACH_A2 }, athleteId: KID, goals: [ref('athlete', 'g-a1'), ref('athlete', 'g-a2')] }))
        .rejects.toThrow(ForbiddenError);
    } finally {
      await client.query(`update pilot.organization_memberships set active_flag = true where account_id = $1`, [COACH_A2]);
    }
    expect(await listGoalLinks(GYM_A, KID)).toEqual([]);
  });

  test("a member whose goal was moved to another child is not read back as this child's", async () => {
    await athleteGoal(GYM_A, KID, 'g-moved');
    const link = await linkGoals({ writer: coachA, athleteId: KID, goals: [ref('athlete', 'g-a1'), ref('athlete', 'g-moved')] });
    await client.query(`update pilot.goals set athlete_id = $1 where organization_id = $2 and goal_id = 'g-moved'`, [SIBLING, GYM_A]);
    expect((await listGoalLinks(GYM_A, KID))[0].members.map((m) => m.goal_id)).toEqual(['g-a1']);
    expect(await listGoalLinks(GYM_A, SIBLING)).toEqual([]);
    await unlinkGoalLink({ writer: coachA, athleteId: KID, linkId: link.link_id });
  });

  test('refuses fewer than two goals, a malformed goal, and a lead outside the set', async () => {
    await expect(linkGoals({ writer: coachA, athleteId: KID, goals: [ref('athlete', 'g-a1'), ref('athlete', 'g-a1')] })).rejects.toThrow(ValidationError);
    await expect(linkGoals({ writer: coachA, athleteId: KID, goals: 'g-a1' })).rejects.toThrow(ValidationError);
    await expect(linkGoals({ writer: coachA, athleteId: KID, goals: [{ source: 'coach', goal_id: 'g-a1' }, ref('athlete', 'g-a2')] })).rejects.toThrow(ValidationError);
    await expect(linkGoals({ writer: coachA, athleteId: KID, goals: [ref('athlete', 'g-a1'), ref('athlete', 'g-a2')], lead: ref('athlete', 'g-a3') }))
      .rejects.toThrow(ValidationError);
    expect(await listGoalLinks(GYM_A, KID)).toEqual([]);
  });
});
