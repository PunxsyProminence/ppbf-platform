// Real PostgreSQL proof of ALGO-IMPROVE slice 14a (issue #3005, GO 8299302130; docs/current/SHADOW_IMPROVE_DESIGN.md
// 7.2, "Issue the work"). The migration applies over itself and its runner finds every part ready, or names what is
// not, and waits for no lock; a drill's level is A, B, C or none, and every assignment read carries it, or null on a
// database without the column; a link joins one accepted option to one piece of work of its kind, both this athlete's in
// this gym, and what joins anything else is refused (that the work is the accepted drill at the accepted level is slice
// 14b's to check); nothing edits or deletes a link; and when the athlete goes, by a direct delete or by the real purge
// script, whichever of the purge and an issue is first, no link is left and the deletion finishes, while the purge keeps
// the acceptance.
//
// Every id is made up. Spins up the disposable local-only embedded Postgres the other suites use.
// It NEVER connects to production or staging.

import { type ChildProcessByStdio, execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

import { FIELD_TIERS, IMPROVEMENT_ISSUE_COLUMNS, PUBLIC_SURFACE_FORBIDDEN_TABLES } from './privacyTiers';

jest.setTimeout(180_000);

const SCRIPTS = path.resolve(__dirname, '../../../scripts');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_PATH = path.join(INFRA_DIR, 'pilot_slice_postgres_improvement_issue_migration.sql');
const DATA_DIR = path.join(os.tmpdir(), `ppbf-improvement-issue-pg-test-${Date.now()}`);
const DB_NAME = 'ppbf_test_improvement_issue';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-id-1';
const OTHER_ORG = 'org-id-2';
const COACH = 'acct-id-coach';
const LEAVING_COACH = 'acct-id-leaving';
const LAPSED_COACH = 'acct-id-lapsed';
const PARENT = 'acct-id-parent';
const LOGIN = 'acct-id-login';
const CLOSED_COACH = 'acct-id-closed-coach';
const OTHER_GYM_COACH = 'acct-id-other';
const ATHLETE = 'ath-id-1';
const OTHER_ATHLETE = 'ath-id-2';
const LIMIT_ID = '00000000-0000-4000-8000-00000000000a';

let port: number;
let server: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let progression: typeof import('./progression');
let pool: typeof import('./db');
let runner: {
  applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
  applyMigrationWithRetry: (client: Client, sql: string, opts?: object) => Promise<number>;
  describeFailure: (error: unknown) => string;
  notReady: (client: Client, sql: string) => Promise<string[]>;
};
const migrationSql = fs.readFileSync(MIGRATION_PATH, 'utf8');

const connectionString = (database: string) => `postgres://postgres:postgres@localhost:${port}/${database}`;

async function connect(database = DB_NAME): Promise<Client> {
  const client = new Client({ connectionString: connectionString(database) });
  await client.connect();
  return client;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(free));
    });
  });
}

type Row = Record<string, unknown>;

const LIMITS = {
  heat_exposure_minutes_per_session: LIMIT_ID, weight_cut_max_percent_body_weight: 'not_set', supervision: 'not_read',
  highest_allowed_stage: 'not_set', max_hard_open_sessions_per_7_days: 'not_set',
};
const CONFIRMED = [{ limit: 'highest_allowed_stage', answer: 'confirmed' }];

/** Inserts a row built as json, so any column can be set to anything; returns the row as stored. */
async function insertRow(table: string, row: Row, client: Client = db): Promise<Row> {
  const { rows } = await client.query(
    `insert into pilot.${table} (${Object.keys(row).join(', ')})
     select ${Object.keys(row).map((key) => `r.${key}`).join(', ')} from jsonb_populate_record(null::pilot.${table}, $1::jsonb) r returning *`,
    [JSON.stringify(row)],
  );
  return rows[0];
}

/** The database's refusal, as code and constraint; {} when it was taken. */
async function refusal(work: Promise<unknown>): Promise<{ code?: string; constraint?: string }> {
  try {
    await work;
    return {};
  } catch (error) {
    const { code, constraint } = error as { code?: string; constraint?: string };
    return { code, constraint };
  }
}
const refused = (constraint: string, code = '23514') => ({ code, constraint });

type Whose = { org?: string; athlete?: string };
const coachOf = (org: string) => (org === ORG ? COACH : OTHER_GYM_COACH);

async function addAthlete(athlete: string, org = ORG): Promise<void> {
  await db.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact,
                                 active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Fixture Athlete', '2011-04-03', 'fixture', 'active', 'Fixture', true, $3, now(), now())`,
    [org, athlete, coachOf(org)],
  );
}

