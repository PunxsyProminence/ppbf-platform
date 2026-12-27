// Real PostgreSQL proof of ALGO-POSE-SLICE-2 (issue #3005; docs/current/
// SHADOW_POSE_LINK_DESIGN.md section 5.3): the pose drafts' storage. The migration
// applies over itself and its runner finds every part ready, or names what is not;
// the tables hold exactly the columns the design names, and no body point; a draft
// is made only for a live athlete, from their own Film Study video, synthetic only;
// one draft per clip; five updates and nothing else; a tap is on an open draft's own
// chance and never the maker's; deleting an athlete outside the purge leaves nothing
// behind; and the purge, with a draft and both coaches' reports in place, keeps them
// under one token with the video id gone.
//
// Every id, name and hash is made up. Spins up the disposable local-only embedded
// Postgres the other suites use. It NEVER connects to production or staging.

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

import { REAR_GLOVE_CHIN_RULE } from './poseDrafts/rules';
import { PUBLIC_SURFACE_FORBIDDEN_TABLES } from './privacyTiers';

jest.setTimeout(180_000);

const SCRIPTS = path.resolve(__dirname, '../../../scripts');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_PATH = path.join(INFRA_DIR, 'pilot_slice_postgres_behaviour_drafts_migration.sql');
const DATA_DIR = path.join(os.tmpdir(), `ppbf-behaviour-drafts-pg-test-${Date.now()}`);
const DB_NAME = 'ppbf_test_behaviour_drafts';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-bd-1';
const OTHER_ORG = 'org-bd-2';
const ADMIN = 'acct-bd-admin';
const COACH_A = 'acct-bd-coach-a';
const COACH_B = 'acct-bd-coach-b';
const LEAVING_MAKER = 'acct-bd-leaving';
const LAPSED = 'acct-bd-lapsed';
const SWITCHED_OFF = 'acct-bd-off';
const REMOVED = 'acct-bd-removed';
const NOT_STAFF = 'acct-bd-athlete';
const OTHER_GYM_COACH = 'acct-bd-other';
const ATHLETE = 'ath-bd-1';
const OTHER_ATHLETE = 'ath-bd-2';
const DELETED = 'ath-bd-3';
const LEAVING = 'ath-bd-4';
const PURGED = 'ath-bd-5';
const KEY = 'bk_fixture_bd';
const OTHER_KEY = 'bk_fixture_bd_other';
const RETIRED_KEY = 'bk_fixture_bd_retired';
const CONTEXT = 'context:film_study';
const videoOf = (athlete: string) => `video-${athlete}`;

