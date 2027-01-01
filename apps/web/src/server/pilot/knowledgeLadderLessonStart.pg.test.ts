// Real PostgreSQL contract test for pilot_slice_postgres_knowledge_ladder_lesson_start_migration.sql (WORK ITEM ALGO-SIA23-RULE,
// audit finding SIA-23): a lesson stands on the pattern snapshot current when its intervention began, not on later saves.
//
// What needs a real database to prove: which snapshot was current at a start (the newest saved at or before it, replaced since or
// not; none before the first save, without a start or with one still to come); a lesson row that names a snapshot names that one;
// a label only where that one was `established` and both its bars are still in force; the bars held while the row is written; the
// lesson hold still refusing every label on the schema as shipped; the D23 function unchanged; the migration run twice, before the
// ladder, and with the ladder's own migration run again after it; the runner's readiness and what it prints.
//
// The label cases run in a disposable copy with the hold removed (liftHold), as knowledgeLadder.pg.test.ts runs them. Disposable
// local embedded Postgres only: it never connects to production or staging. Every name, id and number is invented.

import { type ChildProcessByStdio, execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

jest.setTimeout(300_000);
// initdb alone has taken ~170 s on a loaded Windows laptop (2026-10-18); CI starts in seconds.
const STARTUP_TIMEOUT_MS = 300_000;

const DATA_DIR = path.join(os.tmpdir(), `ppbf-ladder-lesson-start-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const LADDER_RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-knowledge-ladder-migration.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-knowledge-ladder-lesson-start-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const LADDER_FILE = 'pilot_slice_postgres_knowledge_ladder_migration.sql';
const MIGRATION_FILE = 'pilot_slice_postgres_knowledge_ladder_lesson_start_migration.sql';
const BASE_DB = 'kls_base';

const ORG = 'org-ladder';
const OTHER_ORG = 'org-ladder-other';
const COACH = 'acct-ladder-coach';
const OFFICE = 'acct-ladder-office';
const OTHER_COACH = 'acct-ladder-other-gym';
const ATHLETE = 'ATH-LADDER-1';
const OTHER_ATHLETE = 'ATH-LADDER-2';
const KEY = 'drops_lead_hand';
const OTHER_KEY = 'squares_up_on_hook';
const EXEC = 'exec-ladder-1';
const OTHER_EXEC = 'exec-ladder-2';
const SECOND_EXEC = 'exec-ladder-3';
const OTHER_KEY_EXEC = 'exec-ladder-4';
const REVIEW = 'rev-ladder-1';
const OTHER_REVIEW = 'rev-ladder-2';
const CUTOFF = '2026-12-20T12:00:00Z';

const CHECK = '23514';
const EFFECT: Verdicts = ['effect_supported', 'effect_supported', 'effect'];

type Verdicts = [string, string, string];
type Apply = (client: Client, sql: string) => Promise<void>;

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyRunner: Apply;
let describeFailure: (error: unknown) => string;
let applyLadder: Apply;
let migrationSql: string;
let ladderSql: string;
const BARS = { pattern: '', calibration: '', lesson: '' };
// This athlete's reports of this behaviour before the cutoff, and reports a snapshot of them must not admit.
const OBS = { mine: [] as string[], otherAthlete: '', otherKey: '', late: '', otherGym: '' };

const connectionStringFor = (database: string) => `postgres://postgres:postgres@localhost:${PG_PORT}/${database}`;

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('Could not determine a free port'));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

async function connect(name: string): Promise<Client> {
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

/** A copy of the seeded base database, so each test starts from the same gym. */
async function freshDatabase(name: string): Promise<Client> {
  const admin = await connect('postgres');
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name} template ${BASE_DB}`);
  await admin.end();
  return connect(name);
}

async function seed(client: Client): Promise<void> {
  await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active'), ($2, $2, 'active')`, [ORG, OTHER_ORG]);
  for (const [account, role, org] of [[COACH, 'coach', ORG], [OFFICE, 'organization_admin', ORG], [OTHER_COACH, 'coach', OTHER_ORG]]) {
    await client.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [account, role, org]);
    await client.query('insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)', [account, org, role]);
  }
  for (const [org, athlete, coach] of [[ORG, ATHLETE, COACH], [ORG, OTHER_ATHLETE, COACH], [OTHER_ORG, ATHLETE, OTHER_COACH]]) {
    await client.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Ladder Athlete', '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
      [org, athlete, coach],
    );
  }
  for (const [org, key, coach] of [[ORG, KEY, COACH], [ORG, OTHER_KEY, COACH], [OTHER_ORG, KEY, OTHER_COACH]]) {
    await client.query(
      `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, $2, 'A behaviour', 'SK-JAB-01', $3)`,
      [org, key, coach],
    );
  }
  const report = async (org: string, athlete: string, key: string, observer: string, at: string) => (await client.query<{ observation_id: string }>(
    `insert into pilot.behaviour_observations (organization_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint,
       polarity, attribution_target, attribution_certainty, source_type, source_quality, observer_account_id, author_role, observed_at)
     values ($1, $2, $3, $4, 'day:2026-12-10', 'context:session', 'controlled', 'occurrence', 'athlete', 'stated', 'coach_tag', 'high', $5, 'coach', $6)
     returning observation_id`, [org, athlete, key, `ep:${randomUUID()}`, observer, at],
  )).rows[0].observation_id;
  OBS.mine = [await report(ORG, ATHLETE, KEY, COACH, '2026-12-10T17:00:00Z'), await report(ORG, ATHLETE, KEY, COACH, '2026-12-12T17:00:00Z')];
  OBS.otherAthlete = await report(ORG, OTHER_ATHLETE, KEY, COACH, '2026-12-10T17:00:00Z');
  OBS.otherKey = await report(ORG, ATHLETE, OTHER_KEY, COACH, '2026-12-10T17:00:00Z');
  OBS.late = await report(ORG, ATHLETE, KEY, COACH, '2026-12-21T17:00:00Z');
  OBS.otherGym = await report(OTHER_ORG, ATHLETE, KEY, OTHER_COACH, '2026-12-10T17:00:00Z');
  for (const kind of ['pattern_formation', 'observer_calibration', 'athlete_lesson'] as const) {
    const row = await client.query<{ policy_id: string }>(
      `insert into pilot.learning_policies (organization_id, policy_kind, version, parameters, citations, ratified_by_account_id, ratified_by_role)
       values ($1, $2, 1, '{}'::jsonb, '[{"source": "the approved threshold research"}]'::jsonb, $3, 'organization_admin') returning policy_id`,
      [ORG, kind, OFFICE],
    );
    BARS[kind === 'pattern_formation' ? 'pattern' : kind === 'observer_calibration' ? 'calibration' : 'lesson'] = row.rows[0].policy_id;
  }
  for (const [protocol, key] of [['proto-ladder', KEY], ['proto-other-key', OTHER_KEY]]) {
    await client.query(
      `insert into pilot.intervention_protocols (organization_id, protocol_id, lineage_id, title, target_problem, hypothesis, intervention_description,
         expected_outcome, created_by_account_id, behaviour_key) values ($1, $2, $2, 't', 'p', 'h', 'd', 'o', $3, $4)`,
      [ORG, protocol, OFFICE, key],
    );
  }
  const executions: Array<[string, string, string, string | null]> = [
    [EXEC, ATHLETE, 'proto-ladder', REVIEW], [OTHER_EXEC, OTHER_ATHLETE, 'proto-ladder', OTHER_REVIEW],
    [SECOND_EXEC, ATHLETE, 'proto-ladder', null], [OTHER_KEY_EXEC, ATHLETE, 'proto-other-key', null],
  ];
  for (const [exec, athlete, protocol, review] of executions) {
    await client.query(
      `insert into pilot.intervention_executions (organization_id, execution_id, lineage_id, athlete_id, protocol_id, protocol_version, recorded_by_account_id)
       values ($1, $2, $3, $4, $5, 1, $6)`,
      [ORG, exec, `lineage-${exec}`, athlete, protocol, COACH],
    );
    if (review) await client.query(
      `insert into pilot.intervention_outcome_reviews (organization_id, review_id, execution_id, performance_result, performance_notes, hypothesis_result, learning_signal, reviewed_by_account_id)
       values ($1, $2, $3, 'improved', 'n', 'supported', 'prior_belief_strengthened', $4)`,
      [ORG, review, exec, COACH],
    );
  }
}