/** A list asked for one athlete; returns its first row's id. */
async function ask({ org = ORG, athlete = ATHLETE }: Whose = {}): Promise<string> {
  return (await insertRow('improvement_drafts', {
    organization_id: org, row_id: randomUUID(), row_kind: 'asked', athlete_id: athlete, created_by_account_id: coachOf(org),
    request_key: `rk-${randomUUID()}`, limit_rows: LIMITS, target_kind: 'energy', algorithm_version: 'improve-fixture-1',
    ordering: 'unordered', list: { options: [], leftOut: [] },
  })).row_id as string;
}
const OUTCOMES = {
  drill: { outcome: 'accepted', limit_rows: LIMITS, option_kind: 'drill', option_lineage: 'lin-jab', option_version: 1, option_demand_level: 'A',
    option_contact_level: 'none', option_from_full_list: false, confirmations: [] },
  workout: { outcome: 'accepted', limit_rows: LIMITS, option_kind: 'workout', option_lineage: 'lin-wt', option_version: 1,
    option_contact_level: 'none', option_from_full_list: false, confirmations: [] },
  closed: { outcome: 'closed', closed_as: 'none' },
};
/** A list's outcome; returns its row id. An accepted one names the coach's decision, as the table asks. */
async function decide(kind: keyof typeof OUTCOMES, { org = ORG, athlete = ATHLETE }: Whose = {}): Promise<string> {
  const decision_id = kind === 'closed' ? null : (await insertRow('shadow_decisions', {
    organization_id: org, decision_id: randomUUID(), athlete_id: athlete, decision_text: 'Fixture decision', expected_outcome: 'Fixture outcome',
    decided_by_account_id: coachOf(org), decided_by_role: 'coach', decided_at: new Date().toISOString(),
  })).decision_id;
  return (await insertRow('improvement_drafts', {
    organization_id: org, row_id: randomUUID(), draft_id: await ask({ org, athlete }), row_kind: 'outcome', athlete_id: athlete,
    created_by_account_id: coachOf(org), request_key: `rk-${randomUUID()}`, decision_id, ...OUTCOMES[kind],
  })).row_id as string;
}
async function assign({ org = ORG, athlete = ATHLETE, level = null, gap = null }: Whose & { level?: string | null; gap?: string | null } = {}): Promise<string> {
  return (await insertRow('drill_assignments', {
    assignment_id: `assignment-${randomUUID()}`, organization_id: org, gap_id: gap, athlete_id: athlete, assigned_by_account_id: coachOf(org),
    drill_name: 'Fixture drill', drill_description: 'Fixture', demand_level: level,
  })).assignment_id as string;
}
async function issueWorkout({ org = ORG, athlete = ATHLETE }: Whose = {}): Promise<string> {
  return (await insertRow('workout_issues', {
    organization_id: org, issue_id: randomUUID(), athlete_id: athlete, template_id: org === ORG ? 'wt-1' : 'wt-2', template_name: 'Fixture',
    template_version: 1, issued_by_account_id: coachOf(org),
  })).issue_id as string;
}
const linkRow = (acceptance: string, work: { assignment_id?: string; workout_issue_id?: string }, over: Row = {}): Row => ({
  organization_id: ORG, acceptance_id: acceptance, athlete_id: ATHLETE, issued_by_account_id: COACH, limit_rows: LIMITS, confirmations: CONFIRMED, ...work, ...over,
});
const link = (acceptance: string, work: { assignment_id?: string; workout_issue_id?: string }, over: Row = {}, client: Client = db) =>
  insertRow('improvement_issues', linkRow(acceptance, work, over), client);
const linksOf = async (athlete: string, org = ORG) =>
  (await db.query('select * from pilot.improvement_issues where organization_id = $1 and athlete_id = $2', [org, athlete])).rows;

/** True once a session of this database other than `except` waits on a lock. */
async function someoneWaits(except: number[] = []): Promise<boolean> {
  for (let i = 0; i < 200; i += 1) {
    const { rows } = await db.query(
      `select 1 from pg_stat_activity where datname = $1 and wait_event_type = 'Lock' and not (pid = any($2::int[]))`, [DB_NAME, except],
    );
    if (rows.length > 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}
const pidOf = async (client: Client) => (await client.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0].pid;

function runCleanup(apply: boolean): Promise<Row> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [path.join(SCRIPTS, 'pilot-cleanup-deleted-data.mjs')], {
      env: {
        ...process.env, AZURE_POSTGRES_CONNECTION_STRING: connectionString(DB_NAME), PPBF_EXPECTED_POSTGRES_HOSTNAME: 'localhost',
        PPBF_EXPECTED_POSTGRES_DATABASE: DB_NAME, PPBF_POSTGRES_DISABLE_SSL: 'true', PPBF_RETENTION_STORAGE_ACCOUNT_URL: '',
        PPBF_RETENTION_BLOB_STUB_DIR: DATA_DIR, PPBF_RETENTION_APPLY: String(apply),
      },
    }, (_error, stdout, stderr) => {
      const line = `${stdout}${stderr}`.split('\n').find((entry) => entry.trim().startsWith('{'));
      if (line) resolve(JSON.parse(line) as Row);
      else reject(new Error(`No JSON output. stdout=${stdout} stderr=${stderr}`));
    });
  });
}