let port: number;
let server: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let runner: {
  applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
  MAX_REPORTS: number;
  applyMigrationWithRetry: (client: Client, sql: string, opts?: object) => Promise<number>;
  describeFailure: (error: unknown) => string;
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

let clipCounter = 0;
/** A made-up clip hash no other draft in this file uses. */
const freshClip = () => (clipCounter += 1).toString(16).padStart(64, '0');

type Row = Record<string, unknown>;

function draftRow(over: Row = {}): Row {
  const athlete = (over.athlete_id as string | undefined) ?? ATHLETE;
  return {
    organization_id: ORG, draft_id: randomUUID(), athlete_id: athlete, behaviour_key: KEY, video_session_id: videoOf(athlete),
    clip_sha256: freshClip(), rule: REAR_GLOVE_CHIN_RULE, model_name: 'fixture-model', model_sha256: 'b'.repeat(64),
    model_precision: 'fp32', model_runtime: 'fixture runtime 1.0', crop_from: 'truth', altered: [],
    ontology_version: 'boxing-ontology-0.5', run_file_sha256: 'c'.repeat(64), chances_from: 'generator', synthetic: true,
    filmed_on: '2026-01-05', task_context_key: CONTEXT, task_constraint: 'controlled', created_by_account_id: ADMIN,
    created_at: '2000-01-01T00:00:00Z', ...over,
  };
}

/** Inserts a row built as json, so any column can be set to anything. */
async function insertRow(table: string, row: Row, client: Client = db): Promise<void> {
  await client.query(`insert into pilot.${table} select * from jsonb_populate_record(null::pilot.${table}, $1::jsonb)`, [JSON.stringify(row)]);
}

const chanceRow = (draftId: string, chance: number, over: Row = {}): Row => ({
  organization_id: ORG, draft_id: draftId, chance, start_ms: chance * 100, middle_ms: chance * 100 + 10, end_ms: chance * 100 + 20,
  reading: 'shown', ...over,
});

/** A draft and its chances in one transaction, as the writer will make it. */
async function makeDraft(over: Row = {}, chances: Row[] = [{}, { reading: 'cannot_tell' }]): Promise<string> {
  const row = draftRow(over);
  await db.query('begin');
  try {
    await insertRow('behaviour_observations_drafts', row);
    for (const [i, chance] of chances.entries()) {
      await insertRow('behaviour_observations_draft_chances', chanceRow(row.draft_id as string, i + 1, { organization_id: row.organization_id, ...chance }));
    }
    await db.query('commit');
  } catch (error) {
    await db.query('rollback');
    throw error;
  }
  return row.draft_id as string;
}

function reportRow(over: Row = {}): Row {
  return {
    organization_id: ORG, observation_id: randomUUID(), athlete_id: ATHLETE, behaviour_key: KEY, episode_id: `ep:${randomUUID()}`,
    session_key: 'day:2026-01-05', task_context_key: CONTEXT, task_constraint: 'controlled', fatigue_context: 'unknown',
    polarity: 'occurrence', attribution_target: 'unresolved', attribution_certainty: 'uncertain', source_type: 'coach_tag',
    source_quality: 'moderate', interpretation: 'human_observed', observer_account_id: COACH_A, author_role: 'coach', note: '',
    observed_at: '2026-01-05T18:00:00Z', created_at: '2026-01-06T18:00:00Z', ...over,
  };
}
const tap = (draftId: string, over: Row = {}, client: Client = db) =>
  insertRow('behaviour_observations', reportRow({ draft_id: draftId, draft_chance: 1, ...over }), client);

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

const setDraft = (draftId: string, assignment: string, client: Client = db) =>
  client.query(`update pilot.behaviour_observations_drafts set ${assignment} where organization_id = $1 and draft_id = $2`, [ORG, draftId]);

async function readDraft(draftId: string): Promise<Row | undefined> {
  return (await db.query('select * from pilot.behaviour_observations_drafts where draft_id = $1', [draftId])).rows[0];
}

/** True once `pid` waits on a lock. */
async function waitsOnALock(pid: number): Promise<boolean> {
  for (let i = 0; i < 100; i += 1) {
    const { rows } = await db.query(`select wait_event_type = 'Lock' as waiting from pg_stat_activity where pid = $1`, [pid]);
    if (rows[0]?.waiting) return true;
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
        // The cleanup's own stand-in for the file store; no clip file exists, which counts as already gone.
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
    lines.on('line', (line) => { if (line.includes('EMBEDDED_PG_READY')) { lines.close(); resolve(); } });
    server.once('exit', (code) => reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderr}`)));
  });
  const admin = await connect('postgres');
  await admin.query(`create database ${DB_NAME}`);
  await admin.end();
  db = await connect();
  const helper = await nativeDynamicImport(pathToFileURL(path.join(SCRIPTS, 'lib/full-schema.mjs')).href);
  await (helper.applyFullSchema as (client: Client, opts: object) => Promise<unknown>)(db, { infraDir: INFRA_DIR });
  runner = (await nativeDynamicImport(
    pathToFileURL(path.join(SCRIPTS, 'pilot-apply-behaviour-drafts-migration.mjs')).href,
  )) as unknown as typeof runner;

  await db.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, 'Fixture Gym', 'active'), ($2, 'Other Fixture Gym', 'active')`, [ORG, OTHER_ORG],
  );
  for (const [account, role, org] of [
    [ADMIN, 'organization_admin', ORG], [COACH_A, 'coach', ORG], [COACH_B, 'coach', ORG],
    [LEAVING_MAKER, 'organization_admin', ORG], [LAPSED, 'coach', ORG], [OTHER_GYM_COACH, 'coach', OTHER_ORG],
    [SWITCHED_OFF, 'coach', ORG], [REMOVED, 'coach', ORG], [NOT_STAFF, 'athlete', ORG],
  ]) {
    await db.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [account, role, org]);
    await db.query(
      'insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, $4)',
      [account, org, role, account !== LAPSED],
    );
  }
  await db.query('update pilot.accounts set active_flag = false where account_id = $1', [SWITCHED_OFF]);
  await db.query('update pilot.accounts set deleted_at = now() where account_id = $1', [REMOVED]);
  // The last three are of the other gym: one of its own, and two that share an id with this gym's.
  for (const [athlete, org] of [[ATHLETE, ORG], [OTHER_ATHLETE, ORG], [DELETED, ORG], [LEAVING, ORG], [PURGED, ORG], ['ath-bd-far', OTHER_ORG],
    [ATHLETE, OTHER_ORG], [LEAVING, OTHER_ORG]]) {
    await db.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact,
                                   active_flag, coach_id, created_at, updated_at, deleted_at)
       values ($1, $2, 'Fixture Athlete', '1996-04-03', 'fixture', 'active', 'Fixture', true, $3, now(), now(), $4)`,
      [org, athlete, org === ORG ? COACH_A : OTHER_GYM_COACH, athlete === DELETED ? new Date() : null],
    );
    await insertVideo(org === ORG || athlete === 'ath-bd-far' ? videoOf(athlete) : `far-${videoOf(athlete)}`, org, athlete);
  }
  for (const key of [KEY, OTHER_KEY, RETIRED_KEY]) {
    await db.query(
      `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id)
       values ($1, $2, $3, 'SK-JAB-01', $4)`, [ORG, key, `Fixture ${key}`, COACH_A],
    );
  }
  await db.query(`update pilot.behaviour_keys set status = 'retired' where behaviour_key = $1`, [RETIRED_KEY]);
  await db.query(
    `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id)
     values ($1, $2, 'Fixture far', 'SK-JAB-01', $3)`, [OTHER_ORG, KEY, OTHER_GYM_COACH],
  );
  for (const [org, tag, by] of [[ORG, 'bd', COACH_A], [OTHER_ORG, 'far', OTHER_GYM_COACH]]) {
    await db.query(
      `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
       values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`, [org],
    );
    await db.query(
      `insert into pilot.drill_library
         (organization_id, drill_id, lineage_id, name, category, target_behavior, purpose, standard_setup, execution,
          what_good_looks_like, what_bad_looks_like, contact_level, skill_id)
       values ($1, 'drill-' || $2::text, 'lineage-' || $2::text, 'Jab return', 'technical', 'b', 'p', 's', 'e', 'g', 'bad', 'none', 'SK-JAB-01')`, [org, tag],
    );
    await db.query(
      `insert into pilot.session_scripts (organization_id, script_id, lineage_id, version, name, total_minutes, created_by_account_id)
       values ($1, 'scr-' || $2::text, 'scr-' || $2::text, 1, 'Plan', 10, $3)`, [org, tag, by],
    );
    await db.query(
      `insert into pilot.session_script_blocks
         (organization_id, block_id, script_id, block_order, start_offset_min, end_offset_min, block_label, what_to_say, block_kind, drill_id)
       values ($1, 'blk-' || $2::text, 'scr-' || $2::text, 1, 0, 10, 'Block', 'say', 'drill_round', 'drill-' || $2::text)`, [org, tag],
    );
  }
  // Teaching footage: a video with a take.
  await db.query(
    `insert into pilot.recording_sessions (recording_session_id, organization_id, created_by_account_id, training_context, join_code)
     values ('rec-bd-1', $1, $2, 'shadowboxing', 'FIXTURE1')`, [ORG, COACH_A],
  );
  await db.query(
    `insert into pilot.capture_takes (capture_take_id, recording_session_id, organization_id, take_number) values ('take-bd-1', 'rec-bd-1', $1, 1)`, [ORG],
  );
  await insertVideo('video-bd-teaching', ORG, ATHLETE);
  await db.query(`update pilot.video_sessions set recording_session_id = 'rec-bd-1', capture_take_id = 'take-bd-1' where video_session_id = 'video-bd-teaching'`);
});

async function insertVideo(id: string, org: string, athlete: string): Promise<void> {
  await db.query(
    `insert into pilot.video_sessions
       (video_session_id, organization_id, uploaded_by_account_id, athlete_id, title, blob_path, file_name, file_size_bytes, mime_type, status)
     values ($1, $2, $3, $4, 'Fixture clip', $1 || '/clip.mp4', 'clip.mp4', 1024, 'video/mp4', 'ready')`,
    [id, org, org === ORG ? COACH_A : OTHER_GYM_COACH, athlete],
  );
}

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

  test('the tables hold exactly the design\'s columns, and no body point', async () => {
    const columns = async (table: string) => (await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_schema = 'pilot' and table_name = $1 order by ordinal_position`, [table],
    )).rows.map((row) => row.column_name);
    expect(await columns('behaviour_observations_drafts')).toEqual([
      'organization_id', 'draft_id', 'athlete_id', 'behaviour_key', 'video_session_id', 'clip_sha256', 'rule', 'model_name',
      'model_sha256', 'model_precision', 'model_runtime', 'crop_from', 'altered', 'ontology_version', 'run_file_sha256',
      'chances_from', 'synthetic', 'filmed_on', 'task_context_key', 'task_constraint', 'created_by_account_id', 'created_at',
      'closed_at', 'stopped_at', 'withdrawn_at', 'deidentified_at',
    ]);
    expect(await columns('behaviour_observations_draft_chances')).toEqual([
      'organization_id', 'draft_id', 'chance', 'start_ms', 'middle_ms', 'end_ms', 'reading',
    ]);
    expect((await columns('behaviour_observations')).slice(-2)).toEqual(['draft_id', 'draft_chance']);
  });

  test('no foreign key on the athlete, the video or a report\'s draft', async () => {
    const { rows } = await db.query<{ from: string; to: string }>(
      `select conrelid::regclass::text as from, confrelid::regclass::text as to from pg_constraint
        where contype = 'f' and (conrelid in ('pilot.behaviour_observations_drafts'::regclass, 'pilot.behaviour_observations_draft_chances'::regclass)
              or confrelid = 'pilot.behaviour_observations_drafts'::regclass) order by 1, 2`,
    );
    expect(rows).toEqual([
      { from: 'pilot.behaviour_observations_draft_chances', to: 'pilot.behaviour_observations_drafts' },
      { from: 'pilot.behaviour_observations_drafts', to: 'pilot.accounts' },
      { from: 'pilot.behaviour_observations_drafts', to: 'pilot.behaviour_keys' },
      { from: 'pilot.behaviour_observations_drafts', to: 'pilot.organizations' },
    ]);
  });

  test('both tables are covered by the public-surface denylist, by name', () => {
    for (const table of ['pilot.behaviour_observations_drafts', 'pilot.behaviour_observations_draft_chances']) {
      expect(PUBLIC_SURFACE_FORBIDDEN_TABLES.some((entry) => table.includes(entry))).toBe(true);
    }
  });

  // Each drift is one the file, run again, does not put right by itself.
  test.each([
    ['a missing check', 'alter table pilot.behaviour_observations_drafts drop constraint pilot_behaviour_drafts_rule_check', 'drafts_keys'],
    ['a widened synthetic check', `alter table pilot.behaviour_observations_drafts drop constraint pilot_behaviour_drafts_synthetic_only_check,
        add constraint pilot_behaviour_drafts_synthetic_only_check check (synthetic is not null)`, 'drafts_keys, synthetic_only'],
    ['chances that do not go with their draft', `alter table pilot.behaviour_observations_draft_chances drop constraint pilot_behaviour_draft_chances_draft_fk,
        add constraint pilot_behaviour_draft_chances_draft_fk foreign key (organization_id, draft_id)
          references pilot.behaviour_observations_drafts(organization_id, draft_id)`, 'chances_keys'],
    ['a report pair check that holds nothing', `alter table pilot.behaviour_observations drop constraint pilot_behaviour_observations_draft_pair_check,
        add constraint pilot_behaviour_observations_draft_pair_check check (true)`, 'report_pair_check'],
    ['a key on a report\'s draft', `alter table pilot.behaviour_observations add constraint fixture_draft_fk foreign key (organization_id, draft_id)
        references pilot.behaviour_observations_drafts(organization_id, draft_id)`, 'report_draft_has_no_key'],
    ['a missing default', 'alter table pilot.behaviour_observations_drafts alter column draft_id drop default', 'drafts_columns'],
    ['another column', 'alter table pilot.behaviour_observations_draft_chances add column body_points jsonb', 'chances_columns'],
    ['a unique index of another shape', `drop index pilot.idx_behaviour_drafts_one_per_clip;
        create index idx_behaviour_drafts_one_per_clip on pilot.behaviour_observations_drafts(clip_sha256)`, 'one_per_clip_index'],
  ])('the runner refuses %s and applies nothing', async (_name, drift, named) => {
    await db.query('begin');
    try {
      await db.query(drift);
      // The runner's own BEGIN joins this transaction (a warning only); its ROLLBACK undoes the drift.
      const error = await runner.applyMigrationTransaction(db, migrationSql).then(() => null, (e: Error) => e);
      expect(error?.message).toBe(`BEHAVIOUR_DRAFTS_NOT_READY: ${named}`);
      expect(runner.describeFailure(error)).toBe(error?.message);
    } finally {
      await db.query('rollback');
    }
    await expect(runner.applyMigrationTransaction(db, migrationSql)).resolves.toBeUndefined();
  });

  test('refuses before learning-loop, in its own words, and never prints another error\'s text', async () => {
    await db.query('begin');
    await db.query('alter table pilot.behaviour_observations rename to behaviour_observations_away');
    const error = await db.query(migrationSql).then(() => null, (e: Error) => e);
    await db.query('rollback');
    expect(runner.describeFailure(error)).toBe(
      'BEHAVIOUR_DRAFTS_NOT_READY: pilot.behaviour_observations does not exist -- apply the learning-loop migration first',
    );
    expect(runner.describeFailure(Object.assign(new Error('host secret-host'), { code: '28P01' }))).toBe('BEHAVIOUR_DRAFTS_APPLY_FAILED (SQLSTATE 28P01)');
    expect(runner.describeFailure(new Error('host secret-host'))).toBe('BEHAVIOUR_DRAFTS_APPLY_FAILED (no SQLSTATE)');
  });

  // Waiting for one table while holding another would block sign-ins, or deadlock with an athlete's delete.
  const readerBlocks = ['pilot.behaviour_observations', 'pilot.behaviour_observations_drafts', 'pilot.behaviour_observations_draft_chances'];
  test.each([...readerBlocks, 'pilot.accounts', 'pilot.athletes', 'pilot.organizations', 'pilot.behaviour_keys'])(
    'a busy %s is not waited for: tried again, then refused with nothing applied', async (table) => {
      const holder = await connect();
      try {
        await holder.query('begin');
        await holder.query(`lock table ${table} in ${readerBlocks.includes(table) ? 'access share' : 'row exclusive'} mode`);
        const started = Date.now();
        const error = await runner.applyMigrationWithRetry(db, migrationSql, { attempts: 2, delayMs: () => 1 }).then(() => null, (e: Error) => e);
        expect(error?.message).toMatch(/^BEHAVIOUR_DRAFTS_LOCK_BUSY: a lock was still held after 2 attempts; nothing was applied/);
        expect(Date.now() - started).toBeLessThan(5_000);
      } finally {
        await holder.query('rollback');
        await holder.end();
      }
      expect(await runner.applyMigrationWithRetry(db, migrationSql)).toBe(1);
    },
  );
});

