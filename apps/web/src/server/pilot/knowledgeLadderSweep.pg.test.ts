// The nightly caller of the knowledge ladder writer (knowledgeLadderSweep.ts, SIA-02) on a real Postgres: every gym, one review
// point, dry run and apply, failures kept apart, a deleted athlete left out; the read its pairs share; the script itself; and the
// lessons: who is on their list, in which order, and when the night is over. What a lesson is answered is lessonEvaluator.pg.test.ts's,
// and the two together are in scripts/pilot-load-made-up-lesson-history.pg.test.ts.
//
// Spins up the disposable local embedded Postgres the other suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

import { closePool } from './db';
import { saveLessons, type LessonSave } from './lessonEvaluator';
import {
  APPROVED_CITATIONS_V1,
  APPROVED_OBSERVER_CALIBRATION_V1,
  APPROVED_PATTERN_FORMATION_V1,
} from './learningPolicyApprovedV1';

jest.setTimeout(300_000);
jest.mock('./lessonEvaluator', () => {
  const actual = jest.requireActual<typeof import('./lessonEvaluator')>('./lessonEvaluator');
  return { ...actual, saveLessons: jest.fn(actual.saveLessons) };
});

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-ladder-sweep-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_ladder_sweep';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-ls-1';
const OTHER_ORG = 'org-ls-2';
const COACH_A = 'acct-ls-coach-a';
const COACH_B = 'acct-ls-coach-b';
const OFFICE = 'acct-ls-office';
const OTHER_GYM_COACH = 'acct-ls-other';
const OTHER_OFFICE = 'acct-ls-other-office';
const ATHLETE = 'ath-ls-1';
const TEAMMATE = 'ath-ls-2';
const OTHER_GYM_ATHLETE = 'ath-ls-x';
const KEY = 'bk_fixture_ls_guard';
const OTHER_KEY = 'bk_fixture_ls_other';
/** 02:50 at the gym on 2 July: the last gym day that has ended is 1 July. */
const NOW = new Date('2026-07-02T06:50:00.000Z');
const AS_OF = '2026-07-02T03:59:59.999Z';
const ON = { PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER: 'true' };

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let writer: typeof import('./knowledgeLadderWriter');
let sweep: typeof import('./knowledgeLadderSweep');
let standing: typeof import('./patternStanding');
let policies: typeof import('./learningPolicies');

const connectionStringFor = (database: string) => `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;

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

async function connect(): Promise<Client> {
  const client = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await client.connect();
  return client;
}

/** One stored report, written straight to the table as the report writer would leave it. */
async function report(input: {
  athleteId: string; coach: string; day: string; episodeId?: string; polarity?: 'occurrence' | 'counterexample';
  organizationId?: string; behaviourKey?: string; supersedes?: string; note?: string; observedAt?: string; via?: Client;
}): Promise<string> {
  const result = await (input.via ?? db).query<{ observation_id: string }>(
    `insert into pilot.behaviour_observations
       (organization_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint,
        polarity, attribution_target, attribution_certainty, source_type, source_quality, interpretation,
        observer_account_id, author_role, note, observed_at, supersedes_observation_id)
     values ($1, $2, $3, $4, $5, 'context:session', 'controlled', $6, 'athlete', 'probable', 'coach_tag', 'moderate',
             'human_observed', $7, 'coach', $8, $9, $10)
     returning observation_id`,
    [
      input.organizationId ?? ORG, input.athleteId, input.behaviourKey ?? KEY, input.episodeId ?? `ep:${randomUUID()}`,
      `day:${input.day}`, input.polarity ?? 'occurrence', input.coach, input.note ?? 'a note the ladder must not keep',
      input.observedAt ?? `${input.day}T22:00:00.000Z`, input.supersedes ?? null,
    ],
  );
  return result.rows[0].observation_id;
}

const count = async (sql: string, params: unknown[] = []) => (await db.query<{ n: number }>(sql, params)).rows[0].n;
const snapshots = () => count('select count(*)::int as n from pilot.knowledge_ladder_snapshots');
const supersessions = () => count('select count(*)::int as n from pilot.knowledge_ladder_supersessions');
const run = (apply: boolean, options: Omit<Parameters<typeof sweep.runKnowledgeLadderSweep>[0], 'apply' | 'env'> = {}) => sweep.runKnowledgeLadderSweep({ apply, now: NOW, env: ON, ...options });
const NONE = { written: 0, would_write: 0, unchanged: 0, no_readings: 0, later_review_point_stands: 0, busy: 0 };

beforeAll(async () => {
  PG_PORT = await freePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] }) as ChildProcessByStdio<null, Readable, Readable>;
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => {
    stderrOutput += String(chunk);
  });
  await new Promise<void>((resolve, reject) => {
    const rl = readline.createInterface({ input: serverProcess.stdout });
    const timeout = setTimeout(() => {
      rl.close();
      reject(new Error(`Embedded Postgres did not become ready in time. stderr:\n${stderrOutput}`));
    }, 280_000);
    rl.on('line', (line) => {
      if (line.includes('EMBEDDED_PG_READY')) {
        clearTimeout(timeout);
        rl.close();
        // Keep draining the server's stdout, where its log goes: unread, the pipe fills and Postgres blocks (#2967 round 6).
        serverProcess.stdout.resume();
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

  db = await connect();
  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  // The whole schema in the workflow's `all` order, which includes item 13's knowledge ladder.
  await (helper.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>)(db, { infraDir: INFRA_DIR });

  await db.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, 'Fixture Gym', 'active'), ($2, 'Other Gym', 'active')`, [ORG, OTHER_ORG]);
  for (const [accountId, role, organizationId] of [[COACH_A, 'coach', ORG], [COACH_B, 'coach', ORG], [OFFICE, 'organization_admin', ORG], [OTHER_GYM_COACH, 'coach', OTHER_ORG], [OTHER_OFFICE, 'organization_admin', OTHER_ORG]]) {
    await db.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [accountId, role, organizationId]);
    await db.query(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)`, [accountId, organizationId, role]);
  }
  for (const [organizationId, athleteId, coach] of [[ORG, ATHLETE, COACH_A], [ORG, TEAMMATE, COACH_A], [OTHER_ORG, OTHER_GYM_ATHLETE, OTHER_GYM_COACH]]) {
    await db.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Fixture Athlete', '2012-04-03', 'youth-60', 'active', 'Guardian', true, $3, now(), now())`,
      [organizationId, athleteId, coach],
    );
  }
  for (const [organizationId, key, coach] of [[ORG, KEY, COACH_A], [ORG, OTHER_KEY, COACH_A], [OTHER_ORG, KEY, OTHER_GYM_COACH]]) {
    await db.query(
      `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, $2, 'Fixture behaviour', 'SK-JAB-01', $3)`,
      [organizationId, key, coach],
    );
  }

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  // db.ts only honors this when NODE_ENV is exactly 'test' (Jest sets it).
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  writer = await import('./knowledgeLadderWriter');
  sweep = await import('./knowledgeLadderSweep');
  standing = await import('./patternStanding');
  policies = await import('./learningPolicies');

  // As patternStanding.pg.test.ts: the athlete's five reports by coach-a over three gym days; the teammate's thirty episodes both
  // coaches reported in one session, which calibrates the pair; one report of another behaviour; another gym's report.
  for (const day of ['2026-06-01', '2026-06-01', '2026-06-05', '2026-06-05', '2026-06-10']) await report({ athleteId: ATHLETE, coach: COACH_A, day });
  for (let i = 0; i < 30; i += 1) {
    const episodeId = `ep:${randomUUID()}`;
    const polarity = i < 20 ? 'occurrence' : 'counterexample';
    await report({ athleteId: TEAMMATE, coach: COACH_A, day: '2026-06-12', episodeId, polarity });
    await report({ athleteId: TEAMMATE, coach: COACH_B, day: '2026-06-12', episodeId, polarity });
  }
  await report({ athleteId: ATHLETE, coach: COACH_A, day: '2026-06-02', behaviourKey: OTHER_KEY });
  await report({ organizationId: OTHER_ORG, athleteId: OTHER_GYM_ATHLETE, coach: OTHER_GYM_COACH, day: '2026-06-02' });
}, 600_000);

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

