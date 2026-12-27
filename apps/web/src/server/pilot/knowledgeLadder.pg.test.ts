// Real PostgreSQL contract test for pilot_slice_postgres_knowledge_ladder_migration.sql (SHADOW build item 13: the knowledge
// ladder's snapshot and supersession tables; lesson confirmations return with item 15).
//
// What needs a real database to prove: the two tables and their columns; only the existing words; a row's shape by kind; ruling C
// exactly as assessRulingC combines the two tests; a tier only with a calibration bar and admitted reports; the bars in force, the live
// athlete, the intervention of this athlete and behaviour, and admitted, unrevised reports of this subject no later than a cutoff
// that is not in the future; until item 15 lands the v2 lesson bar, no lesson row with a label or a ruling C verdict other than an
// abstention (D2, D5); a label only on the execution in force with its active review; D23 (established, current, both bars in
// force, no newer fork) in one function; the database's own snapshot id, writing order (ladder_sequence) and clock time;
// supersession, once both snapshots exist, of the same subject (a lesson by its intervention's lineage) by a current, later
// snapshot, once, never in a loop, in a fixed order; writes only under READ COMMITTED; one subject per ladder transaction; an
// admitted report's revision and a snapshot of it taking turns at the report's row (row locks, this subject's reports only, any
// number of them, and the subject lock the only advisory lock); the order of writing holding across connections; no row edited, deleted by hand or by an unrelated nested
// trigger, or truncated; rows going with the athlete, through the real retention purge too, and a replacement not deleted or
// swapped under what it replaced; the checks' rows held while an insert is open; a re-run that converges; a first apply that meets
// a conflicting lock leaving nothing behind; nothing destructive in the file; and the runner's readiness refusing objects it did
// not produce. Spins up the disposable local embedded Postgres the other migration suites use. It never connects to production or
// staging.
//
// The label rules (the pattern current when the intervention began, the execution in force, the active review, a label's needs) are
// the ones item 15 will rely on once it removes the lesson hold with the v2 bar; the cases that need a labelled row prove them in a disposable copy with the hold
// removed (liftHold), and one case proves the hold itself on the schema as shipped.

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

