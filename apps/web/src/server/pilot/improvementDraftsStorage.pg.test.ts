// Real PostgreSQL proof of ALGO-IMPROVE-S12-DRAFTS PR a (issue #3005, GO 8252841291;
// docs/current/SHADOW_IMPROVE_DESIGN.md 7.2): the stored lists of options. The migration applies
// over itself and its runner finds every part ready, or names what is not, and waits for no lock;
// the table holds exactly the columns it names, no words (no words keys, no text with white space; every list
// of the gather results is refused, and taken once the keys are out), and limit row ids only in
// limit_rows; a list is made only for a live athlete of the gym, by its active staff, on the gym's
// day; an outcome is this athlete's, once, on an option of this gym's library or templates; nothing
// is changed or deleted but what the guard names; a null never passes a rule; an athlete's delete
// takes their lists, waits for one being written and refuses any isolation level that could miss
// one; and the purge keeps the lists under the token of the person's reports, with the limit rows,
// the request key and the links to the gap and the decision gone, and the time cut to the day (the list's own
// audit row keeps its exact time, and no athlete); and SHADOW's decision log keeps none of the ids that lead from
// a list's maker and day to the athlete. What the athlete's medical status was goes too, from that log and from the
// check its route writes (OD-2026-10-06-023, ruling 5).
//
// Every id is made up. Spins up the disposable local-only embedded Postgres the other suites use.
// It NEVER connects to production or staging.

import { type ChildProcessByStdio, execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

import { gymDayIso } from '../../lib/gymTime';
import { readCsv } from './contentImport/csv';
import { PILOT_SESSION_COOKIE } from './env';
import { FIELD_TIERS, IMPROVEMENT_DRAFT_COLUMNS, PUBLIC_SURFACE_FORBIDDEN_TABLES } from './privacyTiers';

jest.setTimeout(180_000);

const SCRIPTS = path.resolve(__dirname, '../../../scripts');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_PATH = path.join(INFRA_DIR, 'pilot_slice_postgres_improvement_drafts_migration.sql');
const GATHER_PATH = path.resolve(__dirname, '../../../../../research/sim/golden/improvement_gather.json');
const SEED_DIR = path.resolve(__dirname, '../../../seed-data');
// The keys a list never holds (fix round 8254524891, item 2).
const WORDS_KEYS = ['name', 'words', 'freeText', 'condition_text', 'stopRules', 'universalStopRules', 'coachSet', 'limitId', 'limit_id', 'cap_id'];
// Unicode's White_Space.
const WHITE_SPACE = [
  ' ', '\t', '\n', '\v', '\f', '\r', '\u0085', '\u00a0', '\u1680', '\u2000', '\u2009', '\u200a', '\u2028', '\u2029', '\u202f',
  '\u205f', '\u3000',
];
// What a list and a confirmation hold: ids, codes, days, option keys.
const NO_WORDS = ['over_limit', 'SK-JAB-01', '2026-01-05', '["drill","sec",1,"A"]', 'lib-jab-v1'];
const DATA_DIR = path.join(os.tmpdir(), `ppbf-improvement-drafts-pg-test-${Date.now()}`);
const DB_NAME = 'ppbf_test_improvement_drafts';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-id-1';
const OTHER_ORG = 'org-id-2';
const ADMIN = 'acct-id-admin';
const COACH = 'acct-id-coach';
const ROLE_ADMIN = 'acct-id-role-admin';
const LEAVING_MAKER = 'acct-id-leaving';
const LAPSED = 'acct-id-lapsed';
const SWITCHED_OFF = 'acct-id-off';
const REMOVED = 'acct-id-removed';
const NOT_STAFF = 'acct-id-athlete';
const OTHER_GYM_COACH = 'acct-id-other';
const ATHLETE = 'ath-id-1';
const OTHER_ATHLETE = 'ath-id-2';
const DELETED = 'ath-id-3';
const LEAVING = 'ath-id-4';
const PURGED = 'ath-id-5';
const KEY = 'bk_fixture_id';
const GAP = 'gap-id-1';
const OTHER_GAP = 'gap-id-2';
const LIMIT_ID = '00000000-0000-4000-8000-00000000000a';
const OTHER_LIMIT_ID = '00000000-0000-4000-8000-00000000000b';
const PURGED_LIMIT_ID = '00000000-0000-4000-8000-00000000000c';
const PURGED_STAGE_ID = '00000000-0000-4000-8000-00000000000d';

let port: number;
let server: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let runner: {
  applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
  applyMigrationWithRetry: (client: Client, sql: string, opts?: object) => Promise<number>;
  describeFailure: (error: unknown) => string;
};
let decision: string;
let otherDecision: string;
let otherGymDecision: string;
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

// Every limit, as the writer will find it: a row in force, none set, or one it could not read.
const LIMITS = {
  heat_exposure_minutes_per_session: LIMIT_ID, weight_cut_max_percent_body_weight: 'not_set', supervision: 'not_read',
  highest_allowed_stage: OTHER_LIMIT_ID, max_hard_open_sessions_per_7_days: 'not_set',
};
// A list as slice 12's writer may shape it: ids, versions, levels and codes only.
const LIST = {
  options: [{ kind: 'drill', lineage: 'lin-jab', version: 1, demandLevel: 'A', contactLevel: 'none', reasons: ['fits_target'] }],
  leftOut: [{ kind: 'drill', lineage: 'lin-far', version: 1, reason: 'over_limit', limit: 'highest_allowed_stage' }],
};

function askedRow(over: Row = {}): Row {
  return {
    organization_id: ORG, row_id: randomUUID(), row_kind: 'asked', athlete_id: ATHLETE, created_by_account_id: COACH,
    request_key: `rk-${randomUUID()}`, limit_rows: LIMITS, target_kind: 'behaviour', behaviour_key: KEY, gap_id: GAP,
    harder_lineage: 'lin-jab', harder_version: 1, harder_level: 'B', algorithm_version: 'improve-fixture-1', ordering: 'unordered',
    list: LIST, ...over,
  };
}

function acceptedRow(draftId: string, over: Row = {}): Row {
  return {
    organization_id: ORG, row_id: randomUUID(), draft_id: draftId, row_kind: 'outcome', athlete_id: ATHLETE,
    created_by_account_id: COACH, request_key: `rk-${randomUUID()}`, limit_rows: LIMITS, outcome: 'accepted', option_kind: 'drill',
    option_lineage: 'lin-jab', option_version: 1, option_demand_level: 'A', option_contact_level: 'none', option_from_full_list: false,
    confirmations: [{ limit: 'highest_allowed_stage' }], without_7_day_number: false, decision_id: decision, ...over,
  };
}

function closedRow(draftId: string, over: Row = {}): Row {
  return {
    organization_id: ORG, row_id: randomUUID(), draft_id: draftId, row_kind: 'outcome', athlete_id: ATHLETE,
    created_by_account_id: COACH, request_key: `rk-${randomUUID()}`, outcome: 'closed', closed_as: 'none', reason: 'nothing_fits', ...over,
  };
}

/** Inserts a row built as json, so any column can be set to anything; returns the row as stored. */
async function insertRow(row: Row, client: Client = db): Promise<Row> {
  const { rows } = await client.query(
    'insert into pilot.improvement_drafts select * from jsonb_populate_record(null::pilot.improvement_drafts, $1::jsonb) returning *',
    [JSON.stringify(row)],
  );
  return rows[0];
}
const ask = async (over: Row = {}) => (await insertRow(askedRow(over))).row_id as string;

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

/** The table's own rules alone, with the guard off for one rolled-back insert: what is left if the guard were wrong. */
async function checksAlone(row: Row): Promise<{ code?: string; constraint?: string }> {
  await db.query('begin');
  try {
    await db.query('alter table pilot.improvement_drafts disable trigger trg_improvement_drafts_guard');
    return await refusal(insertRow({ created_at: new Date().toISOString(), ...row }));
  } finally {
    await db.query('rollback');
  }
}

const readRow = async (rowId: string): Promise<Row | undefined> =>
  (await db.query('select * from pilot.improvement_drafts where row_id = $1', [rowId])).rows[0];
const setRow = (rowId: string, assignment: string, client: Client = db) =>
  client.query(`update pilot.improvement_drafts set ${assignment} where row_id = $1`, [rowId]);

async function addAthlete(athlete: string, org = ORG, deletedAt: Date | null = null): Promise<void> {
  await db.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact,
                                 active_flag, coach_id, created_at, updated_at, deleted_at)
     values ($1, $2, 'Fixture Athlete', '2011-04-03', 'fixture', 'active', 'Fixture', true, $3, now(), now(), $4)`,
    [org, athlete, org === ORG ? COACH : OTHER_GYM_COACH, deletedAt],
  );
}

async function addGap(gap: string, athlete: string): Promise<void> {
  await db.query(
    `insert into pilot.progression_gaps (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
     values ($1, $2, $3, $4, 'technique', 'Fixture gap', 'coach_observation')`, [gap, ORG, athlete, COACH],
  );
}

async function addDecision(athlete: string, org = ORG, by = COACH): Promise<string> {
  const { rows } = await db.query(
    `insert into pilot.shadow_decisions (organization_id, athlete_id, decision_text, expected_outcome, decided_by_account_id, decided_by_role)
     values ($1, $2, 'Fixture decision', 'Fixture outcome', $3, 'coach') returning decision_id`, [org, athlete, by],
  );
  return rows[0].decision_id as string;
}

/** A time cut to the day as the purge cuts it: in the server's own zone, on a session of its own. */
async function dayOf(at: unknown): Promise<Date> {
  const fresh = await connect();
  try {
    return (await fresh.query<{ day: Date }>(`select date_trunc('day', $1::timestamptz) as day`, [at])).rows[0].day;
  } finally {
    await fresh.end();
  }
}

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
    pathToFileURL(path.join(SCRIPTS, 'pilot-apply-improvement-drafts-migration.mjs')).href,
  )) as unknown as typeof runner;

  await db.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, 'Fixture Gym', 'active'), ($2, 'Other Fixture Gym', 'active')`, [ORG, OTHER_ORG],
  );
  for (const [account, role, org] of [
    [ADMIN, 'organization_admin', ORG], [COACH, 'coach', ORG], [ROLE_ADMIN, 'admin', ORG], [LEAVING_MAKER, 'coach', ORG],
    [LAPSED, 'coach', ORG], [SWITCHED_OFF, 'coach', ORG], [REMOVED, 'coach', ORG], [NOT_STAFF, 'athlete', ORG],
    [OTHER_GYM_COACH, 'coach', OTHER_ORG],
  ]) {
    await db.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [account, role, org]);
    await db.query(
      'insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, $4)',
      [account, org, role, account !== LAPSED],
    );
  }
  await db.query('update pilot.accounts set active_flag = false where account_id = $1', [SWITCHED_OFF]);
  await db.query('update pilot.accounts set deleted_at = now() where account_id = $1', [REMOVED]);
  for (const athlete of [ATHLETE, OTHER_ATHLETE, LEAVING, PURGED]) await addAthlete(athlete);
  await addAthlete(DELETED, ORG, new Date());
  // The other gym: one of its own, and two that share an id with this gym's.
  for (const athlete of ['ath-id-far', ATHLETE, LEAVING]) await addAthlete(athlete, OTHER_ORG);
  for (const [org, by] of [[ORG, COACH], [OTHER_ORG, OTHER_GYM_COACH]]) {
    await db.query(
      `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id)
       values ($1, $2, 'Fixture key', 'SK-JAB-01', $3)`, [org, KEY, by],
    );
    await db.query(
      `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
       values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`, [org],
    );
  }
  // The library: this gym's lin-jab at version 1 (superseded) with levels A and B, and at version 2 with none, and
  // its lin-hook at version 2 with A; the other gym's lin-jab at version 3 and its own lin-far. Templates: lin-wt at
  // version 1 and lin-wt-b at version 2 here, lin-wt at version 2 in the other gym.
  for (const [org, drill, lineage, version] of [
    [ORG, 'drl-1', 'lin-jab', 1], [ORG, 'drl-2', 'lin-jab', 2], [ORG, 'drl-4', 'lin-hook', 2], [OTHER_ORG, 'drl-3', 'lin-jab', 3],
    [OTHER_ORG, 'drl-far', 'lin-far', 1],
  ] as const) {
    await db.query(
      `insert into pilot.drill_library
         (organization_id, drill_id, lineage_id, version, name, category, target_behavior, purpose, standard_setup, execution,
          what_good_looks_like, what_bad_looks_like, contact_level, skill_id, superseded_at)
       values ($1, $2, $3, $4, 'Fixture ' || $2, 'technical', 'b', 'p', 's', 'e', 'g', 'bad', 'none', 'SK-JAB-01',
               case when $2 = 'drl-1' then now() end)`, [org, drill, lineage, version],
    );
  }
  for (const [org, drill, level] of [
    [ORG, 'drl-1', 'A'], [ORG, 'drl-1', 'B'], [ORG, 'drl-4', 'A'], [OTHER_ORG, 'drl-3', 'B'], [OTHER_ORG, 'drl-far', 'B'],
  ]) {
    await db.query(
      `insert into pilot.drill_scale_levels (organization_id, scale_id, drill_id, scale_level, is_starting_point, demand_description)
       values ($1, $2 || '-' || $3, $2, $3, $3 = 'B', 'Fixture demand')`, [org, drill, level],
    );
  }
  for (const [org, template, lineage, version] of [
    [ORG, 'wt-1', 'lin-wt', 1], [ORG, 'wt-3', 'lin-wt-b', 2], [OTHER_ORG, 'wt-2', 'lin-wt', 2],
  ] as const) {
    await db.query(
      `insert into pilot.workout_templates
         (organization_id, template_id, lineage_id, version, name, session_type, difficulty, age_band, active, duration_minutes, intent)
       values ($1, $2, $3, $4, 'Fixture ' || $2, 'technical', 'intermediate', 'any', true, 30, 'Fixture intent')`, [org, template, lineage, version],
    );
  }
  await addGap(GAP, ATHLETE);
  await addGap(OTHER_GAP, OTHER_ATHLETE);
  decision = await addDecision(ATHLETE);
  otherDecision = await addDecision(OTHER_ATHLETE);
  otherGymDecision = await addDecision(ATHLETE, OTHER_ORG, OTHER_GYM_COACH);
});