const ratify = (kind: 'pattern_formation' | 'observer_calibration', organizationId = ORG, by = OFFICE) => policies.ratifyLearningPolicy({
  organizationId,
  kind,
  parameters: kind === 'pattern_formation' ? APPROVED_PATTERN_FORMATION_V1 : APPROVED_OBSERVER_CALIBRATION_V1,
  citations: APPROVED_CITATIONS_V1[kind],
  ratifiedByAccountId: by,
  ratifiedByRole: 'organization_admin',
});

describe('the nightly save, for every gym', () => {
  test('switch off: refused before any read', async () => {
    for (const env of [{}, { PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER: 'TRUE' }]) {
      await expect(sweep.runKnowledgeLadderSweep({ apply: true, now: NOW, env })).rejects.toThrow('KNOWLEDGE_LADDER_WRITER_OFF');
    }
    expect(await snapshots()).toBe(0);
  });

  test('no bar in force: each gym with reports is counted and nothing is evaluated or saved', async () => {
    // Four gyms: the two here and the two the schema itself adds, which have no athletes.
    expect(await run(true)).toMatchObject({ gyms: 4, gyms_without_a_bar: 2, evaluations: 0, outcomes: NONE, failed: 0, failures: {} });
    expect(await snapshots()).toBe(0);
  });

  test('a dry run evaluates every pair and saves nothing', async () => {
    for (const kind of ['pattern_formation', 'observer_calibration'] as const) {
      await ratify(kind);
      await ratify(kind, OTHER_ORG, OTHER_OFFICE);
    }
    // The athlete on two behaviours, the teammate on one, the other gym's athlete on one.
    expect(await run(false)).toEqual({
      mode: 'dry_run', review_date: '2026-07-01', gyms: 4, gyms_without_a_bar: 0, evaluations: 4,
      outcomes: { ...NONE, would_write: 4 }, failed: 0, failures: {}, lessons: expect.objectContaining({ pairs: 0, failed: 0 }), elapsed_ms: expect.any(Number),
    });
    expect(await snapshots()).toBe(0);
  });

  test('the job reads each gym and behaviour once, whatever the number of athletes', async () => {
    const sent = jest.spyOn(Client.prototype, 'query');
    try {
      expect((await run(false)).evaluations).toBe(4);
      // Two behaviours in one gym and one in the other: three reads for four pairs.
      expect(sent.mock.calls.filter(([text]) => String(text).includes('repeatable read'))).toHaveLength(3);
      // A dry run cannot write: the database itself holds each of its ladder transactions to reading.
      const begins = sent.mock.calls.map(([text]) => String(text)).filter((text) => text.startsWith('begin isolation'));
      expect(begins).toEqual(Array(4).fill('begin isolation level read committed read only'));
    } finally {
      sent.mockRestore();
    }
  });

  test('two runs at the same moment save one snapshot per pair, each the standing GET behaviour-patterns shows', async () => {
    const [a, b] = await Promise.all([run(true, { lockTimeoutMs: 20_000 }), run(true, { lockTimeoutMs: 20_000 })]);
    expect([a.outcomes.written + b.outcomes.written, a.outcomes.unchanged + b.outcomes.unchanged, a.failed + b.failed]).toEqual([4, 4, 0]);
    expect([await snapshots(), await supersessions()]).toEqual([4, 0]);
    const stored = (await db.query('select organization_id, athlete_id, behaviour_key, tier, evaluation from pilot.knowledge_ladder_snapshots')).rows;
    for (const row of stored) {
      const live = await standing.evaluatePatternStanding({ organizationId: row.organization_id, athleteId: row.athlete_id, behaviourKey: row.behaviour_key, asOf: AS_OF });
      expect({ tier: row.tier, evaluation: row.evaluation })
        .toEqual({ tier: live.evaluation!.tier, evaluation: JSON.parse(JSON.stringify(writer.ladderEvaluation(live.evaluation!))) });
    }
    expect(stored.map((row) => row.tier)).toContain('emerging');
  });

  test('a second run that day, a dry run and the next night, with nothing changed: nothing is saved', async () => {
    for (const summary of [await run(true), await run(false), await run(true, { now: new Date('2026-07-03T06:50:00.000Z') })]) {
      expect(summary).toMatchObject({ evaluations: 4, outcomes: { ...NONE, unchanged: 4 }, failed: 0 });
    }
    expect([await snapshots(), await supersessions()]).toEqual([4, 0]);
  });

  test('one new report: one new snapshot and one supersession; a report after the review point waits for its own night', async () => {
    await report({ athleteId: ATHLETE, coach: COACH_A, day: '2026-06-03' });
    await report({ athleteId: ATHLETE, coach: COACH_A, day: '2026-07-02' });
    expect(await run(true)).toMatchObject({ outcomes: { ...NONE, written: 1, unchanged: 3 }, failed: 0 });
    expect([await snapshots(), await supersessions()]).toEqual([5, 1]);
    // The 2 July report also leaves the two coaches' pair uncalibrated, so the teammate's standing changes with it.
    expect(await run(true, { now: new Date('2026-07-03T06:50:00.000Z') })).toMatchObject({ review_date: '2026-07-02', outcomes: { ...NONE, written: 2, unchanged: 2 } });
    // A run at the earlier review point does not replace those.
    expect(await run(true)).toMatchObject({ outcomes: { ...NONE, unchanged: 2, later_review_point_stands: 2 } });
    expect([await snapshots(), await supersessions()]).toEqual([7, 3]);
  });

  test('a pair somebody is changing is busy, and the rest are answered', async () => {
    const holder = await connect();
    try {
      await holder.query('begin');
      await holder.query('select pilot.knowledge_ladder_lock($1, $2, $3)', [ORG, TEAMMATE, KEY]);
      expect(await run(true, { lockTimeoutMs: 50 })).toMatchObject({ evaluations: 4, outcomes: { ...NONE, unchanged: 2, later_review_point_stands: 1, busy: 1 }, failed: 0 });
    } finally {
      await holder.query('rollback');
      await holder.end();
    }
  });

  test('one pair\'s error and one gym\'s error stop nothing else, and the summary holds codes and no id or error text', async () => {
    const day = { now: new Date('2026-07-04T06:50:00.000Z') };
    await report({ athleteId: ATHLETE, coach: COACH_A, day: '2026-06-04' });
    await report({ athleteId: TEAMMATE, coach: COACH_A, day: '2026-06-04' });
    await report({ organizationId: OTHER_ORG, athleteId: OTHER_GYM_ATHLETE, coach: OTHER_GYM_COACH, day: '2026-06-04' });
    await db.query(`create function pilot.test_refuse() returns trigger language plpgsql as $$ begin
        if new.athlete_id = '${ATHLETE}' then raise exception 'refused for % in %', new.athlete_id, new.organization_id; end if; return new; end $$`);
    await db.query('create trigger test_refuse before insert on pilot.knowledge_ladder_snapshots for each row execute function pilot.test_refuse()');
    try {
      const summary = await run(true, day);
      // The athlete sorts before the teammate in the same behaviour, and that gym before the other one: both are still saved.
      expect(summary).toMatchObject({ evaluations: 3, outcomes: { ...NONE, written: 2, unchanged: 1 }, failed: 1, failures: { P0001: 1 } });
      const text = JSON.stringify(summary);
      for (const id of [ORG, OTHER_ORG, ATHLETE, TEAMMATE, OTHER_GYM_ATHLETE, KEY, OTHER_KEY, COACH_A, 'refused']) expect(text).not.toContain(id);
    } finally {
      await db.query('drop trigger test_refuse on pilot.knowledge_ladder_snapshots');
      await db.query('drop function pilot.test_refuse()');
    }
    // A bar that cannot be read is a fault, not "no bar": that gym fails and the other is still answered.
    for (const [kind, approved, code] of [
      ['pattern_formation', APPROVED_PATTERN_FORMATION_V1, 'PATTERN_BAR_UNREADABLE'],
      ['observer_calibration', APPROVED_OBSERVER_CALIBRATION_V1, 'CALIBRATION_BAR_UNREADABLE'],
    ] as const) {
      const store = async (parameters: unknown) => {
        await db.query("set session_replication_role = 'replica'");
        await db.query('update pilot.learning_policies set parameters = $2 where organization_id = $1 and policy_kind = $3', [ORG, parameters, kind]);
        await db.query("set session_replication_role = 'origin'");
      };
      await store({});
      expect(await run(true, day)).toMatchObject({ gyms_without_a_bar: 0, evaluations: 1, outcomes: { ...NONE, unchanged: 1 }, failed: 1, failures: { [code]: 1 } });
      await store(approved);
    }
    // A gym whose own list of athletes cannot be read: counted once, and the gym after it is still answered.
    const send = Client.prototype.query as (...args: unknown[]) => unknown;
    const broken = jest.spyOn(Client.prototype, 'query').mockImplementation(function (this: Client, ...args: unknown[]) {
      return String(args[0]).startsWith('select p.behaviour_key') && (args[1] as string[])[0] === ORG
        ? Promise.reject(Object.assign(new Error('some database text'), { code: '53100' })) : send.apply(this, args);
    } as never);
    try {
      expect(await run(true, day)).toMatchObject({ gyms: 4, evaluations: 1, outcomes: { ...NONE, unchanged: 1 }, failed: 1, failures: { 53100: 1 } });
    } finally {
      broken.mockRestore();
    }
    expect(await run(true, day)).toMatchObject({ outcomes: { ...NONE, written: 1, unchanged: 3 }, failed: 0 });
  });

  test('a deleted athlete is left out, with a current snapshot or without, and though another gym has the same id', async () => {
    await db.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Fixture Athlete', '2012-04-03', 'youth-60', 'active', 'Guardian', true, $3, now(), now())`, [OTHER_ORG, TEAMMATE, OTHER_GYM_COACH],
    );
    await db.query('update pilot.athletes set deleted_at = now() where organization_id = $2 and athlete_id = $1', [TEAMMATE, ORG]);
    try {
      expect(await run(true, { now: new Date('2026-07-04T06:50:00.000Z') })).toMatchObject({ evaluations: 3, outcomes: { ...NONE, unchanged: 3 }, failed: 0 });
    } finally {
      await db.query('update pilot.athletes set deleted_at = null where organization_id = $2 and athlete_id = $1', [TEAMMATE, ORG]);
    }
  });
});

