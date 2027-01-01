// Real PostgreSQL test for knowledgeLadderReader.ts (SHADOW build item 16): the knowledge ladder READER over item 13's
// tables (pilot_slice_postgres_knowledge_ladder_migration.sql, #2967).
//
// What it proves on the full schema: D23 in each direction ("only `established`, under the bar in force and from a current
// snapshot", OD-2026-12-20-004), with the counted flag equal to the database's own D23 function for every pattern row; another
// gym's rows never shown, a deleted athlete's and every replaced row left out (SIA-24); staff only, refused before any read; lesson rows never counting while
// the lesson bar is held (D5), even with the database hold lifted as item 15 will lift it, and no label or verdict word in what
// leaves the server; the read neither waits for an open ladder write nor holds one back (no advisory or row lock); every column
// of both tables registered in FIELD_TIERS. Spins up the disposable local embedded Postgres the other migration suites use. It
// never connects to production or staging.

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

let activeClient: Client | null = null;

jest.mock('./db', () => {
  const actual = jest.requireActual('./db');
  return {
    ...actual,
    query: jest.fn(async (text: string, params: unknown[] = []) => {
      if (!activeClient) throw new Error('test bug: no active embedded client');
      return (await activeClient.query(text, params)).rows;
    }),
  };
});

import type { PilotRole } from './contracts';
import { query } from './db';
import { type KnowledgeLadderState, readKnowledgeLadderStates } from './knowledgeLadderReader';
import { FIELD_TIERS } from './privacyTiers';

jest.setTimeout(300_000);
const STARTUP_TIMEOUT_MS = 300_000;

const DATA_DIR = path.join(os.tmpdir(), `ppbf-knowledge-ladder-reader-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const BASE_DB = 'klr_base';

const ORG = 'org-ladder';
const OTHER_ORG = 'org-ladder-other';
const COACH = 'acct-ladder-coach';
const OFFICE = 'acct-ladder-office';
const OTHER_COACH = 'acct-ladder-other-gym';
const OTHER_OFFICE = 'acct-ladder-other-office';
const ATHLETE = 'ATH-LADDER-1';
const OTHER_ATHLETE = 'ATH-LADDER-2';
const KEY = 'drops_lead_hand';
const OTHER_KEY = 'squares_up_on_hook';
const EXEC = 'exec-ladder-1';
const REVIEW = 'rev-ladder-1';
const CUTOFF = '2026-12-20T12:00:00Z';

type Verdicts = [string, string, string];
const BARS = { pattern: '', calibration: '', lesson: '' };
const OTHER_BARS = { pattern: '', calibration: '' };
const OBS = { mine: [] as string[], otherAthlete: '', otherKey: '', otherGym: '' };

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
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

/** A copy of the seeded base database, made the reader's connection (the previous one is closed). */
async function freshDatabase(name: string): Promise<Client> {
  if (activeClient) await activeClient.end().catch(() => {});
  const admin = await connect('postgres');
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name} template ${BASE_DB}`);
  await admin.end();
  activeClient = await connect(name);
  return activeClient;
}

