// Real PostgreSQL contract test for pilot_slice_postgres_knowledge_ladder_migration.sql (SHADOW build item 13: the knowledge
// ladder's snapshot, supersession and lesson-confirmation tables).
//
// What needs a real database to prove: the three tables and their columns; only the existing words (kinds, tiers, labels,
// verdicts, staff roles); a row's shape by kind and ruling C's two tests; the bar in force, the athlete and the intervention a
// snapshot names; D23 (a label stands only on a current `established` pattern snapshot under the bar in force); supersession of
// the same subject by a current, later snapshot, at most once, never in a loop; a confirmation only of a current labelled lesson,
// by active staff of this gym, once each; no row edited or deleted by hand; rows going with the athlete and a confirmer's account
// going leaving the confirmation; a re-run that converges and keeps stored rows; nothing destructive in the file; and the
// runner's readiness refusing objects it did not produce. Spins up the disposable local embedded Postgres the other migration
// suites use. It never connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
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
const MIGRATION_FILE = 'pilot_slice_postgres_knowledge_ladder_migration.sql';
const BASE_DB = 'kl_base';

const ORG = 'org-ladder';
const OTHER_ORG = 'org-ladder-other';
const COACH = 'acct-ladder-coach';
const SECOND_COACH = 'acct-ladder-coach-2';
const OFFICE = 'acct-ladder-office';
const LAPSED = 'acct-ladder-lapsed';
const LEAVER = 'acct-ladder-leaver';
const OTHER_COACH = 'acct-ladder-other-gym';
const ATHLETE = 'ATH-LADDER-1';
const OTHER_ATHLETE = 'ATH-LADDER-2';
const KEY = 'drops_lead_hand';
const OTHER_KEY = 'squares_up_on_hook';
const EXEC = 'exec-ladder-1';
const OTHER_EXEC = 'exec-ladder-2';
const SECOND_EXEC = 'exec-ladder-3';
const REVIEW = 'rev-ladder-1';
const OTHER_REVIEW = 'rev-ladder-2';

const CHECK = '23514';
const FK = '23503';
const UNIQUE = '23505';
const EFFECT: [string, string, string] = ['effect_supported', 'effect_supported', 'effect'];

type Apply = (client: Client, sql: string) => Promise<void>;

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyRunner: Apply;
let migrationSql: string;
const BARS = { pattern: '', calibration: '', lesson: '' };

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

/** A copy of the seeded base database, so each test starts from the same gym. */
async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name} template ${BASE_DB}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