describe('the runner on a reports table larger than was timed', () => {
  const said: string[] = [];
  beforeEach(() => { said.length = 0; jest.spyOn(console, 'log').mockImplementation((line: string) => { said.push(line); }); });
  afterEach(() => { jest.restoreAllMocks(); });

  /** Applies through the runner on a client that keeps every statement it sends. */
  async function attempt(maxReports?: number) {
    const sent: string[] = [];
    const spy = { query: (text: string, params?: unknown[]) => { sent.push(text); return db.query(text, params); } } as unknown as Client;
    const error = await runner.applyMigrationWithRetry(spy, migrationSql, maxReports === undefined ? {} : { maxReports }).then(() => null, (e: Error) => e);
    return { error, applied: sent.includes(migrationSql) };
  }
  const setEstimate = (n: number) => db.query(`update pg_class set reltuples = $1 where oid = 'pilot.behaviour_observations'::regclass`, [n]);

  test('the limit is a million, the largest size timed', () => {
    expect(runner.MAX_REPORTS).toBe(1_000_000);
  });

  test('by PostgreSQL\'s estimate: over the limit is refused before the file is sent, at the limit it applies, and the estimate is logged', async () => {
    try {
      await setEstimate(1_000_001);
      const over = await attempt();
      expect(over.applied).toBe(false);
      expect(over.error?.message).toBe('BEHAVIOUR_DRAFTS_TABLE_TOO_LARGE: more than 1000000 behaviour reports, the most this was timed on; nothing was applied');
      expect(runner.describeFailure(over.error)).toBe(over.error?.message);
      expect(said).toEqual(['behaviour reports, estimated: 1000001']);
      await setEstimate(1_000_000);
      expect(await attempt()).toEqual({ error: null, applied: true });
    } finally {
      await setEstimate(-1);
    }
  });

  test('with no estimate yet, the rows are counted, one past the limit at most', async () => {
    await db.query('begin');
    for (let i = 0; i < 3; i += 1) await insertRow('behaviour_observations', reportRow());
    await db.query('commit');
    await setEstimate(-1);
    const { rows } = await db.query<{ n: number }>('select count(*)::int as n from pilot.behaviour_observations');
    expect(rows[0].n).toBeGreaterThanOrEqual(3);
    const over = await attempt(1);
    expect(over.applied).toBe(false);
    expect(over.error?.message).toMatch(/^BEHAVIOUR_DRAFTS_TABLE_TOO_LARGE: more than 1 behaviour reports/);
    expect(said).toEqual(['behaviour reports, counted (no estimate yet): 2']);
    expect(await attempt(rows[0].n)).toEqual({ error: null, applied: true });
  });
});