async function seed(client: Client): Promise<void> {
  await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active'), ($2, $2, 'active')`, [ORG, OTHER_ORG]);
  for (const [account, role, org] of [[COACH, 'coach', ORG], [OFFICE, 'organization_admin', ORG], [OTHER_COACH, 'coach', OTHER_ORG],
    [OTHER_OFFICE, 'organization_admin', OTHER_ORG]]) {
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
  OBS.otherGym = await report(OTHER_ORG, ATHLETE, KEY, OTHER_COACH, '2026-12-10T17:00:00Z');
  const bar = async (org: string, kind: string, ratifier: string) => (await client.query<{ policy_id: string }>(
    `insert into pilot.learning_policies (organization_id, policy_kind, version, parameters, citations, ratified_by_account_id, ratified_by_role)
     values ($1, $2, 1, '{}'::jsonb, '[{"source": "the approved threshold research"}]'::jsonb, $3, 'organization_admin') returning policy_id`,
    [org, kind, ratifier],
  )).rows[0].policy_id;
  BARS.pattern = await bar(ORG, 'pattern_formation', OFFICE);
  BARS.calibration = await bar(ORG, 'observer_calibration', OFFICE);
  BARS.lesson = await bar(ORG, 'athlete_lesson', OFFICE);
  OTHER_BARS.pattern = await bar(OTHER_ORG, 'pattern_formation', OTHER_OFFICE);
  OTHER_BARS.calibration = await bar(OTHER_ORG, 'observer_calibration', OTHER_OFFICE);
  await client.query(
    `insert into pilot.intervention_protocols (organization_id, protocol_id, lineage_id, title, target_problem, hypothesis, intervention_description,
       expected_outcome, created_by_account_id, behaviour_key) values ($1, 'proto-ladder', 'proto-ladder', 't', 'p', 'h', 'd', 'o', $2, $3)`,
    [ORG, OFFICE, KEY],
  );
  await client.query(
    `insert into pilot.intervention_executions (organization_id, execution_id, lineage_id, athlete_id, protocol_id, protocol_version, recorded_by_account_id)
     values ($1, $2, $3, $4, 'proto-ladder', 1, $5)`,
    [ORG, EXEC, `lineage-${EXEC}`, ATHLETE, COACH],
  );
  await client.query(
    `insert into pilot.intervention_outcome_reviews (organization_id, review_id, execution_id, performance_result, performance_notes, hypothesis_result, learning_signal, reviewed_by_account_id)
     values ($1, $2, $3, 'improved', 'n', 'supported', 'prior_belief_strengthened', $4)`,
    [ORG, REVIEW, EXEC, COACH],
  );
}

interface Snap {
  org?: string; athlete?: string; key?: string; kind?: string; policyId?: string; calId?: string | null; calVersion?: number | null;
  ids?: string[]; tier?: string | null; intervention?: string | null; outcome?: string | null; pattern?: string | null;
  label?: string | null; verdicts?: Verdicts | null;
}
const patternRow = (over: Snap = {}): Snap => ({ kind: 'pattern_formation', policyId: BARS.pattern, tier: 'established', ...over });
const lessonRow = (pattern: string | null, over: Snap = {}): Snap => ({
  kind: 'athlete_lesson', policyId: BARS.lesson, tier: null, intervention: EXEC, outcome: REVIEW, pattern, ...over,
});

async function addSnapshot(client: Client, s: Snap): Promise<string> {
  const verdicts = s.verdicts ?? [null, null, null];
  return (await client.query<{ snapshot_id: string }>(
    `insert into pilot.knowledge_ladder_snapshots (organization_id, athlete_id, behaviour_key, policy_kind, policy_id, policy_version,
       calibration_policy_id, calibration_policy_version, evidence_cutoff, algorithm_version, admitted_observation_ids, tier, intervention_id,
       outcome_id, pattern_snapshot_id, lesson_label, ruling_c_verdict, mann_whitney_nap_verdict, dual_criterion_verdict, evaluation)
     values ($1, $2, $3, $4, $5, 1, $6, $7, $8, 'tiers@0acf5b2b', $9, $10, $11, $12, $13, $14, $15, $16, $17, '{"humanReviewRequired": true}'::jsonb)
     returning snapshot_id`,
    [s.org ?? ORG, s.athlete ?? ATHLETE, s.key ?? KEY, s.kind, s.policyId, s.calId === undefined ? BARS.calibration : s.calId,
      s.calVersion === undefined ? 1 : s.calVersion, CUTOFF, s.ids ?? OBS.mine, s.tier ?? null, s.intervention ?? null, s.outcome ?? null,
      s.pattern ?? null, s.label ?? null, verdicts[0], verdicts[1], verdicts[2]],
  )).rows[0].snapshot_id;
}
const supersede = (client: Client, earlier: string, later: string, org = ORG) => client.query(
  'insert into pilot.knowledge_ladder_supersessions (organization_id, superseded_snapshot_id, superseding_snapshot_id) values ($1, $2, $3)', [org, earlier, later],
);
/** The intervention began as this snapshot was saved, so its lesson stands on it (the knowledge-ladder-lesson-start migration). */
const startWith = (client: Client, pattern: string) => client.query(
  `update pilot.intervention_executions set actual_start = (select created_at from pilot.knowledge_ladder_snapshots where snapshot_id = $3)
    where organization_id = $1 and execution_id = $2`, [ORG, EXEC, pattern],
);
const retire = (client: Client, policyId: string) => client.query(
  "update pilot.learning_policies set status = 'superseded' where organization_id = $1 and policy_id = $2", [ORG, policyId],
);
const inContext = async (client: Client, snapshot: string) => (await client.query<{ ok: boolean }>(
  'select pilot.knowledge_ladder_established_in_context($1, $2) as ok', [ORG, snapshot],
)).rows[0].ok;

const asCoach = { organizationId: ORG, role: 'coach' as PilotRole };
async function ladder(actor = asCoach): Promise<KnowledgeLadderState[]> {
  return (await readKnowledgeLadderStates(actor)).items;
}
async function stateOf(id: string): Promise<Pick<KnowledgeLadderState, 'counted' | 'reasons'>> {
  const item = (await ladder()).find((entry) => entry.snapshot_id === id);
  if (!item) throw new Error(`snapshot ${id} not read`);
  return { counted: item.counted, reasons: item.reasons };
}
/** A replaced snapshot is still stored and is not read. */
async function expectReplaced(client: Client, id: string): Promise<void> {
  expect((await client.query('select 1 from pilot.knowledge_ladder_snapshots where snapshot_id = $1', [id])).rowCount).toBe(1);
  expect((await ladder()).map((item) => item.snapshot_id)).not.toContain(id);
}
const COUNTS = { counted: true, reasons: [] };
const notCounted = (...reasons: string[]) => ({ counted: false, reasons });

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
        // Keep draining the server's stdout (knowledgeLadder.pg.test.ts round 5: an unread pipe stalls Postgres on Windows).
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
  const admin = await connect('postgres');
  await admin.query(`create database ${BASE_DB}`);
  await admin.end();
  const base = await connect(BASE_DB);
  try {
    await (fullSchema.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>)(base, { infraDir: INFRA_DIR });
    await seed(base);
  } finally {
    await base.end();
  }
}, STARTUP_TIMEOUT_MS * 2);