interface Snap {
  org?: string; athlete?: string; key?: string; kind?: string; policyId?: string | null; version?: number | null;
  calId?: string | null; calVersion?: number | null; ids?: Array<string | null>; algorithm?: string; tier?: string | null; cutoff?: string;
  intervention?: string | null; outcome?: string | null; pattern?: string | null; label?: string | null;
  verdicts?: Verdicts | null; evaluation?: string; id?: string; createdAt?: string;
}
const patternRow = (over: Snap = {}): Snap => ({ kind: 'pattern_formation', policyId: BARS.pattern, tier: 'established', ...over });
const lessonRow = (pattern: string | null, over: Snap = {}): Snap => ({
  kind: 'athlete_lesson', policyId: BARS.lesson, tier: null, intervention: EXEC, outcome: REVIEW, pattern, label: 'likely_worked', verdicts: EFFECT, ...over,
});
const unlabelled = (over: Snap = {}): Snap => lessonRow(null, { label: null, verdicts: null, ...over });

async function addSnapshot(client: Client, s: Snap): Promise<string> {
  const verdicts = s.verdicts ?? [null, null, null];
  const row = await client.query<{ snapshot_id: string }>(
    `insert into pilot.knowledge_ladder_snapshots (organization_id, athlete_id, behaviour_key, policy_kind, policy_id, policy_version,
       calibration_policy_id, calibration_policy_version, evidence_cutoff, algorithm_version, admitted_observation_ids, tier, intervention_id,
       outcome_id, pattern_snapshot_id, lesson_label, ruling_c_verdict, mann_whitney_nap_verdict, dual_criterion_verdict, evaluation,
       snapshot_id, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20::jsonb,
       coalesce($21::uuid, gen_random_uuid()), coalesce($22::timestamptz, now()))
     returning snapshot_id`,
    [s.org ?? ORG, s.athlete ?? ATHLETE, s.key ?? KEY, s.kind, s.policyId, s.version === undefined ? 1 : s.version,
      s.calId === undefined ? BARS.calibration : s.calId, s.calVersion === undefined ? 1 : s.calVersion, s.cutoff ?? CUTOFF,
      s.algorithm ?? 'tiers@0acf5b2b', s.ids ?? OBS.mine, s.tier ?? null, s.intervention ?? null, s.outcome ?? null, s.pattern ?? null,
      s.label ?? null, verdicts[0], verdicts[1], verdicts[2], s.evaluation ?? '{"humanReviewRequired": true}', s.id ?? null, s.createdAt ?? null],
  );
  return row.rows[0].snapshot_id;
}
const supersede = (client: Client, earlier: string, later: string) => client.query(
  'insert into pilot.knowledge_ladder_supersessions (organization_id, superseded_snapshot_id, superseding_snapshot_id) values ($1, $2, $3)', [ORG, earlier, later],
);
const inContext = async (client: Client, snapshot: string) => (await client.query<{ ok: boolean }>(
  'select pilot.knowledge_ladder_established_in_context($1, $2) as ok', [ORG, snapshot],
)).rows[0].ok;