describe('making a draft', () => {
  test('is taken, with its chances, at the database\'s time', async () => {
    const id = await makeDraft({ altered: [2] });
    const row = await readDraft(id);
    expect(row).toEqual(expect.objectContaining({ altered: [2], closed_at: null, stopped_at: null, withdrawn_at: null, deidentified_at: null }));
    expect(Math.abs((row?.created_at as Date).getTime() - Date.now())).toBeLessThan(60_000);
  });

  test.each(['drill:lineage-bd', 'block:blk-bd', 'context:open_floor'])('is taken in the context %s', async (context) => {
    await expect(makeDraft({ task_context_key: context })).resolves.toEqual(expect.any(String));
  });

  test.each<[string, Row, string]>([
    ['a clip that is not synthetic', { synthetic: false }, 'pilot_behaviour_drafts_synthetic_only_check'],
    ['times marked by a coach', { chances_from: 'coach' }, 'pilot_behaviour_drafts_synthetic_only_check'],
    ['times found by a model', { chances_from: 'model' }, 'pilot_behaviour_drafts_synthetic_only_check'],
    ['an athlete of another gym', { athlete_id: 'ath-bd-far' }, 'pilot_behaviour_drafts_live_athlete'],
    ['a deleted athlete', { athlete_id: DELETED }, 'pilot_behaviour_drafts_live_athlete'],
    ['a purge token', { athlete_id: 'anon_00000000-0000-4000-8000-000000000001' }, 'pilot_behaviour_drafts_live_athlete'],
    ['a row already de-identified', { deidentified_at: '2026-01-01T00:00:00Z' }, 'pilot_behaviour_drafts_live_athlete'],
    ['another athlete\'s video', { video_session_id: videoOf(OTHER_ATHLETE) }, 'pilot_behaviour_drafts_film_study_video'],
    ['a video of another gym', { video_session_id: videoOf('ath-bd-far') }, 'pilot_behaviour_drafts_film_study_video'],
    ['a video of another gym, filed under the same athlete id', { video_session_id: `far-${videoOf(ATHLETE)}` }, 'pilot_behaviour_drafts_film_study_video'],
    ['no video', { video_session_id: null }, 'pilot_behaviour_drafts_film_study_video'],
    ['no clip hash', { clip_sha256: null }, 'pilot_behaviour_drafts_source_check'],
    ['no run file hash', { run_file_sha256: null }, 'pilot_behaviour_drafts_source_check'],
    ['teaching footage', { video_session_id: 'video-bd-teaching' }, 'pilot_behaviour_drafts_film_study_video'],
    ['no maker', { created_by_account_id: null }, 'pilot_behaviour_drafts_maker_of_this_gym'],
    ['a maker of another gym', { created_by_account_id: OTHER_GYM_COACH }, 'pilot_behaviour_drafts_maker_of_this_gym'],
    ['a maker whose seat lapsed', { created_by_account_id: LAPSED }, 'pilot_behaviour_drafts_maker_of_this_gym'],
    ['a maker whose account is switched off', { created_by_account_id: SWITCHED_OFF }, 'pilot_behaviour_drafts_maker_of_this_gym'],
    ['a maker whose account is deleted', { created_by_account_id: REMOVED }, 'pilot_behaviour_drafts_maker_of_this_gym'],
    ['a maker who is not staff', { created_by_account_id: NOT_STAFF }, 'pilot_behaviour_drafts_maker_of_this_gym'],
    ['a retired behaviour name', { behaviour_key: RETIRED_KEY }, 'pilot_behaviour_drafts_active_key'],
    ['another gym\'s drill', { task_context_key: 'drill:lineage-far' }, 'pilot_behaviour_drafts_context_of_this_gym'],
    ['another gym\'s block', { task_context_key: 'block:blk-far' }, 'pilot_behaviour_drafts_context_of_this_gym'],
    ['a context outside the fixed nine', { task_context_key: 'context:Fixture_free_text' }, 'pilot_behaviour_drafts_context_check'],
    ['an unknown task', { task_constraint: 'casual' }, 'pilot_behaviour_drafts_constraint_check'],
    ['a draft born closed', { closed_at: '2026-01-01T00:00:00Z' }, 'pilot_behaviour_drafts_born_open'],
    ['a draft born stopped', { stopped_at: '2026-01-01T00:00:00Z' }, 'pilot_behaviour_drafts_born_open'],
    ['a draft born withdrawn', { withdrawn_at: '2026-01-01T00:00:00Z' }, 'pilot_behaviour_drafts_born_open'],
    ['a clip hash that is not one', { clip_sha256: 'A'.repeat(64) }, 'pilot_behaviour_drafts_hashes_check'],
    ['a model hash that is not one', { model_sha256: 'b' }, 'pilot_behaviour_drafts_hashes_check'],
    ['a run file hash that is not one', { run_file_sha256: 'c' }, 'pilot_behaviour_drafts_hashes_check'],
    ['a rule with no version', { rule: 'rear-glove-chin' }, 'pilot_behaviour_drafts_rule_check'],
    ['a blank model name', { model_name: ' ' }, 'pilot_behaviour_drafts_model_check'],
    ['a blank runtime', { model_runtime: ' ' }, 'pilot_behaviour_drafts_model_check'],
    ['an unknown precision', { model_precision: 'int8' }, 'pilot_behaviour_drafts_model_check'],
    ['an unknown crop source', { crop_from: 'guess' }, 'pilot_behaviour_drafts_crop_check'],
    ['an altered chance 0', { altered: [0] }, 'pilot_behaviour_drafts_altered_check'],
    ['an altered chance null', { altered: [1, null] }, 'pilot_behaviour_drafts_altered_check'],
    ['an ontology that is not named', { ontology_version: '0.5' }, 'pilot_behaviour_drafts_ontology_check'],
  ])('is refused: %s', async (_name, over, constraint) => {
    expect(await refusal(makeDraft(over))).toEqual(refused(constraint));
  });

  test('one draft per gym, athlete, behaviour and clip, until it is withdrawn', async () => {
    const clip = freshClip();
    const first = await makeDraft({ clip_sha256: clip });
    const again = () => refusal(makeDraft({ clip_sha256: clip }));
    expect(await again()).toEqual(refused('idx_behaviour_drafts_one_per_clip', '23505'));
    expect(await refusal(makeDraft({ clip_sha256: clip, behaviour_key: OTHER_KEY }))).toEqual({});
    expect(await refusal(makeDraft({ clip_sha256: clip, athlete_id: OTHER_ATHLETE }))).toEqual({});
    await setDraft(first, 'withdrawn_at = now()');
    expect(await again()).toEqual({});
    expect(await again()).toEqual(refused('idx_behaviour_drafts_one_per_clip', '23505'));
  });

  test('a stopped or closed draft still holds its clip', async () => {
    for (const end of ['stopped_at = now()', 'closed_at = now()']) {
      const clip = freshClip();
      await setDraft(await makeDraft({ clip_sha256: clip }), end);
      expect(await refusal(makeDraft({ clip_sha256: clip }))).toEqual(refused('idx_behaviour_drafts_one_per_clip', '23505'));
    }
  });
});