describe('one read for the athletes of a gym and behaviour (SharedGymRead)', () => {
  const asOf = '2026-07-04T03:59:59.999Z';
  const save = (athleteId: string, behaviourKey: string, options: Parameters<typeof writer.writePatternSnapshots>[1]) => (
    writer.writePatternSnapshots({ organizationId: ORG, athleteId, behaviourKeys: [behaviourKey], asOf }, { env: ON, ...options }));

  test('the second athlete uses the first one\'s read; another behaviour reads its own', async () => {
    let reads = 0;
    const options = { shared: { read: null }, afterFirstMark: () => { reads += 1; } };
    for (const athleteId of [ATHLETE, TEAMMATE]) expect((await save(athleteId, KEY, options)).writes[0].outcome).toBe('unchanged');
    expect(reads).toBe(1);
    expect((await save(ATHLETE, OTHER_KEY, options)).writes[0].outcome).toBe('unchanged');
    expect(reads).toBe(2);
  });

  test('a report filed after the shared read is not missed: the mark moved, so the writer reads again and saves it', async () => {
    const shared = { read: null };
    await save(ATHLETE, KEY, { shared });
    const added = await report({ athleteId: TEAMMATE, coach: COACH_A, day: '2026-06-05' });
    const reasons: string[] = [];
    expect((await save(TEAMMATE, KEY, { shared, onRetry: (_, reason) => { reasons.push(reason); } })).writes[0].outcome).toBe('written');
    expect(reasons).toEqual(['evidence_moved']);
    expect(await count('select count(*)::int as n from pilot.knowledge_ladder_snapshots where athlete_id = $1 and $2::uuid = any(admitted_observation_ids)', [TEAMMATE, added])).toBe(1);
    // The retry's read is the shared one now: the next athlete does not retry for the same report.
    await save(ATHLETE, KEY, { shared, onRetry: (_, reason) => { reasons.push(reason); } });
    expect(reasons).toEqual(['evidence_moved']);
  });

  test('a snapshot another writer saved after the shared read is not replaced unread', async () => {
    const shared = { read: null };
    await report({ athleteId: TEAMMATE, coach: COACH_A, day: '2026-06-06' });
    await save(ATHLETE, KEY, { shared });
    expect((await save(TEAMMATE, KEY, {})).writes[0].outcome).toBe('written');
    const before = await snapshots();
    const reasons: string[] = [];
    expect((await save(TEAMMATE, KEY, { shared, onRetry: (_, reason) => { reasons.push(reason); } })).writes[0].outcome).toBe('unchanged');
    expect(reasons).toEqual(['newer_snapshot']);
    expect(await snapshots()).toBe(before);
  });
});