async function refusal(promise: Promise<unknown>): Promise<{ code?: string; constraint?: string } | null> {
  return promise.then(
    () => null,
    (error: { code?: string; constraint?: string }) => ({ code: error.code, constraint: error.constraint }),
  );
}
const ck = (name: string) => ({ code: CHECK, constraint: `pilot_knowledge_ladder_${name}` });
const HOLD = ck('snapshots_lesson_hold_check');

/** Item 15's step, in a disposable copy only: the v2 lesson bar lands and the lesson hold comes off, so the label rules apply. */
const liftHold = (client: Client) => client.query(
  'alter table pilot.knowledge_ladder_snapshots drop constraint pilot_knowledge_ladder_snapshots_lesson_hold_check',
);

/** interventionExecutions.ts's correction: the execution superseded, a new execution_id in its lineage, the review re-pointed. */
async function correctExecution(client: Client, from: string, to: string, start: string): Promise<void> {
  await client.query("update pilot.intervention_executions set status = 'superseded' where organization_id = $1 and execution_id = $2", [ORG, from]);
  await client.query(
    `insert into pilot.intervention_executions (organization_id, execution_id, lineage_id, version, supersedes_execution_id, athlete_id, protocol_id,
       protocol_version, recorded_by_account_id, correction_reason, actual_start) values ($1, $2, $3, 2, $4, $5, 'proto-ladder', 1, $6, 'typo', $7)`,
    [ORG, to, `lineage-${from}`, from, ATHLETE, COACH, start],
  );
  await client.query('update pilot.intervention_outcome_reviews set execution_id = $3 where organization_id = $1 and execution_id = $2', [ORG, from, to]);
}

beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => {
    stderrOutput += chunk.toString();
  });
  await new Promise<void>((resolve, reject) => {
    const rl = readline.createInterface({ input: serverProcess.stdout });
    const timeout = setTimeout(() => {
      rl.close();
      reject(new Error(`Embedded Postgres did not become ready in time. stderr:\n${stderrOutput}`));
    }, STARTUP_TIMEOUT_MS);
    rl.on('line', (line) => {
      if (line.includes('EMBEDDED_PG_READY')) {
        clearTimeout(timeout);
        rl.close();
        // Keep draining the server's stdout, where its log goes (closing readline pauses it). Unread, the pipe fills, the helper
        // blocks writing to it, and Postgres then blocks writing its next log line: on Windows the contended first apply's error,
        // which logs the whole migration, never came back (round 5).
        serverProcess.stdout.resume();
        resolve();
      }
    });
    serverProcess.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Embedded Postgres process exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
  applyRunner = runner.applyMigrationTransaction as Apply;
  describeFailure = runner.describeFailure as typeof describeFailure;
  applyLadder = (await nativeDynamicImport(pathToFileURL(LADDER_RUNNER_PATH).href)).applyMigrationTransaction as Apply;
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
  ladderSql = await fs.readFile(path.join(INFRA_DIR, LADDER_FILE), 'utf8');
  const admin = await connect('postgres');
  await admin.query(`create database ${BASE_DB}`);
  await admin.end();
  const base = await connect(BASE_DB);
  try {
    // The whole schema in the workflow's `all` order, which includes this migration.
    await (fullSchema.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>)(base, { infraDir: INFRA_DIR });
    await seed(base);
  } finally {
    await base.end();
  }
}, STARTUP_TIMEOUT_MS * 2);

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
  await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