afterAll(async () => {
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
      `select column_name from information_schema.columns where table_schema = 'pilot' and table_name = 'improvement_drafts'
        order by ordinal_position`,
    );
    expect(rows.map((row) => row.column_name)).toEqual([...IMPROVEMENT_DRAFT_COLUMNS]);
    expect(IMPROVEMENT_DRAFT_COLUMNS).toEqual([
      'organization_id', 'row_id', 'draft_id', 'row_kind', 'athlete_id', 'created_by_account_id', 'created_at', 'request_key',
      'limit_rows', 'deidentified_at', 'target_kind', 'behaviour_key', 'gap_id', 'harder_lineage', 'harder_version', 'harder_level',
      'asked_on', 'target_chosen_on', 'algorithm_version', 'ordering', 'list', 'outcome', 'option_kind', 'option_lineage',
      'option_version', 'option_demand_level', 'option_contact_level', 'option_from_full_list', 'closed_as', 'reason',
      'confirmations', 'without_7_day_number', 'decided_on', 'decision_id',
    ]);
    for (const column of IMPROVEMENT_DRAFT_COLUMNS) expect(FIELD_TIERS[`improvement_drafts.${column}`]?.tier).toBe('organization');
    expect(PUBLIC_SURFACE_FORBIDDEN_TABLES).toContain('pilot.improvement_drafts');
  });

  test('its keys point to the gym, the maker, itself, the behaviour, the gap and the decision: never the athlete or an option', async () => {
    const { rows } = await db.query<{ name: string; to: string }>(
      `select conname as name, confrelid::regclass::text as to from pg_constraint
        where contype = 'f' and conrelid = 'pilot.improvement_drafts'::regclass order by 1`,
    );
    expect(rows).toEqual([
      { name: 'improvement_drafts_created_by_account_id_fkey', to: 'pilot.accounts' },
      { name: 'improvement_drafts_organization_id_fkey', to: 'pilot.organizations' },
      { name: 'pilot_improvement_drafts_decision_fk', to: 'pilot.shadow_decisions' },
      { name: 'pilot_improvement_drafts_draft_fk', to: 'pilot.improvement_drafts' },
      { name: 'pilot_improvement_drafts_gap_fk', to: 'pilot.progression_gaps' },
      { name: 'pilot_improvement_drafts_key_fk', to: 'pilot.behaviour_keys' },
    ]);
  });

  // Each drift is one the file, run again, does not put right by itself.
  test.each([
    ['a missing check', 'alter table pilot.improvement_drafts drop constraint pilot_improvement_drafts_no_words_check', 'keys'],
    ['a check not yet validated', `alter table pilot.improvement_drafts drop constraint pilot_improvement_drafts_list_size_check,
        add constraint pilot_improvement_drafts_list_size_check check (list is null or octet_length(list::text) <= 1048576) not valid`, 'keys'],
    ['a widened size check', `alter table pilot.improvement_drafts drop constraint pilot_improvement_drafts_list_size_check,
        add constraint pilot_improvement_drafts_list_size_check check (list is null or octet_length(list::text) <= 2097152)`, 'keys'],
    ['a later row that need not be on its draft\'s athlete', `alter table pilot.improvement_drafts drop constraint pilot_improvement_drafts_draft_fk,
        add constraint pilot_improvement_drafts_draft_fk foreign key (organization_id, draft_id)
          references pilot.improvement_drafts(organization_id, row_id)`, 'keys'],
    ['a missing default', 'alter table pilot.improvement_drafts alter column row_id drop default', 'columns'],
    ['another column', 'alter table pilot.improvement_drafts add column drill_name text', 'columns'],
    ['a stray check, not validated', `alter table pilot.improvement_drafts
        add constraint pilot_improvement_drafts_stray_check check (list is null) not valid`, 'keys'],
    ['a unique index of another shape', `drop index pilot.pilot_improvement_drafts_one_outcome;
        create unique index pilot_improvement_drafts_one_outcome on pilot.improvement_drafts(organization_id, draft_id, row_kind)`, 'one_outcome_index'],
    ['a set-null index without its WHERE', `drop index pilot.idx_improvement_drafts_decision;
        create index idx_improvement_drafts_decision on pilot.improvement_drafts(organization_id, decision_id)`, 'by_decision_index'],
  ])('the runner refuses %s and applies nothing', async (_name, drift, named) => {
    await db.query('begin');
    try {
      await db.query(drift);
      // The runner's own BEGIN joins this transaction (a warning only); its ROLLBACK undoes the drift.
      const error = await runner.applyMigrationTransaction(db, migrationSql).then(() => null, (e: Error) => e);
      expect(error?.message).toBe(`IMPROVEMENT_DRAFTS_NOT_READY: ${named}`);
      expect(runner.describeFailure(error)).toBe(error?.message);
    } finally {
      await db.query('rollback');
    }
    await expect(runner.applyMigrationTransaction(db, migrationSql)).resolves.toBeUndefined();
  });

  test('each key that sets null finds its rows by its own index, as the key asks', async () => {
    await db.query('begin');
    try {
      await db.query('set local enable_seqscan = off');
      await db.query('set local plan_cache_mode = force_generic_plan');
      for (const [index, emptied, columns, values] of [
        ['idx_improvement_drafts_maker', 'created_by_account_id', ['created_by_account_id'], [COACH]],
        ['idx_improvement_drafts_gap', 'gap_id', ['gap_id', 'organization_id', 'athlete_id'], [GAP, ORG, ATHLETE]],
        ['idx_improvement_drafts_decision', 'decision_id', ['organization_id', 'decision_id'], [ORG, randomUUID()]],
      ] as const) {
        // The shape of the key's own query (ri_triggers.c): its column set to null where each column equals a value.
        await db.query(`prepare set_null as update only pilot.improvement_drafts set ${emptied} = null
          where ${columns.map((column, i) => `$${i + 1} = ${column}`).join(' and ')}`);
        const plan = await db.query(`explain (format json) execute set_null(${values.map((value) => `'${value}'`).join(', ')})`);
        expect(JSON.stringify(plan.rows)).toContain(`"Index Name":"${index}"`);
        await db.query('deallocate set_null');
      }
    } finally {
      await db.query('rollback');
    }
  });

  test('refuses before its prerequisites, in its own words, and never prints another error\'s text', async () => {
    await db.query('begin');
    await db.query('alter table pilot.drill_scale_levels rename to drill_scale_levels_away');
    const error = await db.query(migrationSql).then(() => null, (e: Error) => e);
    await db.query('rollback');
    expect(runner.describeFailure(error)).toBe(
      'IMPROVEMENT_DRAFTS_NOT_READY: apply the learning-loop, drill-library-v3, workout-templates-v2, '
        + 'progression-gap-start-day and intervention-executions migrations first',
    );
    expect(runner.describeFailure(Object.assign(new Error('host secret-host'), { code: '28P01' }))).toBe('IMPROVEMENT_DRAFTS_APPLY_FAILED (SQLSTATE 28P01)');
    expect(runner.describeFailure(new Error('host secret-host'))).toBe('IMPROVEMENT_DRAFTS_APPLY_FAILED (no SQLSTATE)');
  });

  // Waiting for one table while holding another would block sign-ins, or deadlock with an athlete's delete.
  test.each([
    'pilot.organizations', 'pilot.accounts', 'pilot.athletes', 'pilot.behaviour_keys', 'pilot.progression_gaps', 'pilot.shadow_decisions',
    'pilot.improvement_drafts',
  ])('a busy %s is not waited for: tried again, then refused with nothing applied', async (table) => {
    const holder = await connect();
    try {
      await holder.query('begin');
      await holder.query(`lock table ${table} in ${table === 'pilot.improvement_drafts' ? 'access share' : 'row exclusive'} mode`);
      const started = Date.now();
      const error = await runner.applyMigrationWithRetry(db, migrationSql, { attempts: 2, delayMs: () => 1 }).then(() => null, (e: Error) => e);
      expect(error?.message).toMatch(/^IMPROVEMENT_DRAFTS_LOCK_BUSY: a lock was still held after 2 attempts; nothing was applied/);
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      await holder.query('rollback');
      await holder.end();
    }
    expect(await runner.applyMigrationWithRetry(db, migrationSql)).toBe(1);
  });
});