describe('scripts/pilot-save-knowledge-ladder.ts, run as the workflow runs it', () => {
  const script = async (env: Record<string, string>) => {
    const target = { AZURE_POSTGRES_CONNECTION_STRING: connectionStringFor(TEST_DB_NAME), PPBF_EXPECTED_POSTGRES_HOSTNAME: 'localhost', PPBF_EXPECTED_POSTGRES_DATABASE: TEST_DB_NAME };
    const child = spawn(process.execPath, [path.resolve(__dirname, '../../../../../node_modules/tsx/dist/cli.mjs'), path.resolve(__dirname, '../../../scripts/pilot-save-knowledge-ladder.ts')], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { NODE_ENV: 'test', PATH: process.env.PATH ?? '', SYSTEMROOT: process.env.SYSTEMROOT ?? '', PPBF_POSTGRES_DISABLE_SSL: 'true', ...target, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += String(chunk); });
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    const status = await new Promise<number | null>((resolve) => { child.once('close', resolve); });
    return { status, stderr, lines: stdout.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>) };
  };

  /** What the lessons' own line says in this database, which has none yet. */
  const noLessons = (mode: string) => ({ event: `knowledge_ladder.lessons.${mode}`, pairs: 0, failed: 0 });

  test('on: a dry run by default, APPLY saves, a line for the patterns and one for the lessons; off: nothing is saved with APPLY set', async () => {
    await report({ athleteId: ATHLETE, coach: COACH_A, day: '2026-06-07' });
    const before = await snapshots();
    const apply = { PPBF_KNOWLEDGE_LADDER_SAVE_APPLY: 'true' };
    expect(await script(apply)).toEqual({ status: 0, stderr: '', lines: [{ event: 'knowledge_ladder.save.off' }] });
    expect(await script(ON)).toMatchObject({ status: 0, stderr: '', lines: [{ event: 'knowledge_ladder.save.dry_run', mode: 'dry_run', evaluations: 4, failed: 0 }, noLessons('dry_run')] });
    // The workflow passes the literal `false` on a dry run. Only exactly `true` saves; there is something to save each time.
    const counts = async () => [await snapshots(), await supersessions()];
    const unsaved = await counts();
    for (const value of ['false', 'FALSE', 'TRUE', 'True', ' true', '1', 'APPLY', '']) {
      const result = await script({ ...ON, PPBF_KNOWLEDGE_LADDER_SAVE_APPLY: value });
      expect(result).toMatchObject({ status: 0, stderr: '', lines: [{ event: 'knowledge_ladder.save.dry_run', mode: 'dry_run', evaluations: 4, outcomes: { written: 0 }, failed: 0 }, noLessons('dry_run')] });
      expect((result.lines[0].outcomes as { would_write: number }).would_write).toBeGreaterThan(0);
    }
    expect(await counts()).toEqual(unsaved);
    expect(await snapshots()).toBe(before);
    // The real clock: every tier window has moved on, so more than the one new report may have changed.
    const applied = await script({ ...ON, ...apply });
    expect(applied).toMatchObject({ status: 0, stderr: '', lines: [{ event: 'knowledge_ladder.save.applied', mode: 'applied', evaluations: 4, failed: 0 }, noLessons('applied')] });
    const { written } = applied.lines[0].outcomes as { written: number };
    expect(written).toBeGreaterThan(0);
    expect(await snapshots()).toBe(before + written);
  });

  test('a failure among the lessons turns the run red too, and the patterns are answered', async () => {
    await db.query('alter table pilot.intervention_executions rename to executions_away');
    try {
      const result = await script(ON);
      const { gyms } = result.lines[0];
      expect(result).toMatchObject({ status: 1, stderr: '', lines: [
        { event: 'knowledge_ladder.save.dry_run', evaluations: 4, failed: 0 }, { ...noLessons('dry_run'), failed: gyms, failures: { '42P01': gyms } },
      ] });
    } finally {
      await db.query('alter table pilot.executions_away rename to intervention_executions');
    }
  });

  test('a failure turns the run red, as a code', async () => {
    await db.query('alter table pilot.organizations rename to organizations_away');
    try {
      const result = await script(ON);
      expect(result.status).toBe(1);
      expect(result.stderr.trim()).toBe(JSON.stringify({ event: 'knowledge_ladder.save.failed', reason: '42P01' }));
    } finally {
      await db.query('alter table pilot.organizations_away rename to organizations');
    }
  });

  /** Runs the script while `held` is locked, and cuts the script's connection once it waits in a statement like `waiting`. */
  async function cutWhileWaiting(held: string, params: unknown[], waiting: string, env: Record<string, string>, cut: (pid: number, holder: Client) => Promise<unknown> | unknown) {
    const holder = await connect();
    try {
      await holder.query('begin');
      await holder.query(held, params);
      const running = script({ ...ON, ...env });
      let pid: number | undefined;
      for (let attempt = 0; attempt < 800 && pid === undefined; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        pid = (await db.query<{ pid: number }>(
          "select pid from pg_stat_activity where wait_event_type = 'Lock' and query like $1 and pid <> pg_backend_pid()", [waiting],
        )).rows[0]?.pid;
      }
      expect(pid).toEqual(expect.any(Number));
      await cut(pid!, holder);
      return await running;
    } finally {
      await holder.query('rollback');
      await holder.end();
    }
  }

  test('a connection lost while a pair is worked on: that pair is counted, the rest are answered, and the run is red', async () => {
    const result = await cutWhileWaiting('select pilot.knowledge_ladder_lock($1, $2, $3)', [ORG, ATHLETE, KEY], '%knowledge_ladder_lock%', {},
      (pid) => db.query('select pg_terminate_backend($1)', [pid]));
    expect(result).toMatchObject({ status: 1, stderr: '', lines: [{ event: 'knowledge_ladder.save.dry_run', evaluations: 3, failed: 1, failures: { '57P01': 1 } }, noLessons('dry_run')] });
  });

  /** The same, through a proxy, so the socket can drop with no word from the server first. */
  async function dropWhileWaiting(held: string, waiting: string, env: Record<string, string> = {}, then: (holder: Client) => Promise<unknown> = async () => {}) {
    const sockets: net.Socket[] = [];
    const proxy = net.createServer((near) => {
      const far = net.connect(PG_PORT, 'localhost');
      for (const socket of [near, far]) socket.on('error', () => {});
      sockets.push(near, far);
      near.pipe(far);
      far.pipe(near);
    });
    await new Promise<void>((resolve) => { proxy.listen(0, 'localhost', resolve); });
    try {
      const through = connectionStringFor(TEST_DB_NAME).replace(`:${PG_PORT}/`, `:${(proxy.address() as net.AddressInfo).port}/`);
      return await cutWhileWaiting(held, [], waiting, { AZURE_POSTGRES_CONNECTION_STRING: through, ...env }, (_pid, holder) => {
        for (const socket of sockets) socket.destroy();
        return then(holder);
      });
    } finally {
      for (const socket of sockets) socket.destroy();
      proxy.close();
    }
  }

  test('a connection that drops during the list of gyms: red, one line, a code and no error text', async () => {
    // The case only the script's own handler sees.
    expect(await dropWhileWaiting('lock table pilot.organizations in access exclusive mode', '%from pilot.organizations order by%')).toEqual({
      status: 1, lines: [], stderr: `${JSON.stringify({ event: 'knowledge_ladder.save.failed', reason: 'CONNECTION_LOST_OR_UNCAUGHT' })}\n`,
    });
  });

  test('one that drops during a gym\'s list of lessons: the patterns were answered before, that gym is counted, the rest are asked, and the run is red', async () => {
    const result = await dropWhileWaiting('lock table pilot.intervention_executions in access exclusive mode', 'select l.behaviour_key%', {}, (holder) => holder.query('rollback'));
    expect(result).toMatchObject({ status: 1, stderr: '', lines: [
      { event: 'knowledge_ladder.save.dry_run', evaluations: 4, failed: 0 }, { ...noLessons('dry_run'), failed: 1, failures: { UNKNOWN: 1 } },
    ] });
  });
});