beforeAll(async () => {
  port = await freePort();
  server = spawn(process.execPath, [path.join(SCRIPTS, 'test-embedded-pg-server.mjs'), DATA_DIR, String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  }) as ChildProcessByStdio<null, Readable, Readable>;
  let stderr = '';
  server.stderr.on('data', (chunk) => { stderr += String(chunk); });
  await new Promise<void>((resolve, reject) => {
    const lines = readline.createInterface({ input: server.stdout });
    // Drained after, or the server stalls once its output fills the pipe (as on Windows).
    lines.on('line', (line) => { if (line.includes('EMBEDDED_PG_READY')) { lines.close(); server.stdout.resume(); resolve(); } });
    server.once('exit', (code) => reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderr}`)));
  });
  const admin = await connect('postgres');
  await admin.query(`create database ${DB_NAME}`);
  await admin.end();
  db = await connect();
  const helper = await nativeDynamicImport(pathToFileURL(path.join(SCRIPTS, 'lib/full-schema.mjs')).href);
  await (helper.applyFullSchema as (client: Client, opts: object) => Promise<unknown>)(db, { infraDir: INFRA_DIR });
  runner = (await nativeDynamicImport(
    pathToFileURL(path.join(SCRIPTS, 'pilot-apply-improvement-issue-migration.mjs')).href,
  )) as unknown as typeof runner;
  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionString(DB_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  pool = await import('./db');
  progression = await import('./progression');

  await db.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, 'Fixture Gym', 'active'), ($2, 'Other Fixture Gym', 'active')`, [ORG, OTHER_ORG],
  );
  for (const [account, org] of [[COACH, ORG], [LEAVING_COACH, ORG], [LAPSED_COACH, ORG], [OTHER_GYM_COACH, OTHER_ORG]]) {
    await db.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`, [account, org]);
    await db.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`, [account, org],
    );
  }
  await db.query('update pilot.organization_memberships set active_flag = false where account_id = $1', [LAPSED_COACH]);
  await db.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'parent', $3, 'microsoft'), ($2, 'athlete', $3, 'microsoft')`, [PARENT, LOGIN, ORG]);
  await db.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'athlete', true)`, [LOGIN, ORG],
  );
  // An account that was switched off, with its seat left on.
  await db.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, active_flag) values ($1, 'coach', $2, 'microsoft', false)`, [CLOSED_COACH, ORG],
  );
  await db.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`, [CLOSED_COACH, ORG],
  );
  for (const athlete of [ATHLETE, OTHER_ATHLETE]) await addAthlete(athlete);
  await addAthlete(ATHLETE, OTHER_ORG);
  for (const [org, n] of [[ORG, 1], [OTHER_ORG, 2]] as const) {
    await db.query(
      `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
       values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`, [org],
    );
    await db.query(
      `insert into pilot.drill_library
         (organization_id, drill_id, lineage_id, version, name, category, target_behavior, purpose, standard_setup, execution,
          what_good_looks_like, what_bad_looks_like, contact_level, skill_id)
       values ($1, 'drl-' || $2, 'lin-jab', 1, 'Fixture', 'technical', 'b', 'p', 's', 'e', 'g', 'bad', 'none', 'SK-JAB-01')`, [org, n],
    );
    await db.query(
      `insert into pilot.drill_scale_levels (organization_id, scale_id, drill_id, scale_level, is_starting_point, demand_description)
       values ($1, 'scale-' || $2, 'drl-' || $2, 'A', false, 'Fixture demand')`, [org, n],
    );
    await db.query(
      `insert into pilot.workout_templates
         (organization_id, template_id, lineage_id, version, name, session_type, difficulty, age_band, active, duration_minutes, intent)
       values ($1, 'wt-' || $2, 'lin-wt', 1, 'Fixture', 'technical', 'intermediate', 'any', true, 30, 'Fixture intent')`, [org, n],
    );
  }
});

afterAll(async () => {
  await pool?.closePool().catch(() => {});
  await db?.end().catch(() => {});
  if (!server || server.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 15_000);
    server.once('exit', () => { clearTimeout(timer); resolve(); });
    server.kill('SIGTERM');
  });
});