describe('the gym\'s day', () => {
  // Either side of midnight in New York, in winter, in summer, and on both days the clocks change.
  test.each([
    '2026-01-15T04:59:59Z', '2026-01-15T05:00:00Z', '2026-07-15T03:59:59Z', '2026-07-15T04:00:00Z',
    '2026-03-08T04:59:59Z', '2026-03-08T05:00:00Z', '2026-03-09T03:59:59Z', '2026-03-09T04:00:00Z',
    '2026-11-01T03:59:59Z', '2026-11-01T04:00:00Z', '2026-11-02T04:59:59Z', '2026-11-02T05:00:00Z',
  ])('at %s is gymDayIso\'s, whatever the session\'s time zone', async (instant) => {
    for (const zone of ['UTC', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
      await db.query(`set timezone to '${zone}'`);
      const { rows } = await db.query('select pilot.improvement_drafts_gym_day($1::timestamptz)::text as day', [instant]);
      expect(rows[0].day).toBe(gymDayIso(new Date(instant)));
    }
    await db.query('reset timezone');
  });

  // A day 14 hours ahead of UTC and one 11 behind: at any hour, one of them is not New York's date.
  test.each(['Pacific/Kiritimati', 'Pacific/Pago_Pago'])('the server sets the time and the days on every row, from the gym\'s clock, over anything sent (session in %s)', async (zone) => {
    await db.query(`set timezone to '${zone}'`);
    try {
      const sent = { created_at: '2000-01-01T12:00:00Z', asked_on: '2000-01-01', target_chosen_on: '1999-12-31' };
      const first = await insertRow(askedRow(sent));
      const today = gymDayIso(first.created_at as Date);
      expect(Date.now() - (first.created_at as Date).getTime()).toBeLessThan(60_000);
      expect(first).toEqual(expect.objectContaining({ draft_id: first.row_id }));
      expect(await db.query('select asked_on::text, target_chosen_on::text from pilot.improvement_drafts where row_id = $1', [first.row_id]))
        .toEqual(expect.objectContaining({ rows: [{ asked_on: today, target_chosen_on: today }] }));
      const outcome = await insertRow(closedRow(first.row_id as string, { created_at: sent.created_at, decided_on: '2000-01-01' }));
      expect((await db.query('select decided_on::text from pilot.improvement_drafts where row_id = $1', [outcome.row_id])).rows)
        .toEqual([{ decided_on: gymDayIso(outcome.created_at as Date) }]);
    } finally {
      await db.query('reset timezone');
    }
  });
});

describe('a first row', () => {
  test('is made for a live athlete of this gym only', async () => {
    for (const athlete of [DELETED, 'ath-id-far', 'ath-id-none', 'anon_00000000-0000-4000-8000-000000000001']) {
      expect(await refusal(ask({ athlete_id: athlete }))).toEqual(refused('pilot_improvement_drafts_live_athlete'));
    }
  });

  test('is made by this gym\'s active staff in the roles of the recommendation routes', async () => {
    for (const maker of [ADMIN, COACH, ROLE_ADMIN]) expect(await refusal(ask({ created_by_account_id: maker }))).toEqual({});
    for (const maker of [LAPSED, SWITCHED_OFF, REMOVED, NOT_STAFF, OTHER_GYM_COACH, null]) {
      expect(await refusal(ask({ created_by_account_id: maker }))).toEqual(refused('pilot_improvement_drafts_maker_of_this_gym'));
    }
  });

  test('is never made de-identified, and is its own draft', async () => {
    expect(await refusal(ask({ deidentified_at: new Date().toISOString() }))).toEqual(refused('pilot_improvement_drafts_deidentified_check'));
    expect(await refusal(ask({ deidentified_at: new Date().toISOString(), athlete_id: `anon_${randomUUID()}`, request_key: null, gap_id: null })))
      .toEqual(refused('pilot_improvement_drafts_live_athlete'));
    expect(await refusal(ask({ draft_id: randomUUID() }))).toEqual(refused('pilot_improvement_drafts_first_row_check'));
  });

  test('names a harder option only as a version of this gym\'s library at a level it has', async () => {
    expect(await refusal(ask({ harder_version: 1, harder_level: 'A' }))).toEqual({});
    expect(await refusal(ask({ harder_lineage: null, harder_version: null, harder_level: null }))).toEqual({});
    expect(await refusal(ask({ harder_lineage: 'lin-hook', harder_version: 2, harder_level: 'A' }))).toEqual({});
    for (const option of [
      { harder_version: 1, harder_level: 'C' }, { harder_version: 2, harder_level: 'B' }, { harder_version: 3, harder_level: 'B' },
      { harder_lineage: 'lin-far', harder_version: 1, harder_level: 'B' }, { harder_lineage: 'lin-hook', harder_version: 1, harder_level: 'A' },
      { harder_version: 2, harder_level: 'A' },
    ]) {
      expect(await refusal(ask(option))).toEqual(refused('pilot_improvement_drafts_option_of_this_gym'));
    }
  });

  test('names a behaviour of this gym for a behaviour target, none for energy, and a gap of this athlete', async () => {
    expect(await refusal(ask({ target_kind: 'energy', behaviour_key: null, gap_id: null }))).toEqual({});
    expect(await refusal(ask({ target_kind: 'energy' }))).toEqual(refused('pilot_improvement_drafts_asked_check'));
    expect(await refusal(ask({ behaviour_key: null }))).toEqual(refused('pilot_improvement_drafts_asked_check'));
    expect(await refusal(ask({ behaviour_key: 'bk_fixture_none' }))).toEqual(refused('pilot_improvement_drafts_key_fk', '23503'));
    expect(await refusal(ask({ gap_id: OTHER_GAP }))).toEqual(refused('pilot_improvement_drafts_gap_fk', '23503'));
    expect(await refusal(ask({ ordering: 'ranked' }))).toEqual(refused('pilot_improvement_drafts_asked_check'));
  });

  test('counts the list\'s bytes, not its characters, up to 1 MiB', async () => {
    // {"p": "..."} is 9 bytes around the text.
    expect(await refusal(ask({ list: { p: 'x'.repeat(1_048_576 - 9) } }))).toEqual({});
    expect(await refusal(ask({ list: { p: 'x'.repeat(1_048_576 - 8) } }))).toEqual(refused('pilot_improvement_drafts_list_size_check'));
    expect(await refusal(ask({ list: { p: 'é'.repeat(600_000) } }))).toEqual(refused('pilot_improvement_drafts_list_size_check'));
  });

  // At the top, in an option, and inside an array of arrays.
  const placed = (key: string, value: unknown) => [
    { [key]: value }, { options: [{ ...LIST.options[0], [key]: value }] }, { options: [[{ deep: { [key]: value } }]] },
  ];

  test('holds none of the words keys and no text with white space in the list, at any depth', async () => {
    for (const key of WORDS_KEYS) {
      for (const list of placed(key, 'x')) expect(await refusal(ask({ list }))).toEqual(refused('pilot_improvement_drafts_no_words_check'));
    }
    // Each white space alone between two words.
    for (const space of WHITE_SPACE) {
      for (const list of placed('why', `too${space}hard`)) {
        expect(await refusal(ask({ list }))).toEqual(refused('pilot_improvement_drafts_no_words_check'));
      }
    }
    for (const value of NO_WORDS) {
      for (const list of placed('why', value)) expect(await refusal(ask({ list }))).toEqual({});
    }
    expect(await refusal(ask({ list: [] }))).toEqual(refused('pilot_improvement_drafts_asked_check'));
  });

  test('refuses every list of the gather results as gathered, and takes each once the words keys are out', async () => {
    const golden = JSON.parse(fs.readFileSync(GATHER_PATH, 'utf8')) as { cases: { expected: Row }[] };
    const lists = golden.cases.map((entry) => entry.expected).filter((expected) => expected.kind === 'listed');
    // 74 since slice 12's PR b added two typed-step cases (8251402384); 76 with the two hidden-drill cases of 14b-3.
    expect(lists).toHaveLength(76);
    const without = (value: unknown): unknown => (Array.isArray(value) ? value.map(without)
      : value !== null && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).filter(([key]) => !WORDS_KEYS.includes(key)).map(([key, inner]) => [key, without(inner)]))
        : value);
    for (const list of lists) {
      expect(await refusal(ask({ list }))).toEqual(refused('pilot_improvement_drafts_no_words_check'));
      expect(await refusal(ask({ list: without(list) }))).toEqual({});
    }
  });

  test('no lineage or skill id in the seed files holds white space, so none is refused as words', () => {
    const offending: string[] = [];
    let seen = 0;
    for (const file of fs.readdirSync(SEED_DIR, { recursive: true }) as string[]) {
      if (!file.endsWith('.csv')) continue;
      const table = readCsv(fs.readFileSync(path.join(SEED_DIR, file), 'utf8'));
      const columns = table.header.flatMap((name, i) => (/lineage|skill_id/.test(name) ? [i] : []));
      for (const { line, cells } of table.records) {
        for (const i of columns) {
          seen += 1;
          if (/\s/u.test(cells[i] ?? '')) offending.push(`${file}:${line} ${table.header[i]}`);
        }
      }
    }
    expect(offending).toEqual([]);
    expect(seen).toBeGreaterThan(2_000);
  });

  test('names every limit, each as a row id, not set or not read, and nothing else', async () => {
    const fourLimits: Record<string, string> = { ...LIMITS };
    delete fourLimits.heat_exposure_minutes_per_session;
    for (const limits of [
      fourLimits, { ...LIMITS, another_limit: 'not_set' }, { ...LIMITS, supervision: 'Needs a parent there' },
      { ...LIMITS, supervision: 3 }, { ...LIMITS, supervision: null }, { ...LIMITS, supervision: LIMIT_ID.toUpperCase() }, [LIMITS],
      { ...LIMITS, supervision: [] }, { ...LIMITS, supervision: [LIMIT_ID] }, { ...LIMITS, supervision: { id: LIMIT_ID } },
    ]) {
      expect(await refusal(ask({ limit_rows: limits }))).toEqual(refused('pilot_improvement_drafts_limit_rows_check'));
    }
  });

  test('takes one row per request key in a gym, the same key in another gym, and no blank key', async () => {
    const key = `rk-${randomUUID()}`;
    await ask({ request_key: key });
    expect(await refusal(ask({ request_key: key }))).toEqual(refused('pilot_improvement_drafts_one_per_request_key', '23505'));
    expect(await refusal(ask({
      organization_id: OTHER_ORG, created_by_account_id: OTHER_GYM_COACH, gap_id: null, harder_lineage: null, harder_version: null,
      harder_level: null, request_key: key,
    }))).toEqual({});
    expect(await refusal(ask({ request_key: '  ' }))).toEqual(refused('pilot_improvement_drafts_request_key_check'));
    expect(await refusal(ask({ request_key: 'k'.repeat(201) }))).toEqual(refused('pilot_improvement_drafts_request_key_check'));
  });
});