describe('a draft\'s chances', () => {
  test.each<[string, Row, string]>([
    ['number 0', { chance: 0 }, 'pilot_behaviour_draft_chances_chance_check'],
    ['a middle before its start', { start_ms: 50, middle_ms: 40, end_ms: 60 }, 'pilot_behaviour_draft_chances_times_check'],
    ['an end before its middle', { start_ms: 10, middle_ms: 40, end_ms: 30 }, 'pilot_behaviour_draft_chances_times_check'],
    ['a time before the clip', { start_ms: -1 }, 'pilot_behaviour_draft_chances_times_check'],
    ['a reading outside the three', { reading: 'good' }, 'pilot_behaviour_draft_chances_reading_check'],
  ])('are refused: %s', async (_name, over, constraint) => {
    expect(await refusal(makeDraft({}, [over]))).toEqual(refused(constraint));
  });

  test('come with the draft, and are never added, changed or removed after', async () => {
    const id = await makeDraft();
    expect(await refusal(insertRow('behaviour_observations_draft_chances', chanceRow(id, 3)))).toEqual(refused('pilot_behaviour_draft_chances_with_draft'));
    expect(await refusal(insertRow('behaviour_observations_draft_chances', chanceRow(randomUUID(), 1)))).toEqual(refused('pilot_behaviour_draft_chances_with_draft'));
    expect(await refusal(db.query(`update pilot.behaviour_observations_draft_chances set reading = 'not_shown' where draft_id = $1`, [id])))
      .toEqual(refused('pilot_behaviour_draft_chances_append_only'));
    expect(await refusal(db.query('delete from pilot.behaviour_observations_draft_chances where draft_id = $1', [id])))
      .toEqual(refused('pilot_behaviour_draft_chances_no_delete'));
  });
});