async function seed(client: Client): Promise<void> {
  await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active'), ($2, $2, 'active')`, [ORG, OTHER_ORG]);
  const people: Array<[string, string, string, boolean]> = [
    [COACH, 'coach', ORG, true], [SECOND_COACH, 'coach', ORG, true], [OFFICE, 'organization_admin', ORG, true],
    [LAPSED, 'coach', ORG, false], [LEAVER, 'coach', ORG, true], [OTHER_COACH, 'coach', OTHER_ORG, true],
  ];
  for (const [account, role, org, active] of people) {
    await client.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [account, role, org]);
    await client.query('insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, $4)', [account, org, role, active]);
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
  for (const kind of ['pattern_formation', 'observer_calibration', 'athlete_lesson'] as const) {
    const row = await client.query<{ policy_id: string }>(
      `insert into pilot.learning_policies (organization_id, policy_kind, version, parameters, citations, ratified_by_account_id, ratified_by_role)
       values ($1, $2, 1, '{}'::jsonb, '[{"source": "the approved threshold research"}]'::jsonb, $3, 'organization_admin') returning policy_id`,
      [ORG, kind, OFFICE],
    );
    BARS[kind === 'pattern_formation' ? 'pattern' : kind === 'observer_calibration' ? 'calibration' : 'lesson'] = row.rows[0].policy_id;
  }
  await client.query(
    `insert into pilot.intervention_protocols (organization_id, protocol_id, lineage_id, title, target_problem, hypothesis, intervention_description, expected_outcome, created_by_account_id)
     values ($1, 'proto-ladder', 'proto-ladder', 't', 'p', 'h', 'd', 'o', $2)`,
    [ORG, OFFICE],
  );
  for (const [exec, athlete, review] of [[EXEC, ATHLETE, REVIEW], [OTHER_EXEC, OTHER_ATHLETE, OTHER_REVIEW], [SECOND_EXEC, ATHLETE, null]]) {
    await client.query(
      `insert into pilot.intervention_executions (organization_id, execution_id, lineage_id, athlete_id, protocol_id, protocol_version, recorded_by_account_id)
       values ($1, $2, $2, $3, 'proto-ladder', 1, $4)`,
      [ORG, exec, athlete, COACH],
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
  calId?: string | null; calVersion?: number | null; ids?: Array<string | null>; algorithm?: string; tier?: string | null;
  intervention?: string | null; outcome?: string | null; pattern?: string | null; label?: string | null;
  verdicts?: [string, string, string] | null; evaluation?: string;
}
const patternRow = (over: Snap = {}): Snap => ({ kind: 'pattern_formation', policyId: BARS.pattern, tier: 'established', ...over });
const lessonRow = (pattern: string | null, over: Snap = {}): Snap => ({
  kind: 'athlete_lesson', policyId: BARS.lesson, tier: null, intervention: EXEC, outcome: REVIEW, pattern, label: 'likely_worked', verdicts: EFFECT, ...over,
});

async function addSnapshot(client: Client, s: Snap): Promise<string> {
  const verdicts = s.verdicts ?? [null, null, null];
  const row = await client.query<{ snapshot_id: string }>(
    `insert into pilot.knowledge_ladder_snapshots (organization_id, athlete_id, behaviour_key, policy_kind, policy_id, policy_version,
       calibration_policy_id, calibration_policy_version, evidence_cutoff, algorithm_version, admitted_observation_ids, tier, intervention_id,
       outcome_id, pattern_snapshot_id, lesson_label, ruling_c_verdict, mann_whitney_nap_verdict, dual_criterion_verdict, evaluation)
     values ($1, $2, $3, $4, $5, $6, $7, $8, '2026-12-20T12:00:00Z', $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19::jsonb)
     returning snapshot_id`,
    [s.org ?? ORG, s.athlete ?? ATHLETE, s.key ?? KEY, s.kind, s.policyId, s.version === undefined ? 1 : s.version,
      s.calId === undefined ? BARS.calibration : s.calId, s.calVersion === undefined ? 1 : s.calVersion, s.algorithm ?? 'tiers@0acf5b2b',
      s.ids ?? [randomUUID(), randomUUID()], s.tier ?? null, s.intervention ?? null, s.outcome ?? null, s.pattern ?? null, s.label ?? null,
      verdicts[0], verdicts[1], verdicts[2], s.evaluation ?? '{"humanReviewRequired": true}'],
  );
  return row.rows[0].snapshot_id;
}
const supersede = (client: Client, earlier: string, later: string, org = ORG) => client.query(
  'insert into pilot.knowledge_ladder_supersessions (organization_id, superseded_snapshot_id, superseding_snapshot_id) values ($1, $2, $3)', [org, earlier, later],
);
const confirm = (client: Client, snapshot: string, account: string | null = COACH, role = 'coach', org = ORG) => client.query(
  `insert into pilot.knowledge_ladder_lesson_confirmations (organization_id, snapshot_id, confirmed_by_account_id, confirmed_by_role)
   values ($1, $2, $3, $4) returning confirmation_id`, [org, snapshot, account, role],
);

async function refusal(promise: Promise<unknown>): Promise<{ code?: string; constraint?: string } | null> {
  return promise.then(
    () => null,
    (error: { code?: string; constraint?: string }) => ({ code: error.code, constraint: error.constraint }),
  );
}
const ck = (name: string) => ({ code: CHECK, constraint: `pilot_knowledge_ladder_${name}` });

/** A current established pattern snapshot and a labelled lesson standing on it. */
async function ladder(client: Client): Promise<{ pattern: string; lesson: string }> {
  const pattern = await addSnapshot(client, patternRow());
  return { pattern, lesson: await addSnapshot(client, lessonRow(pattern)) };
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
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`create database ${BASE_DB}`);
  await admin.end();
  const base = new Client({ connectionString: connectionStringFor(BASE_DB) });
  await base.connect();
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
      const { pattern, lesson } = await ladder(client);
      const replacement = await addSnapshot(client, patternRow());
      await supersede(client, pattern, replacement);
      await confirm(client, lesson);
      const stored = async () => {
        const rows: unknown[] = [];
        for (const table of ['snapshots', 'supersessions', 'lesson_confirmations']) {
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
      ]);
      expect(await columns('knowledge_ladder_supersessions')).toEqual(['organization_id', 'superseded_snapshot_id', 'superseding_snapshot_id', 'recorded_at']);
      // The confirmation itself and nothing else (D3): no label, intervention or outcome of its own.
      expect(await columns('knowledge_ladder_lesson_confirmations')).toEqual([
        'organization_id', 'confirmation_id', 'snapshot_id', 'confirmed_by_account_id', 'confirmed_by_role', 'confirmed_at',
      ]);
    } finally {
      await client.end();
    }
  });

  test('the file is additive: it drops, truncates and deletes nothing, and alters or triggers on no earlier table', () => {
    const code = migrationSql.split('\n').map((line) => line.replace(/--.*$/, '')).join('\n');
    expect(code).not.toMatch(/\bdrop\s+(table|column|constraint|index|function)\b/i);
    expect(code).not.toMatch(/\b(truncate|delete\s+from|update\s+pilot\.)/i);
    expect(code).not.toMatch(/^\s*(begin|commit)\s*;/im);
    expect(code).not.toMatch(/\balter\s+table\b/i);
    expect([...code.matchAll(/\b(?:on|create table if not exists)\s+(pilot\.[a-z_]+)/gi)].map((m) => m[1])
      .filter((table) => !table.startsWith('pilot.knowledge_ladder_'))).toEqual([]);
  });

  test('only the existing words: kinds, tiers, labels, both tests\' verdicts and staff roles', async () => {
    const client = await freshDatabase('kl_words');
    try {
      for (const tier of ['emerging', 'pattern', 'established', null]) await addSnapshot(client, patternRow({ tier }));
      const established = await addSnapshot(client, patternRow());
      for (const label of ['improved_after', 'likely_worked', 'worked_replicated']) {
        const lesson = await addSnapshot(client, lessonRow(established, { label }));
        await confirm(client, lesson, OFFICE, 'organization_admin');
      }
      await addSnapshot(client, lessonRow(null, { label: null, verdicts: ['no_effect_detected', 'effect_supported', 'no_effect'] }));
      await addSnapshot(client, lessonRow(null, { label: null, verdicts: ['insufficient_evidence', 'insufficient_evidence', 'too_few_points'] }));
      await addSnapshot(client, lessonRow(null, { label: null, verdicts: ['baseline_unstable', 'no_effect_detected', 'baseline_already_improving'] }));
      // A kind of bar that is not an evaluator's, under a real bar of that kind: its own check refuses it.
      expect(await refusal(addSnapshot(client, patternRow({ kind: 'observer_calibration', policyId: BARS.calibration, tier: null }))))
        .toEqual(ck('snapshots_kind_check'));
      expect(await refusal(addSnapshot(client, patternRow({ tier: 'habit' })))).toEqual(ck('snapshots_tier_check'));
      expect(await refusal(addSnapshot(client, lessonRow(established, { label: 'worked' })))).toEqual(ck('snapshots_label_check'));
      // Each misspelling sits where ruling C's own check holds, so the word list is what refuses it.
      for (const verdicts of [['effect', 'no_effect_detected', 'no_effect'], ['no_effect_detected', 'effect', 'no_effect'], ['no_effect_detected', 'no_effect_detected', 'effect_supported']]) {
        expect(await refusal(addSnapshot(client, lessonRow(null, { label: null, verdicts: verdicts as [string, string, string] })))).toEqual(ck('snapshots_verdicts_check'));
      }
      expect(await refusal(confirm(client, (await ladder(client)).lesson, COACH, 'athlete'))).toEqual(ck('confirmations_role_check'));
    } finally {
      await client.end();
    }
  });

  test('a row\'s shape by kind, ruling C\'s two tests, and the record it keeps', async () => {
    const client = await freshDatabase('kl_shape');
    try {
      const established = await addSnapshot(client, patternRow());
      for (const over of [{ intervention: EXEC }, { outcome: REVIEW }, { pattern: established }, { verdicts: EFFECT }] as Snap[]) {
        expect(await refusal(addSnapshot(client, patternRow(over)))).toEqual(ck('snapshots_shape_check'));
      }
      expect(await refusal(addSnapshot(client, lessonRow(established, { tier: 'established' })))).toEqual(ck('snapshots_shape_check'));
      expect(await refusal(addSnapshot(client, lessonRow(established, { intervention: null, outcome: null })))).toEqual(ck('snapshots_shape_check'));
      // Ruling C: no effect unless both tests find one, and no label without an effect or a pattern to stand on.
      expect(await refusal(addSnapshot(client, lessonRow(null, { label: null, verdicts: ['effect_supported', 'effect_supported', 'no_effect'] }))))
        .toEqual(ck('snapshots_ruling_c_check'));
      expect(await refusal(addSnapshot(client, lessonRow(null, { label: null, verdicts: ['no_effect_detected', 'effect_supported', 'effect'] }))))
        .toEqual(ck('snapshots_ruling_c_check'));
      expect(await refusal(addSnapshot(client, lessonRow(established, { verdicts: ['no_effect_detected', 'effect_supported', 'no_effect'] }))))
        .toEqual(ck('snapshots_ruling_c_check'));
      expect(await refusal(addSnapshot(client, lessonRow(established, { verdicts: null })))).toEqual(ck('snapshots_ruling_c_check'));
      expect(await refusal(addSnapshot(client, lessonRow(null)))).toEqual(ck('snapshots_ruling_c_check'));
      await addSnapshot(client, lessonRow(null, { label: null, verdicts: null, outcome: null }));
      for (const over of [{ ids: [randomUUID(), null] }, { algorithm: '' }, { algorithm: 'tiers v2' }, { evaluation: '[]' }, { calVersion: null }, { calId: null }] as Snap[]) {
        expect(await refusal(addSnapshot(client, patternRow(over)))).toEqual(ck('snapshots_record_check'));
      }
      await addSnapshot(client, patternRow({ calId: null, calVersion: null, ids: [] }));
    } finally {
      await client.end();
    }
  });

  test('judged by this gym\'s bar of its own kind in force, about a live athlete, with that athlete\'s intervention', async () => {
    const client = await freshDatabase('kl_bars');
    try {
      const established = await addSnapshot(client, patternRow());
      for (const over of [{ policyId: BARS.lesson }, { version: 2 }, { calId: BARS.pattern }, { calVersion: 2 }] as Snap[]) {
        expect(await refusal(addSnapshot(client, patternRow(over)))).toEqual(ck('snapshots_bar_in_force'));
      }
      expect(await refusal(addSnapshot(client, lessonRow(established, { policyId: BARS.pattern })))).toEqual(ck('snapshots_bar_in_force'));
      // Another gym's row cannot name this gym's bar.
      expect(await refusal(addSnapshot(client, patternRow({ org: OTHER_ORG })))).toEqual(ck('snapshots_bar_in_force'));
      expect(await refusal(addSnapshot(client, lessonRow(established, { intervention: OTHER_EXEC, outcome: null })))).toEqual(ck('snapshots_own_intervention'));
      expect(await refusal(addSnapshot(client, lessonRow(established, { outcome: OTHER_REVIEW })))).toEqual(ck('snapshots_own_intervention'));
      await client.query('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [ORG, OTHER_ATHLETE]);
      expect(await refusal(addSnapshot(client, patternRow({ athlete: OTHER_ATHLETE })))).toEqual(ck('snapshots_live_athlete'));
      // A new version of the pattern bar: the old one is no longer in force.
      await client.query("update pilot.learning_policies set status = 'superseded' where organization_id = $1 and policy_id = $2", [ORG, BARS.pattern]);
      await client.query(
        `insert into pilot.learning_policies (organization_id, policy_kind, version, parameters, citations, ratified_by_account_id, ratified_by_role, supersedes_policy_id)
         values ($1, 'pattern_formation', 2, '{}'::jsonb, '[{"source": "s"}]'::jsonb, $2, 'organization_admin', $3)`, [ORG, OFFICE, BARS.pattern],
      );
      expect(await refusal(addSnapshot(client, patternRow()))).toEqual(ck('snapshots_bar_in_force'));
    } finally {
      await client.end();
    }
  });

  test('D23: a label stands only on a current established pattern snapshot of the same athlete and behaviour, under the bar in force', async () => {
    const client = await freshDatabase('kl_d23');
    try {
      const d23 = ck('snapshots_established_in_context');
      for (const tier of ['emerging', 'pattern', null]) {
        const weaker = await addSnapshot(client, patternRow({ tier }));
        expect(await refusal(addSnapshot(client, lessonRow(weaker)))).toEqual(d23);
        // With no label, a lesson row may still name the standing it was evaluated against.
        await addSnapshot(client, lessonRow(weaker, { label: null }));
      }
      const otherAthlete = await addSnapshot(client, patternRow({ athlete: OTHER_ATHLETE }));
      const otherBehaviour = await addSnapshot(client, patternRow({ key: OTHER_KEY }));
      const { lesson } = await ladder(client);
      for (const standing of [otherAthlete, otherBehaviour, lesson]) {
        expect(await refusal(addSnapshot(client, lessonRow(standing, { label: null })))).toEqual(d23);
      }
      const replaced = await addSnapshot(client, patternRow());
      await supersede(client, replaced, await addSnapshot(client, patternRow()));
      expect(await refusal(addSnapshot(client, lessonRow(replaced)))).toEqual(d23);
      const underOldBar = await addSnapshot(client, patternRow());
      await client.query("update pilot.learning_policies set status = 'superseded' where organization_id = $1 and policy_id = $2", [ORG, BARS.pattern]);
      expect(await refusal(addSnapshot(client, lessonRow(underOldBar)))).toEqual(d23);
    } finally {
      await client.end();
    }
  });

  test('append-only: no row of any table is edited or deleted by hand', async () => {
    const client = await freshDatabase('kl_append');
    try {
      const { pattern, lesson } = await ladder(client);
      const later = await addSnapshot(client, patternRow());
      await supersede(client, pattern, later);
      await confirm(client, lesson);
      const edits: Array<[string, string]> = [
        ["update pilot.knowledge_ladder_snapshots set tier = 'emerging' where snapshot_id = $1", 'snapshots_append_only'],
        ["update pilot.knowledge_ladder_snapshots set lesson_label = 'worked_replicated' where snapshot_id = $1", 'snapshots_append_only'],
        ['delete from pilot.knowledge_ladder_snapshots where snapshot_id = $1', 'snapshots_no_delete'],
        ['update pilot.knowledge_ladder_supersessions set recorded_at = now() where superseded_snapshot_id = $1', 'supersessions_append_only'],
        ['delete from pilot.knowledge_ladder_supersessions where superseded_snapshot_id = $1', 'supersessions_no_delete'],
        ["update pilot.knowledge_ladder_lesson_confirmations set confirmed_by_role = 'admin' where snapshot_id = $1", 'confirmations_append_only'],
        ['update pilot.knowledge_ladder_lesson_confirmations set confirmed_by_account_id = null where snapshot_id = $1', 'confirmations_append_only'],
        ['delete from pilot.knowledge_ladder_lesson_confirmations where snapshot_id = $1', 'confirmations_no_delete'],
      ];
      for (const [statement, name] of edits) {
        const target = statement.includes('supersessions') ? pattern : lesson;
        expect({ statement, ...(await refusal(client.query(statement, [target]))) }).toEqual({ statement, ...ck(name) });
      }
    } finally {
      await client.end();
    }
  });

  test('a supersession replaces a snapshot of the same subject by a current, later one, once, never in a loop', async () => {
    const client = await freshDatabase('kl_supersede');
    try {
      const first = await addSnapshot(client, patternRow());
      const second = await addSnapshot(client, patternRow());
      const third = await addSnapshot(client, patternRow());
      const subject = ck('supersessions_same_subject');
      for (const other of [patternRow({ athlete: OTHER_ATHLETE }), patternRow({ key: OTHER_KEY }), lessonRow(null, { label: null, verdicts: null })]) {
        expect(await refusal(supersede(client, first, await addSnapshot(client, other)))).toEqual(subject);
      }
      // A lesson is replaced by a lesson of the same intervention; another intervention is another lesson.
      const lessonA = await addSnapshot(client, lessonRow(null, { label: null, verdicts: null }));
      const otherIntervention = await addSnapshot(client, lessonRow(null, { label: null, verdicts: null, intervention: SECOND_EXEC, outcome: null }));
      expect(await refusal(supersede(client, lessonA, otherIntervention))).toEqual(subject);
      await supersede(client, lessonA, await addSnapshot(client, lessonRow(null, { label: null, verdicts: null, outcome: null })));
      expect(await refusal(supersede(client, first, first))).toEqual(ck('supersessions_not_self_check'));
      // A replacement written earlier than the one it replaces is refused.
      expect(await refusal(supersede(client, second, first))).toEqual(ck('supersessions_current_later'));
      await supersede(client, first, second);
      expect(await refusal(supersede(client, first, third))).toEqual({ code: UNIQUE, constraint: 'pilot_knowledge_ladder_supersessions_pkey' });
      // A replaced snapshot cannot replace anything: no chain loops back.
      expect(await refusal(supersede(client, third, first))).toEqual(ck('supersessions_current_later'));
      // One new snapshot may close a fork of two current ones.
      const fourth = await addSnapshot(client, patternRow());
      await supersede(client, second, fourth);
      await supersede(client, third, fourth);
      expect(await refusal(supersede(client, randomUUID(), fourth))).toEqual({ code: FK, constraint: 'pilot_knowledge_ladder_supersessions_superseded_fk' });
      const current = await client.query(
        `select s.snapshot_id from pilot.knowledge_ladder_snapshots s where s.policy_kind = 'pattern_formation' and s.athlete_id = $1 and s.behaviour_key = $2
           and not exists (select 1 from pilot.knowledge_ladder_supersessions x where x.superseded_snapshot_id = s.snapshot_id)`, [ATHLETE, KEY],
      );
      expect(current.rows).toEqual([{ snapshot_id: fourth }]);
    } finally {
      await client.end();
    }
  });

  test('a confirmation is of a current labelled lesson, by active staff of this gym in the role recorded, once each', async () => {
    const client = await freshDatabase('kl_confirm');
    try {
      const { pattern, lesson } = await ladder(client);
      const unlabelled = await addSnapshot(client, lessonRow(pattern, { label: null }));
      const current = ck('confirmations_current_lesson');
      expect(await refusal(confirm(client, pattern))).toEqual(current);
      expect(await refusal(confirm(client, unlabelled))).toEqual(current);
      const confirmer = ck('confirmations_confirmer_of_this_gym');
      for (const [account, role] of [[LAPSED, 'coach'], [OTHER_COACH, 'coach'], [COACH, 'organization_admin'], [null, 'coach']] as const) {
        expect({ account, ...(await refusal(confirm(client, lesson, account, role))) }).toEqual({ account, ...confirmer });
      }
      expect(await refusal(confirm(client, lesson, OTHER_COACH, 'coach', OTHER_ORG)))
        .toEqual({ code: FK, constraint: 'pilot_knowledge_ladder_confirmations_snapshot_fk' });
      await confirm(client, lesson);
      await confirm(client, lesson, SECOND_COACH);
      expect(await refusal(confirm(client, lesson))).toEqual({ code: UNIQUE, constraint: 'pilot_knowledge_ladder_confirmations_once_key' });
      // Replaced: a newer evaluation is what a person confirms now.
      const newer = await addSnapshot(client, lessonRow(pattern));
      await supersede(client, lesson, newer);
      expect(await refusal(confirm(client, lesson, OFFICE, 'organization_admin'))).toEqual(current);
      await confirm(client, newer, OFFICE, 'organization_admin');
      await client.query('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);
      expect(await refusal(confirm(client, newer))).toEqual(current);
    } finally {
      await client.end();
    }
  });

  test('rows go only with the athlete, and a confirmer\'s account going leaves the confirmation without a name', async () => {
    const client = await freshDatabase('kl_cascade');
    try {
      const { pattern, lesson } = await ladder(client);
      await supersede(client, pattern, await addSnapshot(client, patternRow()));
      await confirm(client, lesson, LEAVER);
      const kept = await addSnapshot(client, patternRow({ athlete: OTHER_ATHLETE }));
      await client.query('delete from pilot.organization_memberships where account_id = $1', [LEAVER]);
      await client.query('delete from pilot.accounts where account_id = $1', [LEAVER]);
      expect((await client.query('select confirmed_by_account_id, confirmed_by_role from pilot.knowledge_ladder_lesson_confirmations')).rows)
        .toEqual([{ confirmed_by_account_id: null, confirmed_by_role: 'coach' }]);
      await client.query('delete from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);
      expect((await client.query('select snapshot_id from pilot.knowledge_ladder_snapshots')).rows).toEqual([{ snapshot_id: kept }]);
      for (const table of ['supersessions', 'lesson_confirmations']) {
        expect((await client.query(`select count(*)::int as n from pilot.knowledge_ladder_${table}`)).rows).toEqual([{ n: 0 }]);
      }
    } finally {
      await client.end();
    }
  });

  test('the runner refuses an object it did not produce', async () => {
    const weakened: Array<[string, string, RegExp]> = [
      ['a label check that admits another word', "alter table pilot.knowledge_ladder_snapshots drop constraint pilot_knowledge_ladder_snapshots_label_check, add constraint pilot_knowledge_ladder_snapshots_label_check check (lesson_label in ('improved_after', 'likely_worked', 'worked_replicated', 'worked'))", /\bsnapshots_label_check_ready\b/],
      ['a kind check that admits the calibration bar', "alter table pilot.knowledge_ladder_snapshots drop constraint pilot_knowledge_ladder_snapshots_kind_check, add constraint pilot_knowledge_ladder_snapshots_kind_check check (policy_kind in ('pattern_formation', 'athlete_lesson', 'observer_calibration'))", /\bsnapshots_kind_check_ready\b/],
      ['a ruling C check with no label rule', "alter table pilot.knowledge_ladder_snapshots drop constraint pilot_knowledge_ladder_snapshots_ruling_c_check, add constraint pilot_knowledge_ladder_snapshots_ruling_c_check check ((ruling_c_verdict = 'effect_supported') = (mann_whitney_nap_verdict = 'effect_supported' and dual_criterion_verdict = 'effect'))", /\bsnapshots_ruling_c_check_ready\b/],
      ['an athlete key that does not cascade', 'alter table pilot.knowledge_ladder_snapshots drop constraint pilot_knowledge_ladder_snapshots_athlete_fk, add constraint pilot_knowledge_ladder_snapshots_athlete_fk foreign key (organization_id, athlete_id) references pilot.athletes (organization_id, athlete_id)', /\bsnapshots_athlete_fk_ready\b/],
      ['a confirmer key that does not set null', 'alter table pilot.knowledge_ladder_lesson_confirmations drop constraint pilot_knowledge_ladder_confirmations_confirmer_fk, add constraint pilot_knowledge_ladder_confirmations_confirmer_fk foreign key (confirmed_by_account_id) references pilot.accounts (account_id)', /\bconfirmations_confirmer_fk_ready\b/],
      ['a supersession guard that no longer fires on delete', 'drop trigger trg_knowledge_ladder_supersessions_guard on pilot.knowledge_ladder_supersessions; create trigger trg_knowledge_ladder_supersessions_guard before insert or update on pilot.knowledge_ladder_supersessions for each row execute function pilot.knowledge_ladder_supersessions_guard()', /\bsupersessions_guard_ready\b/],
    ];
    for (const [label, statement, failure] of weakened) {
      const client = await freshDatabase('kl_ready');
      try {
        await client.query(statement);
        // The re-run's own `drop trigger if exists` restores a guard, so the last case is checked without the file.
        const sql = label.includes('guard') ? 'select 1' : migrationSql;
        const outcome = await applyRunner(client, sql).then(() => 'accepted', (error: Error) => error.message);
        expect({ label, outcome }).toEqual({ label, outcome: expect.stringMatching(/^KNOWLEDGE_LADDER_NOT_READY: /) });
        expect({ label, outcome }).toEqual({ label, outcome: expect.stringMatching(failure) });
      } finally {
        await client.end();
      }
    }
  });
});