/** The database clock, as an intervention's actual start: at or after every snapshot saved so far, before every later one. */
const now = async (client: Client) => (await client.query<{ at: string }>('select clock_timestamp()::text as at')).rows[0].at;
const setStart = (client: Client, start: string | null, exec = EXEC) => client.query(
  'update pilot.intervention_executions set actual_start = $3::timestamptz where organization_id = $1 and execution_id = $2', [ORG, exec, start],
);
const begin = async (client: Client, exec = EXEC) => setStart(client, await now(client), exec);
const savedAt = async (client: Client, snapshot: string) => (await client.query<{ at: string }>(
  'select created_at::text as at from pilot.knowledge_ladder_snapshots where snapshot_id = $1', [snapshot],
)).rows[0].at;
const whenBegun = async (client: Client, exec = EXEC, gym = ORG) => (await client.query<{ id: string | null }>(
  'select pilot.knowledge_ladder_snapshot_when_begun($1, $2) as id', [gym, exec],
)).rows[0].id;
const establishedWhenBegun = async (client: Client, exec = EXEC) => (await client.query<{ ok: boolean }>(
  'select pilot.knowledge_ladder_established_when_begun($1, $2) as ok', [ORG, exec],
)).rows[0].ok;
const retire = (client: Client, policy: string) => client.query(
  "update pilot.learning_policies set status = 'superseded' where organization_id = $1 and policy_id = $2", [ORG, policy],
);
const WRONG_ONE = ck('snapshots_current_when_begun');
const NOT_ESTABLISHED = ck('snapshots_established_when_begun');

/** One database, with the lesson hold lifted unless `held`, closed whatever happens. */
async function withDatabase(name: string, run: (client: Client) => Promise<void>, held = false): Promise<void> {
  const client = await freshDatabase(name);
  try {
    if (!held) await liftHold(client);
    await run(client);
  } finally {
    await client.end();
  }
}

function runCli(database: string, connectionString = connectionStringFor(database)): Promise<{ failed: boolean; output: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [RUNNER_PATH], {
      env: {
        ...process.env, NODE_ENV: 'test', AZURE_POSTGRES_CONNECTION_STRING: connectionString, PPBF_EXPECTED_POSTGRES_HOSTNAME: 'localhost',
        PPBF_EXPECTED_POSTGRES_DATABASE: database, PPBF_POSTGRES_DISABLE_SSL: 'true',
      },
    }, (error, stdout, stderr) => resolve({ failed: error !== null, output: `${stdout}${stderr}` }));
  });
}