describe('an outcome', () => {
  test('is this athlete\'s, on a first row, once', async () => {
    const draft = await ask();
    const outcome = await insertRow(acceptedRow(draft));
    expect(outcome.row_kind).toBe('outcome');
    expect(await refusal(insertRow(closedRow(draft)))).toEqual(refused('pilot_improvement_drafts_one_outcome', '23505'));
    const another = await ask();
    for (const row of [
      acceptedRow(another, { athlete_id: OTHER_ATHLETE, decision_id: null }), acceptedRow(outcome.row_id as string),
      acceptedRow(randomUUID()), closedRow(another, { organization_id: OTHER_ORG, created_by_account_id: OTHER_GYM_COACH }),
    ]) {
      expect((await refusal(insertRow(row))).code).toBe('23514');
    }
    expect(await refusal(insertRow(acceptedRow(another, { athlete_id: OTHER_ATHLETE, decision_id: null }))))
      .toEqual(refused('pilot_improvement_drafts_later_row'));
    expect(await refusal(insertRow(closedRow(another, { draft_id: another, row_id: another }))))
      .toEqual(refused('pilot_improvement_drafts_first_row_check'));
  });

  test('is made for a live athlete, by this gym\'s active staff', async () => {
    const draft = await ask();
    expect(await refusal(insertRow(closedRow(draft, { created_by_account_id: LAPSED }))))
      .toEqual(refused('pilot_improvement_drafts_maker_of_this_gym'));
    const leaving = 'ath-id-soon-gone';
    await addAthlete(leaving);
    const theirs = await ask({ athlete_id: leaving, gap_id: null });
    await db.query('update pilot.athletes set deleted_at = now() where athlete_id = $1', [leaving]);
    expect(await refusal(insertRow(closedRow(theirs, { athlete_id: leaving })))).toEqual(refused('pilot_improvement_drafts_live_athlete'));
  });

  // The full list is this gym's drill library: a drill accepted is a version of it at a level it has.
  test.each([
    ['this gym\'s drill at a level it has', { option_version: 1, option_demand_level: 'B' }, {}],
    ['this gym\'s other drill lineage at its level', { option_lineage: 'lin-hook', option_version: 2, option_demand_level: 'A' }, {}],
    ['this gym\'s template version', { option_kind: 'workout', option_lineage: 'lin-wt', option_demand_level: null }, {}],
    ['this gym\'s other template lineage', { option_kind: 'workout', option_lineage: 'lin-wt-b', option_version: 2, option_demand_level: null }, {}],
    ['a level the version does not have', { option_version: 1, option_demand_level: 'C' }, refused('pilot_improvement_drafts_option_of_this_gym')],
    ['no level on a version that has them', { option_version: 1, option_demand_level: null }, refused('pilot_improvement_drafts_option_of_this_gym')],
    ['a drill version with no levels, at none', { option_version: 2, option_demand_level: null, option_from_full_list: true },
      refused('pilot_improvement_drafts_option_of_this_gym')],
    ['a level only another lineage\'s version has', { option_version: 2, option_demand_level: 'A' }, refused('pilot_improvement_drafts_option_of_this_gym')],
    ['a version only another lineage has', { option_lineage: 'lin-hook', option_version: 1, option_demand_level: 'A' },
      refused('pilot_improvement_drafts_option_of_this_gym')],
    ['another gym\'s drill version', { option_version: 3, option_demand_level: 'B' }, refused('pilot_improvement_drafts_option_of_this_gym')],
    ['another gym\'s template version', { option_kind: 'workout', option_lineage: 'lin-wt', option_version: 2, option_demand_level: null },
      refused('pilot_improvement_drafts_option_of_this_gym')],
    ['a template version only another lineage has', { option_kind: 'workout', option_lineage: 'lin-wt-b', option_version: 1, option_demand_level: null },
      refused('pilot_improvement_drafts_option_of_this_gym')],
    ['a level on a workout', { option_kind: 'workout', option_lineage: 'lin-wt' }, refused('pilot_improvement_drafts_outcome_check')],
    ['a workout from the full template list', { option_kind: 'workout', option_lineage: 'lin-wt', option_demand_level: null, option_from_full_list: true },
      refused('pilot_improvement_drafts_outcome_check')],
    ['a contact level not on the scale', { option_contact_level: 'hard' }, refused('pilot_improvement_drafts_outcome_check')],
    ['a reason in words', { reason: 'Too hard today' }, refused('pilot_improvement_drafts_outcome_check')],
    ['another athlete\'s decision', { decision_id: 'other' }, refused('pilot_improvement_drafts_decision_of_this_athlete')],
    ['another gym\'s decision', { decision_id: 'other_gym' }, refused('pilot_improvement_drafts_decision_of_this_athlete')],
    ['no decision', { decision_id: null }, refused('pilot_improvement_drafts_acceptance_decision')],
  ])('accepted: %s', async (_name, over: Row, expected) => {
    const draft = await ask();
    const decisions: Record<string, string> = { other: otherDecision, other_gym: otherGymDecision };
    const named = typeof over.decision_id === 'string' ? decisions[over.decision_id] : undefined;
    const row = acceptedRow(draft, named ? { ...over, decision_id: named } : over);
    expect(await refusal(insertRow(row))).toEqual(expected);
  });

  // In a confirmation, in an array of arrays, and deeper in an object: the list's rule, on the confirmations (8256160297, item 2).
  const confirmed = (key: string, value: unknown) => [
    [{ limit: 'supervision', [key]: value }], [[{ [key]: value }]], [{ limit: 'supervision', seen: { deep: [{ [key]: value }] } }],
  ];

  test('accepted: holds none of the words keys and no text with white space in the confirmations, at any depth', async () => {
    const draft = await ask();
    const accept = async (on: string, confirmations: unknown) => refusal(insertRow(acceptedRow(on, { confirmations })));
    for (const key of WORDS_KEYS) {
      for (const confirmations of confirmed(key, 'x')) {
        expect(await accept(draft, confirmations)).toEqual(refused('pilot_improvement_drafts_no_words_check'));
      }
    }
    for (const space of WHITE_SPACE) {
      for (const confirmations of confirmed('seen', `a${space}parent`)) {
        expect(await accept(draft, confirmations)).toEqual(refused('pilot_improvement_drafts_no_words_check'));
      }
    }
    for (const value of NO_WORDS) {
      for (const confirmations of confirmed('seen', value)) expect(await accept(await ask(), confirmations)).toEqual({});
    }
  });

  test('closed: as none or something else, with a code, and no option', async () => {
    expect(await refusal(insertRow(closedRow(await ask(), { closed_as: 'something_else', reason: null })))).toEqual({});
    expect(await refusal(insertRow(closedRow(await ask(), { limit_rows: LIMITS })))).toEqual({});
    for (const over of [
      { closed_as: 'other' }, { option_lineage: 'lin-jab' }, { confirmations: [] }, { without_7_day_number: true }, { decision_id: decision },
    ]) {
      expect(await refusal(insertRow(closedRow(await ask(), over)))).toEqual(refused('pilot_improvement_drafts_outcome_check'));
    }
  });
});

// Each rule that names IS NOT NULL, with the guard off: the control row passes, and each null alone is refused.
describe('a null never passes a rule', () => {
  const firstRow = () => {
    const rowId = randomUUID();
    return askedRow({ row_id: rowId, draft_id: rowId, asked_on: '2026-01-05', target_chosen_on: '2026-01-05' });
  };
  let draft: string;
  beforeAll(async () => { draft = await ask(); });

  test('the control rows pass', async () => {
    expect(await checksAlone(firstRow())).toEqual({});
    expect(await checksAlone(acceptedRow(draft, { decided_on: '2026-01-05' }))).toEqual({});
    expect(await checksAlone(closedRow(draft, { decided_on: '2026-01-05' }))).toEqual({});
  });

  test.each([
    'target_kind', 'harder_lineage', 'harder_version', 'harder_level', 'asked_on', 'target_chosen_on', 'algorithm_version', 'ordering', 'list',
  ])('a first row without %s', async (column) => {
    expect(await checksAlone({ ...firstRow(), [column]: null })).toEqual(refused('pilot_improvement_drafts_asked_check'));
  });

  test.each([
    'outcome', 'decided_on', 'option_kind', 'option_lineage', 'option_version', 'option_demand_level', 'option_contact_level',
    'option_from_full_list', 'confirmations',
  ])('an acceptance without %s', async (column) => {
    expect(await checksAlone({ ...acceptedRow(draft, { decided_on: '2026-01-05' }), [column]: null }))
      .toEqual(refused('pilot_improvement_drafts_outcome_check'));
  });

  test('a de-identified row keeps no request key, gap or decision, and no limit rows', async () => {
    const purged = { athlete_id: `anon_${randomUUID()}`, deidentified_at: new Date().toISOString(), limit_rows: null, request_key: null };
    expect(await checksAlone({ ...firstRow(), ...purged, gap_id: null })).toEqual({});
    for (const kept of [{ request_key: 'rk-kept' }, { gap_id: GAP }, { limit_rows: LIMITS }]) {
      expect(await checksAlone({ ...firstRow(), ...purged, gap_id: null, ...kept })).toEqual(refused(
        'limit_rows' in kept ? 'pilot_improvement_drafts_limit_rows_check' : 'pilot_improvement_drafts_deidentified_check',
      ));
    }
    expect(await checksAlone({ ...closedRow(draft, { decided_on: '2026-01-05' }), ...purged, decision_id: decision }))
      .toEqual(refused('pilot_improvement_drafts_deidentified_check'));
  });

  test('a close without closed_as, and a first row or an acceptance without limit_rows', async () => {
    expect(await checksAlone(closedRow(draft, { decided_on: '2026-01-05', closed_as: null })))
      .toEqual(refused('pilot_improvement_drafts_outcome_check'));
    expect(await checksAlone({ ...firstRow(), limit_rows: null })).toEqual(refused('pilot_improvement_drafts_limit_rows_check'));
    expect(await checksAlone(acceptedRow(draft, { decided_on: '2026-01-05', limit_rows: null })))
      .toEqual(refused('pilot_improvement_drafts_limit_rows_check'));
  });
});

describe('append-only', () => {
  test('no column of either row changes, and no row is deleted', async () => {
    const draft = await ask();
    const outcome = (await insertRow(acceptedRow(draft))).row_id as string;
    for (const [row, assignment] of [
      [draft, `list = '{}'`], [draft, 'asked_on = asked_on - 1'], [draft, `limit_rows = null`], [draft, 'request_key = null'],
      [outcome, `outcome = 'closed'`], [outcome, `reason = 'later_code'`], [outcome, `created_by_account_id = '${ADMIN}'`],
      [outcome, 'decision_id = null'], [draft, `athlete_id = '${OTHER_ATHLETE}'`],
    ]) {
      expect(await refusal(setRow(row, assignment))).toEqual(refused('pilot_improvement_drafts_append_only'));
    }
    expect(await refusal(db.query('delete from pilot.improvement_drafts where row_id = $1', [outcome])))
      .toEqual(refused('pilot_improvement_drafts_no_delete'));
  });

  test('the purge\'s change is refused while the athlete is live, and refused if it keeps any of the four or the time', async () => {
    const draft = await ask();
    const purge = (over: Record<string, string> = {}) => Object.entries({
      athlete_id: `'anon_${randomUUID()}'`, limit_rows: 'null', request_key: 'null', gap_id: 'null', decision_id: 'null', deidentified_at: 'now()',
      created_at: `date_trunc('day', created_at)`, ...over,
    }).map(([column, value]) => `${column} = ${value}`).join(', ');
    expect(await refusal(setRow(draft, purge()))).toEqual(refused('pilot_improvement_drafts_append_only'));
    await db.query('update pilot.athletes set deleted_at = now() where athlete_id = $1 and organization_id = $2', [ATHLETE, ORG]);
    try {
      const keeps: Record<string, string>[] = [
        { limit_rows: 'limit_rows' }, { request_key: 'request_key' }, { gap_id: 'gap_id' }, { athlete_id: `'anon_x'` }, { list: `'{}'` },
        // The time kept, and an hour after the day's cut, which is never the cut, at any hour (8256160297, item 1).
        { created_at: 'created_at' }, { created_at: `date_trunc('day', created_at) + interval '1 hour'` },
      ];
      for (const kept of keeps) {
        expect(await refusal(setRow(draft, purge(kept)))).toEqual(refused('pilot_improvement_drafts_append_only'));
      }
      // The control: the same change, keeping none of them, is taken.
      expect(await refusal(setRow(draft, purge()))).toEqual({});
    } finally {
      await db.query('update pilot.athletes set deleted_at = null where athlete_id = $1 and organization_id = $2', [ATHLETE, ORG]);
    }
  });

  test('the gap, the decision and the maker going leave a null, and nothing else moves', async () => {
    const athlete = 'ath-id-links';
    await addAthlete(athlete);
    await addGap('gap-id-links', athlete);
    const theirDecision = await addDecision(athlete);
    const draft = await ask({ athlete_id: athlete, gap_id: 'gap-id-links', created_by_account_id: LEAVING_MAKER });
    const outcome = (await insertRow(acceptedRow(draft, { athlete_id: athlete, decision_id: theirDecision }))).row_id as string;
    const before = [await readRow(draft), await readRow(outcome)];
    await db.query('delete from pilot.progression_gaps where gap_id = $1', ['gap-id-links']);
    await db.query('delete from pilot.shadow_decisions where decision_id = $1', [theirDecision]);
    await db.query('delete from pilot.accounts where account_id = $1', [LEAVING_MAKER]);
    expect(await readRow(draft)).toEqual({ ...before[0], gap_id: null, created_by_account_id: null });
    expect(await readRow(outcome)).toEqual({ ...before[1], decision_id: null });
  });
});

describe('from inside another trigger', () => {
  test('only the maker, the gap and the decision can go, alone, and none can point elsewhere', async () => {
    const draft = await ask();
    const outcome = (await insertRow(acceptedRow(draft))).row_id as string;
    await db.query('begin');
    try {
      await addGap('gap-id-1b', ATHLETE);
      const anotherOfTheirs = await addDecision(ATHLETE);
      await db.query('create table pilot.fixture_poke (row_id uuid, assignment text)');
      await db.query(`create function pilot.fixture_poke() returns trigger language plpgsql as $fixture$
        begin execute format('update pilot.improvement_drafts set %s where row_id = $1', new.assignment) using new.row_id; return new; end
        $fixture$`);
      await db.query('create trigger fixture_poke after insert on pilot.fixture_poke for each row execute function pilot.fixture_poke()');
      await db.query('savepoint poke');
      const notChanged = refused('pilot_improvement_drafts_append_only');
      for (const [row, assignment, expected] of [
        [draft, 'gap_id = null', {}], [draft, 'created_by_account_id = null', {}], [outcome, 'created_by_account_id = null, decision_id = null', {}],
        [draft, `list = '{}'`, notChanged], [draft, `gap_id = null, list = '{}'`, notChanged],
        [draft, `created_by_account_id = '${ADMIN}'`, notChanged], [draft, `gap_id = 'gap-id-1b'`, notChanged],
        [outcome, `decision_id = '${anotherOfTheirs}'`, notChanged],
      ] as const) {
        expect(await refusal(db.query('insert into pilot.fixture_poke values ($1, $2)', [row, assignment]))).toEqual(expected);
        await db.query('rollback to savepoint poke');
      }
    } finally {
      await db.query('rollback');
    }
  });
});