describe('the migration and its runner', () => {
  test('applies again over itself, and the runner finds every part ready', async () => {
    await db.query(migrationSql);
    await expect(runner.applyMigrationTransaction(db, migrationSql)).resolves.toBeUndefined();
  });

  test('the table holds exactly these columns, each with a privacy tier, and the denylist names it', async () => {
    const { rows } = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_schema = 'pilot' and table_name = 'improvement_issues' order by ordinal_position`,
    );
    expect(rows.map((row) => row.column_name)).toEqual([...IMPROVEMENT_ISSUE_COLUMNS]);
    for (const column of IMPROVEMENT_ISSUE_COLUMNS) expect(FIELD_TIERS[`improvement_issues.${column}`]?.tier).toBe('organization');
    expect(PUBLIC_SURFACE_FORBIDDEN_TABLES).toContain('pilot.improvement_issues');
  });

  // Each drift is one the file, run again, does not put right by itself.
  test.each([
    ['a level that takes anything', 'alter table pilot.drill_assignments drop constraint pilot_drill_assignments_demand_level_check', 'demand_level_check'],
    ['a level with a default', `alter table pilot.drill_assignments alter column demand_level set default 'A'`, 'demand_level'],
    ['a link that stays when the athlete goes', `alter table pilot.improvement_issues drop constraint pilot_improvement_issues_athlete_fk,
        add constraint pilot_improvement_issues_athlete_fk foreign key (organization_id, athlete_id)
          references pilot.athletes(organization_id, athlete_id)`, 'keys'],
    ['another column', 'alter table pilot.improvement_issues add column note text', 'columns'],
    ['a missing index', `drop index pilot.idx_improvement_issues_maker;
        create index idx_improvement_issues_maker on pilot.improvement_issues(issued_by_account_id)`, 'by_maker_index'],
  ])('the runner refuses %s and applies nothing', async (_name, drift, named) => {
    await db.query('begin');
    try {
      await db.query(drift);
      // The runner's own BEGIN joins this transaction (a warning only); its ROLLBACK undoes the drift.
      const error = await runner.applyMigrationTransaction(db, migrationSql).then(() => null, (e: Error) => e);
      expect(error?.message).toBe(`IMPROVEMENT_ISSUE_NOT_READY: ${named}`);
      expect(runner.describeFailure(error)).toBe(error?.message);
    } finally {
      await db.query('rollback');
    }
  });

  // Run again, the file puts the guard back, so the finding is asked for by itself.
  test.each([
    ['switched off', 'alter table pilot.improvement_issues disable trigger trg_improvement_issues_guard'],
    ['of another body', `create or replace function pilot.improvement_issues_guard() returns trigger language plpgsql as 'begin return new; end;'`],
  ])('the runner finds a guard %s', async (_name, drift) => {
    await db.query('begin');
    try {
      await db.query(drift);
      expect(await runner.notReady(db, migrationSql)).toEqual(['guard']);
    } finally {
      await db.query('rollback');
    }
  });

  test('refuses before its prerequisites, in its own words, and never prints another error\'s text', async () => {
    await db.query('begin');
    await db.query('alter table pilot.workout_issues rename to workout_issues_away');
    const error = await db.query(migrationSql).then(() => null, (e: Error) => e);
    await db.query('rollback');
    expect(runner.describeFailure(error)).toBe(
      'IMPROVEMENT_ISSUE_NOT_READY: apply the progression, workout-issues and improvement-drafts migrations first',
    );
    expect(runner.describeFailure(new Error('host secret-host'))).toBe('IMPROVEMENT_ISSUE_APPLY_FAILED (no SQLSTATE)');
  });

  // Waiting for one table while holding another would block sign-ins, or deadlock with an athlete's delete.
  test.each(['organizations', 'accounts', 'athletes', 'improvement_drafts', 'workout_issues', 'drill_assignments', 'improvement_issues'])(
    'a busy %s is not waited for: tried again, then refused with nothing applied', async (table) => {
      const holder = await connect();
      try {
        await holder.query('begin');
        await holder.query(`lock table pilot.${table} in ${table === 'drill_assignments' ? 'access share' : 'row exclusive'} mode`);
        const started = Date.now();
        const error = await runner.applyMigrationWithRetry(db, migrationSql, { attempts: 2, delayMs: () => 1 }).then(() => null, (e: Error) => e);
        expect(error?.message).toMatch(/^IMPROVEMENT_ISSUE_LOCK_BUSY: a lock was still held after 2 attempts; nothing was applied/);
        expect(Date.now() - started).toBeLessThan(5_000);
      } finally {
        await holder.query('rollback');
        await holder.end();
      }
      expect(await runner.applyMigrationWithRetry(db, migrationSql)).toBe(1);
    },
  );
});

describe('the level on an assignment', () => {
  test('is A, B, C or none, and nothing else', async () => {
    for (const level of ['A', 'B', 'C', null]) await expect(assign({ level })).resolves.toEqual(expect.any(String));
    for (const level of ['D', 'a', '']) expect(await refusal(assign({ level }))).toEqual(refused('pilot_drill_assignments_demand_level_check'));
  });

  test('every read carries it, a family\'s and a cancelled one too, and null where none was set', async () => {
    const [levelled, plain] = [await assign({ level: 'C' }), await assign()];
    const all = await progression.getAthleteAssignments(ORG, ATHLETE);
    const levelOf = (rows: { assignment_id: string; demand_level?: string | null }[], id: string) => rows.find((row) => row.assignment_id === id)?.demand_level;
    expect([levelOf(all, levelled), levelOf(all, plain)]).toEqual(['C', null]);
    const family = await progression.toFamilyAssignments(all, async () => 'Fixture Coach');
    expect([levelOf(family, levelled), levelOf(family, plain)]).toEqual(['C', null]);
    const cancelled = await progression.cancelDrillAssignment({ organizationId: ORG, assignmentId: levelled, athleteId: ATHLETE });
    expect(cancelled?.assignment).toEqual(expect.objectContaining({ status: 'cancelled', demand_level: 'C' }));
  });

  test('on a database without the column, a read answers null instead of failing', async () => {
    const levelled = await assign({ level: 'B' });
    const read = async () => (await db.query(
      `select ${progression.ASSIGNMENT_FIELDS} from pilot.drill_assignments a ${progression.ASSIGNMENT_DRILL_JOIN} where a.assignment_id = $1`, [levelled],
    )).rows[0].demand_level;
    expect(await read()).toBe('B');
    await db.query('begin');
    try {
      await db.query('alter table pilot.drill_assignments drop column demand_level');
      expect(await read()).toBeNull();
    } finally {
      await db.query('rollback');
    }
  });
});

describe('what a link takes', () => {
  test('a drill as an assignment and a workout as an issued workout, with the time the database gives it', async () => {
    const before = Date.now();
    const drill = await link(await decide('drill'), { assignment_id: await assign({ level: 'A' }) }, { issued_at: '2020-01-01T00:00:00Z' });
    expect(drill).toEqual(expect.objectContaining({ athlete_id: ATHLETE, workout_issue_id: null, limit_rows: LIMITS, confirmations: CONFIRMED }));
    expect((drill.issued_at as Date).getTime()).toBeGreaterThan(before - 60_000);
    const workout = await link(await decide('workout'), { workout_issue_id: await issueWorkout() }, { confirmations: [] });
    expect(workout).toEqual(expect.objectContaining({ assignment_id: null, confirmations: [] }));
  });

  test('one piece of work for one acceptance, both ways', async () => {
    const [acceptance, second, third] = [await decide('drill'), await decide('drill'), await decide('workout')];
    const [assignment, workout] = [await assign(), await issueWorkout()];
    await link(acceptance, { assignment_id: assignment });
    expect(await refusal(link(acceptance, { assignment_id: await assign() }))).toEqual(refused('pilot_improvement_issues_pkey', '23505'));
    expect(await refusal(link(second, { assignment_id: assignment }))).toEqual(refused('pilot_improvement_issues_one_per_assignment', '23505'));
    await link(third, { workout_issue_id: workout });
    expect(await refusal(link(await decide('workout'), { workout_issue_id: workout }))).toEqual(refused('pilot_improvement_issues_one_per_workout', '23505'));
  });

  // One case for each thing the guard asks of the acceptance and of the work.
  const ACCEPTANCE = refused('pilot_improvement_issues_acceptance_of_this_athlete');
  const WORK = refused('pilot_improvement_issues_work_of_this_athlete');
  test.each<[string, () => Promise<Row>, { code: string; constraint: string }]>([
    ['a list, before anything was accepted', async () => linkRow(await ask(), { assignment_id: await assign() }), ACCEPTANCE],
    ['a list closed without accepting', async () => linkRow(await decide('closed'), { assignment_id: await assign() }), ACCEPTANCE],
    ['another athlete\'s acceptance', async () => linkRow(await decide('drill', { athlete: OTHER_ATHLETE }), { assignment_id: await assign() }), ACCEPTANCE],
    ['another gym\'s acceptance for the same athlete id', async () => linkRow(await decide('drill', { org: OTHER_ORG }), { assignment_id: await assign() }), ACCEPTANCE],
    ['no acceptance at all', async () => linkRow(randomUUID(), { assignment_id: await assign() }), ACCEPTANCE],
    ['an accepted drill issued as a workout', async () => linkRow(await decide('drill'), { workout_issue_id: await issueWorkout() }), ACCEPTANCE],
    ['an accepted workout issued as an assignment', async () => linkRow(await decide('workout'), { assignment_id: await assign() }), ACCEPTANCE],
    ['another athlete\'s assignment', async () => linkRow(await decide('drill'), { assignment_id: await assign({ athlete: OTHER_ATHLETE }) }), WORK],
    ['another gym\'s assignment for the same athlete id', async () => linkRow(await decide('drill'), { assignment_id: await assign({ org: OTHER_ORG }) }), WORK],
    ['another athlete\'s workout', async () => linkRow(await decide('workout'), { workout_issue_id: await issueWorkout({ athlete: OTHER_ATHLETE }) }), WORK],
    ['a step of an issued workout, as if it were a single drill', async () => {
      const [issue, assignment] = [await issueWorkout(), await assign()];
      await insertRow('workout_issue_steps', {
        organization_id: ORG, issue_id: issue, ordinal: 1, block: 'main', contact_level: 'none', template_item_id: 'item-1', assignment_id: assignment,
      });
      return linkRow(await decide('drill'), { assignment_id: assignment });
    }, refused('pilot_improvement_issues_not_a_workout_step')],
    ...([['another gym\'s coach', OTHER_GYM_COACH], ['a coach whose seat has ended', LAPSED_COACH], ['a family\'s account', PARENT], ['an athlete\'s login, which has a seat', LOGIN], ['an account switched off, whose seat was left on', CLOSED_COACH], ['no one', null]] as const)
      .map(([who, issuer]): [string, () => Promise<Row>, { code: string; constraint: string }] => [
        `work issued by ${who}`, async () => linkRow(await decide('drill'), { assignment_id: await assign() }, { issued_by_account_id: issuer }),
        refused('pilot_improvement_issues_issuer_of_this_gym')]),
    ['another gym\'s workout for the same athlete id', async () => linkRow(await decide('workout'), { workout_issue_id: await issueWorkout({ org: OTHER_ORG }) }), WORK],
    ['no work', async () => linkRow(await decide('workout'), {}), WORK],
    ['work for an athlete who has been deleted', async () => {
      await addAthlete('ath-id-leaving');
      const row = linkRow(await decide('drill', { athlete: 'ath-id-leaving' }), { assignment_id: await assign({ athlete: 'ath-id-leaving' }) }, { athlete_id: 'ath-id-leaving' });
      await db.query('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [ORG, 'ath-id-leaving']);
      return row;
    }, refused('pilot_improvement_issues_live_athlete')],
    ['two pieces of work', async () => linkRow(await decide('drill'), { assignment_id: await assign(), workout_issue_id: await issueWorkout() }),
      refused('pilot_improvement_issues_one_work_check')],
  ])('refuses %s', async (_name, row, expected) => {
    expect(await refusal(insertRow('improvement_issues', await row()))).toEqual(expected);
  });

  test.each(['organization_admin', 'admin'])('takes work issued by an %s of the gym, until that account is marked deleted', async (role) => {
    const office = `acct-id-${role}`;
    await db.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [office, role, ORG]);
    await db.query(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)`, [office, ORG, role]);
    const byOffice = async () => insertRow('improvement_issues', linkRow(await decide('drill'), { assignment_id: await assign() }, { issued_by_account_id: office }));
    expect(await byOffice()).toEqual(expect.objectContaining({ issued_by_account_id: office }));
    // Marked deleted with its seat and its active flag left on.
    await db.query('update pilot.accounts set deleted_at = now() where account_id = $1', [office]);
    expect(await refusal(byOffice())).toEqual(refused('pilot_improvement_issues_issuer_of_this_gym'));
  });

  test('refuses limits and confirmations of another shape', async () => {
    const [acceptance, assignment_id] = [await decide('drill'), await assign()];
    const four = Object.fromEntries(Object.entries(LIMITS).filter(([limit]) => limit !== 'supervision'));
    for (const limit_rows of [four, { ...LIMITS, other: 'not_set' }, { ...LIMITS, supervision: 'an adult must watch' }, { ...LIMITS, supervision: 3 }, []]) {
      expect(await refusal(link(acceptance, { assignment_id }, { limit_rows }))).toEqual(refused('pilot_improvement_issues_limit_rows_check'));
    }
    for (const confirmations of [
      {}, ['confirmed'], [{ limit: 'supervision' }], [{ answer: 'confirmed' }], [[CONFIRMED[0]]], [{ limit: 'supervision', answer: 'I will watch' }],
      [{ limit: 'supervision', answer: true }], [{ limit: LIMIT_ID, answer: 'confirmed' }], [{ ...CONFIRMED[0], note: 'watched' }],
      [{ limit: 'highest_allowed_stage', answer: 'fits' }, { limit: 'supervision', answer: '' }],
      // A limit's value, words and a row's id written as a code; a limit that is not one; a limit where the answer goes.
      [{ limit: 'max_hard_open_sessions_per_7_days', answer: 'at_most_3_per_week' }], [{ limit: 'supervision', answer: 'a_parent_must_watch' }],
      [{ limit: 'supervision', answer: 'a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5' }], [{ limit: 'favourite_colour', answer: 'fits' }],
      [{ limit: 'fits', answer: 'supervision' }], [{ limit: 'supervision', answer: 'supervision' }], [{ limit: null, answer: 'fits' }],
    ]) {
      expect([confirmations, await refusal(link(acceptance, { assignment_id }, { confirmations }))])
        .toEqual([confirmations, refused('pilot_improvement_issues_confirmations_check')]);
    }
    expect(await refusal(link(acceptance, { assignment_id }, { confirmations: [{ limit: 'supervision', answer: 'fits' }, { limit: 'supervision', answer: 'does_not_fit' }] })))
      .toEqual(refused('pilot_improvement_issues_one_answer_for_each_limit'));
    // All five limits, with each of the answers.
    const all = Object.keys(LIMITS).map((limit, i) => ({ limit, answer: ['fits', 'does_not_fit', 'confirmed'][i % 3] }));
    await expect(link(acceptance, { assignment_id }, { confirmations: all })).resolves.toEqual(expect.objectContaining({ confirmations: all }));
  });

  test('is never edited and never deleted by itself', async () => {
    const [acceptance, other] = [await decide('drill'), await decide('drill')];
    await link(acceptance, { assignment_id: await assign() });
    for (const change of [
      `acceptance_id = '${other}'`, `athlete_id = '${OTHER_ATHLETE}'`, `assignment_id = '${await assign()}'`, 'issued_by_account_id = null',
      `issued_at = now() - interval '1 day'`, `limit_rows = jsonb_set(limit_rows, '{supervision}', '"not_set"')`, `confirmations = '[]'`, 'athlete_id = athlete_id',
    ]) {
      expect(await refusal(db.query(`update pilot.improvement_issues set ${change} where acceptance_id = $1`, [acceptance])))
        .toEqual(refused('pilot_improvement_issues_no_change'));
    }
    expect(await refusal(db.query('delete from pilot.improvement_issues where acceptance_id = $1', [acceptance])))
      .toEqual(refused('pilot_improvement_issues_no_delete'));
  });

  test('stays, with no name on it, when the account of whoever issued it goes', async () => {
    const acceptance = await decide('drill');
    const before = await link(acceptance, { assignment_id: await assign() }, { issued_by_account_id: LEAVING_COACH });
    await db.query('delete from pilot.organization_memberships where account_id = $1', [LEAVING_COACH]);
    await db.query('delete from pilot.accounts where account_id = $1', [LEAVING_COACH]);
    const { rows } = await db.query('select * from pilot.improvement_issues where acceptance_id = $1', [acceptance]);
    expect(rows).toEqual([{ ...before, issued_by_account_id: null }]);
  });
});