describe('SIA-23: a lesson stands on the pattern snapshot current when its intervention began', () => {
  test('a later save, replacing it or beside it, does not change which snapshot a lesson stands on', async () => {
    await withDatabase('kls_later', async (client) => {
      const first = await addSnapshot(client, patternRow());
      await begin(client);
      expect(await whenBegun(client)).toBe(first);
      // The athlete improves, the pattern lapses, and the next save replaces the snapshot: SIA-23.
      const lapsed = await addSnapshot(client, patternRow({ tier: 'pattern' }));
      await supersede(client, first, lapsed);
      expect([await inContext(client, first), await whenBegun(client), await establishedWhenBegun(client)]).toEqual([false, first, true]);
      expect(await refusal(addSnapshot(client, lessonRow(lapsed)))).toEqual(WRONG_ONE);
      const lesson = await addSnapshot(client, lessonRow(first));
      // Established again later, replacing or as a fork beside the current one: still the first.
      const again = await addSnapshot(client, patternRow());
      await supersede(client, lapsed, again);
      const fork = await addSnapshot(client, patternRow());
      expect([await inContext(client, fork), await whenBegun(client)]).toEqual([true, first]);
      for (const later of [again, fork]) {
        expect(await refusal(addSnapshot(client, lessonRow(later)))).toEqual(WRONG_ONE);
        expect(await refusal(addSnapshot(client, unlabelled({ pattern: later })))).toEqual(WRONG_ONE);
      }
      await addSnapshot(client, lessonRow(first));
      expect((await client.query('select pattern_snapshot_id from pilot.knowledge_ladder_snapshots where snapshot_id = $1', [lesson])).rows)
        .toEqual([{ pattern_snapshot_id: first }]);
    });
  });

  test('a lesson whose intervention began before any established snapshot is refused', async () => {
    await withDatabase('kls_before', async (client) => {
      // Before any snapshot at all.
      await begin(client);
      const weaker = await addSnapshot(client, patternRow({ tier: 'pattern' }));
      const established = await addSnapshot(client, patternRow());
      expect([await whenBegun(client), await establishedWhenBegun(client)]).toEqual([null, false]);
      for (const pattern of [weaker, established]) expect(await refusal(addSnapshot(client, lessonRow(pattern)))).toEqual(WRONG_ONE);
      // With only a weaker one, or no tier, saved by then: that is the one it stands on, and it carries no label.
      for (const tier of ['emerging', 'pattern', null]) {
        const current = await addSnapshot(client, patternRow({ tier }));
        await begin(client);
        const later = await addSnapshot(client, patternRow());
        await supersede(client, current, later);
        expect([await whenBegun(client), await establishedWhenBegun(client)]).toEqual([current, false]);
        expect(await refusal(addSnapshot(client, lessonRow(current)))).toEqual(NOT_ESTABLISHED);
        expect(await refusal(addSnapshot(client, lessonRow(later)))).toEqual(WRONG_ONE);
        await addSnapshot(client, unlabelled({ pattern: current }));
      }
    });
  });

  test('of several saved by the start, the newest is current: replaced by then, or a fork', async () => {
    await withDatabase('kls_newest', async (client) => {
      const first = await addSnapshot(client, patternRow());
      const second = await addSnapshot(client, patternRow());
      await supersede(client, first, second);
      const fork = await addSnapshot(client, patternRow());
      await begin(client);
      expect(await whenBegun(client)).toBe(fork);
      for (const older of [first, second]) expect(await refusal(addSnapshot(client, lessonRow(older)))).toEqual(WRONG_ONE);
      await addSnapshot(client, lessonRow(fork));
      // Newest is the order of writing, not the time: with the database clock set back, the later one written is still the newest.
      await client.query('alter table pilot.knowledge_ladder_snapshots disable trigger trg_knowledge_ladder_snapshots_guard');
      const clockBack = await addSnapshot(client, patternRow({ key: OTHER_KEY, ids: [OBS.otherKey], createdAt: '2026-12-02T00:00:00Z' }));
      const written = await addSnapshot(client, patternRow({ key: OTHER_KEY, ids: [OBS.otherKey], createdAt: '2026-12-01T00:00:00Z' }));
      await client.query('alter table pilot.knowledge_ladder_snapshots enable trigger trg_knowledge_ladder_snapshots_guard');
      await setStart(client, '2026-12-03T00:00:00Z', OTHER_KEY_EXEC);
      expect(written).not.toBe(clockBack);
      expect(await whenBegun(client, OTHER_KEY_EXEC)).toBe(written);
      // A snapshot saved at the start itself counts; one microsecond after it does not.
      await setStart(client, await savedAt(client, second));
      expect(await whenBegun(client)).toBe(second);
      await client.query(
        `update pilot.intervention_executions set actual_start = $3::timestamptz - interval '1 microsecond' where organization_id = $1 and execution_id = $2`,
        [ORG, EXEC, await savedAt(client, second)],
      );
      expect(await whenBegun(client)).toBe(first);
    });
  });

  // research/sim/repeat_sim/rules.py snapshot_when_begun answers the same question for the repeated-lesson simulation. The SQL's own
  // answers are kept in research/sim/golden/lesson_start.json, and the Python suite reads that file. To write it again after a
  // deliberate change: PPBF_WRITE_GOLDEN=1 npm run test:migrations:knowledge-ladder-lesson-start
  test('the simulation\'s golden file holds this function\'s own answers', async () => {
    await withDatabase('kls_golden', async (client) => {
      // The guard sets the clock itself, so it is off here: the times are made up, the third saved is dated before the second, and
      // the first is replaced.
      await client.query('alter table pilot.knowledge_ladder_snapshots disable trigger trg_knowledge_ladder_snapshots_guard');
      const saves = [
        { name: 'first', tier: 'established', at: '2026-03-02T17:00:00.000Z' }, { name: 'lapsed', tier: 'pattern', at: '2026-03-12T17:00:00.000Z' },
        { name: 'dated back', tier: 'established', at: '2026-03-09T17:00:00.000Z' }, { name: 'again', tier: 'established', at: '2026-03-20T17:00:00.000Z' },
        { name: 'lapsed again', tier: 'pattern', at: '2026-04-01T17:00:00.000Z' },
      ];
      const names = new Map<string | null, string>();
      for (const save of saves) names.set(await addSnapshot(client, patternRow({ tier: save.tier, createdAt: save.at })), save.name);
      const [first, lapsed] = [...names.keys()] as string[];
      await supersede(client, first, lapsed);
      await client.query('alter table pilot.knowledge_ladder_snapshots enable trigger trg_knowledge_ladder_snapshots_guard');
      const answers = [];
      for (const start of [null, '2026-03-02T16:59:59.999Z', '2026-03-02T17:00:00.000Z', '2026-03-09T16:59:59.999Z', '2026-03-09T17:00:00.000Z',
        '2026-03-12T17:00:00.000Z', '2026-03-20T16:59:59.999Z', '2026-03-20T17:00:00.000Z', '2026-04-01T17:00:00.000Z', '2026-06-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z']) {
        await setStart(client, start);
        answers.push({ start, current: names.get(await whenBegun(client)) ?? null, established: await establishedWhenBegun(client) });
      }
      const text = `${JSON.stringify({
        schema: 1, source: [`infra/azure/${MIGRATION_FILE}`], generatedBy: 'apps/web/src/server/pilot/knowledgeLadderLessonStart.pg.test.ts',
        note: 'Made-up snapshots, in the order they were saved, and the one the SQL says was current at each start. 2099 is still to come.', saves, answers,
      }, null, 1)}\n`;
      const file = path.resolve(__dirname, '../../../../..', 'research/sim/golden/lesson_start.json');
      if (process.env.PPBF_WRITE_GOLDEN === '1' && !process.env.CI) await fs.writeFile(file, text);
      else expect((await fs.readFile(file, 'utf8')).replace(/\r\n/g, '\n')).toBe(text);
    });
  });

  test('with no start, or one still to come, there is no answer yet; a planned start is not a start', async () => {
    await withDatabase('kls_start', async (client) => {
      const pattern = await addSnapshot(client, patternRow());
      await client.query('update pilot.intervention_executions set planned_start = clock_timestamp() where organization_id = $1', [ORG]);
      for (const start of [null, '2099-01-01T00:00:00Z', 'infinity', '-infinity']) {
        await setStart(client, start);
        expect({ start, current: await whenBegun(client) }).toEqual({ start, current: null });
        expect({ start, ...(await refusal(addSnapshot(client, lessonRow(pattern)))) }).toEqual({ start, ...WRONG_ONE });
        // A lesson that names no pattern is still kept.
        await addSnapshot(client, unlabelled());
      }
      expect([await whenBegun(client, 'exec-nowhere'), await establishedWhenBegun(client, 'exec-nowhere')]).toEqual([null, false]);
    });
  });

  test('only this athlete, behaviour and gym, and a corrected start moves the answer with it', async () => {
    await withDatabase('kls_subject', async (client) => {
      const mine = await addSnapshot(client, patternRow());
      const start = await now(client);
      const later = await addSnapshot(client, patternRow());
      const otherAthlete = await addSnapshot(client, patternRow({ athlete: OTHER_ATHLETE, ids: [OBS.otherAthlete] }));
      const otherKey = await addSnapshot(client, patternRow({ key: OTHER_KEY, ids: [OBS.otherKey] }));
      await setStart(client, start);
      await begin(client, OTHER_EXEC);
      await begin(client, OTHER_KEY_EXEC);
      expect([await whenBegun(client), await whenBegun(client, OTHER_EXEC), await whenBegun(client, OTHER_KEY_EXEC), await whenBegun(client, EXEC, OTHER_ORG)])
        .toEqual([mine, otherAthlete, otherKey, null]);
      // The lesson's own snapshots are never what it stands on.
      const lesson = await addSnapshot(client, lessonRow(mine));
      await begin(client, SECOND_EXEC);
      expect(await whenBegun(client, SECOND_EXEC)).toBe(later);
      for (const wrong of [lesson, otherAthlete, otherKey]) {
        expect(await refusal(addSnapshot(client, unlabelled({ intervention: SECOND_EXEC, outcome: null, pattern: wrong })))).toEqual(ck('snapshots_established_in_context'));
      }
      await correctExecution(client, EXEC, 'exec-ladder-1b', await now(client));
      expect(await whenBegun(client, 'exec-ladder-1b')).toBe(later);
      expect(await refusal(addSnapshot(client, lessonRow(mine, { intervention: 'exec-ladder-1b' })))).toEqual(WRONG_ONE);
      await supersede(client, lesson, await addSnapshot(client, lessonRow(later, { intervention: 'exec-ladder-1b' })));
    });
  });

  test('both bars it was judged by must still be in force when the label is written', async () => {
    for (const bar of ['pattern', 'calibration'] as const) {
      await withDatabase('kls_bars', async (client) => {
        const pattern = await addSnapshot(client, patternRow());
        await begin(client);
        expect(await establishedWhenBegun(client)).toBe(true);
        await retire(client, BARS[bar]);
        expect({ bar, current: await whenBegun(client), established: await establishedWhenBegun(client) }).toEqual({ bar, current: pattern, established: false });
        const own = bar === 'calibration' ? { calId: null, calVersion: null } : {};
        expect({ bar, ...(await refusal(addSnapshot(client, lessonRow(pattern, own)))) }).toEqual({ bar, ...NOT_ESTABLISHED });
        await addSnapshot(client, lessonRow(pattern, { ...own, label: null }));
      });
    }
  });

  test('while a lesson is being written, its pattern\'s bars, its execution\'s start and its subject\'s snapshots wait', async () => {
    await withDatabase('kls_race', async (client) => {
      const pattern = await addSnapshot(client, patternRow());
      await begin(client);
      const other = await connect('kls_race');
      try {
        await client.query('begin');
        // No calibration bar of the lesson's own: the guard would lock that one, and this is about the pattern's.
        await addSnapshot(client, lessonRow(pattern, { calId: null, calVersion: null }));
        await other.query("set lock_timeout = '300ms'");
        const waits = [() => retire(other, BARS.pattern), () => retire(other, BARS.calibration), () => setStart(other, null), () => addSnapshot(other, patternRow())];
        for (const [index, wait] of waits.entries()) {
          expect({ index, code: (await refusal(wait()))?.code }).toEqual({ index, code: '55P03' });
        }
        await client.query('commit');
      } finally {
        await other.end();
      }
    });
  });

  test('no lesson hold is lifted: on the schema as shipped every label is still refused, by the table\'s hold', async () => {
    await withDatabase('kls_hold', async (client) => {
      const pattern = await addSnapshot(client, patternRow());
      await begin(client);
      expect(await establishedWhenBegun(client)).toBe(true);
      for (const label of ['improved_after', 'likely_worked', 'worked_replicated']) {
        expect({ label, ...(await refusal(addSnapshot(client, lessonRow(pattern, { label })))) }).toEqual({ label, ...HOLD });
      }
      expect(await refusal(addSnapshot(client, lessonRow(pattern, { label: null })))).toEqual(HOLD);
      await addSnapshot(client, unlabelled({ pattern, verdicts: ['insufficient_evidence', 'insufficient_evidence', 'effect'] }));
    }, true);
  });
});