describe('the five updates, and nothing else', () => {
  test('closing, stopping and withdrawing each stamp the database\'s time, once', async () => {
    for (const column of ['closed_at', 'stopped_at', 'withdrawn_at']) {
      const id = await makeDraft();
      await setDraft(id, `${column} = '9999-01-01T00:00:00Z'`);
      const at = (await readDraft(id))?.[column] as Date;
      expect(Math.abs(at.getTime() - Date.now())).toBeLessThan(60_000);
      for (const again of [`${column} = now()`, `${column} = null`]) {
        expect(await refusal(setDraft(id, again))).toEqual(refused('pilot_behaviour_drafts_append_only'));
      }
    }
  });

  test('the time is when the draft was taken, not when the transaction began', async () => {
    const id = await makeDraft();
    await db.query('begin');
    const began = (await db.query<{ at: Date }>('select now() as at, pg_sleep(0.05)')).rows[0].at;
    await setDraft(id, 'closed_at = now()');
    await db.query('commit');
    expect(((await readDraft(id))?.closed_at as Date).getTime()).toBeGreaterThan(began.getTime() + 40);
  });

  test('a stopped draft can still be closed or, untapped, withdrawn', async () => {
    for (const next of ['closed_at', 'withdrawn_at']) {
      const id = await makeDraft();
      await setDraft(id, 'stopped_at = now()');
      await setDraft(id, `${next} = now()`);
      expect((await readDraft(id))?.[next]).toBeInstanceOf(Date);
    }
  });

  test('a closed draft cannot be withdrawn or stopped; a withdrawn one cannot be closed or stopped', async () => {
    for (const [first, then] of [['closed_at', 'withdrawn_at'], ['closed_at', 'stopped_at'], ['withdrawn_at', 'closed_at'], ['withdrawn_at', 'stopped_at']]) {
      const id = await makeDraft();
      await setDraft(id, `${first} = now()`);
      expect(await refusal(setDraft(id, `${then} = now()`))).toEqual(refused('pilot_behaviour_drafts_append_only'));
    }
  });

  test('a draft with a tap cannot be withdrawn, open or stopped', async () => {
    const id = await makeDraft();
    await tap(id);
    expect(await refusal(setDraft(id, 'withdrawn_at = now()'))).toEqual(refused('pilot_behaviour_drafts_withdrawn_untapped'));
    await setDraft(id, 'stopped_at = now()');
    expect(await refusal(setDraft(id, 'withdrawn_at = now()'))).toEqual(refused('pilot_behaviour_drafts_withdrawn_untapped'));
  });

  test.each(['repeatable read', 'serializable'])('a withdrawal under %s, which could miss a tap, is refused', async (level) => {
    const id = await makeDraft();
    const other = await connect();
    try {
      await other.query(`begin isolation level ${level}`);
      await other.query('select 1 from pilot.organizations');
      await tap(id);
      expect(await refusal(setDraft(id, 'withdrawn_at = now()', other))).toEqual(refused('pilot_behaviour_drafts_withdrawn_read_committed'));
    } finally {
      await other.query('rollback');
      await other.end();
    }
  });

  test.each([
    'closed_at = now(), stopped_at = now()',
    `closed_at = now(), rule = 'other-1'`,
    `stopped_at = now(), rule = 'other-1'`,
    `withdrawn_at = now(), rule = 'other-1'`,
    `athlete_id = '${OTHER_ATHLETE}'`,
    `behaviour_key = '${OTHER_KEY}'`,
    `task_constraint = 'live'`,
    `task_context_key = 'context:open_floor'`,
    `clip_sha256 = repeat('d', 64)`,
    'altered = array[1]',
    'video_session_id = null',
    'clip_sha256 = null',
    'run_file_sha256 = null',
    'created_by_account_id = null',
    `athlete_id = 'anon_00000000-0000-4000-8000-000000000001', video_session_id = null, clip_sha256 = null, run_file_sha256 = null, deidentified_at = now()`,
  ])('refuses: %s', async (assignment) => {
    expect(await refusal(setDraft(await makeDraft(), assignment))).toEqual(refused('pilot_behaviour_drafts_append_only'));
  });

  test('is never deleted by hand', async () => {
    const id = await makeDraft();
    expect(await refusal(db.query('delete from pilot.behaviour_observations_drafts where draft_id = $1', [id]))).toEqual(refused('pilot_behaviour_drafts_no_delete'));
  });

  test('its maker\'s account can go, and only that changes', async () => {
    const id = await makeDraft({ created_by_account_id: LEAVING_MAKER });
    const before = await readDraft(id);
    await db.query('delete from pilot.accounts where account_id = $1', [LEAVING_MAKER]);
    expect(await readDraft(id)).toEqual({ ...before, created_by_account_id: null });
  });

  test('clearing the maker from inside a trigger, as the key does, moves nothing else', async () => {
    const id = await makeDraft();
    await db.query('begin');
    await db.query(`create table pilot.fixture_nudge (id int)`);
    await db.query(`create function pilot.fixture_nudge() returns trigger language plpgsql as $f$ begin
      update pilot.behaviour_observations_drafts set created_by_account_id = null, rule = 'other-1' where draft_id = '${id}'; return new; end $f$`);
    await db.query('create trigger t before insert on pilot.fixture_nudge for each row execute function pilot.fixture_nudge()');
    const outcome = await refusal(db.query('insert into pilot.fixture_nudge values (1)'));
    await db.query('rollback');
    expect(outcome).toEqual(refused('pilot_behaviour_drafts_append_only'));
  });
});

describe('a tap on a draft\'s chance', () => {
  test('two coaches may each report a chance, and a report with no draft is untouched', async () => {
    const id = await makeDraft();
    const episode = `ep:${randomUUID()}`;
    await tap(id, { episode_id: episode });
    await tap(id, { episode_id: episode, observer_account_id: COACH_B, polarity: 'counterexample' });
    expect(await refusal(insertRow('behaviour_observations', reportRow()))).toEqual({});
    const { rows } = await db.query('select draft_chance, count(*)::int as n from pilot.behaviour_observations where draft_id = $1 group by 1', [id]);
    expect(rows).toEqual([{ draft_chance: 1, n: 2 }]);
  });

  test.each<[string, Row, string]>([
    ['a chance the draft does not have', { draft_chance: 3 }, 'pilot_behaviour_observations_draft_chance'],
    ['another athlete', { athlete_id: OTHER_ATHLETE }, 'pilot_behaviour_observations_draft_chance'],
    ['another behaviour', { behaviour_key: OTHER_KEY }, 'pilot_behaviour_observations_draft_chance'],
    ['another context', { task_context_key: 'context:open_floor' }, 'pilot_behaviour_observations_draft_chance'],
    ['another task', { task_constraint: 'live' }, 'pilot_behaviour_observations_draft_chance'],
    ['a draft that is not there', { draft_id: '00000000-0000-4000-8000-000000000009' }, 'pilot_behaviour_observations_draft_chance'],
    ['a draft read from another gym', { organization_id: OTHER_ORG }, 'pilot_behaviour_observations_draft_chance'],
    ['a draft with no chance named', { draft_chance: null }, 'pilot_behaviour_observations_draft_chance'],
    ['a chance with no draft named', { draft_id: null }, 'pilot_behaviour_observations_draft_pair_check'],
    ['the draft\'s own maker', { observer_account_id: ADMIN, author_role: 'organization_admin' }, 'pilot_behaviour_observations_draft_not_maker'],
  ])('is refused: %s', async (_name, over, constraint) => {
    expect(await refusal(tap(await makeDraft(), over))).toEqual(refused(constraint));
  });

  test.each(['closed_at', 'stopped_at', 'withdrawn_at'])('is refused once the draft has %s', async (column) => {
    const id = await makeDraft();
    await setDraft(id, `${column} = now()`);
    expect(await refusal(tap(id))).toEqual(refused('pilot_behaviour_observations_draft_open'));
  });

  test('a report\'s draft and chance never change after', async () => {
    const id = await makeDraft();
    await tap(id);
    for (const assignment of ['draft_chance = 2', 'draft_id = null, draft_chance = null']) {
      expect(await refusal(db.query(`update pilot.behaviour_observations set ${assignment} where draft_id = $1`, [id])))
        .toEqual(refused('pilot_behaviour_observations_append_only'));
    }
  });

  test.each([
    ['withdrawn_at', refused('pilot_behaviour_drafts_withdrawn_untapped')],
    ['closed_at', {}],
  ])('a tap in flight makes %s wait, and is then counted', async (column, outcome) => {
    const id = await makeDraft();
    const [tapper, other] = [await connect(), await connect()];
    try {
      const pid = await pidOf(other);
      await tapper.query('begin');
      await tap(id, {}, tapper);
      const waiting = refusal(setDraft(id, `${column} = now()`, other));
      expect(await waitsOnALock(pid)).toBe(true);
      await tapper.query('commit');
      expect(await waiting).toEqual(outcome);
    } finally {
      await tapper.end();
      await other.end();
    }
  });

  test('a tap that waited for a close is refused', async () => {
    const id = await makeDraft();
    const [closer, tapper] = [await connect(), await connect()];
    try {
      const pid = await pidOf(tapper);
      await closer.query('begin');
      await setDraft(id, 'closed_at = now()', closer);
      const waiting = refusal(tap(id, {}, tapper));
      expect(await waitsOnALock(pid)).toBe(true);
      await closer.query('commit');
      expect(await waiting).toEqual(refused('pilot_behaviour_observations_draft_open'));
    } finally {
      await closer.end();
      await tapper.end();
    }
  });
});