afterEach(async () => {
  if (activeClient) await activeClient.end().catch(() => {});
  activeClient = null;
  jest.mocked(query).mockClear();
});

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

describe('SHADOW knowledge ladder reader (build item 16)', () => {
  test('D23: only established, under the bars in force, from a current snapshot counts; anything else says why', async () => {
    const client = await freshDatabase('klr_d23');
    // Each subject its own: this athlete's two behaviours and the other athlete's.
    const established = await addSnapshot(client, patternRow());
    const pattern = await addSnapshot(client, patternRow({ key: OTHER_KEY, ids: [OBS.otherKey], tier: 'pattern' }));
    const emerging = await addSnapshot(client, patternRow({ athlete: OTHER_ATHLETE, ids: [OBS.otherAthlete], tier: 'emerging' }));
    expect(await stateOf(established)).toEqual(COUNTS);
    expect(await stateOf(pattern)).toEqual(notCounted('TIER_NOT_ESTABLISHED'));
    expect(await stateOf(emerging)).toEqual(notCounted('TIER_NOT_ESTABLISHED'));
    // Not current: a newer unreplaced snapshot beside it (a fork), then replaced, by an established one and by an emerging one.
    const newer = await addSnapshot(client, patternRow());
    expect([await stateOf(established), await stateOf(newer)]).toEqual([notCounted('NEWER_SNAPSHOT'), COUNTS]);
    await supersede(client, established, newer);
    await expectReplaced(client, established);
    const replacedByEmerging = await addSnapshot(client, patternRow({ tier: 'emerging' }));
    await supersede(client, newer, replacedByEmerging);
    await expectReplaced(client, newer);
    expect(await stateOf(replacedByEmerging)).toEqual(notCounted('TIER_NOT_ESTABLISHED'));
    // No calibration bar: nothing counts (tiers.ts), so a tier needs one; a no-tier row without one says both.
    const uncalibrated = await addSnapshot(client, patternRow({ key: OTHER_KEY, ids: [], tier: null, calId: null, calVersion: null }));
    expect(await stateOf(uncalibrated)).toEqual(notCounted('TIER_NOT_ESTABLISHED', 'CALIBRATION_BAR_NOT_IN_FORCE'));
    // Every pattern row: counted exactly when the database's own D23 function says so.
    for (const item of await ladder()) {
      if (item.policy_kind === 'pattern_formation') expect({ id: item.snapshot_id, counted: item.counted }).toEqual({ id: item.snapshot_id, counted: await inContext(client, item.snapshot_id) });
    }

    // Established under a bar no longer in force: the pattern bar retired, then (another copy) the calibration bar.
    for (const [name, which, reason] of [['klr_d23_bar', 'pattern', 'PATTERN_BAR_NOT_IN_FORCE'], ['klr_d23_cal', 'calibration', 'CALIBRATION_BAR_NOT_IN_FORCE']] as const) {
      const copy = await freshDatabase(name);
      const standing = await addSnapshot(copy, patternRow());
      expect(await stateOf(standing)).toEqual(COUNTS);
      await retire(copy, BARS[which]);
      expect({ name, ...(await stateOf(standing)) }).toEqual({ name, ...notCounted(reason) });
      expect(await inContext(copy, standing)).toBe(false);
    }
  });

  test('another gym\'s rows never show, a deleted athlete\'s are left out, and the gym is the caller\'s own', async () => {
    const client = await freshDatabase('klr_scope');
    const mine = await addSnapshot(client, patternRow());
    const otherAthletes = await addSnapshot(client, patternRow({ athlete: OTHER_ATHLETE, ids: [OBS.otherAthlete] }));
    // The other gym: the same athlete id and behaviour key, its own bars and report.
    const theirs = await addSnapshot(client, patternRow({ org: OTHER_ORG, policyId: OTHER_BARS.pattern, calId: OTHER_BARS.calibration, ids: [OBS.otherGym] }));
    const theirsLater = await addSnapshot(client, patternRow({ org: OTHER_ORG, policyId: OTHER_BARS.pattern, calId: OTHER_BARS.calibration, ids: [OBS.otherGym] }));
    await supersede(client, theirs, theirsLater, OTHER_ORG);
    const ids = async (actor: { organizationId: string; role: PilotRole }) => (await ladder(actor)).map((item) => item.snapshot_id).sort();
    expect(await ids(asCoach)).toEqual([mine, otherAthletes].sort());
    expect(await ids({ organizationId: OTHER_ORG, role: 'organization_admin' })).toEqual([theirsLater]);
    // The other gym's supersession and newer snapshot do not reach this gym's row of the same athlete id and key.
    expect(await stateOf(mine)).toEqual(COUNTS);
    // A soft-deleted athlete's rows stay until the purge, but are not read.
    await client.query('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [ORG, OTHER_ATHLETE]);
    expect(await ids({ organizationId: ORG, role: 'organization_admin' })).toEqual([mine]);
    // One statement, parameterised by the caller's gym and the cap only.
    jest.mocked(query).mockClear();
    await ladder();
    expect(jest.mocked(query).mock.calls.map((call) => call[1])).toEqual([[ORG, 501]]);
  });

  // Round 1, F1 of both reviews (#2986 comments 8009842526, 8010023832): the 500 cap and the newest-first order on real rows.
  test('the cap: 0, 500 and 501 rows, newest first; a deleted athlete\'s rows do not use it up', async () => {
    const client = await freshDatabase('klr_cap');
    expect(await readKnowledgeLadderStates(asCoach)).toEqual({ items: [], truncated: false });
    // Three rows of an athlete who is then soft-deleted: they stay in the table but must not count against the cap.
    for (let i = 0; i < 3; i += 1) await addSnapshot(client, patternRow({ athlete: OTHER_ATHLETE, ids: [OBS.otherAthlete], tier: 'emerging' }));
    await client.query('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [ORG, OTHER_ATHLETE]);
    const written: string[] = [];
    for (let i = 0; i < 500; i += 1) written.push(await addSnapshot(client, patternRow({ tier: i % 2 ? 'established' : 'emerging' })));
    const at500 = await readKnowledgeLadderStates(asCoach);
    expect({ n: at500.items.length, truncated: at500.truncated }).toEqual({ n: 500, truncated: false });
    expect(at500.items.map((item) => item.snapshot_id)).toEqual([...written].reverse());
    written.push(await addSnapshot(client, patternRow()));
    const at501 = await readKnowledgeLadderStates(asCoach);
    expect({ n: at501.items.length, truncated: at501.truncated }).toEqual({ n: 500, truncated: true });
    expect(at501.items.map((item) => item.snapshot_id)).toEqual([...written].reverse().slice(0, 500));
    expect(at501.items.some((item) => item.snapshot_id === written[0])).toBe(false);
    // Only the newest, unreplaced, established row counts; every older one is the older side of a fork.
    expect(at501.items.filter((item) => item.counted).map((item) => item.snapshot_id)).toEqual([written[500]]);
  });

  test('replaced rows do not use up the cap (SIA-24): 501 rows of one subject, 500 of them replaced, read as one, beside an older current row of another', async () => {
    const client = await freshDatabase('klr_cap_replaced');
    const oldest = await addSnapshot(client, patternRow({ athlete: OTHER_ATHLETE, ids: [OBS.otherAthlete], tier: 'emerging' }));
    let latest = await addSnapshot(client, patternRow());
    for (let i = 0; i < 500; i += 1) {
      const next = await addSnapshot(client, patternRow());
      await supersede(client, latest, next);
      latest = next;
    }
    const read = await readKnowledgeLadderStates(asCoach);
    expect({ ids: read.items.map((item) => item.snapshot_id), truncated: read.truncated }).toEqual({ ids: [latest, oldest], truncated: false });
    expect(await stateOf(latest)).toEqual(COUNTS);
  });

  test('staff only: every other role is refused before anything is read', async () => {
    const client = await freshDatabase('klr_staff');
    await addSnapshot(client, patternRow());
    for (const role of ['athlete', 'parent', 'volunteer', 'staff', 'board', 'platform_owner'] as PilotRole[]) {
      jest.mocked(query).mockClear();
      const outcome = await readKnowledgeLadderStates({ organizationId: ORG, role }).then(() => 'read', (error: Error) => error.message);
      expect({ role, outcome, queries: jest.mocked(query).mock.calls.length }).toEqual({ role, outcome: 'Forbidden: role not allowed', queries: 0 });
    }
    await expect(readKnowledgeLadderStates({ organizationId: '', role: 'coach' })).rejects.toThrow('Forbidden');
    for (const role of ['coach', 'organization_admin', 'admin'] as PilotRole[]) {
      expect({ role, read: (await ladder({ organizationId: ORG, role })).length }).toEqual({ role, read: 1 });
    }
  });

  test('a lesson row never counts while the lesson bar is held, and no label or verdict word leaves the server', async () => {
    const client = await freshDatabase('klr_lesson');
    const pattern = await addSnapshot(client, patternRow());
    await startWith(client, pattern);
    const abstained = await addSnapshot(client, lessonRow(pattern, { verdicts: ['insufficient_evidence', 'insufficient_evidence', 'effect'] }));
    const replacement = await addSnapshot(client, lessonRow(pattern, { verdicts: ['baseline_unstable', 'effect_supported', 'baseline_already_improving'] }));
    await supersede(client, abstained, replacement);
    expect([await stateOf(pattern), await stateOf(replacement)]).toEqual([COUNTS, notCounted('LESSON_BAR_HELD')]);
    await expectReplaced(client, abstained);

    // Item 15's step, in a disposable copy only: the hold comes off, and a labelled lesson with ruling C's effect stands on a
    // pattern that D23 accepts. The reader still does not count it, and says nothing of its label or verdicts.
    const lifted = await freshDatabase('klr_lesson_lifted');
    await lifted.query('alter table pilot.knowledge_ladder_snapshots drop constraint pilot_knowledge_ladder_snapshots_lesson_hold_check');
    const standing = await addSnapshot(lifted, patternRow());
    expect(await inContext(lifted, standing)).toBe(true);
    await startWith(lifted, standing);
    const labelled = await addSnapshot(lifted, lessonRow(standing, { label: 'likely_worked', verdicts: ['effect_supported', 'effect_supported', 'effect'] }));
    const read = await readKnowledgeLadderStates(asCoach);
    expect(read.items.find((item) => item.snapshot_id === labelled)).toEqual(expect.objectContaining({
      policy_kind: 'athlete_lesson', tier: null, pattern_snapshot_id: standing, intervention_id: EXEC, outcome_id: REVIEW, ...notCounted('LESSON_BAR_HELD'),
    }));
    expect(Object.keys(read.items[0]).sort()).toEqual(['athlete_id', 'behaviour_key', 'counted', 'created_at', 'intervention_id', 'outcome_id',
      'pattern_snapshot_id', 'policy_kind', 'reasons', 'snapshot_id', 'tier']);
    const sent = JSON.stringify(read);
    for (const word of ['improved_after', 'likely_worked', 'worked_replicated', 'effect_supported', 'no_effect_detected', 'insufficient_evidence',
      'baseline_unstable', '"effect"', 'no_effect', 'too_few_points', 'baseline_already_improving', 'humanReviewRequired', 'tiers@',
      ...OBS.mine, BARS.pattern, BARS.calibration, BARS.lesson]) {
      expect({ word, sent: sent.includes(word) }).toEqual({ word, sent: false });
    }
  });

  test('the read takes no lock the writer waits on, and waits on none the writer holds (migration :135-152, :215-272)', async () => {
    const reader = await freshDatabase('klr_locks');
    const writer = await connect('klr_locks');
    const watcher = await connect('klr_locks');
    try {
      const committed = await addSnapshot(writer, patternRow());
      // A snapshot insert and a supersession held open: the subject's advisory lock, the athlete and bars FOR SHARE, the
      // admitted reports FOR UPDATE. The reader, under a 300 ms lock timeout, answers at once, without the uncommitted rows.
      await reader.query("set lock_timeout = '300ms'");
      await writer.query('begin');
      const open = await addSnapshot(writer, patternRow());
      await supersede(writer, committed, open);
      const during = await ladder();
      expect(during.map((item) => item.snapshot_id)).toEqual([committed]);
      expect(during[0].counted).toBe(true);
      await writer.query('commit');
      expect((await ladder()).map((item) => item.snapshot_id)).toEqual([open]);

      // A reader's transaction held open after reading holds no advisory lock and no row lock, only AccessShareLock on
      // relations; a writer under a 300 ms lock timeout writes a snapshot and a supersession meanwhile.
      const readerPid = (await reader.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0].pid;
      for (const level of ['read committed', 'repeatable read']) {
        await reader.query(`begin isolation level ${level}`);
        await ladder();
        const held = (await watcher.query<{ locktype: string; mode: string }>(
          "select locktype, mode from pg_locks where pid = $1 and locktype not in ('virtualxid', 'transactionid')", [readerPid],
        )).rows;
        expect(held.length).toBeGreaterThan(0);
        expect({ level, held: held.filter((lock) => lock.locktype !== 'relation' || lock.mode !== 'AccessShareLock') }).toEqual({ level, held: [] });
        await writer.query("set lock_timeout = '300ms'");
        await writer.query('begin');
        const latest = (await ladder()).find((item) => item.counted)?.snapshot_id as string;
        const written = await addSnapshot(writer, patternRow());
        await supersede(writer, latest, written);
        await writer.query('commit');
        await reader.query('commit');
      }
    } finally {
      await watcher.end();
      await writer.end();
    }
  });

  test('every column of both tables is registered in FIELD_TIERS (#2967 release gate (c))', async () => {
    const client = await freshDatabase('klr_tiers');
    const columns = (await client.query<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
        where table_schema = 'pilot' and table_name in ('knowledge_ladder_snapshots', 'knowledge_ladder_supersessions') order by 1, 2`,
    )).rows.map((row) => `${row.table_name}.${row.column_name}`);
    expect(columns).toHaveLength(27);
    expect(columns.filter((column) => !(column in FIELD_TIERS))).toEqual([]);
    expect(columns.map((column) => FIELD_TIERS[column]?.tier)).toEqual(columns.map(() => 'organization'));
  });
});