describe('when the athlete goes, no link is left and the deletion finishes', () => {
  /** An athlete with a drill and a workout issued from accepted options, in this gym and under the same id in the other. */
  async function issuedFor(athlete: string) {
    await addAthlete(athlete);
    await addAthlete(athlete, OTHER_ORG);
    const acceptances = [await decide('drill', { athlete }), await decide('workout', { athlete })];
    await link(acceptances[0], { assignment_id: await assign({ athlete, level: 'A' }) }, { athlete_id: athlete });
    await link(acceptances[1], { workout_issue_id: await issueWorkout({ athlete }) }, { athlete_id: athlete });
    const far = { org: OTHER_ORG, athlete };
    await link(await decide('drill', far), { assignment_id: await assign(far) }, { organization_id: OTHER_ORG, athlete_id: athlete, issued_by_account_id: OTHER_GYM_COACH });
    expect([(await linksOf(athlete)).length, (await linksOf(athlete, OTHER_ORG)).length]).toEqual([2, 1]);
    return acceptances;
  }
  const workOf = async (athlete: string) => (await db.query(
    `select assignment_id from pilot.drill_assignments where organization_id = $1 and athlete_id = $2
     union all select issue_id::text from pilot.workout_issues where organization_id = $1 and athlete_id = $2`, [ORG, athlete])).rows;
  const left = async (acceptances: string[]) =>
    (await db.query('select 1 from pilot.improvement_issues where acceptance_id = any($1::uuid[])', [acceptances])).rows;
  const deletedLongAgo = (athlete: string) => db.query(
    `update pilot.athletes set active_flag = false, deleted_at = now() - interval '3 years' where organization_id = $1 and athlete_id = $2`, [ORG, athlete]);

  test('by a direct delete: the links go, and so do the acceptances and the work', async () => {
    const acceptances = await issuedFor('ath-id-direct');
    await db.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, 'ath-id-direct']);
    expect(await left(acceptances)).toEqual([]);
    expect(await workOf('ath-id-direct')).toEqual([]);
    expect((await db.query('select 1 from pilot.improvement_drafts where row_id = any($1::uuid[])', [acceptances])).rows).toEqual([]);
    expect((await linksOf('ath-id-direct', OTHER_ORG)).length).toBe(1);
  });

  test('by the real purge: the links and the work go, and the acceptances stay under a token', async () => {
    const acceptances = await issuedFor('ath-id-purged');
    await deletedLongAgo('ath-id-purged');
    expect(await runCleanup(true)).toEqual(expect.objectContaining({ event: 'retention.cleanup.completed', improvement_drafts_deidentified: 4 }));
    expect((await db.query('select 1 from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, 'ath-id-purged'])).rows).toEqual([]);
    expect(await left(acceptances)).toEqual([]);
    expect(await workOf('ath-id-purged')).toEqual([]);
    const kept = (await db.query('select athlete_id, outcome, limit_rows from pilot.improvement_drafts where row_id = any($1::uuid[])', [acceptances])).rows;
    expect(kept).toEqual([0, 1].map(() => ({ athlete_id: expect.stringMatching(/^anon_[0-9a-f-]{36}$/), outcome: 'accepted', limit_rows: null })));
    expect((await linksOf('ath-id-purged', OTHER_ORG)).length).toBe(1);
    // Nothing is issued on a purged acceptance, under its token or under the old id.
    for (const athlete_id of [kept[0].athlete_id as string, ATHLETE]) {
      expect(await refusal(link(acceptances[0], { assignment_id: await assign() }, { athlete_id })))
        .toEqual(refused(athlete_id === ATHLETE ? 'pilot_improvement_issues_acceptance_of_this_athlete' : 'pilot_improvement_issues_live_athlete'));
    }
  });

  test('the purge waits for an issue being written, then takes it too', async () => {
    const athlete = 'ath-id-race';
    await addAthlete(athlete);
    const [acceptance, assignment] = [await decide('drill', { athlete }), await assign({ athlete })];
    const writer = await connect();
    try {
      await writer.query('begin');
      await link(acceptance, { assignment_id: assignment }, { athlete_id: athlete }, writer);
      await deletedLongAgo(athlete);
      const purge = runCleanup(true);
      expect(await someoneWaits([await pidOf(writer), await pidOf(db)])).toBe(true);
      await writer.query('commit');
      expect(await purge).toEqual(expect.objectContaining({ event: 'retention.cleanup.completed', improvement_drafts_deidentified: 2 }));
    } finally {
      await writer.end();
    }
    expect(await left([acceptance])).toEqual([]);
    expect((await db.query('select 1 from pilot.athletes where athlete_id = $1', [athlete])).rows).toEqual([]);
  });

  // The app's own deletion marks the athlete under a lock (dataDeletion.ts). An issue that did not wait for it would find
  // a live athlete, and write a link for one already deleted.
  test('an issue that comes while the athlete is being deleted waits, and is then refused', async () => {
    const athlete = 'ath-id-going';
    await addAthlete(athlete);
    const [acceptance, assignment] = [await decide('drill', { athlete }), await assign({ athlete })];
    const deleting = await connect();
    try {
      await deleting.query('begin');
      await deleting.query('select 1 from pilot.athletes where organization_id = $1 and athlete_id = $2 for update', [ORG, athlete]);
      const issued = refusal(link(acceptance, { assignment_id: assignment }, { athlete_id: athlete }));
      await new Promise((resolve) => setTimeout(resolve, 200));
      await deleting.query('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [ORG, athlete]);
      await deleting.query('commit');
      expect(await issued).toEqual(refused('pilot_improvement_issues_live_athlete'));
    } finally {
      await deleting.end();
    }
    expect(await left([acceptance])).toEqual([]);
  });

  // Were a deleted athlete let through, the issue would wait for the purge on the athlete's key while the purge waits for
  // the acceptance, and the database would end one of them.
  test('an issue that comes while the purge holds the athlete is refused, and the purge finishes at its first run', async () => {
    const athlete = 'ath-id-held';
    await addAthlete(athlete);
    const [acceptance, assignment] = [await decide('drill', { athlete }), await assign({ athlete })];
    await db.query(
      `insert into pilot.accounts (account_id, role, organization_id, athlete_id, auth_provider) values ('acct-id-held', 'athlete', $1, $2, 'microsoft')`, [ORG, athlete]);
    await deletedLongAgo(athlete);
    const holder = await connect();
    try {
      // The purge locks the athlete, then their login: held here, it stops between the two.
      await holder.query('begin');
      await holder.query(`select 1 from pilot.accounts where account_id = 'acct-id-held' for update`);
      const purge = runCleanup(true);
      expect(await someoneWaits([await pidOf(holder), await pidOf(db)])).toBe(true);
      // On the holder, with a limit: an issue that waited instead would otherwise wait for this test.
      await holder.query('savepoint issue');
      await holder.query(`set local lock_timeout = '3s'`);
      expect(await refusal(link(acceptance, { assignment_id: assignment }, { athlete_id: athlete }, holder))).toEqual(refused('pilot_improvement_issues_live_athlete'));
      await holder.query('rollback to savepoint issue');
      await holder.query('commit');
      expect(await purge).toEqual(expect.objectContaining({ event: 'retention.cleanup.completed', improvement_drafts_deidentified: 2 }));
    } finally {
      await holder.end();
    }
    expect((await db.query('select 1 from pilot.athletes where athlete_id = $1', [athlete])).rows).toEqual([]);
  });

  test('the key to the athlete takes the link by itself: with the keys to the work off and the acceptance under a token', async () => {
    const acceptances = await issuedFor('ath-id-key');
    await deletedLongAgo('ath-id-key');
    await db.query('begin');
    try {
      await db.query('alter table pilot.improvement_issues drop constraint pilot_improvement_issues_assignment_fk, drop constraint pilot_improvement_issues_workout_fk');
      await db.query(
        `update pilot.improvement_drafts set athlete_id = $3, limit_rows = null, request_key = null, gap_id = null, decision_id = null,
           created_at = date_trunc('day', created_at), deidentified_at = now() where organization_id = $1 and athlete_id = $2`, [ORG, 'ath-id-key', `anon_${randomUUID()}`]);
      await db.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, 'ath-id-key']);
      expect((await db.query('select 1 from pilot.improvement_drafts where row_id = any($1::uuid[])', [acceptances])).rows.length).toBe(2);
      expect(await left(acceptances)).toEqual([]);
    } finally {
      await db.query('rollback');
    }
  });

  test('a link goes with the work it names, and the acceptance stays', async () => {
    const acceptance = await decide('drill');
    await db.query(
      `insert into pilot.progression_gaps (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
       values ('gap-id-going', $1, $2, $3, 'technique', 'Fixture gap', 'coach_observation')`, [ORG, ATHLETE, COACH]);
    await link(acceptance, { assignment_id: await assign({ gap: 'gap-id-going' }) });
    await db.query(`delete from pilot.progression_gaps where gap_id = 'gap-id-going'`);
    expect(await left([acceptance])).toEqual([]);
    expect((await db.query('select 1 from pilot.improvement_drafts where row_id = $1', [acceptance])).rows.length).toBe(1);
  });
});