// These two are last, because they add a pair to every later run.
test('a report in the last millisecond of the review day is that night\'s, as the writer reads it', async () => {
  const now = new Date('2026-07-04T06:50:00.000Z');
  const { evaluations } = await run(false, { now });
  const late = (observedAt: string) => report({ organizationId: OTHER_ORG, athleteId: TEAMMATE, coach: OTHER_GYM_COACH, day: '2026-07-03', observedAt });
  await late('2026-07-04T04:00:00.000000Z');
  expect((await run(false, { now })).evaluations).toBe(evaluations);
  await late('2026-07-04T03:59:59.999500Z');
  expect((await run(false, { now })).evaluations).toBe(evaluations + 1);
});

test('an athlete none of whose reports can be read any more: the current snapshot is replaced by one that names no report', async () => {
  const now = new Date('2026-07-04T06:50:00.000Z');
  const ladder = async () => (await db.query<{ snapshot_id: string; admitted: string[]; superseded_by: string | null }>(
    `select s.snapshot_id, s.admitted_observation_ids as admitted, x.superseding_snapshot_id as superseded_by
       from pilot.knowledge_ladder_snapshots s
       left join pilot.knowledge_ladder_supersessions x on x.organization_id = s.organization_id and x.superseded_snapshot_id = s.snapshot_id
      where s.organization_id = $1 and s.athlete_id = $2 order by s.ladder_sequence`, [OTHER_ORG, TEAMMATE])).rows;
  await run(true, { now });
  const [first, ...others] = await ladder();
  expect([first.admitted.length, first.superseded_by, others.length]).toEqual([1, null, 0]);

  // Forced past the guard: the purge does this to a deleted athlete's reports only, so no app path leaves a live athlete so.
  await db.query("set session_replication_role = 'replica'");
  await db.query(
    `update pilot.behaviour_observations set athlete_id = 'anon_' || gen_random_uuid(), note = '', deidentified_at = now() where organization_id = $1 and athlete_id = $2`,
    [OTHER_ORG, TEAMMATE],
  );
  await db.query("set session_replication_role = 'origin'");
  expect(await run(true, { now })).toMatchObject({ failed: 0 });
  const [replaced, second, ...more] = await ladder();
  expect([replaced.superseded_by, second.admitted, second.superseded_by, more.length]).toEqual([second.snapshot_id, [], null, 0]);
});