const DATA_DIR = path.join(os.tmpdir(), `ppbf-knowledge-ladder-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-knowledge-ladder-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const CLEANUP_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/pilot-cleanup-deleted-data.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_knowledge_ladder_migration.sql';
const BASE_DB = 'kl_base';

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
const FK = '23503';
const UNIQUE = '23505';
const EFFECT: Verdicts = ['effect_supported', 'effect_supported', 'effect'];

type Verdicts = [string, string, string];
type Apply = (client: Client, sql: string) => Promise<void>;

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyRunner: Apply;
let migrationSql: string;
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
/** The retention purge script itself (scripts/pilot-cleanup-deleted-data.mjs), applied, against one test database; its JSON line. */
function runCleanupScript(database: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [CLEANUP_SCRIPT_PATH], {
      env: {
        ...process.env,
        AZURE_POSTGRES_CONNECTION_STRING: connectionStringFor(database),
        PPBF_EXPECTED_POSTGRES_HOSTNAME: 'localhost',
        PPBF_EXPECTED_POSTGRES_DATABASE: database,
        PPBF_POSTGRES_DISABLE_SSL: 'true',
        PPBF_RETENTION_STORAGE_ACCOUNT_URL: '',
        PPBF_RETENTION_APPLY: 'true',
      },
    }, (_error, stdout, stderr) => {
      const line = `${stdout}${stderr}`.split('\n').filter((entry) => entry.trim().startsWith('{"event":"retention.cleanup.')).pop();
      if (!line) {
        reject(new Error(`No JSON output. stdout=${stdout} stderr=${stderr}`));
        return;
      }
      resolve(JSON.parse(line) as Record<string, unknown>);
    });
  });
}
const ck = (name: string) => ({ code: CHECK, constraint: `pilot_knowledge_ladder_${name}` });
const HOLD = ck('snapshots_lesson_hold_check');

/** Item 15's step, in a disposable copy only: the v2 lesson bar lands and the lesson hold comes off, so the label rules apply. */
const liftHold = (client: Client) => client.query(
  'alter table pilot.knowledge_ladder_snapshots drop constraint pilot_knowledge_ladder_snapshots_lesson_hold_check',
);

/** The intervention began as this snapshot was saved, so it is the one its lesson stands on (the knowledge-ladder-lesson-start
 * migration, SIA-23; its own suite is knowledgeLadderLessonStart.pg.test.ts). */
const startWith = (client: Client, pattern: string, exec = EXEC) => client.query(
  `update pilot.intervention_executions set actual_start = (select created_at from pilot.knowledge_ladder_snapshots where snapshot_id = $3)
    where organization_id = $1 and execution_id = $2`, [ORG, exec, pattern],
);

/** A current established pattern snapshot and a labelled lesson standing on it (needs liftHold). */
async function ladder(client: Client): Promise<{ pattern: string; lesson: string }> {
  const pattern = await addSnapshot(client, patternRow());
  await startWith(client, pattern);
  return { pattern, lesson: await addSnapshot(client, lessonRow(pattern)) };
}

/** interventionExecutions.ts's correction: the execution superseded, a new execution_id in its lineage, the review re-pointed. */
async function correctExecution(client: Client, from: string, to: string): Promise<void> {
  await client.query("update pilot.intervention_executions set status = 'superseded' where organization_id = $1 and execution_id = $2", [ORG, from]);
  await client.query(
    `insert into pilot.intervention_executions (organization_id, execution_id, lineage_id, version, supersedes_execution_id, athlete_id, protocol_id,
       protocol_version, recorded_by_account_id, correction_reason, actual_start)
     select $1, $2, $3, 2, $4, $5, 'proto-ladder', 1, $6, 'typo', actual_start from pilot.intervention_executions where organization_id = $1 and execution_id = $4`,
    [ORG, to, `lineage-${from}`, from, ATHLETE, COACH],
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
  applyRunner = (await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href)).applyMigrationTransaction as Apply;
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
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

describe('SHADOW knowledge ladder migration (build item 13)', () => {
  test('applies on top of the full schema with exactly these columns; re-applying through the runner keeps stored rows', async () => {
    const client = await freshDatabase('kl_rerun');
    try {
      const pattern = await addSnapshot(client, patternRow());
      await startWith(client, pattern);
      await addSnapshot(client, unlabelled({ pattern }));
      await supersede(client, pattern, await addSnapshot(client, patternRow()));
      const stored = async () => {
        const rows: unknown[] = [];
        for (const table of ['snapshots', 'supersessions']) {
          rows.push((await client.query(`select * from pilot.knowledge_ladder_${table} order by 1, 2, 3`)).rows);
        }
        return rows;
      };
      const before = await stored();
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);
      expect(await stored()).toEqual(before);
      const columns = async (table: string) => (await client.query(
        `select column_name from information_schema.columns where table_schema = 'pilot' and table_name = $1 order by ordinal_position`, [table],
      )).rows.map((r: { column_name: string }) => r.column_name);
      expect(await columns('knowledge_ladder_snapshots')).toEqual([
        'organization_id', 'snapshot_id', 'athlete_id', 'behaviour_key', 'policy_kind', 'policy_id', 'policy_version', 'calibration_policy_id',
        'calibration_policy_version', 'evidence_cutoff', 'algorithm_version', 'admitted_observation_ids', 'tier', 'intervention_id', 'outcome_id',
        'pattern_snapshot_id', 'lesson_label', 'ruling_c_verdict', 'mann_whitney_nap_verdict', 'dual_criterion_verdict', 'evaluation', 'created_at',
        'ladder_sequence',
      ]);
      expect(await columns('knowledge_ladder_supersessions')).toEqual(['organization_id', 'superseded_snapshot_id', 'superseding_snapshot_id', 'recorded_at']);
      // Split in round 2: lesson confirmations return with item 15.
      expect((await client.query("select to_regclass('pilot.knowledge_ladder_lesson_confirmations') as t")).rows).toEqual([{ t: null }]);
    } finally {
      await client.end();
    }
  });

  test('the file is additive: it drops, truncates and deletes nothing, and alters or triggers on no earlier table', () => {
    const code = migrationSql.split('\n').map((line) => line.replace(/--.*$/, '')).join('\n');
    expect(code).not.toMatch(/\bdrop\s+(table|column|constraint|index|function)\b/i);
    expect(code).not.toMatch(/\b(truncate\s+(table\s+)?pilot|delete\s+from|update\s+pilot\.)/i);
    expect(code).not.toMatch(/^\s*(begin|commit)\s*;/im);
    expect(code).not.toMatch(/\balter\s+table\b/i);
    expect([...code.matchAll(/\b(?:on|create table if not exists)\s+(pilot\.[a-z_]+)/gi)].map((m) => m[1])
      .filter((table) => !table.startsWith('pilot.knowledge_ladder_'))).toEqual([]);
  });

  test('until item 15 lands the v2 lesson bar, a lesson row carries no label and ruling C abstains or is absent (D2, D5)', async () => {
    const client = await freshDatabase('kl_hold');
    try {
      const established = await addSnapshot(client, patternRow());
      expect(await inContext(client, established)).toBe(true);
      await startWith(client, established);
      // A labelled lesson that every other rule accepts (the active review, the execution in force, D23 holds) is still refused.
      for (const label of ['improved_after', 'likely_worked', 'worked_replicated']) {
        expect({ label, ...(await refusal(addSnapshot(client, lessonRow(established, { label })))) }).toEqual({ label, ...HOLD });
      }
      // Without a label, ruling C may not say effect_supported or no_effect_detected: verdict test C abstains until v2 (D2).
      for (const verdicts of [EFFECT, ['no_effect_detected', 'effect_supported', 'no_effect'], ['no_effect_detected', 'no_effect_detected', 'effect'],
        ['no_effect_detected', 'no_effect_detected', 'no_effect']] as Verdicts[]) {
        for (const pattern of [null, established]) {
          expect({ verdicts, pattern, ...(await refusal(addSnapshot(client, unlabelled({ pattern, verdicts })))) }).toEqual({ verdicts, pattern, ...HOLD });
        }
      }
      // The abstentions singleCase.ts defines (insufficient_evidence, baseline_unstable), and no verdict at all, are kept.
      for (const verdicts of [['insufficient_evidence', 'insufficient_evidence', 'effect'], ['insufficient_evidence', 'effect_supported', 'too_few_points'],
        ['baseline_unstable', 'baseline_unstable', 'effect'], ['baseline_unstable', 'effect_supported', 'baseline_already_improving']] as Verdicts[]) {
        await addSnapshot(client, unlabelled({ pattern: established, verdicts }));
      }
      await addSnapshot(client, unlabelled());
      expect((await client.query(
        "select ruling_c_verdict, count(*)::int as n from pilot.knowledge_ladder_snapshots where policy_kind = 'athlete_lesson' group by 1 order by 1",
      )).rows).toEqual([{ ruling_c_verdict: 'baseline_unstable', n: 2 }, { ruling_c_verdict: 'insufficient_evidence', n: 2 }, { ruling_c_verdict: null, n: 1 }]);
    } finally {
      await client.end();
    }
  });

  test('only the existing words, and ruling C exactly as assessRulingC combines the two tests', async () => {
    const client = await freshDatabase('kl_words');
    try {
      await liftHold(client);
      for (const tier of ['emerging', 'pattern', 'established', null]) await addSnapshot(client, patternRow({ tier }));
      const established = await addSnapshot(client, patternRow());
      await startWith(client, established);
      for (const label of ['improved_after', 'likely_worked', 'worked_replicated']) await addSnapshot(client, lessonRow(established, { label }));
      // Every combination singleCase.ts produces: either abstaining first, then an unusable baseline, then both or none.
      const combinations: Verdicts[] = [
        ['insufficient_evidence', 'insufficient_evidence', 'effect'], ['insufficient_evidence', 'effect_supported', 'too_few_points'],
        ['insufficient_evidence', 'baseline_unstable', 'too_few_points'], ['baseline_unstable', 'baseline_unstable', 'effect'],
        ['baseline_unstable', 'effect_supported', 'baseline_already_improving'], ['no_effect_detected', 'effect_supported', 'no_effect'],
        ['no_effect_detected', 'no_effect_detected', 'effect'], ['no_effect_detected', 'no_effect_detected', 'no_effect'], EFFECT,
      ];
      for (const verdicts of combinations) await addSnapshot(client, unlabelled({ verdicts }));
      // The review probe's P1 and P1b: a combined verdict other than the combination of the two stored ones.
      const mismatched: Verdicts[] = [
        ['no_effect_detected', 'insufficient_evidence', 'effect'], ['baseline_unstable', 'no_effect_detected', 'no_effect'],
        ['effect_supported', 'effect_supported', 'no_effect'], ['no_effect_detected', 'effect_supported', 'effect'],
        ['insufficient_evidence', 'baseline_unstable', 'effect'], ['effect_supported', 'insufficient_evidence', 'effect'],
      ];
      for (const verdicts of mismatched) {
        expect({ verdicts, ...(await refusal(addSnapshot(client, unlabelled({ verdicts })))) }).toEqual({ verdicts, ...ck('snapshots_ruling_c_check') });
      }
      expect(await refusal(addSnapshot(client, patternRow({ kind: 'observer_calibration', policyId: BARS.calibration, tier: null }))))
        .toEqual(ck('snapshots_kind_check'));
      expect(await refusal(addSnapshot(client, patternRow({ tier: 'habit' })))).toEqual(ck('snapshots_tier_check'));
      expect(await refusal(addSnapshot(client, lessonRow(established, { label: 'worked' })))).toEqual(ck('snapshots_label_check'));
      // Each test's own word outside its list; a combined word outside the list can never equal the combination, so ruling C refuses it.
      for (const verdicts of [['no_effect_detected', 'effect', 'no_effect'], ['no_effect_detected', 'no_effect_detected', 'effect_supported']] as Verdicts[]) {
        expect(await refusal(addSnapshot(client, unlabelled({ verdicts })))).toEqual(ck('snapshots_verdicts_check'));
      }
      expect(await refusal(addSnapshot(client, unlabelled({ verdicts: ['effect', 'no_effect_detected', 'no_effect'] })))).toEqual(ck('snapshots_ruling_c_check'));
    } finally {
      await client.end();
    }
  });

  test('a row\'s shape by kind, a label\'s needs, a tier\'s needs and the record it keeps', async () => {
    const client = await freshDatabase('kl_shape');
    try {
      await liftHold(client);
      const established = await addSnapshot(client, patternRow());
      await startWith(client, established);
      for (const over of [{ intervention: EXEC }, { outcome: REVIEW }, { pattern: established }, { verdicts: EFFECT }] as Snap[]) {
        expect(await refusal(addSnapshot(client, patternRow(over)))).toEqual(ck('snapshots_shape_check'));
      }
      expect(await refusal(addSnapshot(client, lessonRow(established, { tier: 'established' })))).toEqual(ck('snapshots_shape_check'));
      expect(await refusal(addSnapshot(client, lessonRow(established, { intervention: null, outcome: null, label: null })))).toEqual(ck('snapshots_shape_check'));
      // A label needs ruling C's effect, a pattern to stand on, and a reviewed outcome.
      for (const over of [{ verdicts: ['no_effect_detected', 'effect_supported', 'no_effect'] }, { verdicts: null }, { pattern: null }, { outcome: null }] as Snap[]) {
        expect(await refusal(addSnapshot(client, lessonRow(established, over)))).toEqual(ck('snapshots_ruling_c_check'));
      }
      await addSnapshot(client, unlabelled({ outcome: null }));
      // The review probe's P8: a tier with no calibration bar (tiers.ts: nothing counts) or with no admitted report.
      for (const over of [{ calId: null, calVersion: null }, { ids: [] }] as Snap[]) {
        expect(await refusal(addSnapshot(client, patternRow(over)))).toEqual(ck('snapshots_tier_evidence_check'));
      }
      await addSnapshot(client, patternRow({ tier: null, calId: null, calVersion: null, ids: [] }));
      for (const over of [{ ids: [OBS.mine[0], null] }, { algorithm: '' }, { algorithm: 'tiers v2' }, { evaluation: '[]' }, { evaluation: '"text"' },
        { calVersion: null }, { calId: null }] as Snap[]) {
        expect(await refusal(addSnapshot(client, patternRow(over)))).toEqual(ck('snapshots_record_check'));
      }
    } finally {
      await client.end();
    }
  });

  test('judged by this gym\'s bars in force, about a live athlete, on admitted reports of this subject, with this athlete\'s intervention for this behaviour', async () => {
    const client = await freshDatabase('kl_bars');
    try {
      const established = await addSnapshot(client, patternRow());
      for (const over of [{ policyId: BARS.lesson }, { version: 2 }, { calId: BARS.pattern }, { calVersion: 2 }] as Snap[]) {
        expect(await refusal(addSnapshot(client, patternRow(over)))).toEqual(ck('snapshots_bar_in_force'));
      }
      expect(await refusal(addSnapshot(client, lessonRow(established, { policyId: BARS.pattern })))).toEqual(ck('snapshots_bar_in_force'));
      expect(await refusal(addSnapshot(client, patternRow({ org: OTHER_ORG, ids: [OBS.otherGym] })))).toEqual(ck('snapshots_bar_in_force'));
      // The review probe's P5 and P6: reports that are not this subject's, or after the cutoff, and a cutoff in the future.
      for (const id of [OBS.otherAthlete, OBS.otherKey, OBS.late, OBS.otherGym, randomUUID()]) {
        expect(await refusal(addSnapshot(client, patternRow({ ids: [OBS.mine[0], id] })))).toEqual(ck('snapshots_admitted_evidence'));
      }
      await addSnapshot(client, patternRow({ ids: [...OBS.mine, OBS.late], cutoff: new Date(Date.now() - 1000).toISOString() }));
      expect(await refusal(addSnapshot(client, patternRow({ cutoff: '2099-01-01T00:00:00Z' })))).toEqual(ck('snapshots_cutoff_not_future'));
      // lessons.ts admitIntervention: another athlete's intervention, or one for another behaviour; an outcome of another intervention.
      for (const over of [{ intervention: OTHER_EXEC, outcome: null }, { intervention: OTHER_KEY_EXEC, outcome: null }, { outcome: OTHER_REVIEW }] as Snap[]) {
        expect(await refusal(addSnapshot(client, lessonRow(established, over)))).toEqual(ck('snapshots_own_intervention'));
      }
      await client.query('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [ORG, OTHER_ATHLETE]);
      expect(await refusal(addSnapshot(client, patternRow({ athlete: OTHER_ATHLETE, ids: [OBS.otherAthlete] })))).toEqual(ck('snapshots_live_athlete'));
      await client.query("update pilot.learning_policies set status = 'superseded' where organization_id = $1 and policy_id = $2", [ORG, BARS.pattern]);
      await client.query(
        `insert into pilot.learning_policies (organization_id, policy_kind, version, parameters, citations, ratified_by_account_id, ratified_by_role, supersedes_policy_id)
         values ($1, 'pattern_formation', 2, '{}'::jsonb, '[{"source": "s"}]'::jsonb, $2, 'organization_admin', $3)`, [ORG, OFFICE, BARS.pattern],
      );
      expect(await refusal(addSnapshot(client, patternRow()))).toEqual(ck('snapshots_bar_in_force'));
    } finally {
      await client.end();
    }
    // A report its observer has since revised is not admitted; the revision is (listBehaviourReadingsForEvaluation reads the latest).
    const revised = await freshDatabase('kl_revised');
    try {
      const revision = (await revised.query<{ observation_id: string }>(
        `insert into pilot.behaviour_observations (organization_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint,
           polarity, attribution_target, attribution_certainty, source_type, source_quality, observer_account_id, author_role, observed_at,
           supersedes_observation_id)
         select organization_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint, 'counterexample', attribution_target,
           attribution_certainty, source_type, source_quality, observer_account_id, author_role, observed_at, observation_id
           from pilot.behaviour_observations where organization_id = $1 and observation_id = $2
         returning observation_id`, [ORG, OBS.mine[0]],
      )).rows[0].observation_id;
      expect(await refusal(addSnapshot(revised, patternRow()))).toEqual(ck('snapshots_admitted_evidence'));
      expect(await refusal(addSnapshot(revised, patternRow({ ids: [OBS.mine[0]] })))).toEqual(ck('snapshots_admitted_evidence'));
      await addSnapshot(revised, patternRow({ ids: [revision, OBS.mine[1]] }));
    } finally {
      await revised.end();
    }
  });

  test('a label stands only on the execution in force and its active review; a corrected execution\'s re-evaluation replaces the lesson by lineage', async () => {
    const client = await freshDatabase('kl_lineage');
    try {
      await liftHold(client);
      const { pattern, lesson } = await ladder(client);
      const otherLineage = await addSnapshot(client, unlabelled({ intervention: SECOND_EXEC, outcome: null }));
      expect(await refusal(supersede(client, lesson, otherLineage))).toEqual(ck('supersessions_same_subject'));
      // The review probe's P4: corrected, the review moves to the new execution_id in the same lineage.
      await correctExecution(client, EXEC, 'exec-ladder-1b');
      const corrected = await addSnapshot(client, lessonRow(pattern, { intervention: 'exec-ladder-1b' }));
      await supersede(client, lesson, corrected);
      // P4b/P4c: a label on the superseded execution is refused; the record that it was evaluated is not.
      expect(await refusal(addSnapshot(client, lessonRow(pattern, { outcome: null })))).toEqual(ck('snapshots_own_intervention'));
      await addSnapshot(client, unlabelled({ outcome: null }));
      // A label on a retired review is refused.
      await client.query("update pilot.intervention_outcome_reviews set status = 'superseded' where organization_id = $1 and review_id = $2", [ORG, REVIEW]);
      expect(await refusal(addSnapshot(client, lessonRow(pattern, { intervention: 'exec-ladder-1b' })))).toEqual(ck('snapshots_own_intervention'));
      // Without a label the record of what was evaluated can still be kept.
      await addSnapshot(client, unlabelled({ intervention: 'exec-ladder-1b' }));
    } finally {
      await client.end();
    }
  });

  test('D23 in one function: established, current, both bars in force, no newer fork, this athlete and behaviour; a lesson keeps the one it began on', async () => {
    const client = await freshDatabase('kl_d23');
    try {
      await liftHold(client);
      const d23 = ck('snapshots_established_in_context');
      const whenBegun = ck('snapshots_established_when_begun');
      for (const tier of ['emerging', 'pattern']) {
        const weaker = await addSnapshot(client, patternRow({ tier }));
        expect(await inContext(client, weaker)).toBe(false);
        await startWith(client, weaker);
        expect(await refusal(addSnapshot(client, lessonRow(weaker)))).toEqual(whenBegun);
        // With no label, a lesson row may still name the standing it was evaluated against.
        await addSnapshot(client, lessonRow(weaker, { label: null }));
      }
      const otherAthlete = await addSnapshot(client, patternRow({ athlete: OTHER_ATHLETE, ids: [OBS.otherAthlete] }));
      const otherBehaviour = await addSnapshot(client, patternRow({ key: OTHER_KEY, ids: [OBS.otherKey] }));
      const { lesson } = await ladder(client);
      for (const standing of [otherAthlete, otherBehaviour, lesson]) {
        expect(await refusal(addSnapshot(client, lessonRow(standing, { label: null })))).toEqual(d23);
      }
      // A fork: an older established snapshot with a newer unreplaced one beside it is out of context; the newest is in.
      const older = await addSnapshot(client, patternRow());
      const newer = await addSnapshot(client, patternRow());
      expect([await inContext(client, older), await inContext(client, newer)]).toEqual([false, true]);
      await startWith(client, newer);
      expect(await refusal(addSnapshot(client, lessonRow(older)))).toEqual(ck('snapshots_current_when_begun'));
      await addSnapshot(client, lessonRow(newer));
      // Replaced (the review probe's P2 shape: by an emerging one): out of context now, and still what the lesson stands on (SIA-23).
      const emerging = await addSnapshot(client, patternRow({ tier: 'emerging' }));
      await supersede(client, newer, emerging);
      expect(await inContext(client, newer)).toBe(false);
      await addSnapshot(client, lessonRow(newer));
      // Its calibration bar retired, then its pattern bar (the probe's P3).
      const current = await addSnapshot(client, patternRow());
      expect(await inContext(client, current)).toBe(true);
      await startWith(client, current);
      await client.query("update pilot.learning_policies set status = 'superseded' where organization_id = $1 and policy_id = $2", [ORG, BARS.calibration]);
      expect(await inContext(client, current)).toBe(false);
      expect(await refusal(addSnapshot(client, lessonRow(current, { calId: null, calVersion: null })))).toEqual(whenBegun);
      expect(await inContext(client, randomUUID())).toBe(false);
    } finally {
      await client.end();
    }
    const client2 = await freshDatabase('kl_d23_bar');
    try {
      await liftHold(client2);
      const standing = await addSnapshot(client2, patternRow());
      await startWith(client2, standing);
      await client2.query("update pilot.learning_policies set status = 'superseded' where organization_id = $1 and policy_id = $2", [ORG, BARS.pattern]);
      expect(await inContext(client2, standing)).toBe(false);
      expect(await refusal(addSnapshot(client2, lessonRow(standing)))).toEqual(ck('snapshots_established_when_begun'));
    } finally {
      await client2.end();
    }
  });

  test('append-only: no edit, no hand delete, no delete from an unrelated nested trigger, no truncate of a table with rows', async () => {
    const client = await freshDatabase('kl_append');
    try {
      const pattern = await addSnapshot(client, patternRow());
      await startWith(client, pattern);
      const lesson = await addSnapshot(client, unlabelled({ pattern }));
      await supersede(client, pattern, await addSnapshot(client, patternRow()));
      const edits: Array<[string, string, string]> = [
        ["update pilot.knowledge_ladder_snapshots set tier = 'emerging' where snapshot_id = $1", pattern, 'snapshots_append_only'],
        ["update pilot.knowledge_ladder_snapshots set lesson_label = 'worked_replicated' where snapshot_id = $1", lesson, 'snapshots_append_only'],
        ['delete from pilot.knowledge_ladder_snapshots where snapshot_id = $1', lesson, 'snapshots_no_delete'],
        ['update pilot.knowledge_ladder_supersessions set recorded_at = now() where superseded_snapshot_id = $1', pattern, 'supersessions_append_only'],
        ['delete from pilot.knowledge_ladder_supersessions where superseded_snapshot_id = $1', pattern, 'supersessions_no_delete'],
      ];
      for (const [statement, target, name] of edits) {
        expect({ statement, ...(await refusal(client.query(statement, [target]))) }).toEqual({ statement, ...ck(name) });
      }
      // pg_trigger_depth() > 1 is not enough: a delete from someone else's trigger, with every parent still there, is refused.
      await client.query('create table public.ladder_poke (target uuid not null, ladder_table text not null)');
      await client.query(`create function public.ladder_poke_delete() returns trigger language plpgsql as $$
        begin
          if new.ladder_table = 'snapshots' then delete from pilot.knowledge_ladder_snapshots where snapshot_id = new.target;
          else delete from pilot.knowledge_ladder_supersessions where superseded_snapshot_id = new.target; end if;
          return new;
        end $$`);
      await client.query('create trigger ladder_poke_after after insert on public.ladder_poke for each row execute function public.ladder_poke_delete()');
      expect(await refusal(client.query("insert into public.ladder_poke values ($1, 'snapshots')", [lesson]))).toEqual(ck('snapshots_no_delete'));
      expect(await refusal(client.query("insert into public.ladder_poke values ($1, 'supersessions')", [pattern]))).toEqual(ck('supersessions_no_delete'));
      // The review probe's P7. (Truncating the snapshots alone is refused earlier, by the supersessions' foreign key.)
      expect(await refusal(client.query('truncate pilot.knowledge_ladder_supersessions'))).toEqual(ck('supersessions_no_truncate'));
      const both = await refusal(client.query('truncate pilot.knowledge_ladder_snapshots, pilot.knowledge_ladder_supersessions'));
      expect(both).toEqual({ code: CHECK, constraint: expect.stringMatching(/^pilot_knowledge_ladder_(snapshots|supersessions)_no_truncate$/) });
      expect((await client.query('select count(*)::int as n from pilot.knowledge_ladder_snapshots')).rows).toEqual([{ n: 3 }]);
    } finally {
      await client.end();
    }
    const snapshotsOnly = await freshDatabase('kl_truncate');
    try {
      await addSnapshot(snapshotsOnly, patternRow());
      expect(await refusal(snapshotsOnly.query('truncate pilot.knowledge_ladder_snapshots, pilot.knowledge_ladder_supersessions')))
        .toEqual(ck('snapshots_no_truncate'));
      expect(await refusal(snapshotsOnly.query('truncate pilot.organizations, pilot.accounts cascade'))).toEqual(ck('snapshots_no_truncate'));
    } finally {
      await snapshotsOnly.end();
    }
    // Empty tables lose nothing: a harness that cascade-truncates the gyms still can.
    const empty = await freshDatabase('kl_truncate_empty');
    try {
      await empty.query('truncate pilot.organizations, pilot.accounts cascade');
      expect((await empty.query('select count(*)::int as n from pilot.organizations')).rows).toEqual([{ n: 0 }]);
    } finally {
      await empty.end();
    }
    // Outside READ COMMITTED the emptiness read is the transaction's older snapshot (the delta review's T1 and S1), so a truncate
    // there is always refused: here a row committed after the snapshot was taken, and an empty table under SERIALIZABLE.
    const stale = await freshDatabase('kl_truncate_rr');
    const writer = await connect('kl_truncate_rr');
    try {
      await stale.query('begin isolation level repeatable read');
      await stale.query('select count(*) from pilot.knowledge_ladder_snapshots');
      await addSnapshot(writer, patternRow());
      expect(await refusal(stale.query('truncate pilot.knowledge_ladder_snapshots, pilot.knowledge_ladder_supersessions')))
        .toEqual({ code: CHECK, constraint: expect.stringMatching(/^pilot_knowledge_ladder_(snapshots|supersessions)_no_truncate$/) });
      await stale.query('rollback');
      expect((await stale.query('select count(*)::int as n from pilot.knowledge_ladder_snapshots')).rows).toEqual([{ n: 1 }]);
      const serializable = await freshDatabase('kl_truncate_serializable');
      try {
        await serializable.query('begin isolation level serializable');
        expect(await refusal(serializable.query('truncate pilot.knowledge_ladder_supersessions'))).toEqual(ck('supersessions_no_truncate'));
        await serializable.query('rollback');
      } finally {
        await serializable.end();
      }
    } finally {
      await writer.end();
      await stale.end();
    }
  });

  test('a supersession replaces a snapshot of the same subject by a current, later one, once, never in a loop, in a fixed order', async () => {
    const client = await freshDatabase('kl_supersede');
    try {
      const first = await addSnapshot(client, patternRow());
      const second = await addSnapshot(client, patternRow());
      const third = await addSnapshot(client, patternRow());
      const subject = ck('supersessions_same_subject');
      for (const other of [patternRow({ athlete: OTHER_ATHLETE, ids: [OBS.otherAthlete] }), patternRow({ key: OTHER_KEY, ids: [OBS.otherKey] }), unlabelled()]) {
        expect(await refusal(supersede(client, first, await addSnapshot(client, other)))).toEqual(subject);
      }
      // Itself: the order rule refuses it first (the not-self check stays as a backstop the readiness pins).
      expect(await refusal(supersede(client, first, first))).toEqual(ck('supersessions_current_later'));
      expect(await refusal(supersede(client, second, first))).toEqual(ck('supersessions_current_later'));
      await supersede(client, first, second);
      expect(await refusal(supersede(client, first, third))).toEqual({ code: UNIQUE, constraint: 'pilot_knowledge_ladder_supersessions_pkey' });
      expect(await refusal(supersede(client, third, first))).toEqual(ck('supersessions_current_later'));
      const fourth = await addSnapshot(client, patternRow());
      await supersede(client, second, fourth);
      await supersede(client, third, fourth);
      expect(await refusal(supersede(client, randomUUID(), fourth))).toEqual({ code: FK, constraint: 'pilot_knowledge_ladder_supersessions_superseded_fk' });
      const current = await client.query(
        `select s.snapshot_id from pilot.knowledge_ladder_snapshots s where s.policy_kind = 'pattern_formation' and s.athlete_id = $1 and s.behaviour_key = $2
           and not exists (select 1 from pilot.knowledge_ladder_supersessions x where x.superseded_snapshot_id = s.snapshot_id)`, [ATHLETE, KEY],
      );
      expect(current.rows).toEqual([{ snapshot_id: fourth }]);
      // Two snapshots written in one transaction: ladder_sequence, drawn under the subject lock, orders them as written (the delta
      // review's C1 and ChatGPT's round-4 finding 3: a clock time can tie or step back).
      await client.query('begin');
      const written = [await addSnapshot(client, patternRow()), await addSnapshot(client, patternRow())];
      await client.query('commit');
      const order = async (ids: string[]) => (await client.query<{ later: boolean }>(
        `select b.ladder_sequence > a.ladder_sequence as later from pilot.knowledge_ladder_snapshots a, pilot.knowledge_ladder_snapshots b
          where a.snapshot_id = $1 and b.snapshot_id = $2`, ids,
      )).rows;
      expect(await order(written)).toEqual([{ later: true }]);
      expect(await refusal(supersede(client, written[1], written[0]))).toEqual(ck('supersessions_current_later'));
      await supersede(client, written[0], written[1]);
      // created_at does not order snapshots: with the guard switched off (as an owner can), two snapshots whose clock times run backwards are
      // still ordered as written.
      await client.query('alter table pilot.knowledge_ladder_snapshots disable trigger trg_knowledge_ladder_snapshots_guard');
      const backwards = [await addSnapshot(client, patternRow({ id: randomUUID(), createdAt: new Date(Date.now() - 60_000).toISOString() })),
        await addSnapshot(client, patternRow({ id: randomUUID(), createdAt: new Date(Date.now() - 120_000).toISOString() }))];
      await client.query('alter table pilot.knowledge_ladder_snapshots enable trigger trg_knowledge_ladder_snapshots_guard');
      expect(await order(backwards)).toEqual([{ later: true }]);
      expect(await refusal(supersede(client, backwards[1], backwards[0]))).toEqual(ck('supersessions_current_later'));
      await supersede(client, backwards[0], backwards[1]);
      // The writer cannot set it: one it forces past the identity is drawn again under the lock.
      const forced = (await client.query<{ ladder_sequence: string }>(
        `insert into pilot.knowledge_ladder_snapshots (organization_id, athlete_id, behaviour_key, policy_kind, policy_id, policy_version,
           calibration_policy_id, calibration_policy_version, evidence_cutoff, algorithm_version, admitted_observation_ids, tier, evaluation, ladder_sequence)
         overriding system value
         select organization_id, athlete_id, behaviour_key, policy_kind, policy_id, policy_version, calibration_policy_id, calibration_policy_version,
           evidence_cutoff, algorithm_version, admitted_observation_ids, tier, evaluation, 1
           from pilot.knowledge_ladder_snapshots where snapshot_id = $1
         returning ladder_sequence`, [first],
      )).rows[0].ladder_sequence;
      expect(Number(forced)).toBeGreaterThan(1);
    } finally {
      await client.end();
    }
  });

  test('a supersession is checked as it is written: both snapshots already exist, under ids the database chose', async () => {
    const client = await freshDatabase('kl_written');
    try {
      const earlier = await addSnapshot(client, patternRow());
      // The id is the database's (writers read it back): one the writer names is not kept.
      const asked = randomUUID();
      expect(await addSnapshot(client, patternRow({ id: asked }))).not.toBe(asked);
      // The delta review's finding 1: a supersession written before its replacement in one transaction, for another athlete, another
      // behaviour, another kind or the same subject, is refused at once; the replacement then written under the planned id gets another.
      const variants: Array<[string, Snap]> = [
        ['another athlete', patternRow({ athlete: OTHER_ATHLETE, ids: [OBS.otherAthlete] })], ['another behaviour', patternRow({ key: OTHER_KEY, ids: [OBS.otherKey] })],
        ['another kind', unlabelled()], ['the same subject', patternRow()],
      ];
      for (const [variant, row] of variants) {
        const planned = randomUUID();
        await client.query('begin');
        expect({ variant, ...(await refusal(supersede(client, earlier, planned))) })
          .toEqual({ variant, code: FK, constraint: 'pilot_knowledge_ladder_supersessions_superseding_fk' });
        await client.query('rollback');
        await client.query('begin');
        expect(await addSnapshot(client, { ...row, id: planned })).not.toBe(planned);
        expect({ variant, ...(await refusal(supersede(client, earlier, planned))) })
          .toEqual({ variant, code: FK, constraint: 'pilot_knowledge_ladder_supersessions_superseding_fk' });
        await client.query('rollback');
      }
      expect((await client.query('select count(*)::int as n from pilot.knowledge_ladder_supersessions')).rows).toEqual([{ n: 0 }]);
      // So the purge's athlete delete is never left holding a row it cannot remove: both athletes go, with every snapshot.
      await addSnapshot(client, patternRow({ athlete: OTHER_ATHLETE, ids: [OBS.otherAthlete] }));
      for (const athlete of [OTHER_ATHLETE, ATHLETE]) {
        await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, athlete]);
      }
      expect((await client.query('select count(*)::int as n from pilot.knowledge_ladder_snapshots')).rows).toEqual([{ n: 0 }]);
    } finally {
      await client.end();
    }
  });

  test('rows are written only under READ COMMITTED: a stale read cannot replace what was replaced meanwhile', async () => {
    const a = await freshDatabase('kl_isolation');
    const b = await connect('kl_isolation');
    try {
      const chain = async () => [await addSnapshot(a, patternRow()), await addSnapshot(a, patternRow()), await addSnapshot(a, patternRow())];
      // ChatGPT round 4, finding 1: A reads under REPEATABLE READ; B replaces S2 by S3 and commits; A then replaces S1 by S2.
      const [s1, s2, s3] = await chain();
      await a.query('begin isolation level repeatable read');
      await a.query('select count(*) from pilot.knowledge_ladder_supersessions');
      await supersede(b, s2, s3);
      expect(await refusal(supersede(a, s1, s2))).toEqual(ck('supersessions_read_committed'));
      await a.query('rollback');
      // The same sequence under READ COMMITTED: the check after the subject lock sees S2 already replaced.
      const [t1, t2, t3] = await chain();
      await a.query('begin');
      await a.query('select count(*) from pilot.knowledge_ladder_supersessions');
      await supersede(b, t2, t3);
      expect(await refusal(supersede(a, t1, t2))).toEqual(ck('supersessions_current_later'));
      await a.query('rollback');
      // A snapshot is not written outside READ COMMITTED either.
      for (const level of ['repeatable read', 'serializable']) {
        await a.query(`begin isolation level ${level}`);
        expect({ level, ...(await refusal(addSnapshot(a, patternRow()))) }).toEqual({ level, ...ck('snapshots_read_committed') });
        await a.query('rollback');
      }
      await a.query('begin isolation level serializable');
      expect(await refusal(supersede(a, t1, t3))).toEqual(ck('supersessions_read_committed'));
      await a.query('rollback');
    } finally {
      await b.end();
      await a.end();
    }
  });

  test('the order of writing holds across connections: one number at a time from one sequence (CACHE 1)', async () => {
    // Two connections take turns writing one subject's snapshots; ladder_sequence must order them as written.
    const asWritten = async (database: string) => {
      const a = await connect(database);
      const b = await connect(database);
      try {
        const written: string[] = [];
        for (const client of [a, b, a, b]) written.push(await addSnapshot(client, patternRow()));
        const ordered = (await a.query<{ snapshot_id: string }>(
          'select snapshot_id from pilot.knowledge_ladder_snapshots where snapshot_id = any($1) order by ladder_sequence', [written],
        )).rows.map((r) => r.snapshot_id);
        return ordered.join() === written.join();
      } finally {
        await b.end();
        await a.end();
      }
    };
    await (await freshDatabase('kl_order')).end();
    expect(await asWritten('kl_order')).toBe(true);
    // ChatGPT round 5, finding 2, shown: with the sequence handing each connection ten numbers at once, the second connection's first
    // snapshot is numbered after the first connection's second, so the order is lost. The runner's readiness refuses that sequence.
    const cached = await freshDatabase('kl_order_cached');
    await cached.query('alter table pilot.knowledge_ladder_snapshots alter column ladder_sequence set cache 10');
    await cached.end();
    expect(await asWritten('kl_order_cached')).toBe(false);
  });

  test('one subject per ladder transaction: writers of two subjects never wait on each other; one subject\'s rows still go together', async () => {
    const a = await freshDatabase('kl_subject');
    const b = await connect('kl_subject');
    try {
      const other = { athlete: OTHER_ATHLETE, ids: [OBS.otherAthlete] };
      const [o1, o2] = [await addSnapshot(a, patternRow(other)), await addSnapshot(a, patternRow(other))];
      const one = ck('one_subject_per_transaction');
      // A wait here would end in 55P03; a refusal comes at once.
      await a.query("set lock_timeout = '300ms'");
      await b.query("set lock_timeout = '300ms'");
      // ChatGPT round 5, finding 1: A holds one subject's locks and asks for another's while B holds that one and asks for A's. Now
      // each second subject is refused before any of its locks is asked for.
      await a.query('begin');
      await addSnapshot(a, patternRow());
      await b.query('begin');
      await addSnapshot(b, patternRow(other));
      expect(await refusal(addSnapshot(a, patternRow(other)))).toEqual(one);
      expect(await refusal(addSnapshot(b, patternRow()))).toEqual(one);
      await a.query('rollback');
      await b.query('rollback');
      // A supersession of another subject too.
      await a.query('begin');
      await addSnapshot(a, patternRow());
      expect(await refusal(supersede(a, o1, o2))).toEqual(one);
      await a.query('rollback');
      // Only this subject's reports are locked: an admitted id of another athlete's report, which B holds open, is refused without
      // waiting for it.
      await b.query('begin');
      await addSnapshot(b, patternRow(other));
      expect(await refusal(addSnapshot(a, patternRow({ ids: [...OBS.mine, OBS.otherAthlete] })))).toEqual(ck('snapshots_admitted_evidence'));
      await b.query('rollback');
      // The subject goes with a savepoint rolled back, and so does its lock: B writes that subject without waiting, A another.
      await a.query('begin');
      await a.query('savepoint first');
      await addSnapshot(a, patternRow());
      await a.query('rollback to savepoint first');
      await addSnapshot(b, patternRow());
      await addSnapshot(a, patternRow(other));
      await a.query('commit');
      // One subject's rows together: two patterns, the replacement and a lesson on it, in one transaction.
      await a.query('begin');
      const [p1, p2] = [await addSnapshot(a, patternRow()), await addSnapshot(a, patternRow())];
      await supersede(a, p1, p2);
      await startWith(a, p2);
      const lesson = await addSnapshot(a, unlabelled({ pattern: p2 }));
      await a.query('commit');
      expect((await a.query('select count(*)::int as n from pilot.knowledge_ladder_snapshots where snapshot_id = any($1)', [[p1, p2, lesson]])).rows)
        .toEqual([{ n: 3 }]);
    } finally {
      await b.end();
      await a.end();
    }
  });

  test('the admitted reports are held by row locks: 20,000 of them, two snapshots, one advisory lock in all, no cap', async () => {
    const client = await freshDatabase('kl_row_locks');
    try {
      // 20,000 reports of this athlete and behaviour, each its own episode, before the cutoff. Written in batches: the learning
      // loop's guard takes each new report's episode lock, so one statement writing them all would fill the lock table itself.
      const many: string[] = [];
      for (let batch = 0; batch < 10; batch += 1) {
        many.push(...(await client.query<{ observation_id: string }>(
          `insert into pilot.behaviour_observations (organization_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint,
             polarity, attribution_target, attribution_certainty, source_type, source_quality, observer_account_id, author_role, observed_at)
           select $1, $2, $3, 'ep:' || gen_random_uuid(), 'day:2026-12-10', 'context:session', 'controlled', 'occurrence', 'athlete', 'stated', 'coach_tag',
             'high', $4, 'coach', timestamptz '2026-12-01T00:00:00Z' + ($5 * 2000 + n) * interval '1 second'
             from generate_series(1, 2000) as n
           returning observation_id`, [ORG, ATHLETE, KEY, COACH, batch],
        )).rows.map((r) => r.observation_id));
      }
      expect(new Set(many).size).toBe(20_000);
      const advisory = async () => (await client.query<{ n: number }>(
        "select count(*)::int as n from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()",
      )).rows[0].n;
      // Two snapshots of the subject in one transaction, one admitting all 20,000: the subject lock is the only advisory lock.
      await client.query('begin');
      await addSnapshot(client, patternRow({ ids: many }));
      expect(await advisory()).toBe(1);
      await addSnapshot(client, patternRow({ ids: [...OBS.mine, ...many.slice(0, 10)] }));
      expect(await advisory()).toBe(1);
      await client.query('commit');
      expect((await client.query('select count(*)::int as n from pilot.knowledge_ladder_snapshots')).rows).toEqual([{ n: 2 }]);
    } finally {
      await client.end();
    }
  });

  test('an observer\'s account going waits for an open snapshot that admitted their report, then completes', async () => {
    const writer = await freshDatabase('kl_set_null');
    const other = await connect('kl_set_null');
    const LEAVER = 'acct-ladder-leaver';
    try {
      await writer.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`, [LEAVER, ORG]);
      await writer.query('insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)', [LEAVER, ORG, 'coach']);
      const report = (await writer.query<{ observation_id: string }>(
        `insert into pilot.behaviour_observations (organization_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint,
           polarity, attribution_target, attribution_certainty, source_type, source_quality, observer_account_id, author_role, observed_at)
         values ($1, $2, $3, $4, 'day:2026-12-10', 'context:session', 'controlled', 'occurrence', 'athlete', 'stated', 'coach_tag', 'high', $5, 'coach',
           '2026-12-11T17:00:00Z')
         returning observation_id`, [ORG, ATHLETE, KEY, `ep:${randomUUID()}`, LEAVER],
      )).rows[0].observation_id;
      await other.query('delete from pilot.organization_memberships where account_id = $1', [LEAVER]);
      await writer.query('begin');
      await addSnapshot(writer, patternRow({ ids: [...OBS.mine, report] }));
      // The account's set-null on the report waits for the open insert (55P03 under a 300 ms lock_timeout) ...
      await other.query("set lock_timeout = '300ms'");
      expect((await refusal(other.query('delete from pilot.accounts where account_id = $1', [LEAVER])))?.code).toBe('55P03');
      await writer.query('commit');
      // ... and completes once it commits; the report stays admitted, without its observer.
      await other.query('delete from pilot.accounts where account_id = $1', [LEAVER]);
      expect((await other.query('select observer_account_id from pilot.behaviour_observations where observation_id = $1', [report])).rows)
        .toEqual([{ observer_account_id: null }]);
    } finally {
      await other.end();
      await writer.end();
    }
  });

  test('the purge\'s name scrub and a snapshot can deadlock: PostgreSQL breaks it (40P01), the loser rolls back whole, a retry writes', async () => {
    const snap = await freshDatabase('kl_purge_deadlock');
    const purge = await connect('kl_purge_deadlock');
    const watcher = await connect('kl_purge_deadlock');
    try {
      // Two live reports naming a person the purge removes (another child's report naming a drill partner), in the order the
      // snapshot locks them.
      const naming = async (name: string) => {
        for (let i = 0; i < 2; i += 1) {
          await snap.query(
            `insert into pilot.behaviour_observations (organization_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint,
               polarity, attribution_target, attribution_certainty, source_type, source_quality, observer_account_id, author_role, observed_at, note)
             values ($1, $2, $3, $4, 'day:2026-12-10', 'context:session', 'controlled', 'occurrence', 'athlete', 'stated', 'coach_tag', 'high', $5, 'coach',
               '2026-12-11T17:00:00Z', $6)`, [ORG, ATHLETE, KEY, `ep:${randomUUID()}`, COACH, `paired with ${name}`],
          );
        }
        return (await snap.query<{ observation_id: string }>(
          'select observation_id from pilot.behaviour_observations where organization_id = $1 and note ~* $2 order by observation_id', [ORG, name],
        )).rows.map((r) => r.observation_id);
      };
      // scrubGymNotes' statement for one report, under its pattern (pilot-cleanup-deleted-data.mjs withNameScrubPattern).
      const scrub = async (name: string, id: string) => {
        await purge.query(`select set_config('pilot.name_scrub_pattern', $1, true)`, [name]);
        return purge.query(
          `update pilot.behaviour_observations set note = left(regexp_replace(note, $2, '[name]', 'gi'), 2000)
            where organization_id = $1 and observation_id = $3 and note ~* $2`, [ORG, name, id],
        );
      };
      const pidOf = async (client: Client) => (await client.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0].pid;
      const waitsOnALock = async (pid: number) => {
        for (let attempt = 0; attempt < 200; attempt += 1) {
          const activity = await watcher.query<{ wait_event_type: string | null }>('select wait_event_type from pg_stat_activity where pid = $1', [pid]);
          if (activity.rows[0]?.wait_event_type === 'Lock') return true;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        return false;
      };
      const snapshots = async () => (await watcher.query<{ n: number }>('select count(*)::int as n from pilot.knowledge_ladder_snapshots')).rows[0].n;
      const snapPid = await pidOf(snap);
      const purgePid = await pidOf(purge);

      // 1. The snapshot loses. The purge has scrubbed the later report; the snapshot locks the earlier and waits for the later; the
      // purge then reaches the earlier. The snapshot's deadlock check runs first (the purge's is set far off), so it is the one
      // rolled back: whole, nothing written. The purge goes on and commits; the writer's retry of the whole transaction writes.
      // The snapshot's check at 5 s, not 1 s, so a slow runner starting the purge's second wait late cannot flip the loser.
      const [lo1, hi1] = await naming('Rosa');
      await purge.query("set deadlock_timeout = '60s'");
      await snap.query("set deadlock_timeout = '5s'");
      await purge.query('begin');
      expect((await scrub('Rosa', hi1)).rowCount).toBe(1);
      await snap.query('begin');
      const lost = refusal(addSnapshot(snap, patternRow({ ids: [...OBS.mine, lo1, hi1] })));
      expect(await waitsOnALock(snapPid)).toBe(true);
      const purgeGoesOn = scrub('Rosa', lo1);
      expect((await lost)?.code).toBe('40P01');
      await snap.query('rollback');
      expect((await purgeGoesOn).rowCount).toBe(1);
      await purge.query('commit');
      expect(await snapshots()).toBe(0);
      await snap.query('begin');
      await addSnapshot(snap, patternRow({ ids: [...OBS.mine, lo1, hi1] }));
      await snap.query('commit');
      expect(await snapshots()).toBe(1);

      // 2. The purge loses, inside its savepoint for the person (as at pilot-cleanup-deleted-data.mjs rollback to savepoint
      // purge_athlete): it rolls back to the savepoint, which frees the report it held, and the snapshot then writes.
      const [lo2, hi2] = await naming('Tomas');
      await purge.query("set deadlock_timeout = '1s'");
      await snap.query("set deadlock_timeout = '60s'");
      await purge.query('begin');
      await purge.query('savepoint purge_athlete');
      expect((await scrub('Tomas', hi2)).rowCount).toBe(1);
      await snap.query('begin');
      const waits = addSnapshot(snap, patternRow({ ids: [...OBS.mine, lo2, hi2] }));
      expect(await waitsOnALock(snapPid)).toBe(true);
      const purgeLoses = refusal(scrub('Tomas', lo2));
      expect(await waitsOnALock(purgePid)).toBe(true);
      expect((await purgeLoses)?.code).toBe('40P01');
      await purge.query('rollback to savepoint purge_athlete');
      await waits;
      await snap.query('commit');
      await purge.query('commit');
      expect(await snapshots()).toBe(2);
      expect((await watcher.query<{ n: number }>("select count(*)::int as n from pilot.behaviour_observations where note ~* 'Tomas'")).rows)
        .toEqual([{ n: 2 }]);
    } finally {
      await watcher.end();
      await purge.end();
      await snap.end();
    }
  });

  test('a revision of an admitted report and a snapshot admitting it take turns at the report\'s row', async () => {
    const writer = await freshDatabase('kl_episode');
    const reviser = await connect('kl_episode');
    const watcher = await connect('kl_episode');
    try {
      const episode = (await writer.query<{ episode_id: string }>(
        'select episode_id from pilot.behaviour_observations where organization_id = $1 and observation_id = $2', [ORG, OBS.mine[0]],
      )).rows[0].episode_id;
      // behaviourObservations.ts lockEpisode, word for word, then the revision it guards (the observer's own, same episode).
      const lockEpisode = (client: Client) => client.query(
        `select pg_advisory_xact_lock(hashtextextended('pilot.behaviour_observations|' || $1 || '|' || $2, 0))`, [ORG, episode],
      );
      const revise = (client: Client) => client.query(
        `insert into pilot.behaviour_observations (organization_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint,
           polarity, attribution_target, attribution_certainty, source_type, source_quality, observer_account_id, author_role, observed_at,
           supersedes_observation_id)
         select organization_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint, 'counterexample', attribution_target,
           attribution_certainty, source_type, source_quality, observer_account_id, author_role, observed_at, observation_id
           from pilot.behaviour_observations where organization_id = $1 and observation_id = $2`, [ORG, OBS.mine[0]],
      );
      // A snapshot insert that admitted the report holds its row FOR UPDATE: the revision, whose supersedes key key-share-locks that
      // row, waits for it. The episode itself is free (no advisory lock but the subject's), so a new report of the moment that is not
      // a revision, another coach's, is not held back.
      await writer.query('begin');
      await addSnapshot(writer, patternRow());
      await reviser.query("set lock_timeout = '300ms'");
      expect((await refusal(revise(reviser)))?.code).toBe('55P03');
      await reviser.query('begin');
      await lockEpisode(reviser);
      await reviser.query('rollback');
      await writer.query('commit');
      // An open revision (lockEpisode, then the insert): the snapshot insert waits, and once the revision commits it sees the
      // report revised.
      await reviser.query("set lock_timeout = '30s'");
      await reviser.query('begin');
      await lockEpisode(reviser);
      await revise(reviser);
      const writerPid = (await writer.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0].pid;
      const pending = refusal(addSnapshot(writer, patternRow()));
      let waiting = false;
      for (let attempt = 0; attempt < 100 && !waiting; attempt += 1) {
        const activity = await watcher.query<{ wait_event_type: string | null }>('select wait_event_type from pg_stat_activity where pid = $1', [writerPid]);
        waiting = activity.rows[0]?.wait_event_type === 'Lock';
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(waiting).toBe(true);
      await reviser.query('commit');
      expect(await pending).toEqual(ck('snapshots_admitted_evidence'));
      await addSnapshot(writer, patternRow({ ids: [OBS.mine[1]] }));
    } finally {
      await watcher.end();
      await reviser.end();
      await writer.end();
    }
  });

  test('the retention purge removes a deleted athlete\'s ladder, chains and lessons on a pattern included, and keeps the other athlete\'s', async () => {
    const client = await freshDatabase('kl_purge');
    try {
      const [p1, p2, p3] = [await addSnapshot(client, patternRow()), await addSnapshot(client, patternRow()), await addSnapshot(client, patternRow())];
      await supersede(client, p1, p2);
      await supersede(client, p2, p3);
      await startWith(client, p3);
      const [l1, l2] = [await addSnapshot(client, unlabelled({ pattern: p3 })), await addSnapshot(client, unlabelled({ pattern: p3 }))];
      await supersede(client, l1, l2);
      const other = { athlete: OTHER_ATHLETE, ids: [OBS.otherAthlete] };
      const [o1, o2] = [await addSnapshot(client, patternRow(other)), await addSnapshot(client, patternRow(other))];
      await supersede(client, o1, o2);
      await startWith(client, o2, OTHER_EXEC);
      const ol = await addSnapshot(client, unlabelled({ ...other, intervention: OTHER_EXEC, outcome: OTHER_REVIEW, pattern: o2 }));
      await client.query(
        `update pilot.athletes set active_flag = false, deleted_at = now() - interval '3 years' where organization_id = $1 and athlete_id = $2`,
        [ORG, ATHLETE],
      );
      // The real script, as the retention workflow runs it: one transaction, committed.
      const event = await runCleanupScript('kl_purge');
      expect({ event: event.event, athletes: event.athletes, blocked: event.blocked }).toEqual({ event: 'retention.cleanup.completed', athletes: 1, blocked: 0 });
      expect((await client.query('select count(*)::int as n from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE])).rows)
        .toEqual([{ n: 0 }]);
      expect((await client.query('select snapshot_id from pilot.knowledge_ladder_snapshots order by ladder_sequence')).rows.map((r: { snapshot_id: string }) => r.snapshot_id))
        .toEqual([o1, o2, ol]);
      expect((await client.query('select superseded_snapshot_id, superseding_snapshot_id from pilot.knowledge_ladder_supersessions')).rows)
        .toEqual([{ superseded_snapshot_id: o1, superseding_snapshot_id: o2 }]);
    } finally {
      await client.end();
    }
  });

  test('rows go with the athlete; a replacement is not deleted while what it replaced stands', async () => {
    const client = await freshDatabase('kl_cascade');
    try {
      // Written oldest first, so the athlete's cascade meets the replacement before what it replaced on the newest-first index.
      const pattern = await addSnapshot(client, patternRow());
      await supersede(client, pattern, await addSnapshot(client, patternRow()));
      const lesson = await addSnapshot(client, unlabelled({ outcome: null }));
      await correctExecution(client, EXEC, 'exec-ladder-1b');
      const corrected = await addSnapshot(client, unlabelled({ intervention: 'exec-ladder-1b', outcome: null }));
      await supersede(client, lesson, corrected);
      // Deleting the corrected execution would take the replacement and leave the lesson it replaced looking current.
      expect(await refusal(client.query("delete from pilot.intervention_executions where organization_id = $1 and execution_id = 'exec-ladder-1b'", [ORG])))
        .toEqual({ code: FK, constraint: 'pilot_knowledge_ladder_supersessions_superseding_fk' });
      // Nor swapped (the delta review's X1): deleted and written again under its id as another athlete's in one transaction, the new
      // row gets its own id and the commit is refused.
      await client.query('begin');
      await client.query("delete from pilot.intervention_executions where organization_id = $1 and execution_id = 'exec-ladder-1b'", [ORG]);
      expect(await addSnapshot(client, patternRow({ athlete: OTHER_ATHLETE, ids: [OBS.otherAthlete], id: corrected }))).not.toBe(corrected);
      expect(await refusal(client.query('commit'))).toEqual({ code: FK, constraint: 'pilot_knowledge_ladder_supersessions_superseding_fk' });
      expect((await client.query('select count(*)::int as n from pilot.knowledge_ladder_snapshots where snapshot_id = $1', [corrected])).rows).toEqual([{ n: 1 }]);
      const kept = await addSnapshot(client, patternRow({ athlete: OTHER_ATHLETE, ids: [OBS.otherAthlete] }));
      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);
      expect((await client.query('select snapshot_id from pilot.knowledge_ladder_snapshots')).rows).toEqual([{ snapshot_id: kept }]);
      expect((await client.query('select count(*)::int as n from pilot.knowledge_ladder_supersessions')).rows).toEqual([{ n: 0 }]);
    } finally {
      await client.end();
    }
  });

  test('while an insert is open, the bars, the athlete, the execution and the review it relied on cannot change under it', async () => {
    const writer = await freshDatabase('kl_race');
    const other = await connect('kl_race');
    try {
      // A labelled lesson takes the most locks (the pattern's bars too): the rule item 15 relies on once the hold comes off.
      await liftHold(writer);
      const pattern = await addSnapshot(writer, patternRow());
      await startWith(writer, pattern);
      await writer.query('begin');
      await addSnapshot(writer, lessonRow(pattern));
      await other.query("set lock_timeout = '300ms'");
      const changes: Array<[string, unknown[]]> = [
        ["update pilot.learning_policies set status = 'superseded' where organization_id = $1 and policy_id = $2", [ORG, BARS.lesson]],
        ["update pilot.learning_policies set status = 'superseded' where organization_id = $1 and policy_id = $2", [ORG, BARS.pattern]],
        ["update pilot.learning_policies set status = 'superseded' where organization_id = $1 and policy_id = $2", [ORG, BARS.calibration]],
        ['update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]],
        ["update pilot.intervention_executions set status = 'superseded' where organization_id = $1 and execution_id = $2", [ORG, EXEC]],
        ["update pilot.intervention_outcome_reviews set status = 'superseded' where organization_id = $1 and review_id = $2", [ORG, REVIEW]],
      ];
      for (const [statement, values] of changes) {
        expect({ statement, code: (await refusal(other.query(statement, values)))?.code }).toEqual({ statement, code: '55P03' });
      }
      // A newer pattern snapshot of the same subject waits too (the subject lock), so no fork lands under the lesson.
      expect((await refusal(addSnapshot(other, patternRow())))?.code).toBe('55P03');
      await writer.query('commit');
      await other.query("update pilot.learning_policies set status = 'superseded' where organization_id = $1 and policy_id = $2", [ORG, BARS.lesson]);
    } finally {
      await other.end();
      await writer.end();
    }
  });

  test('the runner refuses an object it did not produce', async () => {
    const S = 'pilot.knowledge_ladder_snapshots';
    const swap = (table: string, name: string, definition: string) =>
      `alter table ${table} drop constraint pilot_knowledge_ladder_${name}, add constraint pilot_knowledge_ladder_${name} ${definition}`;
    const weakened: Array<[string, string, RegExp]> = [
      ['a label check that admits another word', swap(S, 'snapshots_label_check', "check (lesson_label in ('improved_after', 'likely_worked', 'worked_replicated', 'worked'))"), /\bsnapshots_label_check_ready\b/],
      ['a kind check that admits the calibration bar', swap(S, 'snapshots_kind_check', "check (policy_kind in ('pattern_formation', 'athlete_lesson', 'observer_calibration'))"), /\bsnapshots_kind_check_ready\b/],
      ['a ruling C check with no label rule', swap(S, 'snapshots_ruling_c_check', "check (ruling_c_verdict is not null or ruling_c_verdict is null)"), /\bsnapshots_ruling_c_check_ready\b/],
      ['a tier check that needs no calibration', swap(S, 'snapshots_tier_evidence_check', 'check (tier is null or cardinality(admitted_observation_ids) > 0)'), /\bsnapshots_tier_evidence_check_ready\b/],
      ['a lesson hold that lets no_effect_detected through', swap(S, 'snapshots_lesson_hold_check', "check (lesson_label is null and ruling_c_verdict is distinct from 'effect_supported')"), /\bsnapshots_lesson_hold_check_ready\b/],
      ['a pattern-snapshot index over every row', 'drop index pilot.idx_knowledge_ladder_snapshots_pattern; create index idx_knowledge_ladder_snapshots_pattern on pilot.knowledge_ladder_snapshots (organization_id, pattern_snapshot_id)', /\bsnapshots_pattern_index_ready\b/],
      ['an athlete key that does not cascade', swap(S, 'snapshots_athlete_fk', 'foreign key (organization_id, athlete_id) references pilot.athletes (organization_id, athlete_id)'), /\bsnapshots_athlete_fk_ready\b/],
      ['a gym key that does not cascade', swap(S, 'snapshots_organization_fk', 'foreign key (organization_id) references pilot.organizations (organization_id)'), /\bsnapshots_organization_fk_ready\b/],
      ['a replacement key that cascades', swap('pilot.knowledge_ladder_supersessions', 'supersessions_superseding_fk', 'foreign key (organization_id, superseding_snapshot_id) references pilot.knowledge_ladder_snapshots (organization_id, snapshot_id) on delete cascade'), /\bsupersessions_superseding_fk_ready\b/],
      ['a nullable algorithm version', `alter table ${S} alter column algorithm_version drop not null`, /\bsnapshots_columns_ready\b/],
      ['a subject index by display time', 'drop index pilot.idx_knowledge_ladder_snapshots_subject; create index idx_knowledge_ladder_snapshots_subject on pilot.knowledge_ladder_snapshots (organization_id, athlete_id, behaviour_key, policy_kind, created_at desc)', /\bsnapshots_subject_index_ready\b/],
      ['a writing order a writer can set', `alter table ${S} alter column ladder_sequence set generated by default`, /\bsnapshots_columns_ready\b/],
      ['a writing order drawn fifty numbers at a time', `alter table ${S} alter column ladder_sequence set cache 50`, /\bladder_sequence_ready\b/],
      ['a writing order that wraps around', `alter table ${S} alter column ladder_sequence set cycle`, /\bladder_sequence_ready\b/],
      ['a writing order that counts down', `alter table ${S} alter column ladder_sequence set increment by -1`, /\bladder_sequence_ready\b/],
    ];
    for (const [label, statement, failure] of weakened) {
      const client = await freshDatabase('kl_ready');
      try {
        await client.query(statement);
        const outcome = await applyRunner(client, migrationSql).then(() => 'accepted', (error: Error) => error.message);
        expect({ label, outcome }).toEqual({ label, outcome: expect.stringMatching(/^KNOWLEDGE_LADDER_NOT_READY: /) });
        expect({ label, outcome }).toEqual({ label, outcome: expect.stringMatching(failure) });
      } finally {
        await client.end();
      }
    }
    // A writing order set back below the numbers already written (Claude's round-5 note: a restart reused 2), with rows to collide with.
    {
      const client = await freshDatabase('kl_ready');
      try {
        await addSnapshot(client, patternRow());
        await addSnapshot(client, patternRow());
        await client.query(`alter table ${S} alter column ladder_sequence restart with 1`);
        const outcome = await applyRunner(client, migrationSql).then(() => 'accepted', (error: Error) => error.message);
        expect(outcome).toMatch(/^KNOWLEDGE_LADDER_NOT_READY: .*\bladder_sequence_ready\b/);
      } finally {
        await client.end();
      }
    }
    // A guard dropped and re-made without one of its events: the file re-makes it, so this is checked on readiness alone.
    for (const [label, statement, failure] of [
      ['a supersession guard that no longer fires on delete', 'drop trigger trg_knowledge_ladder_supersessions_guard on pilot.knowledge_ladder_supersessions; create trigger trg_knowledge_ladder_supersessions_guard before insert or update on pilot.knowledge_ladder_supersessions for each row execute function pilot.knowledge_ladder_supersessions_guard()', /\bsupersessions_guard_ready\b/],
      ['no truncate guard on the snapshots', 'drop trigger trg_knowledge_ladder_snapshots_no_truncate on pilot.knowledge_ladder_snapshots', /\bsnapshots_truncate_guard_ready\b/],
      ['no READ COMMITTED rule', 'drop function pilot.knowledge_ladder_read_committed(text)', /\bread_committed_ready\b/],
    ] as Array<[string, string, RegExp]>) {
      const client = await freshDatabase('kl_ready');
      try {
        await client.query(statement);
        const outcome = await applyRunner(client, 'select 1').then(() => 'accepted', (error: Error) => error.message);
        expect({ label, outcome }).toEqual({ label, outcome: expect.stringMatching(failure) });
      } finally {
        await client.end();
      }
    }
  });

  test('a first apply that meets a conflicting lock gives up after 10 s, leaves nothing behind, and the re-run applies', async () => {
    const client = await freshDatabase('kl_contended');
    const holder = await connect('kl_contended');
    const ladderObjects = async () => (await client.query<{ relations: number; functions: number; triggers: number }>(
      `select (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
                where n.nspname = 'pilot' and c.relname like '%knowledge_ladder%')::int as relations,
              (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'pilot' and p.proname like 'knowledge_ladder%')::int as functions,
              (select count(*) from pg_trigger where tgname like 'trg_knowledge_ladder%')::int as triggers`,
    )).rows[0];
    try {
      // Tables (with their indexes and the identity sequence), functions and triggers as shipped; then this copy as it stood before
      // the migration, with none of them.
      // The later migration's own objects first (knowledge-ladder-lesson-start), so what is compared is this migration's alone.
      await client.query(`drop trigger trg_knowledge_ladder_snapshots_lesson_start on pilot.knowledge_ladder_snapshots;
        drop function pilot.knowledge_ladder_lesson_start_guard(), pilot.knowledge_ladder_established_when_begun(text, text),
          pilot.knowledge_ladder_snapshot_when_begun(text, text)`);
      const shipped = await ladderObjects();
      expect(shipped.relations).toBeGreaterThan(2);
      await client.query(`drop table pilot.knowledge_ladder_supersessions, pilot.knowledge_ladder_snapshots;
        drop function pilot.knowledge_ladder_snapshots_guard(), pilot.knowledge_ladder_supersessions_guard(), pilot.knowledge_ladder_truncate_guard(),
          pilot.knowledge_ladder_established_in_context(text, uuid), pilot.knowledge_ladder_read_committed(text), pilot.knowledge_ladder_lock(text, text, text)`);
      const none = { relations: 0, functions: 0, triggers: 0 };
      expect(await ladderObjects()).toEqual(none);
      // A write to the athletes left open (the lock any athlete write holds to commit): the athlete key's lock waits for it.
      await holder.query('begin');
      await holder.query('lock table pilot.athletes in row exclusive mode');
      const started = Date.now();
      expect(await applyRunner(client, migrationSql).then(() => 'applied', (error: { code?: string }) => error.code)).toBe('55P03');
      expect(Date.now() - started).toBeGreaterThanOrEqual(9_000);
      expect(await ladderObjects()).toEqual(none);
      await holder.query('rollback');
      // The re-run applies (its readiness passes inside the runner) and the ladder takes rows.
      await applyRunner(client, migrationSql);
      expect(await ladderObjects()).toEqual(shipped);
      await addSnapshot(client, patternRow());
    } finally {
      await holder.end();
      await client.end();
    }
  });
});