describe('when the athlete goes', () => {
  test('outside the purge: the delete is not refused, and their lists go with them', async () => {
    const draft = await ask({ athlete_id: LEAVING, gap_id: null });
    await insertRow(closedRow(draft, { athlete_id: LEAVING }));
    const far = await ask({ organization_id: OTHER_ORG, athlete_id: LEAVING, created_by_account_id: OTHER_GYM_COACH, gap_id: null,
      harder_lineage: null, harder_version: null, harder_level: null });
    await db.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, LEAVING]);
    expect((await db.query('select 1 from pilot.improvement_drafts where draft_id = $1', [draft])).rows).toEqual([]);
    expect(await readRow(far)).toEqual(expect.objectContaining({ athlete_id: LEAVING }));
  });

  test('a delete waits for a list being made, and takes it too', async () => {
    const racing = 'ath-id-racing';
    await addAthlete(racing);
    const [maker, other] = [await connect(), await connect()];
    try {
      const row = askedRow({ athlete_id: racing, gap_id: null });
      await maker.query('begin');
      await insertRow(row, maker);
      const waiting = refusal(other.query('delete from pilot.athletes where athlete_id = $1', [racing]));
      expect(await someoneWaits([await pidOf(maker), await pidOf(db)])).toBe(true);
      await maker.query('commit');
      expect(await waiting).toEqual({});
      expect(await readRow(row.row_id as string)).toBeUndefined();
    } finally {
      await maker.end();
      await other.end();
    }
  });

  test.each(['repeatable read', 'serializable'])('a delete under %s, which could miss a list just made, is refused', async (level) => {
    const athlete = `ath-id-${level.slice(0, 6)}`;
    await addAthlete(athlete);
    // The pose drafts' trigger, of the same rule, fires first by name: off for this test, so the refusal is this file's.
    await db.query('alter table pilot.athletes disable trigger pilot_behaviour_observations_drafts_follow_athlete');
    const other = await connect();
    try {
      await other.query(`begin isolation level ${level}`);
      await other.query('select 1 from pilot.organizations');
      const draft = await ask({ athlete_id: athlete, gap_id: null });
      const remove = 'delete from pilot.athletes where athlete_id = $1';
      expect(await refusal(other.query(remove, [athlete]))).toEqual(refused('pilot_improvement_drafts_follow_read_committed'));
      await other.query('rollback');
      await other.query(remove, [athlete]);
      expect(await readRow(draft)).toBeUndefined();
    } finally {
      await other.end();
      await db.query('alter table pilot.athletes enable trigger pilot_behaviour_observations_drafts_follow_athlete');
    }
  });

  test('the purge keeps every row under the token of the person\'s reports, with the four columns emptied', async () => {
    await addGap('gap-id-purged', PURGED);
    const theirDecision = await addDecision(PURGED);
    // This athlete's own limit rows, which the audit log names beside them.
    const limits = { ...LIMITS, heat_exposure_minutes_per_session: PURGED_LIMIT_ID, highest_allowed_stage: PURGED_STAGE_ID };
    const first = await ask({ athlete_id: PURGED, gap_id: 'gap-id-purged', limit_rows: limits });
    const accepted = (await insertRow(acceptedRow(first, { athlete_id: PURGED, decision_id: theirDecision, limit_rows: limits }))).row_id as string;
    const energy = await ask({ athlete_id: PURGED, target_kind: 'energy', behaviour_key: null, gap_id: null, limit_rows: limits });
    const closed = (await insertRow(closedRow(energy, { athlete_id: PURGED }))).row_id as string;
    const alone = await ask({ athlete_id: PURGED, gap_id: null, limit_rows: limits });
    const mine = [first, accepted, energy, closed, alone];
    // The same athlete id in another gym, not deleted: not this purge's.
    await addAthlete(PURGED, OTHER_ORG);
    const far = await ask({ organization_id: OTHER_ORG, athlete_id: PURGED, created_by_account_id: OTHER_GYM_COACH, gap_id: null,
      harder_lineage: null, harder_version: null, harder_level: null });
    const untouched = await readRow(far);
    // A behaviour report, whose token the lists must share, and the audit log's row for a limit, as athleteMinorLimits.ts writes it.
    await db.query(
      `insert into pilot.behaviour_observations
         (organization_id, observation_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint,
          fatigue_context, polarity, attribution_target, attribution_certainty, source_type, source_quality, interpretation,
          observer_account_id, author_role, note, observed_at)
       values ($1, gen_random_uuid(), $2, $3, 'ep:' || gen_random_uuid(), 'day:2026-01-05', 'context:film_study', 'controlled', 'unknown',
               'occurrence', 'unresolved', 'uncertain', 'coach_tag', 'moderate', 'human_observed', $4, 'coach', '', '2026-01-05T18:00:00Z')`,
      [ORG, PURGED, KEY, COACH],
    );
    await db.query(
      `insert into pilot.audit_events (event_type, organization_id, entity_type, entity_id, details)
       values ('create', $1, 'athlete_minor_limit', $2, jsonb_build_object('athlete_id', $3::text))`, [ORG, PURGED_LIMIT_ID, PURGED],
    );
    const before = await Promise.all(mine.map(readRow));
    await db.query(`update pilot.athletes set active_flag = false, deleted_at = now() - interval '3 years' where organization_id = $1 and athlete_id = $2`, [ORG, PURGED]);

    // How many of this gym's rows the audit log ties to the person by a limit row id.
    const tied = async () => (await db.query<{ n: number }>(
      `select count(*)::int as n from pilot.improvement_drafts d join pilot.audit_events a
          on a.entity_type = 'athlete_minor_limit' and d.limit_rows @> jsonb_build_object('heat_exposure_minutes_per_session', a.entity_id)
        where a.details->>'athlete_id' = $1 and d.organization_id = $2`, [PURGED, ORG])).rows[0].n;
    expect(await tied()).toBe(4);

    const dry = await runCleanup(false);
    expect(dry).toEqual(expect.objectContaining({ event: 'retention.cleanup.dry-run', would_deidentify_improvement_drafts: 5 }));
    expect((await readRow(first))?.athlete_id).toBe(PURGED);

    const done = await runCleanup(true);
    expect(done).toEqual(expect.objectContaining({ event: 'retention.cleanup.completed', improvement_drafts_deidentified: 5 }));
    expect((await db.query('select 1 from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, PURGED])).rows).toEqual([]);

    const report = await db.query('select athlete_id from pilot.behaviour_observations where organization_id = $1 and behaviour_key = $2 and athlete_id like $3', [ORG, KEY, 'anon_%']);
    const token = report.rows[0]?.athlete_id;
    expect(token).toMatch(/^anon_[0-9a-f-]{36}$/);
    const after = await Promise.all(mine.map(readRow));
    const days = await Promise.all(before.map((row) => dayOf(row?.created_at)));
    after.forEach((row, i) => expect(row).toEqual({
      ...before[i], athlete_id: token, limit_rows: null, request_key: null, gap_id: null, decision_id: null, deidentified_at: expect.any(Date),
      created_at: days[i],
    }));
    after.forEach((row, i) => expect(row?.created_at).not.toEqual(before[i]?.created_at));
    const { rows } = await db.query(
      `select 1 from pilot.improvement_drafts t where t.organization_id = $1 and to_jsonb(t)::text like any ($2::text[])`,
      [ORG, [`%"${PURGED}"%`, `%${PURGED_LIMIT_ID}%`, `%${PURGED_STAGE_ID}%`, '%gap-id-purged%', `%${theirDecision}%`]],
    );
    expect(rows).toEqual([]);
    expect(await tied()).toBe(0);
    expect(await readRow(far)).toEqual(untouched);

    // Once only, and nothing is added to a purged list.
    expect(await refusal(setRow(first, `athlete_id = 'anon_00000000-0000-4000-8000-000000000002', deidentified_at = now()`)))
      .toEqual(refused('pilot_improvement_drafts_append_only'));
    expect(await refusal(insertRow(closedRow(alone, { athlete_id: token })))).toEqual(refused('pilot_improvement_drafts_live_athlete'));
  });

  test('the purge waits for an outcome being written, then takes it under the same token', async () => {
    const athlete = 'ath-id-purge-race';
    await addAthlete(athlete);
    const draft = await ask({ athlete_id: athlete, gap_id: null });
    const writer = await connect();
    try {
      await writer.query('begin');
      const outcome = (await insertRow(closedRow(draft, { athlete_id: athlete }), writer)).row_id as string;
      // Deleted long ago, as far as the purge can tell; the writer's lock on the athlete row does not stop this.
      await db.query(`update pilot.athletes set active_flag = false, deleted_at = now() - interval '3 years' where athlete_id = $1`, [athlete]);
      const purge = runCleanup(true);
      expect(await someoneWaits([await pidOf(writer), await pidOf(db)])).toBe(true);
      await writer.query('commit');
      expect(await purge).toEqual(expect.objectContaining({ event: 'retention.cleanup.completed', improvement_drafts_deidentified: 2 }));
      const [first, second] = [await readRow(draft), await readRow(outcome)];
      expect(first?.athlete_id).toMatch(/^anon_/);
      expect(second?.athlete_id).toBe(first?.athlete_id);
      expect(second?.deidentified_at).toEqual(expect.any(Date));
    } finally {
      await writer.end();
    }
  });

  test('after the purge no maker and day lead from a list through the decision log to the athlete', async () => {
    const athlete = 'ath-id-timed';
    const neighbour = 'ath-id-timed-2';
    await addAthlete(athlete);
    await addAthlete(neighbour);
    await addAthlete(athlete, OTHER_ORG);
    const draft = await ask({ athlete_id: athlete, gap_id: null });
    // Every entry is written at the list's own time, so the join by day holds whenever the test runs.
    const at = (await db.query('select created_at from pilot.improvement_drafts where row_id = $1', [draft])).rows[0].created_at;
    // A status row, as shadowMedicalStatus.ts writes it; and a decision log entry, as the writers write theirs.
    const statusOf = async (who: string, org = ORG, by = COACH) => (await db.query<{ id: string }>(
      `insert into pilot.shadow_medical_administrative_status (organization_id, athlete_id, status, set_by_account_id, set_by_role)
       values ($1, $2, 'cleared', $3, 'coach') returning status_id::text as id`, [org, who, by])).rows[0].id;
    const entry = (org: string, kind: string, id: string, by: string, state: Record<string, unknown>) => db.query(
      `insert into pilot.shadow_audit_entries (organization_id, entity_type, entity_id, action, actor_account_id, actor_role, after_state, created_at)
       values ($1, $2, $3, 'fixture', $4, 'coach', $5::jsonb, $6)`, [org, kind, id, by, JSON.stringify(state), at]);
    const onFile = (id: string | null) => ({ medicalStatusOnFile: id ? 'cleared' : null, medicalStatusId: id, medicalStatusExpiresAt: null });
    // A recommendation row, and the audit_events rows that name the athlete under a limit's and an observation's id
    // (athleteMinorLimits.ts, athleteBodyMass.ts#bodyMassCorrectionAuditEvent).
    const recommendationOf = async (who: string) => (await db.query<{ id: string }>(
      `insert into pilot.shadow_recommendations (organization_id, athlete_id, recommendation_text, expected_outcome, created_by_account_id, expires_at)
       values ($1, $2, 'Fixture text', 'Fixture outcome', $3, now() + interval '72 hours') returning recommendation_id::text as id`,
      [ORG, who, COACH])).rows[0].id;
    const named = (kind: string, id: string, who: string, details: Record<string, unknown> = {}) => db.query(
      `insert into pilot.audit_events (event_type, actor_account_id, actor_role, organization_id, entity_type, entity_id, details)
       values ('create', $1, 'coach', $2, $3, $4, $5::jsonb)`, [COACH, ORG, kind, id, JSON.stringify({ athlete_id: who, ...details })]);
    // A saved SHADOW draft's entry, shaped as shadowCoachRecommendation.ts writes it.
    const f2 = (limit: string, observation: string) => ({
      draftId: randomUUID(), generatedBy: 'SHADOW', modelUsed: 'fixture-model', requestedByAccountId: COACH,
      sourceFormulaResultId: randomUUID(), sourceComputedAt: '2026-12-01T10:00:00.000Z', inputObservationIds: [observation],
      citations: [{ chunkId: 'chunk-fixture', sourceTitle: 'Fixture', documentName: 'fixture.md', contentHash: 'hash-fixture' }],
      coachSetLimitIds: [limit], limitsFingerprint: `fingerprint-of-${limit}`, semanticSupportVerified: false,
    });

    const status = await statusOf(athlete);
    // A status row with no entry of its own, found from the row; and an entry whose row is not there, found from the entry.
    const unentered = await statusOf(athlete);
    const rowless = randomUUID();
    await entry(ORG, 'medical_status', status, COACH, { status: 'cleared', athleteId: athlete, expiresAt: null });
    await entry(ORG, 'medical_status', rowless, COACH, { status: 'pending', athleteId: athlete, expiresAt: null });
    await entry(ORG, 'recommendation', randomUUID(), COACH, { status: 'provisional', expiresAt: null, ...onFile(unentered) });
    await entry(ORG, 'recommendation', randomUUID(), COACH, { status: 'accepted', ...onFile(rowless) });
    // A draft saved before any status was on file, found from its recommendation row; and an entry of any kind naming them.
    const [limit, observation, recommendation] = [randomUUID(), randomUUID(), await recommendationOf(athlete)];
    await named('athlete_minor_limit', limit, athlete, { limit_type: 'heat_exposure_minutes_per_session', cleared: false });
    await named('athlete_body_mass', observation, athlete, { supersedes_observation_id: randomUUID() });
    await entry(ORG, 'recommendation', recommendation, COACH, { status: 'provisional', expiresAt: null, ...onFile(null), f2: f2(limit, observation) });
    await entry(ORG, 'near_miss', randomUUID(), COACH, { severity: 'low', decisionId: null, athleteId: athlete });
    // The athlete's entries with nothing in them to take out (an entry from before the status spread), or an f2 that
    // is not an object: the first is not changed or counted, the second loses its status id and keeps its f2.
    await entry(ORG, 'recommendation', recommendation, COACH, { status: 'expired', expiresAt: null });
    await entry(ORG, 'recommendation', randomUUID(), COACH, { status: 'provisional', ...onFile(unentered), f2: ['not an object'] });
    // Not the purged athlete's: a neighbour's in the same gym, and the other gym's under the same athlete id and ids.
    const theirs = await statusOf(neighbour);
    const [theirLimit, theirObservation] = [randomUUID(), randomUUID()];
    await named('athlete_minor_limit', theirLimit, neighbour);
    await named('athlete_body_mass', theirObservation, neighbour);
    await entry(ORG, 'medical_status', theirs, COACH, { status: 'cleared', athleteId: neighbour, expiresAt: null });
    await entry(ORG, 'decision', randomUUID(), COACH, { recommendationId: null, status: 'recorded', ...onFile(theirs) });
    await entry(ORG, 'recommendation', await recommendationOf(neighbour), COACH,
      { status: 'provisional', expiresAt: null, ...onFile(theirs), f2: f2(theirLimit, theirObservation) });
    const far = await statusOf(athlete, OTHER_ORG, OTHER_GYM_COACH);
    await entry(OTHER_ORG, 'medical_status', far, OTHER_GYM_COACH, { status: 'cleared', athleteId: athlete, expiresAt: null });
    await entry(OTHER_ORG, 'decision', randomUUID(), OTHER_GYM_COACH, { recommendationId: null, status: 'recorded', ...onFile(far) });
    await entry(OTHER_ORG, 'recommendation', randomUUID(), OTHER_GYM_COACH, { status: 'provisional', ...onFile(status) });
    await entry(OTHER_ORG, 'recommendation', recommendation, OTHER_GYM_COACH, { status: 'provisional', ...onFile(null), f2: f2(limit, observation) });
    await entry(ORG, 'recommendation', randomUUID(), COACH, { status: 'provisional', ...onFile(far) });
    // The decision, its entry (shadowDecisions.ts) and the acceptance in one transaction, by one maker on one day.
    await db.query('begin');
    const theirDecision = await addDecision(athlete);
    await entry(ORG, 'decision', theirDecision, COACH, { recommendationId: null, status: 'recorded', ...onFile(status) });
    await insertRow(acceptedRow(draft, { athlete_id: athlete, decision_id: theirDecision }));
    await db.query('commit');
    // From a list's maker and day to an entry of that maker and day, then to an athlete: by the status entry it names,
    // or by the audit_events row a limit or observation id in it names.
    const joined = async (where: string) => (await db.query<{ athlete: string }>(
      `with reached as (
         select a.* from pilot.improvement_drafts d
           join pilot.shadow_audit_entries a on a.organization_id = d.organization_id and a.entity_type in ('decision', 'recommendation')
                                            and a.actor_account_id = d.created_by_account_id
                                            and date_trunc('day', a.created_at) = date_trunc('day', d.created_at)
          where d.organization_id = $1 and ${where}
       )
       select m.after_state->>'athleteId' as athlete from reached a
         join pilot.shadow_audit_entries m on m.organization_id = a.organization_id and m.entity_type = 'medical_status'
                                          and m.entity_id = a.after_state->>'medicalStatusId'
       union
       select v.details->>'athlete_id' from reached a
         join pilot.audit_events v on v.organization_id = a.organization_id
          and ((v.entity_type = 'athlete_minor_limit' and a.after_state->'f2'->'coachSetLimitIds' ? v.entity_id)
            or (v.entity_type = 'athlete_body_mass' and a.after_state->'f2'->'inputObservationIds' ? v.entity_id))`,
      [ORG])).rows.map((row) => row.athlete).sort();
    const paths = async (where: string) => (await db.query<{ n: number }>(
      `select count(*)::int as n from pilot.improvement_drafts d
         join pilot.shadow_audit_entries a on a.organization_id = d.organization_id and a.actor_account_id = d.created_by_account_id
         join pilot.audit_events v on v.organization_id = a.organization_id and v.details->>'athlete_id' = $2
          and (a.after_state->'f2'->'coachSetLimitIds' ? v.entity_id or a.after_state->'f2'->'inputObservationIds' ? v.entity_id)
        where d.organization_id = $1 and ${where}`, [ORG, athlete])).rows[0].n;
    expect(await joined(`d.draft_id = '${draft}'`)).toEqual([athlete, neighbour]);
    // Both of the draft entry's ids lead there, from both of the list's rows.
    expect(await paths(`d.draft_id = '${draft}'`)).toBe(4);
    const entries = async () => new Map((await db.query<{ id: string; row: Row }>(
      'select audit_entry_id::text as id, to_jsonb(a) as row from pilot.shadow_audit_entries a')).rows.map(({ id, row }) => [id, row]));
    const before = await entries();
    const legal = async () => (await db.query('select to_jsonb(v) as row from pilot.audit_events v where v.entity_id = any($1::text[]) order by v.entity_id',
      [[limit, observation, theirLimit, theirObservation]])).rows;
    const legalBefore = await legal();
    expect(legalBefore).toHaveLength(4);

    await db.query(`update pilot.athletes set active_flag = false, deleted_at = now() - interval '3 years' where organization_id = $1 and athlete_id = $2`, [ORG, athlete]);
    const dry = await runCleanup(false);
    expect(dry).toEqual(expect.objectContaining({ event: 'retention.cleanup.dry-run', would_deidentify_shadow_audit_entries: 8 }));
    expect(await entries()).toEqual(before);
    expect(await runCleanup(true)).toEqual(expect.objectContaining({
      event: 'retention.cleanup.completed', improvement_drafts_deidentified: 2, shadow_audit_entries_deidentified: 8,
    }));
    expect((await readRow(draft))?.athlete_id).toMatch(/^anon_/);
    // The list's maker and day still reach the neighbour's entries, and nothing of the purged athlete's.
    expect(await joined('d.deidentified_at is not null')).toEqual([neighbour]);
    expect(await paths('d.deidentified_at is not null')).toBe(0);
    const { rows } = await db.query(
      `select 1 from pilot.shadow_audit_entries a where a.organization_id = $1
          and (to_jsonb(a)::text like $2 or a.after_state::text like any ($3::text[]))`,
      [ORG, `%"${athlete}"%`, [status, unentered, rowless, limit, observation, `fingerprint-of-${limit}`].map((id) => `%${id}%`)],
    );
    expect(rows).toEqual([]);
    // The legal record is as it was.
    expect(await legal()).toEqual(legalBefore);
    // Each entry of the athlete's loses those keys and keeps the rest, and their decision's entry takes a fresh id;
    // every other entry is as it was.
    const links = (kind: unknown) => ['athleteId', 'medicalStatusId', 'decisionId',
      ...(kind === 'medical_status' ? ['status', 'expiresAt'] : ['recommendation', 'decision'].includes(kind as string) ? ['medicalStatusOnFile', 'medicalStatusExpiresAt'] : [])];
    const draftLinks = ['draftId', 'sourceFormulaResultId', 'inputObservationIds', 'citations', 'coachSetLimitIds', 'limitsFingerprint'];
    const without = (state: Record<string, unknown>, names: string[]) => Object.fromEntries(Object.entries(state).filter(([name]) => !names.includes(name)));
    const after = await entries();
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    let changed = 0;
    for (const [id, row] of before) {
      const state = row.after_state as Record<string, unknown>;
      const theAthletes = row.organization_id === ORG
        && (state.athleteId === athlete || [status, unentered, rowless].includes(state.medicalStatusId as string)
          || (row.entity_type === 'recommendation' && row.entity_id === recommendation));
      const kept = without(state, links(row.entity_type));
      if (state.f2 && !Array.isArray(state.f2)) kept.f2 = without(state.f2 as Record<string, unknown>, draftLinks);
      const got = { ...after.get(id) };
      if (row.entity_type === 'decision' && row.entity_id === theirDecision) {
        expect(got.entity_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        expect(got.entity_id).not.toBe(theirDecision);
        got.entity_id = row.entity_id;
      }
      expect(got).toEqual(theAthletes ? { ...row, after_state: kept } : row);
      if (theAthletes && JSON.stringify(kept) !== JSON.stringify(state)) changed += 1;
    }
    expect(changed).toBe(8);
  });

  test('an entry the athlete wrote as an athlete goes from the decision log, in the purged gym only', async () => {
    const athlete = 'ath-id-own-entry';
    const neighbour = 'ath-id-own-entry-2';
    const [login, theirLogin] = ['acct-id-own-entry', 'acct-id-own-entry-2'];
    await addAthlete(athlete);
    await addAthlete(neighbour);
    for (const [account, who] of [[login, athlete], [theirLogin, neighbour]]) {
      await db.query(`insert into pilot.accounts (account_id, role, organization_id, athlete_id, auth_provider) values ($1, 'athlete', $2, $3, 'microsoft')`,
        [account, ORG, who]);
    }
    const entry = async (org: string, kind: string, by: string, role: string, state: Record<string, unknown>) => (await db.query<{ id: string }>(
      `insert into pilot.shadow_audit_entries (organization_id, entity_type, entity_id, action, actor_account_id, actor_role, after_state)
       values ($1, $2, $3, 'fixture', $4, $5, $6::jsonb) returning audit_entry_id::text as id`,
      [org, kind, randomUUID(), by, role, JSON.stringify(state)])).rows[0].id;
    // A pain report's near miss, flagged under the athlete's own login (painReportAlert.ts); the same login's entry
    // as staff; its entry in another gym; and the neighbour's own.
    const own = await entry(ORG, 'near_miss', login, 'athlete', { severity: 'high', decisionId: null });
    const asStaff = await entry(ORG, 'near_miss', login, 'coach', { severity: 'low', decisionId: null });
    const elsewhere = await entry(OTHER_ORG, 'near_miss', login, 'athlete', { severity: 'high', decisionId: null });
    const theirs = await entry(ORG, 'near_miss', theirLogin, 'athlete', { severity: 'high', decisionId: null });
    const entries = async () => new Map((await db.query<{ id: string; row: Row }>(
      'select audit_entry_id::text as id, to_jsonb(a) as row from pilot.shadow_audit_entries a')).rows.map(({ id, row }) => [id, row]));
    const before = await entries();
    // The record that stays: a sign-in row ties the login to the athlete (app/api/pilot/auth/login/route.ts).
    await db.query(
      `insert into pilot.audit_events (event_type, actor_account_id, actor_role, organization_id, entity_type, entity_id, details)
       values ('login', $1, 'athlete', $2, 'account', $1, $3::jsonb)`, [login, ORG, JSON.stringify({ athlete_id: athlete })]);
    const signIn = async () => (await db.query(`select to_jsonb(v) - 'created_at' as row from pilot.audit_events v where entity_id = $1`, [login])).rows;
    const signedIn = await signIn();
    expect(signedIn).toHaveLength(1);

    await db.query(`update pilot.athletes set active_flag = false, deleted_at = now() - interval '3 years' where organization_id = $1 and athlete_id = $2`, [ORG, athlete]);
    expect(await runCleanup(false)).toEqual(expect.objectContaining({ event: 'retention.cleanup.dry-run', would_delete_shadow_audit_entries: 1 }));
    expect(await entries()).toEqual(before);
    expect(await runCleanup(true)).toEqual(expect.objectContaining({ event: 'retention.cleanup.completed', shadow_audit_entries_deleted: 1 }));
    // The login outlives the purge, and only its entry as the athlete in this gym is gone.
    expect((await db.query('select 1 from pilot.accounts where account_id = $1', [login])).rows).toHaveLength(1);
    const after = await entries();
    expect(after.has(own)).toBe(false);
    for (const id of [asStaff, elsewhere, theirs]) expect(after.get(id)).toEqual(before.get(id));
    expect([...after.keys()].sort()).toEqual([...before.keys()].filter((id) => id !== own).sort());
    expect(await signIn()).toEqual(signedIn);
  });

  test('no decision id or citation left in the decision log leads to the athlete, in the purged gym only', async () => {
    const athlete = 'ath-id-decided';
    // Not 'ath-id-decided-2': the text check below reads the athlete's id anywhere in an entry.
    const neighbour = 'ath-id-neighbour-decided';
    await addAthlete(athlete);
    await addAthlete(neighbour);
    await addAthlete(athlete, OTHER_ORG);
    // A name of the athlete's own, which a document filed for them can carry.
    await db.query(`update pilot.athletes set full_name = 'Fixture Decided' where organization_id = $1 and athlete_id = $2`, [ORG, athlete]);
    const entry = async (org: string, kind: string, id: string, by: string, state: unknown) => (await db.query<{ id: string }>(
      `insert into pilot.shadow_audit_entries (organization_id, entity_type, entity_id, action, actor_account_id, actor_role, after_state)
       values ($1, $2, $3, 'fixture', $4, 'coach', $5::jsonb) returning audit_entry_id::text as id`,
      [org, kind, id, by, state === null ? null : JSON.stringify(state)])).rows[0].id;
    const onFile = { medicalStatusOnFile: null, medicalStatusId: null, medicalStatusExpiresAt: null };
    // A decision with its entry (shadowDecisions.ts; no status on file, so only its id finds it), its outcome's
    // (shadowDecisionOutcomes.ts) and a staff near miss naming it (shadowNearMisses.ts); and the intervention record's
    // audit_events row that puts the decision beside the athlete (intervention-executions/route.ts).
    const decided = async (who: string, org = ORG) => {
      const by = org === ORG ? COACH : OTHER_GYM_COACH;
      const decision = await addDecision(who, org, by);
      await db.query(
        `insert into pilot.audit_events (event_type, actor_account_id, actor_role, organization_id, entity_type, entity_id, details)
         values ('create', $1, 'coach', $2, 'intervention_execution', $3, $4::jsonb)`,
        [by, org, randomUUID(), JSON.stringify({ protocol_id: 'protocol-fixture', protocol_version: 1, athlete_id: who, decision_id: decision })]);
      return { decision, ids: [
        await entry(org, 'decision', decision, by, { recommendationId: null, status: 'recorded', ...onFile }),
        await entry(org, 'outcome', randomUUID(), by, { decisionId: decision, matchState: 'matched' }),
        await entry(org, 'near_miss', randomUUID(), by, { severity: 'moderate', decisionId: decision }),
      ] };
    };
    // A document filed for an athlete, cited by a saved draft (shadowCoachRecommendation.ts searches with scope
    // 'subject'). Held, as a citation that outlives the athlete holds it (the library purge, F-079), so its chunk still
    // names the athlete after the purge.
    const source = 'src-decided';
    await db.query(
      `insert into pilot.shadow_library_sources (source_id, organization_id, title, source_type, authority_tier, rights_status)
       values ($1, $2, 'Coach observations', 'peer_reviewed', 1, 'ppbf_owned')`, [source, ORG]);
    const filed = async (who: string, name: string) => {
      const [document, chunk, bundle] = [`doc-${who}`, `doc-${who}-c0`, randomUUID()];
      await db.query(
        `insert into pilot.shadow_library_documents (document_id, source_id, organization_id, subject_id, document_name, created_by_account_id, created_by_role)
         values ($1, $2, $3, $4, $5, $6, 'coach')`, [document, source, ORG, who, name, COACH]);
      await db.query(
        `insert into pilot.shadow_library_chunks (chunk_id, document_id, source_id, organization_id, subject_id, ordinal, text_content, text_kind)
         values ($1, $2, $3, $4, $5, 0, 'Coach notes', 'full_text')`, [chunk, document, source, ORG, who]);
      await db.query(
        `insert into pilot.shadow_evidence_bundles (bundle_id, organization_id, account_id, subject_id, query_sha256, availability, item_count)
         values ($1, $2, $3, null, $4, 'available', 1)`, [bundle, ORG, COACH, 'a'.repeat(64)]);
      await db.query(
        `insert into pilot.shadow_evidence_items
           (evidence_id, bundle_id, organization_id, account_id, source_id, document_id, chunk_id, ordinal, excerpt_sha256, library_organization_id)
         values (gen_random_uuid(), $1, $2, $3, $4, $5, $6, 1, $7, $2)`, [bundle, ORG, COACH, source, document, chunk, 'b'.repeat(64)]);
      return { chunkId: chunk, sourceTitle: 'Coach observations', documentName: name, contentHash: `hash-of-${chunk}` };
    };
    const saved = async (who: string, citation: Record<string, unknown>) => entry(ORG, 'recommendation', (await db.query<{ id: string }>(
      `insert into pilot.shadow_recommendations (organization_id, athlete_id, recommendation_text, expected_outcome, created_by_account_id, expires_at)
       values ($1, $2, 'Fixture text', 'Fixture outcome', $3, now() + interval '72 hours') returning recommendation_id::text as id`,
      [ORG, who, COACH])).rows[0].id, COACH, { status: 'provisional', expiresAt: null, ...onFile, f2: {
      draftId: randomUUID(), generatedBy: 'SHADOW', modelUsed: 'fixture-model', requestedByAccountId: COACH, sourceFormulaResultId: randomUUID(),
      sourceComputedAt: '2026-12-01T10:00:00.000Z', inputObservationIds: [], citations: [citation], coachSetLimitIds: [],
      limitsFingerprint: 'fingerprint-fixture', semanticSupportVerified: false,
    } });

    const mine = await decided(athlete);
    // Their decisions' entries with nothing else to take out: one from before the status spread, one whose state is
    // not an object, and one with no state (SQL null). Each takes a fresh id and keeps its state, and is counted.
    const bare = [await addDecision(athlete), await addDecision(athlete), await addDecision(athlete)];
    const bareIds = [await entry(ORG, 'decision', bare[0], COACH, { recommendationId: null, status: 'recorded' }),
      await entry(ORG, 'decision', bare[1], COACH, ['not an object']), await entry(ORG, 'decision', bare[2], COACH, null)];
    await decided(neighbour);
    await decided(athlete, OTHER_ORG);
    // The other gym's entry naming this gym's decision is that gym's, and stays.
    await entry(OTHER_ORG, 'outcome', randomUUID(), OTHER_GYM_COACH, { decisionId: mine.decision, matchState: 'matched' });
    const citation = await filed(athlete, 'Fixture Decided - intake notes');
    const cited = await saved(athlete, citation);
    await saved(neighbour, await filed(neighbour, 'Neighbour intake notes'));
    const people = [athlete, neighbour];
    // From an entry to an athlete: by a decision id it holds, to the intervention row; by a chunk it cites, to the document.
    const byDecision = async () => (await db.query<{ athlete: string }>(
      `select v.details->>'athlete_id' as athlete from pilot.shadow_audit_entries a
         join pilot.audit_events v on v.organization_id = a.organization_id and v.entity_type = 'intervention_execution'
          and ((a.entity_type = 'decision' and v.details->>'decision_id' = a.entity_id) or v.details->>'decision_id' = a.after_state->>'decisionId')
        where a.organization_id = $1 and v.details->>'athlete_id' = any($2::text[])`, [ORG, people])).rows.map((row) => row.athlete).sort();
    const byCitation = async () => (await db.query<{ athlete: string }>(
      `select d.subject_id as athlete from pilot.shadow_audit_entries a
         cross join lateral jsonb_array_elements(case when jsonb_typeof(a.after_state->'f2'->'citations') = 'array'
                                                 then a.after_state->'f2'->'citations' else '[]'::jsonb end) c
         join pilot.shadow_library_chunks k on k.organization_id = a.organization_id and k.chunk_id = c->>'chunkId'
         join pilot.shadow_library_documents d on d.document_id = k.document_id
        where a.organization_id = $1 and d.subject_id = any($2::text[])`, [ORG, people])).rows.map((row) => row.athlete).sort();
    expect(await byDecision()).toEqual([athlete, athlete, athlete, neighbour, neighbour, neighbour]);
    expect(await byCitation()).toEqual([athlete, neighbour]);
    const entries = async () => new Map((await db.query<{ id: string; row: Row }>(
      'select audit_entry_id::text as id, to_jsonb(a) as row from pilot.shadow_audit_entries a')).rows.map(({ id, row }) => [id, row]));
    const before = await entries();
    const legal = async () => (await db.query(
      `select to_jsonb(v) as row from pilot.audit_events v where v.entity_type = 'intervention_execution' order by v.entity_id`)).rows;
    const legalBefore = await legal();
    expect(legalBefore).toHaveLength(3);

    await db.query(`update pilot.athletes set active_flag = false, deleted_at = now() - interval '3 years' where organization_id = $1 and athlete_id = $2`, [ORG, athlete]);
    expect(await runCleanup(false)).toEqual(expect.objectContaining({ event: 'retention.cleanup.dry-run', would_deidentify_shadow_audit_entries: 7 }));
    expect(await entries()).toEqual(before);
    expect(await runCleanup(true)).toEqual(expect.objectContaining({
      event: 'retention.cleanup.completed', shadow_audit_entries_deidentified: 7, subject_library_documents_held: 1,
    }));
    // The held chunk still names the athlete, and no entry leads to it, or to the athlete by a decision.
    expect((await db.query('select subject_id from pilot.shadow_library_chunks where chunk_id = $1', [citation.chunkId])).rows).toEqual([{ subject_id: athlete }]);
    expect(await byDecision()).toEqual([neighbour, neighbour, neighbour]);
    expect(await byCitation()).toEqual([neighbour]);
    const { rows } = await db.query(
      `select 1 from pilot.shadow_audit_entries a where a.organization_id = $1 and to_jsonb(a)::text like any ($2::text[])`,
      [ORG, [athlete, mine.decision, ...bare, 'Fixture Decided', citation.chunkId, citation.contentHash].map((text) => `%${text}%`)],
    );
    expect(rows).toEqual([]);
    expect(await legal()).toEqual(legalBefore);
    // The athlete's entries keep their rows and the rest of what they held, the decision's under a fresh id; every other
    // entry, the neighbour's and the other gym's among them, is as it was.
    const after = await entries();
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    const [decisionEntry, outcomeEntry, nearMissEntry] = mine.ids;
    const renamed = after.get(decisionEntry) as Row;
    expect(renamed.entity_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(renamed).toEqual({ ...before.get(decisionEntry), entity_id: renamed.entity_id,
      after_state: { recommendationId: null, status: 'recorded' } });
    expect(renamed.entity_id).not.toBe(mine.decision);
    bareIds.forEach((id, index) => {
      const got = after.get(id) as Row;
      expect(got.entity_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(got.entity_id).not.toBe(bare[index]);
      expect(got).toEqual({ ...before.get(id), entity_id: got.entity_id });
    });
    expect(after.get(outcomeEntry)).toEqual({ ...before.get(outcomeEntry), after_state: { matchState: 'matched' } });
    expect(after.get(nearMissEntry)).toEqual({ ...before.get(nearMissEntry), after_state: { severity: 'moderate' } });
    expect(after.get(cited)).toEqual({ ...before.get(cited), after_state: {
      status: 'provisional', expiresAt: null,
      f2: { generatedBy: 'SHADOW', modelUsed: 'fixture-model', requestedByAccountId: COACH, sourceComputedAt: '2026-12-01T10:00:00.000Z', semanticSupportVerified: false },
    } });
    for (const [id, row] of before) if (![...mine.ids, ...bareIds, cited].includes(id)) expect(after.get(id)).toEqual(row);
  });

  test('what the athlete\'s medical status was is kept nowhere: not in the decision log, not in the check its route writes, refused ones included', async () => {
    const [athlete, neighbour] = ['ath-id-medical', 'ath-id-beside'];
    for (const who of [athlete, neighbour]) await addAthlete(who);
    await addAthlete(athlete, OTHER_ORG);
    for (const [account, org] of [[COACH, ORG], [OTHER_GYM_COACH, OTHER_ORG]]) {
      await db.query(`insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method) values ($1, $2, $3, now() + interval '1 day', 'microsoft')`,
        [createHash('sha256').update(`session-${account}`).digest('hex'), account, org]);
    }
    process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionString(DB_NAME);
    process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
    const pilotDb = await import('./db');
    try {
      const { POST } = await import('@/app/api/pilot/shadow/medical-status/route');
      const { createProvisionalRecommendation } = await import('./shadowRecommendations');
      const { recordDecision } = await import('./shadowDecisions');
      // A coach sets a status as the Clearance Board does; then a recommendation and a decision are saved, which record it.
      const sets = async (by: string, athleteId: string, status: string, expiresAt: string, over: Row = {}) => (await POST(new NextRequest('http://localhost/api/pilot/shadow/medical-status', {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: `${PILOT_SESSION_COOKIE}=session-${by}` }, body: JSON.stringify({ athleteId, status, expiresAt, ...over }),
      }))).status;
      const saves = async (org: string, by: string, athleteId: string) => {
        const both = { organizationId: org, athleteId, expectedOutcome: 'Fixture outcome' };
        const { recommendation_id } = await createProvisionalRecommendation({ ...both, recommendationText: 'Fixture text', createdByAccountId: by, createdByRole: 'coach' });
        await recordDecision({ ...both, recommendationId: recommendation_id, decisionText: 'Fixture decision', decidedByAccountId: by, decidedByRole: 'coach' });
      };
      // Midday: the database prints a time in its own zone, and the day is the same one in all but the furthest east.
      const [wasUntil, until, refusedUntil] = ['2041-03-09T12:00:00.000Z', '2042-05-11T12:00:00.000Z', '2043-07-13T12:00:00.000Z'];
      const [theirs, far] = ['2044-09-15T12:00:00.000Z', '2045-11-17T12:00:00.000Z'];
      expect(await sets(COACH, athlete, 'cleared', wasUntil)).toBe(200);
      await saves(ORG, COACH, athlete);
      expect(await sets(COACH, athlete, 'not_cleared', until)).toBe(200);
      await saves(ORG, COACH, athlete);
      // A refused one writes its check and no status.
      const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
      expect(await sets(COACH, athlete, 'restricted', refusedUntil, { automationMode: 'automatic' })).not.toBe(200);
      quiet.mockRestore();
      // A neighbour's, and the other gym's athlete of the same id.
      expect(await sets(COACH, neighbour, 'not_cleared', theirs)).toBe(200);
      await saves(ORG, COACH, neighbour);
      expect(await sets(OTHER_GYM_COACH, athlete, 'restricted', far)).toBe(200);
      await saves(OTHER_ORG, OTHER_GYM_COACH, athlete);
      // A check of another kind that names the athlete, as intake/domain-upsert/route.ts writes it; and one of a status that names nobody.
      await db.query(
        `insert into pilot.shadow_authority_checks (organization_id, actor_account_id, actor_role, action, automation_mode, confidence_tier, allowed, reason, metadata)
         values ($1, $2, 'coach', 'intake.domain_upsert.athlete', 'manual', 'NOT_APPLICABLE', true, 'Fixture', $3::jsonb),
                ($1, $2, 'coach', 'shadow.chat', 'manual', 'NOT_APPLICABLE', true, 'Fixture', $3::jsonb),
                ($1, $2, 'coach', 'shadow.medical_administrative_status.set.pending', 'manual', 'NOT_APPLICABLE', true, 'Fixture', '{}')`,
        [ORG, COACH, JSON.stringify({ athlete_id: athlete })]);

      const { rows: tables } = await db.query<{ name: string }>(
        `select table_name as name from information_schema.tables where table_schema = 'pilot' and table_type = 'BASE TABLE' order by 1`);
      /** The tables that hold any of these words, in any row. */
      const holding = async (words: string[]) => {
        const found: string[] = [];
        for (const { name } of tables) {
          if ((await db.query(`select 1 from pilot.${name} t where to_jsonb(t)::text like any ($1::text[]) limit 1`, [words.map((word) => `%${word}%`)])).rows.length > 0) found.push(name);
        }
        return found;
      };
      const dates = [wasUntil, until, refusedUntil].map((at) => at.slice(0, 10));
      const held = ['shadow_audit_entries', 'shadow_authority_checks', 'shadow_medical_administrative_status'];
      expect(await holding(dates)).toEqual(held);
      const kept = async () => Object.fromEntries(await Promise.all([['checks', 'shadow_authority_checks', 'authority_check_id'], ['entries', 'shadow_audit_entries', 'audit_entry_id']].map(async ([as, table, id]) => [as,
        new Map((await db.query<{ id: string; row: Row }>(`select ${id}::text as id, to_jsonb(t) as row from pilot.${table} t order by t.${id}`)).rows.map(({ id: key, row }) => [key, row]))]))) as Record<'checks' | 'entries', Map<string, Row>>;
      const before = await kept();
      const isTheirCheck = (row: Row) => row.organization_id === ORG && (row.metadata as Row).athlete_id === athlete && (row.action as string).startsWith('shadow.medical_');
      const checks = [...before.checks].filter(([, row]) => isTheirCheck(row));
      expect(checks.map(([, row]) => [row.action, row.allowed])).toEqual([
        ['shadow.medical_administrative_status.set.cleared', true], ['shadow.medical_administrative_status.set.not_cleared', true], ['shadow.medical_administrative_status.set.restricted', false]]);

      await db.query(`update pilot.athletes set active_flag = false, deleted_at = now() - interval '3 years' where organization_id = $1 and athlete_id = $2`, [ORG, athlete]);
      expect(await runCleanup(false)).toEqual(expect.objectContaining({ event: 'retention.cleanup.dry-run', would_delete_medical_status_checks: 3, would_deidentify_shadow_audit_entries: 6 }));
      expect(await kept()).toEqual(before);
      expect(await runCleanup(true)).toEqual(expect.objectContaining({ event: 'retention.cleanup.completed', medical_status_checks_deleted: 3, shadow_audit_entries_deidentified: 6 }));

      expect(await holding(dates)).toEqual([]);
      const after = await kept();
      // Their three checks are gone, and every other one is as it was.
      expect(after.checks).toEqual(new Map([...before.checks].filter(([, row]) => !isTheirCheck(row))));
      // Each of their entries is still there, with no word of the status; a recommendation keeps its own status and end date.
      const changed = [...before.entries].filter(([id, row]) => JSON.stringify(after.entries.get(id)) !== JSON.stringify(row)).map(([id]) => after.entries.get(id) as Row);
      const byKind = (x: unknown[], y: unknown[]) => String(x[1]).localeCompare(String(y[1]));
      const words = { medical_status: {}, recommendation: { status: 'provisional', expiresAt: expect.any(String) }, decision: { recommendationId: expect.any(String), status: 'active' } };
      expect(changed.map((row) => [row.organization_id, row.entity_type, row.after_state]).sort(byKind)).toEqual(
        [...Object.entries(words), ...Object.entries(words)].map(([kind, state]) => [ORG, kind, state]).sort(byKind));
      expect([...after.entries.keys()]).toEqual([...before.entries.keys()]);
      expect(await holding([theirs.slice(0, 10)])).toEqual(held);
      expect(await holding([far.slice(0, 10)])).toEqual(held);
    } finally {
      await pilotDb.closePool();
    }
  });

  test('a gym is never deleted around a live athlete\'s list; with only purged lists left, they go with it', async () => {
    const gym = 'org-id-closing';
    const coach = 'acct-id-closing';
    const athlete = 'ath-id-closing';
    await db.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, 'Closing Gym', 'active')`, [gym]);
    await db.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`, [coach, gym]);
    await db.query('insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)', [coach, gym, 'coach']);
    await addAthlete(athlete, gym);
    const draft = await ask({
      organization_id: gym, athlete_id: athlete, created_by_account_id: coach, target_kind: 'energy', behaviour_key: null, gap_id: null,
      harder_lineage: null, harder_version: null, harder_level: null,
    });
    await insertRow(closedRow(draft, { organization_id: gym, athlete_id: athlete, created_by_account_id: coach }));
    expect((await refusal(db.query('delete from pilot.organizations where organization_id = $1', [gym]))).code).toBe('23503');
    expect((await db.query('select count(*)::int as n from pilot.improvement_drafts where organization_id = $1', [gym])).rows[0].n).toBe(2);
    // As the purge leaves it: the rows de-identified, then the athlete gone.
    await db.query('update pilot.athletes set deleted_at = now() where organization_id = $1', [gym]);
    await db.query(
      `update pilot.improvement_drafts set athlete_id = $2, limit_rows = null, request_key = null, gap_id = null, decision_id = null,
              created_at = date_trunc('day', created_at), deidentified_at = now() where organization_id = $1`, [gym, `anon_${randomUUID()}`],
    );
    await db.query('delete from pilot.athletes where organization_id = $1', [gym]);
    await db.query('delete from pilot.accounts where account_id = $1', [coach]);
    expect((await db.query('select count(*)::int as n from pilot.improvement_drafts where organization_id = $1', [gym])).rows[0].n).toBe(2);
    await db.query('delete from pilot.organizations where organization_id = $1', [gym]);
    expect((await db.query('select count(*)::int as n from pilot.improvement_drafts where organization_id = $1', [gym])).rows[0].n).toBe(0);
  });
});