describe('the lessons, after the last pattern save', () => {
  /** Read before every other gym, and it has no pattern bar. */
  const LESSONS = 'org-ls-0';
  const save = jest.mocked(saveLessons);
  const SAID: LessonSave = { outcome: 'nothing_to_save', rows: 0, standingUnderReplacedBars: 0, outOfTime: 0, answers: {} };
  const MINUTE = 60_000;
  const insert = async (table: string, row: Record<string, unknown>) => {
    const names = Object.keys(row);
    await db.query(`insert into pilot.${table} (${names.join(', ')}) values (${names.map((_, index) => `$${index + 1}`).join(', ')})`, Object.values(row));
  };
  async function lesson(athlete: string, key: string | null, over: Record<string, unknown> = {}): Promise<string> {
    const [id, plan] = [randomUUID(), randomUUID()];
    await insert('intervention_protocols', {
      organization_id: LESSONS, protocol_id: plan, lineage_id: plan, title: 'A drill', target_problem: 'p', hypothesis: 'h',
      intervention_description: 'd', expected_outcome: 'o', created_by_account_id: COACH_A, behaviour_key: key,
    });
    await insert('intervention_executions', {
      organization_id: LESSONS, execution_id: id, lineage_id: id, athlete_id: athlete, protocol_id: plan, protocol_version: 1, recorded_by_account_id: COACH_A,
      actual_start: '2026-06-15T16:00:00.000Z', actual_end: '2026-06-15T16:30:00.000Z', status: 'completed', adherence: 'delivered_as_planned', ...over,
    });
    return id;
  }
  async function lessonRow(athlete: string, lessonId: string, standing: string): Promise<string> {
    const id = randomUUID();
    await insert('knowledge_ladder_snapshots', {
      snapshot_id: id, organization_id: LESSONS, athlete_id: athlete, behaviour_key: KEY, policy_kind: 'athlete_lesson', policy_id: randomUUID(), policy_version: 1,
      evidence_cutoff: AS_OF, algorithm_version: 'made-up', admitted_observation_ids: [], intervention_id: lessonId, evaluation: JSON.stringify({ standing }),
    });
    return id;
  }
  /** The athletes the run asked about, in order, with the behaviour. */
  const asked = () => save.mock.calls.map(([{ athleteId, behaviourKey }]) => `${athleteId} ${behaviourKey}`);
  const LIST = ['lesson', 'no-start', 'only-a-row', 'stands', 'two-lessons'].map((athlete) => `${athlete} ${KEY}`).concat(`two-lessons ${OTHER_KEY}`).sort();

  beforeAll(async () => {
    await db.query("set session_replication_role = 'replica'");
    await insert('organizations', { organization_id: LESSONS, organization_name: 'Lesson Gym', status: 'active' });
    for (const [athlete, deleted] of [['lesson'], ['no-start'], ['only-a-row'], ['stands'], ['two-lessons'], ['begun-later'], ['replaced'], ['names-none'], ['deleted', '2026-06-20']]) {
      await insert('athletes', {
        organization_id: LESSONS, athlete_id: athlete, full_name: 'Fixture Athlete', dob: '2001-04-03', weight_class: 'open', gym_status: 'active',
        emergency_contact: 'Made-up', active_flag: true, coach_id: COACH_A, deleted_at: deleted ?? null, created_at: AS_OF, updated_at: AS_OF,
      });
    }
    // Nobody can say when it was.
    await lesson('lesson', KEY, { actual_start: 'infinity', actual_end: null, status: 'in_progress', adherence: 'unknown' });
    await lesson('no-start', KEY, { actual_start: null, actual_end: null, status: 'in_progress', adherence: 'unknown' });
    await lessonRow('only-a-row', await lesson('only-a-row', KEY, { status: 'superseded' }), 'no_label');
    await lessonRow('stands', await lesson('stands', KEY), 'standing');
    await lesson('two-lessons', KEY);
    await lesson('two-lessons', KEY);
    // In the last millisecond it is that day's, and after it the next night's.
    await lesson('two-lessons', OTHER_KEY, { actual_start: AS_OF, actual_end: null, status: 'in_progress', adherence: 'unknown' });
    await lesson('begun-later', KEY, { actual_start: '2026-07-02T04:00:00.000Z', actual_end: null, status: 'in_progress', adherence: 'unknown' });
    const replaced = await lessonRow('replaced', await lesson('replaced', KEY, { status: 'superseded' }), 'standing');
    await insert('knowledge_ladder_supersessions', { organization_id: LESSONS, superseded_snapshot_id: replaced, superseding_snapshot_id: randomUUID() });
    await lesson('names-none', null);
    await lesson('deleted', KEY);
    await db.query("set session_replication_role = 'origin'");
  });
  beforeEach(() => { save.mockReset().mockResolvedValue(SAID); });

  test('every athlete with a lesson on a behaviour, or with a current lesson row of it, is asked about once, with the run\'s own day and mode', async () => {
    save.mockImplementation(async ({ athleteId }): Promise<LessonSave> => (athleteId === 'stands' ? { outcome: 'held', rows: 2, standingUnderReplacedBars: 1, outOfTime: 1, answers: { looked: 2, NO_LOOK_YET: 1 } }
      : { ...SAID, answers: { NO_LOOK_YET: 1, TOO_MANY_POSSIBLE_LOOKS: 1 } }));
    const before: unknown[] = [];
    const patternsDone = (patterns: object) => { before.push(patterns); expect(save).not.toHaveBeenCalled(); };
    const summary = await run(true, { lockTimeoutMs: 321, patternsDone });
    expect(asked().sort()).toEqual(LIST);
    // The patterns' counts were handed over before the first was asked about, and they are the run's.
    expect(before.map((patterns) => ({ ...(patterns as object), lessons: summary.lessons }))).toEqual([summary]);
    for (const [subject, options] of save.mock.calls) {
      expect(subject).toMatchObject({ organizationId: LESSONS, reviewPoint: AS_OF });
      expect(options).toMatchObject({ env: ON, dryRun: false, lockTimeoutMs: 321 });
    }
    expect(summary.lessons).toEqual({
      pairs: 6,
      outcomes: { written: 0, would_write: 0, held: 1, unchanged: 0, later_review_point_stands: 0, nothing_to_save: 5, no_lesson_bar_in_force: 0, busy: 0 },
      rows: 2, answers: { looked: 2, NO_LOOK_YET: 6, TOO_MANY_POSSIBLE_LOOKS: 5 }, out_of_time: 1,
      not_reached: { with_a_standing_label: 0, others: 0 }, failed: 0, failures: {}, elapsed_ms: expect.any(Number),
    });
    for (const id of [LESSONS, KEY, ...LIST.map((pair) => pair.split(' ')[0])].filter((text) => text !== 'lesson' && text !== 'stands')) expect(JSON.stringify(summary)).not.toContain(id);
    save.mockClear();
    await run(false);
    expect(save.mock.calls.map(([, options]) => options?.dryRun)).toEqual(Array.from({ length: 6 }, () => true));
  });

  test('a label that stands goes first, and the others are in another order each night', async () => {
    const orders = new Set<string>();
    for (let day = 2; day <= 9; day += 1) {
      save.mockClear();
      await run(false, { now: new Date(`2026-07-0${day}T06:50:00.000Z`) });
      const order = asked().filter((pair) => !pair.startsWith('begun-later'));
      expect(order[0]).toBe(`stands ${KEY}`);
      expect([...order].sort()).toEqual(LIST);
      orders.add(order.join());
    }
    expect(orders.size).toBeGreaterThan(5);
    // The same night asks in the same order.
    const last = asked();
    save.mockClear();
    await run(false, { now: new Date('2026-07-09T06:50:00.000Z') });
    expect(asked()).toEqual(last);
  });

  test('none begins after twenty minutes, one under way is stopped after twenty-four, and both are counted and no failure', async () => {
    let time = 0;
    /** Each judging ends at its time into the run, whose patterns took `patterns`. */
    const night = (at: number[], patterns = 0) => {
      const clock = jest.fn(() => time).mockReturnValueOnce(5 * MINUTE);
      time = 5 * MINUTE + patterns;
      save.mockReset().mockImplementation(async (_subject, options) => {
        time = 5 * MINUTE + at[save.mock.calls.length - 1];
        options!.mayGoOn!();
        return SAID;
      });
      return sweep.runKnowledgeLadderSweep({ apply: true, now: NOW, env: ON, clock });
    };
    // At twenty minutes one still begins, and at twenty-four it still goes on.
    expect((await night([20 * MINUTE, 24 * MINUTE])).lessons).toMatchObject({ pairs: 6, outcomes: { nothing_to_save: 2 }, not_reached: { with_a_standing_label: 0, others: 4 }, failed: 0 });
    expect(save).toHaveBeenCalledTimes(2);
    expect(await night([20 * MINUTE + 1])).toMatchObject({ failed: 0, lessons: { outcomes: { nothing_to_save: 1 }, not_reached: { others: 5 }, failed: 0, elapsed_ms: 20 * MINUTE + 1 } });
    expect((await night([24 * MINUTE + 1])).lessons).toMatchObject({ outcomes: { nothing_to_save: 0 }, not_reached: { with_a_standing_label: 1, others: 5 }, failed: 0 });
    expect(save).toHaveBeenCalledTimes(1);
    // Both are of the whole run: the longer the patterns took, the less is left.
    expect((await night([20 * MINUTE, 24 * MINUTE], 15 * MINUTE)).lessons).toMatchObject({ outcomes: { nothing_to_save: 2 }, not_reached: { others: 4 }, elapsed_ms: 9 * MINUTE });
    expect((await night([24 * MINUTE + 1], 15 * MINUTE)).lessons).toMatchObject({ outcomes: { nothing_to_save: 0 }, not_reached: { with_a_standing_label: 1, others: 5 } });
    expect((await night([], 20 * MINUTE + 1)).lessons).toMatchObject({ outcomes: { nothing_to_save: 0 }, not_reached: { with_a_standing_label: 1, others: 5 }, elapsed_ms: 0 });
    expect(save).not.toHaveBeenCalled();
    // With two standing labels and time for one judging, one of them went unwatched.
    await db.query("set session_replication_role = 'replica'");
    const second = await lessonRow('two-lessons', randomUUID(), 'standing');
    try {
      expect((await night([20 * MINUTE + 1])).lessons).toMatchObject({ pairs: 6, outcomes: { nothing_to_save: 1 }, not_reached: { with_a_standing_label: 1, others: 4 } });
    } finally {
      await db.query('delete from pilot.knowledge_ladder_snapshots where snapshot_id = $1', [second]);
      await db.query("set session_replication_role = 'origin'");
    }
  });

  test('one that fails is counted by its code and stops nothing else, and nor does a gym whose list cannot be read', async () => {
    save.mockImplementationOnce(async () => { throw Object.assign(new Error('some database text'), { code: '40P01' }); });
    save.mockImplementationOnce(async () => { throw new Error('LESSON_EXECUTION_NOT_IN_ITS_OWN_SNAPSHOT'); });
    const summary = await run(false);
    expect(summary).toMatchObject({ failed: 0, lessons: { pairs: 6, outcomes: { nothing_to_save: 4 }, failed: 2, failures: { '40P01': 1, LESSON_EXECUTION_NOT_IN_ITS_OWN_SNAPSHOT: 1 } } });
    expect(JSON.stringify(summary)).not.toContain('database text');
    const send = Client.prototype.query as (...args: unknown[]) => unknown;
    const broken = jest.spyOn(Client.prototype, 'query').mockImplementation(function (this: Client, ...args: unknown[]) {
      return String(args[0]).startsWith('select l.behaviour_key') && (args[1] as string[])[0] === ORG
        ? Promise.reject(Object.assign(new Error('some database text'), { code: '53100' })) : send.apply(this, args);
    } as never);
    try {
      expect(await run(false)).toMatchObject({ failed: 0, lessons: { pairs: 6, outcomes: { nothing_to_save: 6 }, failed: 1, failures: { 53100: 1 } } });
    } finally {
      broken.mockRestore();
    }
  });

  test('the list is read after the last pattern save, so an athlete deleted meanwhile is not on it', async () => {
    await db.query(`create function pilot.test_delete() returns trigger language plpgsql as $$ begin
        update pilot.athletes set deleted_at = now() where organization_id = '${LESSONS}' and athlete_id = 'lesson'; return new; end $$`);
    await db.query('create trigger test_delete after insert on pilot.knowledge_ladder_snapshots for each row execute function pilot.test_delete()');
    // A pair with no row yet.
    await report({ athleteId: TEAMMATE, coach: COACH_A, day: '2026-06-20', behaviourKey: OTHER_KEY });
    try {
      const summary = await run(true);
      expect(summary).toMatchObject({ outcomes: { written: 1 }, failed: 0 });
      expect(summary.lessons.failed).toBe(0);
      expect(asked()).not.toContain(`lesson ${KEY}`);
      expect(asked()).toContain(`no-start ${KEY}`);
    } finally {
      await db.query('drop trigger test_delete on pilot.knowledge_ladder_snapshots');
      await db.query('drop function pilot.test_delete()');
    }
  });
});