describe('when the athlete goes', () => {
  test('outside the purge: the delete is not refused, and their draft, chances and reports go with them', async () => {
    const id = await makeDraft({ athlete_id: LEAVING });
    await tap(id, { athlete_id: LEAVING });
    const far = await makeDraft({
      organization_id: OTHER_ORG, athlete_id: LEAVING, video_session_id: `far-${videoOf(LEAVING)}`, created_by_account_id: OTHER_GYM_COACH,
    });
    await db.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, LEAVING]);
    for (const table of ['behaviour_observations_drafts', 'behaviour_observations_draft_chances', 'behaviour_observations']) {
      expect((await db.query(`select 1 from pilot.${table} where draft_id = $1`, [id])).rows).toEqual([]);
    }
    // The other gym's athlete of the same id keeps theirs.
    expect(await readDraft(far)).toEqual(expect.objectContaining({ athlete_id: LEAVING }));
  });

  test('a delete waits for a draft being made, and takes it too', async () => {
    const racing = 'ath-bd-racing';
    await db.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact,
                                   active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Fixture Athlete', '1996-04-03', 'fixture', 'active', 'Fixture', true, $3, now(), now())`, [ORG, racing, COACH_A],
    );
    await insertVideo(videoOf(racing), ORG, racing);
    const [maker, other] = [await connect(), await connect()];
    try {
      const pid = await pidOf(other);
      const row = draftRow({ athlete_id: racing });
      await maker.query('begin');
      await insertRow('behaviour_observations_drafts', row, maker);
      const waiting = refusal(other.query('delete from pilot.athletes where athlete_id = $1', [racing]));
      expect(await waitsOnALock(pid)).toBe(true);
      await maker.query('commit');
      expect(await waiting).toEqual({});
      expect(await readDraft(row.draft_id as string)).toBeUndefined();
    } finally {
      await maker.end();
      await other.end();
    }
  });

  test.each(['repeatable read', 'serializable'])('a delete under %s, which could miss a draft just made, is refused', async (level) => {
    const id = `ath-bd-${level.slice(0, 6)}`;
    await db.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact,
                                   active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Fixture Athlete', '1996-04-03', 'fixture', 'active', 'Fixture', true, $3, now(), now())`, [ORG, id, COACH_A],
    );
    await insertVideo(videoOf(id), ORG, id);
    const other = await connect();
    try {
      await other.query(`begin isolation level ${level}`);
      await other.query('select 1 from pilot.organizations');
      const draft = await makeDraft({ athlete_id: id });
      const remove = 'delete from pilot.athletes where athlete_id = $1';
      expect(await refusal(other.query(remove, [id]))).toEqual(refused('pilot_behaviour_drafts_follow_read_committed'));
      await other.query('rollback');
      await other.query(remove, [id]);
      expect(await readDraft(draft)).toBeUndefined();
    } finally {
      await other.end();
    }
  });

  test('the purge, with a draft and two coaches\' reports in place, keeps them under one token and clears the video id and both hashes', async () => {
    const [open, closed] = [await makeDraft({ athlete_id: PURGED }), await makeDraft({ athlete_id: PURGED })];
    for (const observer of [COACH_A, COACH_B]) {
      await tap(open, { athlete_id: PURGED, observer_account_id: observer });
      await tap(closed, { athlete_id: PURGED, observer_account_id: observer });
    }
    await setDraft(closed, 'closed_at = now()');
    const [stopped, withdrawn] = [await makeDraft({ athlete_id: PURGED }), await makeDraft({ athlete_id: PURGED })];
    await tap(stopped, { athlete_id: PURGED });
    await setDraft(stopped, 'stopped_at = now()');
    await setDraft(withdrawn, 'withdrawn_at = now()');
    // The same athlete id in another gym, deleted but not yet due: not this purge's.
    await db.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact,
                                   active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Fixture Athlete', '1996-04-03', 'fixture', 'active', 'Fixture', true, $3, now(), now())`, [OTHER_ORG, PURGED, OTHER_GYM_COACH],
    );
    await insertVideo('video-bd-far-same-id', OTHER_ORG, PURGED);
    const far = await makeDraft({
      organization_id: OTHER_ORG, athlete_id: PURGED, video_session_id: 'video-bd-far-same-id', created_by_account_id: OTHER_GYM_COACH,
    });
    await db.query('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [OTHER_ORG, PURGED]);
    const others = [await makeDraft(), far];
    const untouched = await Promise.all(others.map(readDraft));
    const mine = [open, closed, stopped, withdrawn];
    const before = await Promise.all(mine.map(readDraft));
    // The audit log's own row, as the archive route writes it; the purge does not change that log.
    await db.query(
      `insert into pilot.audit_events (event_type, organization_id, entity_type, entity_id, details)
       values ('update', $1, 'video_session', $2, jsonb_build_object('athlete_id', $3::text))`, [ORG, videoOf(PURGED), PURGED],
    );
    await db.query(`update pilot.athletes set active_flag = false, deleted_at = now() - interval '3 years' where organization_id = $1 and athlete_id = $2`, [ORG, PURGED]);

    // How many of this gym's drafts the audit log ties to the person directly, by their id or their video's.
    const tied = async () => (await db.query<{ n: number }>(
      `select count(*)::int as n from pilot.behaviour_observations_drafts d join pilot.audit_events a
          on a.entity_id = d.video_session_id or a.details->>'athlete_id' = d.athlete_id
        where a.details->>'athlete_id' = $1 and d.organization_id = $2`, [PURGED, ORG])).rows[0].n;
    expect(await tied()).toBe(4);

    const dry = await runCleanup(false);
    expect(dry).toEqual(expect.objectContaining({ event: 'retention.cleanup.dry-run', would_deidentify_behaviour_observations_drafts: 4 }));
    expect((await readDraft(open))?.athlete_id).toBe(PURGED);

    const done = await runCleanup(true);
    expect(done).toEqual(expect.objectContaining({ event: 'retention.cleanup.completed', behaviour_observations_drafts_deidentified: 4 }));
    expect((await db.query('select 1 from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, PURGED])).rows).toEqual([]);
    expect((await db.query('select 1 from pilot.video_sessions where video_session_id = $1', [videoOf(PURGED)])).rows).toEqual([]);

    const drafts = await Promise.all(mine.map(readDraft));
    const token = drafts[0]?.athlete_id;
    expect(token).toMatch(/^anon_[0-9a-f-]{36}$/);
    drafts.forEach((draft, i) => expect(draft).toEqual({
      ...before[i], athlete_id: token, video_session_id: null, clip_sha256: null, run_file_sha256: null, deidentified_at: expect.any(Date),
    }));
    const reports = await db.query('select distinct athlete_id, count(*)::int as n from pilot.behaviour_observations where draft_id = any($1::uuid[]) group by 1', [mine]);
    expect(reports.rows).toEqual([{ athlete_id: token, n: 5 }]);
    const chances = await db.query('select count(*)::int as n from pilot.behaviour_observations_draft_chances where draft_id = any($1::uuid[])', [mine]);
    expect(chances.rows).toEqual([{ n: 8 }]);

    // No row of the three tables in this gym holds the athlete's id or the video's, and the audit log names none of them directly.
    for (const table of ['behaviour_observations_drafts', 'behaviour_observations_draft_chances', 'behaviour_observations']) {
      const { rows } = await db.query(
        `select 1 from pilot.${table} t where t.organization_id = $1 and to_jsonb(t)::text like any ($2::text[])`,
        [ORG, [`%"${PURGED}"%`, `%${videoOf(PURGED)}%`]],
      );
      expect(rows).toEqual([]);
    }
    expect((await db.query('select 1 from pilot.audit_events where entity_id = $1', [videoOf(PURGED)])).rows).toHaveLength(1);
    expect(await tied()).toBe(0);
    expect(await Promise.all(others.map(readDraft))).toEqual(untouched);

    // Once only, and the purged draft takes no tap.
    expect(await refusal(setDraft(open, `athlete_id = 'anon_00000000-0000-4000-8000-000000000002', deidentified_at = now()`)))
      .toEqual(refused('pilot_behaviour_drafts_append_only'));
    expect((await refusal(tap(open, { athlete_id: token }))).code).toBe('23514');
  });

  test('one clip drafted for two athletes: after one is purged, their draft row shares only the listed columns', async () => {
    const [gone, stays] = ['ath-bd-pair-a', 'ath-bd-pair-b'];
    for (const athlete of [gone, stays]) {
      await db.query(
        `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact,
                                     active_flag, coach_id, created_at, updated_at)
         values ($1, $2, 'Fixture Athlete', '1996-04-03', 'fixture', 'active', 'Fixture', true, $3, now(), now())`, [ORG, athlete, COACH_A],
      );
      await insertVideo(videoOf(athlete), ORG, athlete);
    }
    const same = { clip_sha256: freshClip(), run_file_sha256: 'e'.repeat(64) };
    const [a, b] = [await makeDraft({ athlete_id: gone, ...same }), await makeDraft({ athlete_id: stays, ...same })];
    const shared = async () => {
      const [rowA, rowB] = [await readDraft(a), await readDraft(b)];
      return Object.keys(rowA ?? {}).filter((column) => rowA?.[column] !== null && JSON.stringify(rowA?.[column]) === JSON.stringify(rowB?.[column]));
    };
    // What every draft of one gym, day, behaviour, model and rule has in common, by one maker.
    const common = [
      'organization_id', 'behaviour_key', 'rule', 'model_name', 'model_sha256', 'model_precision', 'model_runtime', 'crop_from', 'altered',
      'ontology_version', 'chances_from', 'synthetic', 'filmed_on', 'task_context_key', 'task_constraint', 'created_by_account_id',
    ];
    expect((await shared()).sort()).toEqual([...common, 'clip_sha256', 'run_file_sha256'].sort());
    await db.query(`update pilot.athletes set active_flag = false, deleted_at = now() - interval '3 years' where athlete_id = $1`, [gone]);
    // Under a stricter database default too: the cleanup names its own level.
    await db.query(`alter database ${DB_NAME} set default_transaction_isolation = 'repeatable read'`);
    try {
      expect(await runCleanup(true)).toEqual(expect.objectContaining({
        event: 'retention.cleanup.completed', behaviour_observations_drafts_deidentified: 1,
      }));
    } finally {
      await db.query(`alter database ${DB_NAME} reset default_transaction_isolation`);
    }
    expect((await shared()).sort()).toEqual([...common].sort());
    expect(await readDraft(b)).toEqual(expect.objectContaining({ athlete_id: stays, ...same }));
  });

  const TOKEN = 'anon_00000000-0000-4000-8000-000000000003';
  const GONE = 'video_session_id = null, clip_sha256 = null, run_file_sha256 = null';
  test.each([
    ['the video id kept', `athlete_id = '${TOKEN}', clip_sha256 = null, run_file_sha256 = null, deidentified_at = now()`],
    ['the clip hash kept', `athlete_id = '${TOKEN}', video_session_id = null, run_file_sha256 = null, deidentified_at = now()`],
    ['the run file hash kept', `athlete_id = '${TOKEN}', video_session_id = null, clip_sha256 = null, deidentified_at = now()`],
    ['an id that is not a token', `athlete_id = 'someone-else', ${GONE}, deidentified_at = now()`],
    ['another change beside it', `athlete_id = '${TOKEN}', ${GONE}, deidentified_at = now(), rule = 'other-1'`],
    ['no de-identified time', `athlete_id = '${TOKEN}', ${GONE}`],
  ])('de-identifying a deleted athlete\'s draft is refused with %s', async (_name, assignment) => {
    const id = await makeDraft({ athlete_id: OTHER_ATHLETE });
    await db.query('begin');
    await db.query('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [ORG, OTHER_ATHLETE]);
    const outcome = await refusal(setDraft(id, assignment));
    await db.query('rollback');
    expect(outcome).toEqual(refused('pilot_behaviour_drafts_append_only'));
  });
});