describe('the migration and its runner', () => {
  const functionBody = (sql: string, name: string) => sql.split(`$${name}$`)[1];

  test('the insert guard is knowledge-ladder\'s own, less the clause that asked for a snapshot current now', () => {
    const removed = [
      `    if standing.snapshot_id is not null and new.lesson_label is not null then
      perform 1 from pilot.learning_policies p
       where p.organization_id = standing.organization_id and p.policy_id in (standing.policy_id, standing.calibration_policy_id) for share;
    end if;
`,
      `
       or (new.lesson_label is not null
           and not pilot.knowledge_ladder_established_in_context(new.organization_id, new.pattern_snapshot_id))`,
    ];
    const code = (body: string) => body.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
    let expected = code(functionBody(ladderSql, 'knowledge_ladder_snapshots_guard'));
    for (const clause of removed) {
      expect(expected.split(clause)).toHaveLength(2);
      expected = expected.replace(clause, '');
    }
    expect(code(functionBody(migrationSql, 'knowledge_ladder_snapshots_guard'))).toBe(expected);
  });

  test('it drops, deletes and alters nothing but its own trigger', () => {
    const code = migrationSql.split('\n').map((line) => line.replace(/--.*$/, '')).join('\n');
    expect(code.match(/\bdrop\b[^;]*/gi)).toEqual(['drop trigger if exists trg_knowledge_ladder_snapshots_lesson_start on pilot.knowledge_ladder_snapshots']);
    expect(code).not.toMatch(/\b(alter|truncate|delete from|insert into|create table|update pilot)\b/i);
  });

  test('run twice it keeps every row and the same objects, and leaves the D23 function alone', async () => {
    await withDatabase('kls_twice', async (client) => {
      const first = await addSnapshot(client, patternRow());
      await begin(client);
      await addSnapshot(client, lessonRow(first));
      await supersede(client, first, await addSnapshot(client, patternRow({ tier: 'pattern' })));
      const state = async () => ({
        rows: (await client.query('select * from pilot.knowledge_ladder_snapshots order by ladder_sequence')).rows,
        functions: (await client.query("select proname, prosrc from pg_proc where pronamespace = 'pilot'::regnamespace and proname like 'knowledge_ladder%' order by 1")).rows,
        triggers: (await client.query("select pg_get_triggerdef(oid) as def from pg_trigger where tgname like 'trg_knowledge_ladder%' order by 1")).rows,
      });
      const before = await state();
      expect(before.functions.find((row) => row.proname === 'knowledge_ladder_established_in_context')?.prosrc)
        .toBe(functionBody(ladderSql, 'knowledge_ladder_established_in_context'));
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);
      expect(await state()).toEqual(before);
    });
  });

  test('knowledge-ladder run again alone puts both rules in force: a good lesson can be refused, never a wrong one accepted; this one again restores it', async () => {
    await withDatabase('kls_older', async (client) => {
      const first = await addSnapshot(client, patternRow());
      await begin(client);
      const later = await addSnapshot(client, patternRow());
      await supersede(client, first, later);
      // The ladder's own file, as its runner sends it, without that runner's readiness (the hold is off in this copy).
      await client.query(ladderSql);
      expect(await refusal(addSnapshot(client, lessonRow(first)))).toEqual(ck('snapshots_established_in_context'));
      expect(await refusal(addSnapshot(client, lessonRow(later)))).toEqual(WRONG_ONE);
      expect(await applyRunner(client, 'select 1').then(() => 'accepted', describeFailure))
        .toBe('KNOWLEDGE_LADDER_LESSON_START_NOT_READY: snapshots_guard_ready');
      await applyRunner(client, migrationSql);
      await addSnapshot(client, lessonRow(first));
      expect(await refusal(addSnapshot(client, lessonRow(later)))).toEqual(WRONG_ONE);
    });
    // Through its runner, on the schema as shipped, knowledge-ladder still finds its own objects as it made them.
    await withDatabase('kls_older_runner', async (client) => applyLadder(client, ladderSql), true);
  });

  test('its readiness names what is missing or not as this migration makes it', async () => {
    const T = 'pilot.knowledge_ladder_snapshots';
    const again = (definition: string) => `drop trigger trg_knowledge_ladder_snapshots_lesson_start on ${T};
      create trigger trg_knowledge_ladder_snapshots_lesson_start ${definition} execute function pilot.knowledge_ladder_lesson_start_guard()`;
    for (const [statement, failure] of [
      [`drop trigger trg_knowledge_ladder_snapshots_lesson_start on ${T}`, 'lesson_start_trigger_ready'],
      [`alter table ${T} disable trigger trg_knowledge_ladder_snapshots_lesson_start`, 'lesson_start_trigger_ready'],
      [again(`after insert on ${T} for each row`), 'lesson_start_trigger_ready'],
      [again(`before insert on ${T} for each row when (new.lesson_label is not null)`), 'lesson_start_trigger_ready'],
      [`drop trigger trg_knowledge_ladder_snapshots_guard on ${T}`, 'guard_trigger_ready'],
      [`drop trigger trg_knowledge_ladder_snapshots_guard on ${T}; create trigger trg_knowledge_ladder_snapshots_guard
        before update or delete on ${T} for each row execute function pilot.knowledge_ladder_snapshots_guard()`, 'guard_trigger_ready'],
      ['drop function pilot.knowledge_ladder_snapshot_when_begun(text, text)', 'snapshot_when_begun_ready'],
      ['drop function pilot.knowledge_ladder_established_when_begun(text, text)', 'established_when_begun_ready'],
    ]) {
      await withDatabase('kls_ready', async (client) => {
        await client.query(statement);
        expect({ statement, outcome: await applyRunner(client, 'select 1').then(() => 'accepted', describeFailure) })
          .toEqual({ statement, outcome: `KNOWLEDGE_LADDER_LESSON_START_NOT_READY: ${failure}` });
      });
    }
  });

  test('from the command line: it applies, refuses a database without the ladder, and prints only fixed text on a failure', async () => {
    await withDatabase('kls_cli', async (client) => {
      const run = await runCli('kls_cli');
      expect(run).toEqual({ failed: false, output: expect.stringMatching(/PILOT KNOWLEDGE LADDER LESSON START MIGRATION PASS\n$/) });
      await client.query(`drop table pilot.knowledge_ladder_supersessions, pilot.knowledge_ladder_snapshots`);
      const FAIL = 'PILOT KNOWLEDGE LADDER LESSON START MIGRATION FAIL\n';
      expect(await runCli('kls_cli')).toEqual({
        failed: true, output: `${FAIL}KNOWLEDGE_LADDER_LESSON_START_NOT_READY: the knowledge ladder does not exist -- apply the knowledge-ladder migration first\n`,
      });
      const refused = connectionStringFor('kls_nowhere');
      expect(await runCli('kls_nowhere', refused)).toEqual({ failed: true, output: `${FAIL}KNOWLEDGE_LADDER_LESSON_START_CONNECT_FAILED (SQLSTATE 3D000)\n` });
    }, true);
    expect(describeFailure(Object.assign(new Error('postgres://someone:secret@host/db'), { code: '42501' }))).toBe('KNOWLEDGE_LADDER_LESSON_START_APPLY_FAILED (SQLSTATE 42501)');
    expect(describeFailure('postgres://someone:secret@host/db')).toBe('KNOWLEDGE_LADDER_LESSON_START_APPLY_FAILED (no SQLSTATE)');
  });

  test('a busy ladder table gives up after 10 s with nothing changed, and the re-run applies', async () => {
    await withDatabase('kls_busy', async (client) => {
      await client.query('drop trigger trg_knowledge_ladder_snapshots_lesson_start on pilot.knowledge_ladder_snapshots');
      const holder = await connect('kls_busy');
      const present = async () => (await client.query("select 1 from pg_trigger where tgname = 'trg_knowledge_ladder_snapshots_lesson_start'")).rowCount;
      try {
        await holder.query('begin');
        await addSnapshot(holder, patternRow());
        expect((await refusal(applyRunner(client, migrationSql)))?.code).toBe('55P03');
        expect(await present()).toBe(0);
        await holder.query('rollback');
        await applyRunner(client, migrationSql);
        expect(await present()).toBe(1);
      } finally {
        await holder.end();
      }
    });
  });
});
