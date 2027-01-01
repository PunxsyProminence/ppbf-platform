// Real PostgreSQL proof of SHADOW build item 14 (knowledgeLadderWriter.ts) against the knowledge ladder tables of item 13
// (#2967): the writer saves the stored-bar tier path's standing (D1) as a pattern snapshot and replaces the subject's current
// one; each subject in its own short READ COMMITTED transaction (even when the database default is another level) that writes
// only ladder rows; the whole transaction tried again on 55P03, on 40P01 (the retention purge's name scrub) and on an admitted
// report revised since the read, then a 409; an unchanged standing not saved again (SIA-24); nothing written with the switch off; lesson rows and label words refused by the
// writer where the database alone would take them; and the retention purge still removing a deleted athlete's written rows.
//
// Spins up the disposable local embedded Postgres the other suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

import { closePool } from './db';
import {
  APPROVED_CITATIONS_V1,
  APPROVED_OBSERVER_CALIBRATION_V1,
  APPROVED_PATTERN_FORMATION_V1,
} from './learningPolicyApprovedV1';

jest.setTimeout(300_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-ladder-writer-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const CLEANUP_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/pilot-cleanup-deleted-data.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_ladder_writer';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-lw-1';
const OTHER_ORG = 'org-lw-2';
const COACH_A = 'acct-lw-coach-a';
const COACH_B = 'acct-lw-coach-b';
const OFFICE = 'acct-lw-office';
const OTHER_GYM_COACH = 'acct-lw-other';
const ATHLETE = 'ath-lw-1';
const TEAMMATE = 'ath-lw-2';
const OTHER_GYM_ATHLETE = 'ath-lw-x';
const KEY = 'bk_fixture_lw_guard';
const OTHER_KEY = 'bk_fixture_lw_other';
const AS_OF = '2026-07-01T00:00:00.000Z';
const ON = { PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER: 'true' };

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let writer: typeof import('./knowledgeLadderWriter');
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

const write = (athleteId: string, behaviourKeys: string[], options: Parameters<typeof writer.writePatternSnapshots>[1] = {}, asOf = AS_OF) => (
  writer.writePatternSnapshots({ organizationId: ORG, athleteId, behaviourKeys, asOf }, { env: ON, ...options }));

/** One more report of the athlete's, before the review point: the standing changes, so the next write saves a snapshot. */
const changeStanding = (behaviourKey = KEY) => report({ athleteId: ATHLETE, coach: COACH_A, day: '2026-06-03', behaviourKey });

const count = async (sql: string, params: unknown[] = []) => (await db.query<{ n: number }>(sql, params)).rows[0].n;
const snapshots = (athleteId?: string) => count(
  'select count(*)::int as n from pilot.knowledge_ladder_snapshots where organization_id = $1 and ($2::text is null or athlete_id = $2)', [ORG, athleteId ?? null],
);
/** The subject's current pattern snapshots: none names them replaced. */
const current = async (athleteId: string, behaviourKey: string) => (await db.query<{ snapshot_id: string }>(
  `select s.snapshot_id from pilot.knowledge_ladder_snapshots s
    where s.organization_id = $1 and s.athlete_id = $2 and s.behaviour_key = $3
      and not exists (select 1 from pilot.knowledge_ladder_supersessions x where x.organization_id = s.organization_id and x.superseded_snapshot_id = s.snapshot_id)`,
  [ORG, athleteId, behaviourKey],
)).rows.map((row) => row.snapshot_id);

async function refusal(promise: Promise<unknown>): Promise<{ code?: string; status?: number; message?: string } | null> {
  return promise.then(() => null, (error: { code?: string; status?: number; message?: string }) => ({ code: error.code, status: error.status, message: error.message }));
}

/** At least n pooled writer connections waiting on a lock in a ladder statement. */
async function writerWaits(n = 1): Promise<boolean> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const rows = await db.query<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query ilike '%knowledge_ladder%' and pid <> pg_backend_pid()`,
    );
    if (rows.rows[0].n >= n) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
}

/** The subject's snapshots, newest first: whether each is current, and its admitted reports. */
const ladder = async (athleteId: string, behaviourKey: string) => (await db.query<{ snapshot_id: string; admitted_observation_ids: string[]; current: boolean }>(
  `select s.snapshot_id, s.admitted_observation_ids,
          not exists (select 1 from pilot.knowledge_ladder_supersessions x where x.organization_id = s.organization_id and x.superseded_snapshot_id = s.snapshot_id) as current
     from pilot.knowledge_ladder_snapshots s where s.organization_id = $1 and s.athlete_id = $2 and s.behaviour_key = $3
    order by s.ladder_sequence desc`, [ORG, athleteId, behaviourKey],
)).rows;
/** Snapshots of the subject, and supersessions naming one of them as replaced: a straight chain has one fewer of the second. */
const chain = async (athleteId: string, behaviourKey: string) => ({
  snapshots: await count('select count(*)::int as n from pilot.knowledge_ladder_snapshots where organization_id = $1 and athlete_id = $2 and behaviour_key = $3', [ORG, athleteId, behaviourKey]),
  supersessions: await count(
    `select count(*)::int as n from pilot.knowledge_ladder_supersessions x join pilot.knowledge_ladder_snapshots s
       on s.organization_id = x.organization_id and s.snapshot_id = x.superseded_snapshot_id
      where s.organization_id = $1 and s.athlete_id = $2 and s.behaviour_key = $3`, [ORG, athleteId, behaviourKey]),
});

/** A database setting for new connections; the app's pool is closed so its next connection takes it. */
async function databaseSetting(name: string, value: string | null): Promise<void> {
  await db.query(value === null ? `alter database ${TEST_DB_NAME} reset ${name}` : `alter database ${TEST_DB_NAME} set ${name} = '${value}'`);
  await closePool();
}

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
  for (const [accountId, role, organizationId] of [[COACH_A, 'coach', ORG], [COACH_B, 'coach', ORG], [OFFICE, 'organization_admin', ORG], [OTHER_GYM_COACH, 'coach', OTHER_ORG]]) {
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

const ratify = (kind: 'pattern_formation' | 'observer_calibration') => policies.ratifyLearningPolicy({
  organizationId: ORG,
  kind,
  parameters: kind === 'pattern_formation' ? APPROVED_PATTERN_FORMATION_V1 : APPROVED_OBSERVER_CALIBRATION_V1,
  citations: APPROVED_CITATIONS_V1[kind],
  ratifiedByAccountId: OFFICE,
  ratifiedByRole: 'organization_admin',
});

describe('before any bar', () => {
  test('switch off: refused, and nothing is written', async () => {
    expect(await refusal(write(ATHLETE, [KEY], { env: {} }))).toMatchObject({ message: 'KNOWLEDGE_LADDER_WRITER_OFF' });
    expect(await refusal(write(ATHLETE, [KEY], { env: { PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER: 'TRUE' } }))).toMatchObject({ message: 'KNOWLEDGE_LADDER_WRITER_OFF' });
    expect(await snapshots()).toBe(0);
  });

  test('no pattern bar in force: nothing is evaluated or written, and the reason is returned', async () => {
    expect(await write(ATHLETE, [KEY, OTHER_KEY])).toEqual({ notEvaluated: 'no_pattern_bar_in_force', writes: [] });
    expect(await snapshots()).toBe(0);
  });
});

describe('with both bars in force', () => {
  beforeAll(async () => {
    await ratify('pattern_formation');
    await ratify('observer_calibration');
  });

  test('the standing GET behaviour-patterns shows is saved as one pattern snapshot: tier, bars, admitted reports, ids and codes only', async () => {
    expect(await write(ATHLETE, [KEY, OTHER_KEY])).toEqual({
      notEvaluated: null,
      writes: [{ behaviourKey: KEY, outcome: 'written', superseded: 0 }, { behaviourKey: OTHER_KEY, outcome: 'written', superseded: 0 }],
    });
    const live = await standing.evaluatePatternStanding({ organizationId: ORG, athleteId: ATHLETE, behaviourKey: KEY, asOf: AS_OF });
    expect(live.evaluation?.tier).toBe('emerging');
    const row = (await db.query(
      `select *, evidence_cutoff = '2026-07-01T00:00:00.000999Z'::timestamptz as cutoff_ok from pilot.knowledge_ladder_snapshots
        where organization_id = $1 and athlete_id = $2 and behaviour_key = $3`, [ORG, ATHLETE, KEY],
    )).rows;
    expect(row).toHaveLength(1);
    expect(row[0]).toMatchObject({
      policy_kind: 'pattern_formation', tier: live.evaluation?.tier, cutoff_ok: true, algorithm_version: writer.PATTERN_ALGORITHM_VERSION,
      policy_id: live.bars.pattern?.policyId, policy_version: live.bars.pattern?.version,
      calibration_policy_id: live.bars.calibration?.policyId, calibration_policy_version: live.bars.calibration?.version,
      intervention_id: null, outcome_id: null, pattern_snapshot_id: null, lesson_label: null, ruling_c_verdict: null,
    });
    expect(row[0].evaluation).toEqual(JSON.parse(JSON.stringify(writer.ladderEvaluation(live.evaluation!))));
    const mine = (await db.query<{ observation_id: string }>(
      'select observation_id from pilot.behaviour_observations where organization_id = $1 and athlete_id = $2 and behaviour_key = $3', [ORG, ATHLETE, KEY],
    )).rows.map((r) => r.observation_id);
    expect([...row[0].admitted_observation_ids].sort()).toEqual(mine.sort());
    const text = JSON.stringify(row[0].evaluation);
    for (const absent of [COACH_A, COACH_B, 'note', 'counts', 'pairCalibrations']) expect(text).not.toContain(absent);
  });

  test('a later write replaces the current snapshot and closes a fork; a later review point already saved and a behaviour with no reports write nothing', async () => {
    const [first] = await current(ATHLETE, KEY);
    await changeStanding();
    expect(await write(ATHLETE, [KEY])).toEqual({ notEvaluated: null, writes: [{ behaviourKey: KEY, outcome: 'written', superseded: 1 }] });
    const [second] = await current(ATHLETE, KEY);
    expect(second).not.toBe(first);
    expect(await count('select count(*)::int as n from pilot.knowledge_ladder_supersessions where superseded_snapshot_id = $1 and superseding_snapshot_id = $2', [first, second])).toBe(1);

    // A fork (two current snapshots), written past the writer: the next write replaces both.
    const bars = (await db.query<{ policy_kind: string; policy_id: string }>('select policy_kind, policy_id from pilot.learning_policies where organization_id = $1', [ORG])).rows;
    const barOf = (kind: string) => bars.find((bar) => bar.policy_kind === kind)!.policy_id;
    await db.query(
      `insert into pilot.knowledge_ladder_snapshots (organization_id, athlete_id, behaviour_key, policy_kind, policy_id, policy_version, calibration_policy_id,
         calibration_policy_version, evidence_cutoff, algorithm_version, admitted_observation_ids, tier, evaluation)
       values ($1, $2, $3, 'pattern_formation', $4, 1, $5, 1, $6, 'tiers@fixture', '{}'::uuid[], null, '{}'::jsonb)`,
      [ORG, ATHLETE, KEY, barOf('pattern_formation'), barOf('observer_calibration'), AS_OF],
    );
    expect(await current(ATHLETE, KEY)).toHaveLength(2);
    expect((await write(ATHLETE, [KEY])).writes).toEqual([{ behaviourKey: KEY, outcome: 'written', superseded: 2 }]);
    expect(await current(ATHLETE, KEY)).toHaveLength(1);

    const before = await snapshots();
    expect((await write(ATHLETE, [KEY], {}, '2026-06-30T03:59:59.999Z')).writes).toEqual([{ behaviourKey: KEY, outcome: 'later_review_point_stands', superseded: 0 }]);
    expect((await write(TEAMMATE, [OTHER_KEY])).writes).toEqual([{ behaviourKey: OTHER_KEY, outcome: 'no_readings', superseded: 0 }]);
    expect(await snapshots()).toBe(before);
  });

  test('transaction shape: READ COMMITTED even under a REPEATABLE READ default, one subject each, only ladder rows written, the evidence read outside', async () => {
    await databaseSetting('default_transaction_isolation', 'repeatable read');
    const probe = await connect();
    expect((await probe.query('show default_transaction_isolation')).rows[0].default_transaction_isolation).toBe('repeatable read');
    await probe.end();

    await changeStanding(KEY);
    await changeStanding(OTHER_KEY);
    const seen = new Map<object, string[]>();
    const sequence: string[] = [];
    const original = Client.prototype.query;
    const spy = jest.spyOn(Client.prototype, 'query').mockImplementation(function capture(this: Client, ...args: unknown[]) {
      if (this !== db) {
        const sql = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string })?.text ?? '';
        const statement = `${sql.replace(/\s+/g, ' ').trim()} ${JSON.stringify(args[1] ?? [])}`;
        seen.set(this, [...(seen.get(this) ?? []), statement]);
        sequence.push(statement);
      }
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    } as typeof Client.prototype.query);
    let result;
    try {
      result = await write(ATHLETE, [KEY, OTHER_KEY]);
    } finally {
      spy.mockRestore();
      await databaseSetting('default_transaction_isolation', null);
    }
    expect(result.writes.map((w) => w.outcome)).toEqual(['written', 'written']);

    // Every transaction any pooled connection ran, begin to commit or rollback.
    const transactions: string[][] = [];
    for (const statements of seen.values()) {
      let open: string[] | null = null;
      for (const statement of statements) {
        if (/^(begin|start transaction)\b/i.test(statement)) open = [];
        if (open) open.push(statement);
        if (open && /^(commit|rollback)\b/i.test(statement)) {
          transactions.push(open);
          open = null;
        }
      }
    }
    const ladder = transactions.filter((statements) => statements.some((s) => s.includes('pilot.knowledge_ladder')));
    expect(ladder).toHaveLength(2);
    const kinds = (statements: string[]) => statements.map((s) => (
      /^begin isolation level read committed \[\]$/i.test(s) ? 'begin read committed'
        : /^set local lock_timeout = '2000ms'/i.test(s) ? 'lock timeout'
          : /^select pilot\.knowledge_ladder_lock\(/i.test(s) ? 'subject lock'
            : /^select \(select count\(\*\) \|\| '\/' /i.test(s) ? 'evidence mark'
            : /^select s\.snapshot_id, s\.evidence_cutoff > /i.test(s) ? 'current snapshots'
              : /^insert into pilot\.knowledge_ladder_snapshots /i.test(s) ? 'snapshot'
                : /^insert into pilot\.knowledge_ladder_supersessions /i.test(s) ? 'supersession'
                  : /^commit\b/i.test(s) ? 'commit' : `other: ${s}`));
    for (const [index, key] of [KEY, OTHER_KEY].entries()) {
      expect(kinds(ladder[index])).toEqual(['begin read committed', 'lock timeout', 'subject lock', 'evidence mark', 'current snapshots', 'snapshot', 'supersession', 'evidence mark', 'commit']);
      // The marks under the lock and before COMMIT are the one read with the evidence, for this gym's behaviour at this cutoff.
      const mark = ladder[index].find((s) => s.startsWith('select (select count(*)'))!;
      expect(mark).toContain(JSON.stringify([ORG, key, '2026-07-01T00:00:00.000999Z']));
      // One subject: every parameterised ladder statement names this athlete and this behaviour of this gym.
      for (const statement of ladder[index].filter((s) => /pilot\.knowledge_ladder_(lock|snapshots)/.test(s) && !s.startsWith('insert into pilot.knowledge_ladder_supersessions'))) {
        expect(statement).toContain(`${JSON.stringify([ORG, ATHLETE, key]).slice(1, -1)}`);
      }
    }
    // Nothing but ladder rows is written by any transaction that writes one, and none of the writer's own statements row-locks.
    for (const statements of ladder) {
      expect(statements.filter((s) => /\b(insert\s+into|update|delete\s+from)\s+pilot\.(?!knowledge_ladder_)/i.test(s))).toEqual([]);
      expect(statements.filter((s) => /\bfor\s+(update|share|no\s+key\s+update|key\s+share)\b/i.test(s))).toEqual([]);
    }
    // The read: one REPEATABLE READ READ ONLY transaction per subject, before, with no ladder statement in it, holding the first
    // mark, the gym's bars in force and the reports, so all three are one snapshot (#2987 review F1-C).
    const reads = transactions.filter((statements) => statements.some((s) => s.startsWith('select o.observation_id, o.organization_id')));
    expect(reads).toHaveLength(2);
    for (const statements of reads) {
      expect(statements.some((s) => s.includes('knowledge_ladder'))).toBe(false);
      expect(statements[1]).toMatch(/^set transaction isolation level repeatable read, read only/);
      expect(statements.filter((s) => s.startsWith('select (select count(*)'))).toHaveLength(1);
      expect(statements.some((s) => /from pilot\.learning_policies\s+where organization_id = \$1 and status = 'active'/.test(s))).toBe(true);
    }
    // Per subject: the database clock outside any transaction; the read (mark, then reports); the ladder transaction, with the
    // mark again under the lock and last before COMMIT.
    const step = (s: string) => (/^select to_char\(clock_timestamp\(\)/.test(s) ? 'clock' : /^select \(select count\(\*\)/.test(s) ? 'mark'
      : /^select o\.observation_id, o\.organization_id/.test(s) ? 'evidence' : /^begin isolation level read committed/.test(s) ? 'ladder'
        : /^commit\b/i.test(s) ? 'commit' : null);
    expect(sequence.map(step).filter((s) => s !== null)).toEqual([
      'clock', 'mark', 'evidence', 'commit', 'ladder', 'mark', 'mark', 'commit',
      'clock', 'mark', 'evidence', 'commit', 'ladder', 'mark', 'mark', 'commit',
    ]);
    for (const s of sequence.filter((statement) => step(statement) === 'clock')) expect(transactions.some((t) => t.includes(s))).toBe(false);
    expect(transactions.filter((t) => t.some((s) => step(s) === 'mark'))
      .every((t) => t.some((s) => s.includes('knowledge_ladder_lock')) || reads.includes(t))).toBe(true);
  });

  test('55P03: the whole transaction is tried again and writes; held past every try, a 409 and nothing written', async () => {
    await changeStanding();
    const holder = await connect();
    try {
      await holder.query('begin');
      await holder.query('select pilot.knowledge_ladder_lock($1, $2, $3)', [ORG, ATHLETE, KEY]);
      const reasons: string[] = [];
      const result = await write(ATHLETE, [KEY], {
        lockTimeoutMs: 300,
        onRetry: async (attempt, reason) => {
          reasons.push(reason);
          if (attempt === 1) await holder.query('commit');
        },
      });
      expect(reasons).toEqual(['55P03']);
      expect(result.writes).toEqual([{ behaviourKey: KEY, outcome: 'written', superseded: 1 }]);

      const before = await snapshots();
      await holder.query('begin');
      await holder.query('select pilot.knowledge_ladder_lock($1, $2, $3)', [ORG, ATHLETE, KEY]);
      const tries: string[] = [];
      const busy = await refusal(write(ATHLETE, [KEY], { lockTimeoutMs: 200, onRetry: (_attempt, reason) => { tries.push(reason); } }));
      expect(busy).toMatchObject({ status: 409, code: 'KNOWLEDGE_LADDER_BUSY' });
      expect(tries).toEqual(['55P03', '55P03']);
      expect(await snapshots()).toBe(before);
      await holder.query('rollback');
    } finally {
      await holder.end();
    }
  });

  test('40P01 with the retention purge\'s name scrub: the writer loses, rolls back whole, tries again and writes', async () => {
    // Two live reports naming a person the purge removes, in the order the snapshot locks them (observation_id).
    const named = [
      await report({ athleteId: ATHLETE, coach: COACH_A, day: '2026-06-20', note: 'paired with Rosa' }),
      await report({ athleteId: ATHLETE, coach: COACH_A, day: '2026-06-20', note: 'paired with Rosa' }),
    ].sort();
    const [lo, hi] = named;
    // The writer's deadlock check at 5 s (its connections are new), the purge's far off: the writer is the one rolled back.
    await databaseSetting('deadlock_timeout', '5s');
    const purge = await connect();
    try {
      await purge.query("set deadlock_timeout = '60s'");
      // scrubGymNotes' statement for one report, under its pattern (pilot-cleanup-deleted-data.mjs), as #2967's test runs it.
      const scrub = async (id: string) => {
        await purge.query(`select set_config('pilot.name_scrub_pattern', $1, true)`, ['Rosa']);
        return purge.query(
          `update pilot.behaviour_observations set note = left(regexp_replace(note, $2, '[name]', 'gi'), 2000)
            where organization_id = $1 and observation_id = $3 and note ~* $2`, [ORG, 'Rosa', id],
        );
      };
      await purge.query('begin');
      expect((await scrub(hi)).rowCount).toBe(1);
      let purgeGoesOn: Promise<unknown> = Promise.resolve();
      const reasons: string[] = [];
      const writing = write(ATHLETE, [KEY], {
        lockTimeoutMs: 30_000,
        onRetry: async (_attempt, reason) => {
          reasons.push(reason);
          await purgeGoesOn;
          await purge.query('commit');
        },
      });
      expect(await writerWaits()).toBe(true);
      purgeGoesOn = scrub(lo);
      const result = await writing;
      expect(reasons).toEqual(['40P01']);
      expect(result.writes).toEqual([{ behaviourKey: KEY, outcome: 'written', superseded: 1 }]);
      const [now] = await current(ATHLETE, KEY);
      const admitted = (await db.query('select admitted_observation_ids from pilot.knowledge_ladder_snapshots where snapshot_id = $1', [now])).rows[0].admitted_observation_ids;
      expect(admitted).toEqual(expect.arrayContaining([lo, hi]));
      expect(await count("select count(*)::int as n from pilot.behaviour_observations where organization_id = $1 and note ~* 'Rosa'", [ORG])).toBe(0);
    } finally {
      await purge.query('rollback').catch(() => {});
      await purge.end();
      await databaseSetting('deadlock_timeout', null);
    }
  });

  test('a report revised between the read and the lock: the mark moved, the writer reads again and saves the revision', async () => {
    const original = (await db.query<{ observation_id: string; episode_id: string }>(
      `select observation_id, episode_id from pilot.behaviour_observations
        where organization_id = $1 and athlete_id = $2 and behaviour_key = $3 and session_key = 'day:2026-06-10'`, [ORG, ATHLETE, KEY],
    )).rows[0];
    let revision = '';
    const reasons: string[] = [];
    const result = await write(ATHLETE, [KEY], {
      beforeTransaction: async (attempt) => {
        if (attempt === 1) revision = await report({ athleteId: ATHLETE, coach: COACH_A, day: '2026-06-10', episodeId: original.episode_id, supersedes: original.observation_id });
      },
      onRetry: (_attempt, reason) => { reasons.push(reason); },
    });
    expect(reasons).toEqual(['evidence_moved']);
    expect(result.writes).toEqual([{ behaviourKey: KEY, outcome: 'written', superseded: 1 }]);
    const [now] = await current(ATHLETE, KEY);
    const admitted = (await db.query('select admitted_observation_ids from pilot.knowledge_ladder_snapshots where snapshot_id = $1', [now])).rows[0].admitted_observation_ids;
    expect(admitted).toContain(revision);
    expect(admitted).not.toContain(original.observation_id);
  });

  test('a report revised after the mark, under the lock: the guard refuses, the writer reads again and saves the revision', async () => {
    const original = (await db.query<{ observation_id: string; episode_id: string }>(
      `select o.observation_id, o.episode_id from pilot.behaviour_observations o
        where o.organization_id = $1 and o.athlete_id = $2 and o.behaviour_key = $3 and o.session_key = 'day:2026-06-05'
          and not exists (select 1 from pilot.behaviour_observations r where r.organization_id = o.organization_id and r.supersedes_observation_id = o.observation_id)
        limit 1`, [ORG, ATHLETE, KEY],
    )).rows[0];
    await changeStanding(); // so the first try reaches the insert, where the guard is
    let revision = '';
    const reasons: string[] = [];
    const result = await write(ATHLETE, [KEY], {
      beforeInsert: async (attempt) => {
        if (attempt === 1) revision = await report({ athleteId: ATHLETE, coach: COACH_A, day: '2026-06-05', episodeId: original.episode_id, supersedes: original.observation_id });
      },
      onRetry: (_attempt, reason) => { reasons.push(reason); },
    });
    expect(reasons).toEqual(['pilot_knowledge_ladder_snapshots_admitted_evidence']);
    expect(result.writes).toEqual([{ behaviourKey: KEY, outcome: 'written', superseded: 1 }]);
    const [now] = await ladder(ATHLETE, KEY);
    expect(now.current).toBe(true);
    expect(now.admitted_observation_ids).toContain(revision);
    expect(now.admitted_observation_ids).not.toContain(original.observation_id);
  });

  test('lesson rows and label words: the database alone would take them, the writer refuses them', async () => {
    await db.query('begin isolation level read committed');
    try {
      const lessonBar = (await db.query<{ policy_id: string }>(
        `insert into pilot.learning_policies (organization_id, policy_kind, version, parameters, citations, ratified_by_account_id, ratified_by_role)
         values ($1, 'athlete_lesson', 1, '{}'::jsonb, '[{"source": "fixture"}]'::jsonb, $2, 'organization_admin') returning policy_id`, [ORG, OFFICE],
      )).rows[0].policy_id;
      await db.query(
        `insert into pilot.intervention_protocols (organization_id, protocol_id, lineage_id, title, target_problem, hypothesis, intervention_description,
           expected_outcome, created_by_account_id, behaviour_key) values ($1, 'proto-lw', 'proto-lw', 't', 'p', 'h', 'd', 'o', $2, $3)`, [ORG, OFFICE, KEY],
      );
      await db.query(
        `insert into pilot.intervention_executions (organization_id, execution_id, lineage_id, athlete_id, protocol_id, protocol_version, recorded_by_account_id)
         values ($1, 'exec-lw', 'lineage-exec-lw', $2, 'proto-lw', 1, $3)`, [ORG, ATHLETE, COACH_A],
      );
      await db.query(
        `insert into pilot.intervention_outcome_reviews (organization_id, review_id, execution_id, performance_result, performance_notes, hypothesis_result, learning_signal, reviewed_by_account_id)
         values ($1, 'rev-lw', 'exec-lw', 'improved', 'n', 'supported', 'prior_belief_strengthened', $2)`, [ORG, COACH_A],
      );
      const row = {
        organizationId: ORG, athleteId: ATHLETE, behaviourKey: KEY, policyKind: 'athlete_lesson' as const, policyId: lessonBar, policyVersion: 1,
        calibrationPolicyId: null, calibrationPolicyVersion: null, evidenceCutoff: AS_OF, algorithmVersion: 'lessons@fixture', admittedObservationIds: [],
        tier: null, evaluation: {},
        // Ruling C abstains (too few points) while its Mann-Whitney + NAP half says effect_supported: the hold lets this through.
        lesson: { interventionId: 'exec-lw', outcomeId: 'rev-lw', patternSnapshotId: null, label: null,
          verdicts: { rulingC: 'insufficient_evidence', mannWhitneyNap: 'effect_supported', dualCriterion: 'too_few_points' } },
      };
      const raw = `insert into pilot.knowledge_ladder_snapshots (organization_id, athlete_id, behaviour_key, policy_kind, policy_id, policy_version,
          evidence_cutoff, algorithm_version, admitted_observation_ids, intervention_id, outcome_id, ruling_c_verdict, mann_whitney_nap_verdict,
          dual_criterion_verdict, evaluation, tier, calibration_policy_id, calibration_policy_version)
        values ($1, $2, $3, $4, $5, 1, $6, 'x@fixture', '{}'::uuid[], $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15) returning snapshot_id`;
      await db.query('savepoint raw');
      expect((await db.query(raw, [ORG, ATHLETE, KEY, 'athlete_lesson', lessonBar, AS_OF, 'exec-lw', 'rev-lw', 'insufficient_evidence', 'effect_supported', 'too_few_points', '{}', null, null, null])).rows).toHaveLength(1);
      expect((await db.query(raw, [ORG, ATHLETE, KEY, 'athlete_lesson', lessonBar, AS_OF, 'exec-lw', null, null, null, null, '{}', null, null, null])).rows).toHaveLength(1);
      await db.query('rollback to savepoint raw');
      expect(await refusal(writer.insertLadderSnapshot(db, row))).toMatchObject({ message: 'KNOWLEDGE_LADDER_LESSON_ROWS_HELD' });
      expect(await refusal(writer.insertLadderSnapshot(db, { ...row, lesson: { ...row.lesson, outcomeId: null, verdicts: null } })))
        .toMatchObject({ message: 'KNOWLEDGE_LADDER_LESSON_ROWS_HELD' });

      // A pattern row whose evaluation carries a label word: the database checks only that it is an object.
      const patternBar = (await db.query<{ policy_id: string }>("select policy_id from pilot.learning_policies where organization_id = $1 and policy_kind = 'pattern_formation'", [ORG])).rows[0].policy_id;
      const labelled = { withheld: ['likely_worked'], note: 'improved_after' };
      await db.query('savepoint raw');
      expect((await db.query(raw, [ORG, ATHLETE, KEY, 'pattern_formation', patternBar, AS_OF, null, null, null, null, null, JSON.stringify(labelled), null, null, null])).rows).toHaveLength(1);
      await db.query('rollback to savepoint raw');
      expect(await refusal(writer.insertLadderSnapshot(db, {
        ...row, policyKind: 'pattern_formation', policyId: patternBar, lesson: null, evaluation: labelled,
      }))).toMatchObject({ message: 'KNOWLEDGE_LADDER_EVALUATION_NOT_IDS_AND_CODES' });
    } finally {
      await db.query('rollback');
    }
    expect(await count("select count(*)::int as n from pilot.knowledge_ladder_snapshots where policy_kind = 'athlete_lesson'")).toBe(0);
  });

  describe('fresh or nothing: an older read never replaces a newer one (#2987 review F1)', () => {
    const COACH_C = 'acct-lw-coach-c';
    let coachCReport = '';
    beforeAll(async () => {
      // A run the athlete is marked present on and a drill, for sampled windows (behaviour_sample_windows migration; as its own pg test).
      await db.query(
        `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
         values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`, [ORG],
      );
      await db.query(
        `insert into pilot.drill_library (organization_id, drill_id, lineage_id, name, category, target_behavior, purpose,
           standard_setup, execution, what_good_looks_like, what_bad_looks_like, contact_level, skill_id)
         values ($1, 'drill-lw-1', 'lineage-lw-1', 'Fixture drill', 'technical', 'b', 'p', 's', 'e', 'g', 'bad', 'none', 'SK-JAB-01')`, [ORG],
      );
      await db.query(
        `insert into pilot.session_script_runs (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on,
           run_state, started_at, ended_at)
         values ($1, 'run-lw-1', null, null, $2, current_date, 'in_progress', now() - interval '1 hour', null)`, [ORG, COACH_A],
      );
      await db.query(
        `insert into pilot.session_run_athletes (organization_id, run_id, athlete_id, marked_by_account_id, marked_by_role)
         values ($1, 'run-lw-1', $2, $3, 'coach')`, [ORG, ATHLETE, COACH_A],
      );
      // A third coach with one report of the teammate, whose account can go (its reports' observer is set null).
      await db.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`, [COACH_C, ORG]);
      await db.query(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`, [COACH_C, ORG]);
      coachCReport = await report({ athleteId: TEAMMATE, coach: COACH_C, day: '2026-06-12' });
    });
    const openWindow = async () => (await db.query<{ window_id: string }>(
      `insert into pilot.behaviour_observations_windows (organization_id, athlete_id, behaviour_key, run_id, context_kind, context_id,
         task_constraint, opened_by_account_id, opened_by_role)
       values ($1, $2, $3, 'run-lw-1', 'drill', 'drill-lw-1', 'controlled', $4, 'coach') returning window_id`, [ORG, ATHLETE, KEY, COACH_A],
    )).rows[0].window_id;
    const closeWindow = (windowId: string) => db.query(
      'update pilot.behaviour_observations_windows set closed_at = now() where organization_id = $1 and window_id = $2', [ORG, windowId],
    );
    let drafts = 0;
    /** An open pose draft of the athlete with one chance, on synthetic film of 20 June. */
    const openDraft = async (behaviourKey = KEY) => {
      drafts += 1;
      const video = `video-lw-${drafts}`;
      await db.query(
        `insert into pilot.video_sessions (video_session_id, organization_id, uploaded_by_account_id, athlete_id, title, blob_path, file_name,
           file_size_bytes, mime_type, status, recorded_at)
         values ($1, $2, $3, $4, 'Fixture clip', $1 || '/clip.mp4', 'clip.mp4', 1024, 'video/mp4', 'ready', '2026-06-20T22:00:00Z')`, [video, ORG, COACH_A, ATHLETE],
      );
      await db.query('begin'); // the chance's guard asks that it is written with its draft
      const { rows } = await db.query<{ draft_id: string }>(
        `insert into pilot.behaviour_observations_drafts (organization_id, athlete_id, behaviour_key, video_session_id, clip_sha256, rule, model_name,
           model_sha256, model_precision, model_runtime, crop_from, altered, ontology_version, run_file_sha256, chances_from, synthetic, filmed_on,
           task_context_key, task_constraint, created_by_account_id)
         values ($1, $2, $3, $4, lpad($5, 64, '0'), 'fixture-rule-1', 'fixture-model', repeat('b', 64), 'fp32', 'fixture runtime', 'truth', '{}',
           'boxing-ontology-0.5', repeat('c', 64), 'generator', true, '2026-06-20', 'context:film_study', 'controlled', $6) returning draft_id`,
        [ORG, ATHLETE, behaviourKey, video, String(drafts), OFFICE],
      );
      await db.query(
        `insert into pilot.behaviour_observations_draft_chances (organization_id, draft_id, chance, start_ms, middle_ms, end_ms, reading)
         values ($1, $2, 1, 0, 100, 200, 'shown')`, [ORG, rows[0].draft_id],
      );
      await db.query('commit');
      return rows[0].draft_id;
    };
    const setDraft = (draftId: string, column: 'closed_at' | 'stopped_at') => db.query(
      `update pilot.behaviour_observations_drafts set ${column} = now() where organization_id = $1 and draft_id = $2`, [ORG, draftId],
    );
    /** One of the teammate's live reports by this coach, to revise. */
    const teammateReport = async (coach: string) => (await db.query<{ observation_id: string; episode_id: string; polarity: 'occurrence' | 'counterexample' }>(
      `select o.observation_id, o.episode_id, o.polarity from pilot.behaviour_observations o
        where o.organization_id = $1 and o.athlete_id = $2 and o.behaviour_key = $3 and o.observer_account_id = $4 and o.observed_at <= $5
          and not exists (select 1 from pilot.behaviour_observations r where r.organization_id = o.organization_id and r.supersedes_observation_id = o.observation_id)
        order by o.observation_id limit 1`, [ORG, TEAMMATE, KEY, coach, AS_OF],
    )).rows[0];

    test('two writers released together on one changed subject: one saves it, the other finds it saved; one current snapshot, a straight chain (probe A)', async () => {
      await changeStanding();
      const before = await chain(ATHLETE, KEY);
      const holder = await connect();
      try {
        await holder.query('begin');
        await holder.query('select pilot.knowledge_ladder_lock($1, $2, $3)', [ORG, ATHLETE, KEY]);
        const reasons: string[] = [];
        const runs = [1, 2].map(() => write(ATHLETE, [KEY], { lockTimeoutMs: 20_000, onRetry: (_attempt, reason) => { reasons.push(reason); } }));
        expect(await writerWaits(2)).toBe(true);
        await holder.query('commit');
        const results = await Promise.all(runs);
        expect(results.flatMap((result) => result.writes).sort((x, y) => y.superseded - x.superseded)).toEqual([
          { behaviourKey: KEY, outcome: 'written', superseded: 1 }, { behaviourKey: KEY, outcome: 'unchanged', superseded: 0 },
        ]);
        // Both read before either wrote: the second through the lock finds the first's snapshot newer than its read, reads
        // again, and finds its own standing already saved.
        expect(reasons).toEqual(['newer_snapshot']);
      } finally {
        await holder.query('rollback').catch(() => {});
        await holder.end();
      }
      expect(await current(ATHLETE, KEY)).toHaveLength(1);
      const after = await chain(ATHLETE, KEY);
      expect(after.snapshots).toBe(before.snapshots + 1);
      expect(after.supersessions).toBe(after.snapshots - 1);
    });

    test('a new report for a past day lands, and a second writer saves it first: the older read is refused, reads again, and finds the current snapshot has the report (probe B)', async () => {
      let late = '';
      const reasons: string[] = [];
      const older = await write(ATHLETE, [KEY], {
        beforeTransaction: async (attempt) => {
          if (attempt !== 1) return;
          late = await report({ athleteId: ATHLETE, coach: COACH_A, day: '2026-06-15' });
          expect((await write(ATHLETE, [KEY])).writes).toEqual([{ behaviourKey: KEY, outcome: 'written', superseded: 1 }]);
        },
        onRetry: (_attempt, reason) => { reasons.push(reason); },
      });
      expect(reasons).toEqual(['evidence_moved']);
      expect(older.writes).toEqual([{ behaviourKey: KEY, outcome: 'unchanged', superseded: 0 }]);
      const [now, replaced] = await ladder(ATHLETE, KEY);
      expect(now.current).toBe(true);
      expect(replaced.current).toBe(false);
      expect(now.admitted_observation_ids).toContain(late);
      expect(replaced.admitted_observation_ids).not.toContain(late);
    });

    test('the same evidence, but another writer saved after this read began: refused on the clock, reads again', async () => {
      await changeStanding();
      const reasons: string[] = [];
      const result = await write(ATHLETE, [KEY], {
        beforeTransaction: async (attempt) => {
          if (attempt === 1) expect((await write(ATHLETE, [KEY])).writes[0].outcome).toBe('written');
        },
        onRetry: (_attempt, reason) => { reasons.push(reason); },
      });
      expect(reasons).toEqual(['newer_snapshot']);
      expect(result.writes).toEqual([{ behaviourKey: KEY, outcome: 'unchanged', superseded: 0 }]);
      expect(await current(ATHLETE, KEY)).toHaveLength(1);
    });

    test('a new report for a past day with no other writer: the mark moved, the writer reads again and saves it; a report after the cutoff moves nothing', async () => {
      let late = '';
      const reasons: string[] = [];
      await write(ATHLETE, [KEY], {
        beforeTransaction: async (attempt) => {
          if (attempt === 1) late = await report({ athleteId: ATHLETE, coach: COACH_A, day: '2026-06-16' });
        },
        onRetry: (_attempt, reason) => { reasons.push(reason); },
      });
      expect(reasons).toEqual(['evidence_moved']);
      expect((await ladder(ATHLETE, KEY))[0].admitted_observation_ids).toContain(late);

      // Today's tap, after the review point: not evidence for this write, so no retry and no snapshot.
      const after: string[] = [];
      let today = '';
      expect((await write(ATHLETE, [KEY], {
        beforeTransaction: async (attempt) => {
          if (attempt === 1) today = await report({ athleteId: ATHLETE, coach: COACH_A, day: '2026-07-02' });
        },
        onRetry: (_attempt, reason) => { after.push(reason); },
      })).writes[0].outcome).toBe('unchanged');
      expect(after).toEqual([]);
      expect((await ladder(ATHLETE, KEY))[0].admitted_observation_ids).not.toContain(today);
    });

    test('a teammate\'s calibration report revised mid-write: the mark moved, the writer reads again', async () => {
      const teammate = (await db.query<{ observation_id: string; episode_id: string; observer_account_id: string; polarity: 'occurrence' | 'counterexample' }>(
        `select o.observation_id, o.episode_id, o.observer_account_id, o.polarity from pilot.behaviour_observations o
          where o.organization_id = $1 and o.athlete_id = $2 and o.behaviour_key = $3 and o.observer_account_id = $4
            and not exists (select 1 from pilot.behaviour_observations r where r.organization_id = o.organization_id and r.supersedes_observation_id = o.observation_id)
          order by o.observation_id limit 1`, [ORG, TEAMMATE, KEY, COACH_B],
      )).rows[0];
      const reasons: string[] = [];
      const athletes = await count('select count(*)::int as n from pilot.behaviour_observations where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE]);
      await write(ATHLETE, [KEY], {
        beforeTransaction: async (attempt) => {
          if (attempt !== 1) return;
          // Coach B changes their call on the teammate's attempt: the pair's agreement, and so the athlete's calibration, can change.
          await report({
            athleteId: TEAMMATE, coach: COACH_B, day: '2026-06-12', episodeId: teammate.episode_id, supersedes: teammate.observation_id,
            polarity: teammate.polarity === 'occurrence' ? 'counterexample' : 'occurrence',
          });
        },
        onRetry: (_attempt, reason) => { reasons.push(reason); },
      });
      expect(reasons).toEqual(['evidence_moved']);
      // The athlete's own reports did not change; only the gym-wide calibration input did.
      expect(await count('select count(*)::int as n from pilot.behaviour_observations where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE])).toBe(athletes);
    });
    test('a sampled window of this behaviour closed mid-write: its reports can now count, so the mark moved and the writer reads again', async () => {
      await changeStanding();
      const windowId = await openWindow();
      const reasons: string[] = [];
      const result = await write(ATHLETE, [KEY], {
        beforeTransaction: async (attempt) => {
          if (attempt === 1) await closeWindow(windowId);
        },
        onRetry: (_attempt, reason) => { reasons.push(reason); },
      });
      expect(reasons).toEqual(['evidence_moved']);
      expect(result.writes).toEqual([{ behaviourKey: KEY, outcome: 'written', superseded: 1 }]);
    });

    // ALGO-POSE-SLICE-3A: closing a draft changes no report, yet lets its taps count. Only the mark's drafts part can tell.
    test.each<[string, 'beforeTransaction' | 'beforeInsert']>([
      ['before the subject lock', 'beforeTransaction'],
      ['after the second mark', 'beforeInsert'],
    ])('a pose draft of this behaviour closed %s: the writer reads again, and saves the standing with its taps', async (_name, when) => {
      const { recordBehaviourObservation } = await import('./behaviourObservations');
      await changeStanding(); // so the first try reaches the insert
      const draftId = await openDraft();
      const taps: string[] = [];
      for (const observerAccountId of [COACH_A, COACH_B]) {
        taps.push((await recordBehaviourObservation({
          organizationId: ORG, observerAccountId, authorRole: 'coach', polarity: 'occurrence', draftChance: { draftId, chance: 1, check: async () => {} },
        })).observation_id);
      }
      const reasons: string[] = [];
      const result = await write(ATHLETE, [KEY], {
        [when]: async (attempt: number) => {
          if (attempt === 1) await setDraft(draftId, 'closed_at');
        },
        onRetry: (_attempt, reason) => { reasons.push(reason); },
      });
      expect(reasons).toEqual(['evidence_moved']);
      expect(result.writes).toEqual([{ behaviourKey: KEY, outcome: 'written', superseded: 1 }]);
      expect((await ladder(ATHLETE, KEY))[0].admitted_observation_ids).toEqual(expect.arrayContaining(taps));
    });

    // F1-A: each committed after the second mark, while the writer holds the subject lock: the mark read last before COMMIT
    // sees it, and the attempt is rolled back and run again. Each case's setup runs before the write and returns the change.
    test.each<[string, () => Promise<() => Promise<unknown>>]>([
      ['a teammate\'s calibration report revised', async () => {
        const original = await teammateReport(COACH_B);
        return () => report({
          athleteId: TEAMMATE, coach: COACH_B, day: '2026-06-12', episodeId: original.episode_id, supersedes: original.observation_id,
          polarity: original.polarity === 'occurrence' ? 'counterexample' : 'occurrence',
        });
      }],
      ['a late report for a past day', async () => () => report({ athleteId: ATHLETE, coach: COACH_A, day: '2026-06-18' })],
      ['an observer\'s account removed (its reports lose their observer)', async () => () => db.query('delete from pilot.accounts where account_id = $1', [COACH_C])],
      ['a sampled window closed', async () => {
        const windowId = await openWindow();
        return () => closeWindow(windowId);
      }],
      // F1-C: a revision observed after the cutoff is not evidence itself, but it takes its earlier report out of the read.
      ['a teammate\'s report revised by a report observed after the cutoff', async () => {
        const original = await teammateReport(COACH_A);
        // Same session (the guard holds an episode to one), a later time: the database's revision guard does not keep the time.
        return () => report({
          athleteId: TEAMMATE, coach: COACH_A, day: '2026-06-12', observedAt: '2026-07-05T22:00:00.000Z', episodeId: original.episode_id,
          supersedes: original.observation_id,
        });
      }],
    ])('after the second mark: %s rolls the attempt back, and the writer reads again', async (_name, setup) => {
      await changeStanding(); // so the first try reaches the insert, and the last mark after it
      const change = await setup();
      const before = await chain(ATHLETE, KEY);
      const reasons: string[] = [];
      const result = await write(ATHLETE, [KEY], {
        beforeInsert: async (attempt) => {
          if (attempt === 1) await change();
        },
        onRetry: (_attempt, reason) => { reasons.push(reason); },
      });
      expect(reasons).toEqual(['evidence_moved']);
      expect(result.writes).toEqual([{ behaviourKey: KEY, outcome: 'written', superseded: 1 }]);
      // The first attempt left nothing: one new snapshot, one new supersession.
      expect(await chain(ATHLETE, KEY)).toEqual({ snapshots: before.snapshots + 1, supersessions: before.supersessions + 1 });
    });

    test('the observer\'s set-null really landed on the report the mark reads', async () => {
      expect((await db.query('select observer_account_id from pilot.behaviour_observations where observation_id = $1', [coachCReport])).rows[0])
        .toEqual({ observer_account_id: null });
    });

    /** Only a purge's cascade deletes a report; the tests stand in for it with the triggers off on their own connection. */
    const removeReport = async (observationId: string) => {
      await db.query("set session_replication_role = 'replica'");
      try {
        await db.query('delete from pilot.behaviour_observations where organization_id = $1 and observation_id = $2', [ORG, observationId]);
      } finally {
        await db.query("set session_replication_role = 'origin'");
      }
    };

    // A, then B, then A again between the reads: the documented limit (#2987 review F1-A). The final validation read sees A, so
    // the snapshot records A; the report that existed for a moment (B) is not in it, and the snapshot makes no claim about it.
    test.each<[string, 'first mark to lock' | 'second mark to final read']>([
      ['between the first mark and the lock (the read is one snapshot, F1-C)', 'first mark to lock'],
      ['between the second mark and the final read', 'second mark to final read'],
    ])('A, B, A %s: a report added and removed again: no retry, and the snapshot records A, without it', async (_name, where) => {
      await changeStanding();
      expect((await write(ATHLETE, [KEY])).writes[0].outcome).toBe('written');
      const [a] = await ladder(ATHLETE, KEY);
      const added = await changeStanding(); // so this write reaches the insert too
      let ghost = '';
      const reasons: string[] = [];
      const result = await write(ATHLETE, [KEY], {
        afterFirstMark: async (attempt) => {
          if (attempt === 1 && where === 'first mark to lock') ghost = await report({ athleteId: ATHLETE, coach: COACH_A, day: '2026-06-19' });
        },
        beforeTransaction: async (attempt) => {
          if (attempt === 1 && where === 'first mark to lock') await removeReport(ghost);
        },
        beforeInsert: async (attempt) => {
          if (attempt !== 1 || where !== 'second mark to final read') return;
          ghost = await report({ athleteId: ATHLETE, coach: COACH_A, day: '2026-06-19' });
          await removeReport(ghost);
        },
        onRetry: (_attempt, reason) => { reasons.push(reason); },
      });
      expect(ghost).not.toBe('');
      expect(reasons).toEqual([]);
      expect(result.writes).toEqual([{ behaviourKey: KEY, outcome: 'written', superseded: 1 }]);
      const [saved] = await ladder(ATHLETE, KEY);
      expect(saved.admitted_observation_ids).not.toContain(ghost);
      expect([...saved.admitted_observation_ids].sort()).toEqual([...a.admitted_observation_ids, added].sort());
      expect(await count('select count(*)::int as n from pilot.behaviour_observations where observation_id = $1', [ghost])).toBe(0);
    });

    test('a first calibration bar ratified after the second mark (F1-B): the bars, absent included, are in the mark, so the writer reads again and saves under it', async () => {
      // Another gym with a pattern bar and no calibration bar yet; its one report of the behaviour.
      const office = 'acct-lw-other-office';
      await db.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'organization_admin', $2, 'microsoft')`, [office, OTHER_ORG]);
      await db.query(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'organization_admin', true)`, [office, OTHER_ORG]);
      const ratifyThere = (kind: 'pattern_formation' | 'observer_calibration') => policies.ratifyLearningPolicy({
        organizationId: OTHER_ORG, kind, parameters: kind === 'pattern_formation' ? APPROVED_PATTERN_FORMATION_V1 : APPROVED_OBSERVER_CALIBRATION_V1,
        citations: APPROVED_CITATIONS_V1[kind], ratifiedByAccountId: office, ratifiedByRole: 'organization_admin',
      });
      await ratifyThere('pattern_formation');
      let calibration = '';
      const reasons: string[] = [];
      const result = await writer.writePatternSnapshots({ organizationId: OTHER_ORG, athleteId: OTHER_GYM_ATHLETE, behaviourKeys: [KEY], asOf: AS_OF }, {
        env: ON,
        beforeInsert: async (attempt) => {
          if (attempt === 1) calibration = (await ratifyThere('observer_calibration')).policy_id;
        },
        onRetry: (_attempt, reason) => { reasons.push(reason); },
      });
      expect(reasons).toEqual(['evidence_moved']);
      expect(result.writes).toEqual([{ behaviourKey: KEY, outcome: 'written', superseded: 0 }]);
      const rows = (await db.query('select calibration_policy_id, calibration_policy_version from pilot.knowledge_ladder_snapshots where organization_id = $1', [OTHER_ORG])).rows;
      expect(rows).toEqual([{ calibration_policy_id: calibration, calibration_policy_version: 1 }]);
    });

    test('the remaining window: a report committed after the final read and before COMMIT is not in the snapshot, and the next run evaluates it', async () => {
      await changeStanding();
      let late = '';
      const reasons: string[] = [];
      const result = await write(ATHLETE, [KEY], {
        beforeCommit: async (attempt) => {
          if (attempt === 1) late = await report({ athleteId: ATHLETE, coach: COACH_A, day: '2026-06-21' });
        },
        onRetry: (_attempt, reason) => { reasons.push(reason); },
      });
      expect(reasons).toEqual([]);
      expect(result.writes).toEqual([{ behaviourKey: KEY, outcome: 'written', superseded: 1 }]);
      const [saved] = await ladder(ATHLETE, KEY);
      expect(saved.admitted_observation_ids).not.toContain(late);
      // Here the report's transaction began after the snapshot's insert (beforeCommit runs after it), so its created_at is also
      // later than the snapshot's. That holds for this setup only: created_at is when a transaction began, not when it
      // committed, so it cannot show what a snapshot saw (the next test: a report begun before the snapshot, committed after).
      expect((await db.query<{ newer: boolean }>(
        `select o.created_at > s.created_at as newer from pilot.behaviour_observations o, pilot.knowledge_ladder_snapshots s
          where o.observation_id = $1 and s.snapshot_id = $2`, [late, saved.snapshot_id],
      )).rows[0].newer).toBe(true);
      // The next run reads it.
      expect((await write(ATHLETE, [KEY])).writes[0].outcome).toBe('written');
      expect((await ladder(ATHLETE, KEY))[0].admitted_observation_ids).toContain(late);
    });

    test('a report whose transaction began before the snapshot and committed after it: not in the snapshot, though its created_at is earlier, and the next run evaluates it (#2987 review F6)', async () => {
      await changeStanding();
      const other = await connect();
      let late = '';
      try {
        await other.query('begin');
        late = await report({ athleteId: ATHLETE, coach: COACH_A, day: '2026-06-22', via: other });
        // The write does not wait for it: an uncommitted report is simply not visible to any of its reads.
        expect((await write(ATHLETE, [KEY])).writes).toEqual([{ behaviourKey: KEY, outcome: 'written', superseded: 1 }]);
        await other.query('commit');
      } finally {
        await other.query('rollback').catch(() => undefined);
        await other.end();
      }
      const [saved] = await ladder(ATHLETE, KEY);
      expect(saved.admitted_observation_ids).not.toContain(late);
      // created_at cannot say what a snapshot saw: this report's is earlier than the snapshot's, and the snapshot never saw it.
      expect((await db.query<{ earlier: boolean }>(
        `select o.created_at < s.created_at as earlier from pilot.behaviour_observations o, pilot.knowledge_ladder_snapshots s
          where o.observation_id = $1 and s.snapshot_id = $2`, [late, saved.snapshot_id],
      )).rows[0].earlier).toBe(true);
      const reasons: string[] = [];
      expect((await write(ATHLETE, [KEY], { onRetry: (_attempt, reason) => { reasons.push(reason); } })).writes[0].outcome).toBe('written');
      expect(reasons).toEqual([]);
      expect((await ladder(ATHLETE, KEY))[0].admitted_observation_ids).toContain(late);
    });

    test('the evidence mark is exact: each part is its count and the SHA-256 of its rows in canonical order, as recomputed here (#2987 review F7)', async () => {
      const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
      const part = (rows: unknown[][]) => `${rows.length}/${sha256(rows.map((row) => JSON.stringify(row)).join(','))}`;
      const cutoff = '2026-07-01T00:00:00.000999Z';
      // One window left open while the mark is read, beside the closed ones, so both states are in it.
      const openId = await openWindow();
      // Pose drafts in each state the mark tells apart; the tests above left closed ones.
      const [openDraftId, stoppedId] = [await openDraft(), await openDraft()];
      await setDraft(stoppedId, 'stopped_at');
      await openDraft(OTHER_KEY); // another behaviour's, which this mark must not read
      try {
        const reports = (await db.query<{ id: string; observer: string | null }>(
          `select o.observation_id::text as id, o.observer_account_id as observer from pilot.behaviour_observations o
            where o.organization_id = $1 and o.behaviour_key = $2 and o.observed_at <= $3 and o.deidentified_at is null
              and o.observation_id not in (select r.supersedes_observation_id from pilot.behaviour_observations r where r.supersedes_observation_id is not null)`,
          [ORG, KEY, cutoff],
        )).rows.sort((x, y) => (x.id < y.id ? -1 : 1));
        expect(reports.some((row) => row.observer === null)).toBe(true);
        const windows = (await db.query<{ id: string; chances: number; open: boolean }>(
          'select window_id::text as id, chances, closed_at is null as open from pilot.behaviour_observations_windows where organization_id = $1 and behaviour_key = $2',
          [ORG, KEY],
        )).rows.sort((x, y) => (x.id < y.id ? -1 : 1));
        expect(new Set(windows.map((window) => window.open))).toEqual(new Set([true, false]));
        const bars = (await db.query<{ policy_kind: string; policy_id: string; version: number }>(
          `select policy_kind, policy_id, version from pilot.learning_policies where organization_id = $1 and status = 'active' order by policy_kind`, [ORG],
        )).rows;
        const poseDrafts = (await db.query<{ id: string; open: boolean; stopped: boolean }>(
          `select draft_id::text as id, closed_at is null as open, stopped_at is not null as stopped
             from pilot.behaviour_observations_drafts where organization_id = $1 and behaviour_key = $2`, [ORG, KEY],
        )).rows.sort((x, y) => (x.id < y.id ? -1 : 1));
        expect(new Set(poseDrafts.map((draft) => `${draft.open} ${draft.stopped}`))).toEqual(new Set(['true false', 'true true', 'false false']));
        const expected = [
          part(reports.map((row) => [row.id, row.observer])),
          part(windows.map((window) => [window.id, String(window.chances), String(window.open)])),
          bars.map((bar) => `${bar.policy_kind}:${bar.policy_id}:${bar.version}`).join(','),
          part(poseDrafts.map((draft) => [draft.id, String(draft.open), String(draft.stopped)])),
        ].join('|');
        const [{ mark }] = (await db.query<{ mark: string }>(writer.EVIDENCE_MARK(true, true), [ORG, KEY, cutoff])).rows;
        expect(mark).toBe(expected);
      } finally {
        await closeWindow(openId);
        await setDraft(openDraftId, 'closed_at');
        await setDraft(stoppedId, 'closed_at');
      }
    });

    test('the mark hashes a report\'s id and observer only because nothing else of a counted report can change: the update guard refuses every other column the evidence read returns', async () => {
      // The columns readBehaviourReadingsForEvaluation selects, read from its source, so a column added there is covered here.
      const source = fs.readFileSync(path.resolve(__dirname, 'behaviourObservations.ts'), 'utf8');
      const select = /export async function readBehaviourReadingsForEvaluation[\s\S]*?`select ([\s\S]*?)\s+from pilot\.behaviour_observations o\b/.exec(source);
      const columns = (select?.[1] ?? '').split(',').map((column) => column.trim().replace(/^o\./, ''));
      expect(columns).toEqual(expect.arrayContaining(['observation_id', 'observer_account_id', 'polarity', 'observed_at', 'supersedes_observation_id']));
      const types = new Map((await db.query<{ column_name: string; data_type: string }>(
        `select column_name, data_type from information_schema.columns where table_schema = 'pilot' and table_name = 'behaviour_observations'`,
      )).rows.map((row) => [row.column_name, row.data_type]));
      const [{ observation_id: id }] = (await db.query<{ observation_id: string }>(
        `select observation_id from pilot.behaviour_observations
          where organization_id = $1 and athlete_id = $2 and deidentified_at is null and observer_account_id is not null limit 1`, [ORG, ATHLETE],
      )).rows;
      const refused: Record<string, string | undefined> = {};
      // Every column the read returns, the observer included (only the foreign key's own set-null may change it), and the
      // de-identification flag that keeps a report counted.
      for (const column of [...columns, 'deidentified_at']) {
        const type = types.get(column) ?? '';
        const value = type === 'uuid' ? 'gen_random_uuid()' : type.startsWith('timestamp') ? `coalesce(${column}, now()) + interval '1 second'` : `coalesce(${column}, '') || 'x'`;
        refused[column] = (await refusal(db.query(
          `update pilot.behaviour_observations set ${column} = ${value} where organization_id = $1 and observation_id = $2`, [ORG, id],
        )))?.message;
      }
      expect(refused).toEqual(Object.fromEntries([...columns, 'deidentified_at'].map((column) => [column, 'BEHAVIOUR_OBSERVATION_IS_NOT_CHANGED'])));
    });
  });

  describe('busy and conflict outcomes (#2987 review F2, F5)', () => {
    test('every behaviour asked for, the second busy: the first is saved and each behaviour\'s outcome is answered (probe C)', async () => {
      await changeStanding();
      const holder = await connect();
      try {
        await holder.query('begin');
        await holder.query('select pilot.knowledge_ladder_lock($1, $2, $3)', [ORG, ATHLETE, OTHER_KEY]);
        const before = await chain(ATHLETE, KEY);
        const busyBefore = await chain(ATHLETE, OTHER_KEY);
        const result = await write(ATHLETE, [KEY, OTHER_KEY], { lockTimeoutMs: 200 });
        expect(result).toEqual({
          notEvaluated: null,
          writes: [{ behaviourKey: KEY, outcome: 'written', superseded: 1 }, { behaviourKey: OTHER_KEY, outcome: 'busy', superseded: 0 }],
        });
        expect((await chain(ATHLETE, KEY)).snapshots).toBe(before.snapshots + 1);
        expect(await chain(ATHLETE, OTHER_KEY)).toEqual(busyBefore);
        // Only the busy one asked for: nothing saved, and the 409 says so.
        expect(await refusal(write(ATHLETE, [OTHER_KEY], { lockTimeoutMs: 200 }))).toMatchObject({
          status: 409, code: 'KNOWLEDGE_LADDER_BUSY', message: expect.stringContaining('Nothing was saved'),
        });
        expect(await chain(ATHLETE, OTHER_KEY)).toEqual(busyBefore);
      } finally {
        await holder.query('rollback').catch(() => {});
        await holder.end();
      }
    });

    test('a bar ratified after the second mark: the guard refuses, the writer reads the new bar and saves under it; ratified on every try, a 409 and nothing saved', async () => {
      await changeStanding(); // so each first try reaches the insert, where the guard is
      const reasons: string[] = [];
      const result = await write(ATHLETE, [KEY], {
        beforeInsert: async (attempt) => {
          if (attempt === 1) await ratify('observer_calibration');
        },
        onRetry: (_attempt, reason) => { reasons.push(reason); },
      });
      expect(reasons).toEqual(['pilot_knowledge_ladder_snapshots_bar_in_force']);
      expect(result.writes).toEqual([{ behaviourKey: KEY, outcome: 'written', superseded: 1 }]);
      const inForce = (await db.query<{ policy_id: string; version: number }>(
        `select policy_id, version from pilot.learning_policies where organization_id = $1 and policy_kind = 'observer_calibration' and status = 'active'`, [ORG],
      )).rows[0];
      const [now] = await current(ATHLETE, KEY);
      expect((await db.query('select calibration_policy_id, calibration_policy_version from pilot.knowledge_ladder_snapshots where snapshot_id = $1', [now])).rows[0])
        .toEqual({ calibration_policy_id: inForce.policy_id, calibration_policy_version: inForce.version });

      await changeStanding();
      const before = await chain(ATHLETE, KEY);
      const tries: string[] = [];
      expect(await refusal(write(ATHLETE, [KEY], {
        beforeInsert: async () => { await ratify('observer_calibration'); },
        onRetry: (_attempt, reason) => { tries.push(reason); },
      }))).toMatchObject({ status: 409, code: 'KNOWLEDGE_LADDER_BUSY' });
      expect(tries).toEqual(['pilot_knowledge_ladder_snapshots_bar_in_force', 'pilot_knowledge_ladder_snapshots_bar_in_force']);
      expect(await chain(ATHLETE, KEY)).toEqual(before);
    });

    test('a bar ratified before the lock: the bars are in the mark, so the writer reads again before the guard is reached', async () => {
      const reasons: string[] = [];
      await write(ATHLETE, [KEY], {
        beforeTransaction: async (attempt) => {
          if (attempt === 1) await ratify('observer_calibration');
        },
        onRetry: (_attempt, reason) => { reasons.push(reason); },
      });
      expect(reasons).toEqual(['evidence_moved']);
    });
  });

  // SIA-24: what "unchanged" compares is every stored field but the cutoff (App Overwatch, issue 3013, comment 8095379965, Q1 A).
  describe('an unchanged standing writes nothing (SIA-24)', () => {
    const LATER = '2026-07-02T03:59:59.999Z';
    const UNCHANGED = [{ behaviourKey: KEY, outcome: 'unchanged', superseded: 0 }];
    const REPLACED = [{ behaviourKey: KEY, outcome: 'written', superseded: 1 }];
    /** The current snapshot with one stored field edited, the guard off on the test's own connection: what a changed field looks like. */
    const editCurrent = async (assignment: string, params: unknown[] = []) => {
      const [now] = await current(ATHLETE, KEY);
      await db.query("set session_replication_role = 'replica'");
      try {
        await db.query(`update pilot.knowledge_ladder_snapshots set ${assignment} where snapshot_id = $1`, [now, ...params]);
      } finally {
        await db.query("set session_replication_role = 'origin'");
      }
    };
    beforeAll(async () => {
      await changeStanding();
      expect((await write(ATHLETE, [KEY])).writes).toEqual(REPLACED);
    });

    test('two runs on one day give one snapshot, and so does a run at the next review point; the snapshot keeps its first cutoff', async () => {
      const before = await chain(ATHLETE, KEY);
      const [now] = await current(ATHLETE, KEY);
      expect((await write(ATHLETE, [KEY])).writes).toEqual(UNCHANGED);
      expect((await write(ATHLETE, [KEY], {}, LATER)).writes).toEqual(UNCHANGED);
      expect(await chain(ATHLETE, KEY)).toEqual(before);
      expect(await current(ATHLETE, KEY)).toEqual([now]);
      expect(await count("select count(*)::int as n from pilot.knowledge_ladder_snapshots where snapshot_id = $1 and evidence_cutoff = '2026-07-01T00:00:00.000999Z'", [now])).toBe(1);
    });

    test('two writers together on an unchanged subject: neither writes', async () => {
      const before = await chain(ATHLETE, KEY);
      const results = await Promise.all([write(ATHLETE, [KEY], { lockTimeoutMs: 20_000 }), write(ATHLETE, [KEY], { lockTimeoutMs: 20_000 })]);
      expect(results.map((result) => result.writes)).toEqual([UNCHANGED, UNCHANGED]);
      expect(await chain(ATHLETE, KEY)).toEqual(before);
    });

    test('a teammate\'s new report that leaves every stored field as it is: unchanged', async () => {
      const before = await chain(ATHLETE, KEY);
      await report({ athleteId: TEAMMATE, coach: COACH_A, day: '2026-06-13' });
      expect((await write(ATHLETE, [KEY])).writes).toEqual(UNCHANGED);
      expect(await chain(ATHLETE, KEY)).toEqual(before);
    });

    test('a changed standing gives one new snapshot and one supersession: a new report at the same tier, a revision, a bar ratified again', async () => {
      const tier = async () => (await db.query<{ tier: string | null }>('select tier from pilot.knowledge_ladder_snapshots where snapshot_id = $1', [(await current(ATHLETE, KEY))[0]])).rows[0].tier;
      const changes: Array<[string, () => Promise<unknown>]> = [
        ['a new report', () => changeStanding()],
        ['a revision', async () => {
          const original = (await db.query<{ observation_id: string; episode_id: string }>(
            `select o.observation_id, o.episode_id from pilot.behaviour_observations o
              where o.organization_id = $1 and o.athlete_id = $2 and o.behaviour_key = $3 and o.session_key = 'day:2026-06-03'
                and not exists (select 1 from pilot.behaviour_observations r where r.organization_id = o.organization_id and r.supersedes_observation_id = o.observation_id)
              order by o.observation_id limit 1`, [ORG, ATHLETE, KEY],
          )).rows[0];
          return report({ athleteId: ATHLETE, coach: COACH_A, day: '2026-06-03', episodeId: original.episode_id, supersedes: original.observation_id });
        }],
        ['the pattern bar', () => ratify('pattern_formation')],
        ['the calibration bar', () => ratify('observer_calibration')],
      ];
      for (const [name, change] of changes) {
        const before = await chain(ATHLETE, KEY);
        const was = await tier();
        await change();
        expect({ name, writes: (await write(ATHLETE, [KEY])).writes }).toEqual({ name, writes: REPLACED });
        expect({ name, ...(await chain(ATHLETE, KEY)) }).toEqual({ name, snapshots: before.snapshots + 1, supersessions: before.supersessions + 1 });
        expect({ name, tier: await tier() }).toEqual({ name, tier: was });
        expect({ name, writes: (await write(ATHLETE, [KEY])).writes }).toEqual({ name, writes: UNCHANGED });
      }
    });

    test('time alone: the same reports at a review point past the tier window change the standing, and that is saved once', async () => {
      const at = (await db.query<{ at: Date }>('select now() as at')).rows[0].at;
      const asOf = new Date(at.getTime() - 60_000).toISOString();
      const reports = async () => [...(await ladder(ATHLETE, KEY))[0].admitted_observation_ids].sort();
      const evaluation = async () => (await db.query('select evaluation from pilot.knowledge_ladder_snapshots where snapshot_id = $1', [(await current(ATHLETE, KEY))[0]])).rows[0].evaluation;
      const evaluated = await evaluation();
      // The one report after the first review point (the F1 cases' tap of 2026-07-02) is admitted now, so it is saved first.
      expect((await write(ATHLETE, [KEY], {}, '2026-07-04T03:59:59.999Z')).writes).toEqual(REPLACED);
      const admitted = await reports();
      expect((await write(ATHLETE, [KEY], {}, asOf)).writes).toEqual(REPLACED);
      expect(await reports()).toEqual(admitted);
      expect(await evaluation()).not.toEqual(evaluated);
      expect((await write(ATHLETE, [KEY], {}, asOf)).writes).toEqual(UNCHANGED);
    });

    test('every stored field but the cutoff is compared, and the order of a list is not a change', async () => {
      const at = (await db.query<{ at: Date }>('select now() as at')).rows[0].at;
      const asOf = new Date(at.getTime() - 60_000).toISOString();
      const again = async () => (await write(ATHLETE, [KEY], {}, asOf)).writes;
      expect(await again()).toEqual(UNCHANGED);
      await editCurrent('admitted_observation_ids = (select array_agg(id order by id desc) from unnest(admitted_observation_ids) as id)');
      expect(await again()).toEqual(UNCHANGED);
      await editCurrent('admitted_observation_ids = (select array_agg(id order by id) from unnest(admitted_observation_ids) as id)');
      expect(await again()).toEqual(UNCHANGED);
      for (const field of [
        'policy_version = policy_version + 100', 'policy_id = calibration_policy_id', 'calibration_policy_version = calibration_policy_version + 100',
        'calibration_policy_id = policy_id', "algorithm_version = 'tiers@another'", 'admitted_observation_ids = admitted_observation_ids[2:]',
        "tier = case when tier = 'emerging' then 'pattern' else 'emerging' end", "evaluation = jsonb_set(evaluation, '{singleObserver}', to_jsonb(not (evaluation->>'singleObserver')::boolean))",
        "evaluation = jsonb_set(evaluation, '{withheld}', '[\"VIDEO_CONTRADICTS_OBSERVER\"]')",
      ]) {
        await editCurrent(field);
        expect({ field, writes: await again() }).toEqual({ field, writes: REPLACED });
        expect({ field, writes: await again() }).toEqual({ field, writes: UNCHANGED });
      }
    });
  });

  test('the retention purge removes a deleted athlete\'s written ladder rows and keeps another athlete\'s', async () => {
    expect((await write(TEAMMATE, [KEY])).writes).toEqual([{ behaviourKey: KEY, outcome: 'written', superseded: 0 }]);
    expect(await snapshots(ATHLETE)).toBeGreaterThan(2);
    await db.query(`update pilot.athletes set active_flag = false, deleted_at = now() - interval '3 years' where organization_id = $1 and athlete_id = $2`, [ORG, ATHLETE]);
    const event = await new Promise<Record<string, unknown>>((resolve, reject) => {
      execFile(process.execPath, [CLEANUP_SCRIPT_PATH], {
        env: {
          ...process.env,
          AZURE_POSTGRES_CONNECTION_STRING: connectionStringFor(TEST_DB_NAME),
          PPBF_EXPECTED_POSTGRES_HOSTNAME: 'localhost',
          PPBF_EXPECTED_POSTGRES_DATABASE: TEST_DB_NAME,
          PPBF_POSTGRES_DISABLE_SSL: 'true',
          PPBF_RETENTION_STORAGE_ACCOUNT_URL: '',
          // The cleanup's own stand-in for the file store, for the drafts' videos: no clip exists, which counts as already gone.
          PPBF_RETENTION_BLOB_STUB_DIR: DATA_DIR,
          PPBF_RETENTION_APPLY: 'true',
        },
      }, (_error, stdout, stderr) => {
        const line = `${stdout}${stderr}`.split('\n').filter((entry) => entry.trim().startsWith('{"event":"retention.cleanup.')).pop();
        if (line) resolve(JSON.parse(line) as Record<string, unknown>);
        else reject(new Error(`No JSON output. stdout=${stdout} stderr=${stderr}`));
      });
    });
    expect({ event: event.event, athletes: event.athletes, blocked: event.blocked }).toEqual({ event: 'retention.cleanup.completed', athletes: 1, blocked: 0 });
    expect(await count('select count(*)::int as n from pilot.athletes where organization_id = $1 and athlete_id = $2', [ORG, ATHLETE])).toBe(0);
    expect(await snapshots(ATHLETE)).toBe(0);
    expect(await snapshots(TEAMMATE)).toBe(1);
    expect(await count('select count(*)::int as n from pilot.knowledge_ladder_supersessions where organization_id = $1', [ORG])).toBe(0);
  });
});

// ── Golden file for the simulation lane (research/sim/ppbf_sim/ladder.py) ──
// What the writer saves and what the reader says of it, step by step in a made-up gym, written here by the real code on real
// PostgreSQL, so the Python copy is held to both. Regenerate after a deliberate change to either:
//   PPBF_WRITE_GOLDEN=1 npm run test:migrations:knowledge-ladder-writer
// then run `python3 -m pytest research/sim` and commit both.
describe('golden steps for the simulation lane', () => {
  const GOLDEN_FILE = path.resolve(__dirname, '../../../../../research/sim/golden/ladder.json');
  const GYM = 'fake-gym-ladder';
  const LOW_GUARD = 'fake_low_guard';
  const FIELDS = ['id', 'athlete', 'behaviour', 'session', 'context', 'key', 'at', 'coach', 'shown', 'supersedes'] as const;
  interface Tap { session?: string; athlete?: string; behaviour?: string; context?: string; key?: string; coach?: string; shown?: boolean; supersedes?: 'last' }
  interface Step {
    id: string; covers: string;
    /** Changed before anything is written: bars ratified or retired, reports added, a fork. */
    ratify?: ('pattern_formation' | 'observer_calibration')[]; retire?: 'pattern_formation' | 'observer_calibration';
    taps?: [day: string, tap: Tap][]; fork?: boolean;
    write?: { athlete: string; behaviour?: string; asOf: string };
  }
  const endOf = (day: string) => new Date(Date.parse(`${day}T03:59:59.999Z`) + 86_400_000).toISOString(); // the gym day's end, EDT
  const contexts = ['context:pads', 'context:sparring', 'context:bag'];
  const own = (days: string[], coach: string): [string, Tap][] => days.map((day, i) => [day, { coach, context: contexts[i % 3] }]);
  // Attempts both coaches read, five a day, a third of them misses: they calibrate the pair and keep its double-coded share up.
  const shared = (from: number, n: number, first: number): [string, Tap][] => Array.from({ length: n }, (_, i) => ['fake-coach-1', 'fake-coach-2']
    .map((coach): [string, Tap] => [`2026-05-${String(first + Math.floor(i / 5)).padStart(2, '0')}`, { athlete: 'fake-a9', key: String(from + i), coach, shown: i % 3 !== 0 }])).flat();
  const A1 = (asOf: string) => ({ athlete: 'fake-a1', asOf });

  const STEPS: Step[] = [
    { id: 'no-bar', covers: 'no pattern bar: nothing is evaluated', write: A1(endOf('2026-05-01')) },
    { id: 'no-readings', covers: 'a bar and no report: nothing is saved', ratify: ['pattern_formation'], write: A1(endOf('2026-05-01')) },
    { id: 'first', covers: 'the first report is saved with no tier; no calibration bar is a reason of its own', taps: own(['2026-05-01'], 'fake-coach-1'), write: A1(endOf('2026-05-01')) },
    { id: 'unchanged', covers: 'the next day finds the same standing: nothing is saved', write: A1(endOf('2026-05-02')) },
    { id: 'calibration-bar', covers: 'the same reports under a new calibration bar are another standing', ratify: ['observer_calibration'], write: A1(endOf('2026-05-02')) },
    { id: 'emerging', covers: 'a calibrated coach and five chances', taps: [...shared(0, 40, 3), ...own(['2026-05-05', '2026-05-09', '2026-05-13', '2026-05-17'], 'fake-coach-1')], write: A1(endOf('2026-05-17')) },
    { id: 'teammate', covers: 'a teammate\'s report that changes nothing of this standing saves nothing', taps: shared(40, 1, 18), write: A1(endOf('2026-05-18')) },
    { id: 'established', covers: 'established under both bars counts', taps: [...own(['2026-05-21', '2026-05-30'], 'fake-coach-1'), ...own(['2026-05-06', '2026-05-10', '2026-05-14', '2026-05-18', '2026-05-22'], 'fake-coach-2')], write: A1(endOf('2026-05-30')) },
    { id: 'same-tier', covers: 'one more report at the same tier replaces the snapshot', taps: own(['2026-05-31'], 'fake-coach-2'), write: A1(endOf('2026-05-31')) },
    { id: 'earlier-point', covers: 'an earlier review point never replaces a later one', write: A1(endOf('2026-05-20')) },
    { id: 'revised', covers: 'a revision takes the place of its report', taps: [['2026-05-31', { supersedes: 'last', coach: 'fake-coach-2', context: 'context:pads' }]], write: A1(endOf('2026-05-31')) },
    { id: 'other-subjects', covers: 'another athlete has a ladder of its own', write: { athlete: 'fake-a9', asOf: endOf('2026-05-31') } },
    { id: 'other-behaviour', covers: 'and so has another behaviour', taps: [['2026-05-31', { behaviour: 'fake_square_feet', coach: 'fake-coach-1' }]], write: { athlete: 'fake-a1', behaviour: 'fake_square_feet', asOf: endOf('2026-05-31') } },
    { id: 'fork', covers: 'two current snapshots: the older one no longer counts', fork: true },
    { id: 'fork-closed', covers: 'the next write replaces both, though the standing is the same', write: A1(endOf('2026-05-31')) },
    { id: 'new-pattern-bar', covers: 'a snapshot under a replaced pattern bar stops counting before anything is written', ratify: ['pattern_formation'] },
    { id: 'saved-under-it', covers: 'and counts again once saved under the new one', write: A1(endOf('2026-06-01')) },
    { id: 'lapsed', covers: 'two misses in a row: established lapses to pattern', taps: [['2026-06-02', { coach: 'fake-coach-1', shown: false }], ['2026-06-03', { coach: 'fake-coach-1', shown: false }]], write: A1(endOf('2026-06-03')) },
    { id: 'calibration-retired', covers: 'the calibration bar goes: a second reason, before anything is written', retire: 'observer_calibration' },
    { id: 'without-it', covers: 'and nothing counts towards a tier without it', write: A1(endOf('2026-06-03')) },
    { id: 'calibration-back', covers: 'a new calibration bar brings the tier back', ratify: ['observer_calibration'], write: A1(endOf('2026-06-03')) },
    { id: 'disputed', covers: 'two calibrated coaches read one attempt differently: listed as disputed', taps: [['2026-06-04', { key: '90', coach: 'fake-coach-1' }], ['2026-06-04', { key: '90', coach: 'fake-coach-2', shown: false }]], write: A1(endOf('2026-06-04')) },
    { id: 'held', covers: 'a coach with no calibrated partner dissents from a calibrated one: listed apart from the dispute, and held', taps: [['2026-06-05', { key: '91', coach: 'fake-coach-1' }], ['2026-06-05', { key: '91', coach: 'fake-coach-3', shown: false }]], write: A1(endOf('2026-06-05')) },
    { id: 'held-agreeing', covers: 'such a coach agreeing is held too, and is no dissent: the two lists differ', taps: [['2026-06-06', { key: '92', coach: 'fake-coach-1' }], ['2026-06-06', { key: '92', coach: 'fake-coach-3' }]], write: A1(endOf('2026-06-06')) },
    { id: 'time-alone', covers: 'no new report, but the reports have aged out of the window: another standing', write: A1(endOf('2026-09-30')) },
    { id: 'one-report', covers: 'an athlete with one report', taps: [['2026-05-04', { athlete: 'fake-a2', coach: 'fake-coach-1' }]], write: { athlete: 'fake-a2', asOf: endOf('2026-05-31') } },
    { id: 'none-left', covers: 'a revision dated after the review point, which the report writer never makes, takes it out: a snapshot with no reports replaces it', taps: [['2026-06-10', { athlete: 'fake-a2', session: 'day:2026-05-04', supersedes: 'last', coach: 'fake-coach-1' }]], write: { athlete: 'fake-a2', asOf: endOf('2026-05-31') } },
    { id: 'still-none', covers: 'and is then unchanged, not "no readings"', write: { athlete: 'fake-a2', asOf: endOf('2026-06-01') } },
    { id: 'fork-no-tier', covers: 'two current snapshots without an established tier: the older one gives both reasons, in order', fork: true },
  ];

  test('the committed golden file is what the writer saves and the reader answers', async () => {
    const reader = await import('./knowledgeLadderReader');
    const observations = await import('./behaviourObservations');
    await db.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, 'Fake Gym', 'active')`, [GYM]);
    for (const [accountId, role] of [['fake-coach-1', 'coach'], ['fake-coach-2', 'coach'], ['fake-coach-3', 'coach'], ['fake-office', 'organization_admin']]) {
      await db.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`, [accountId, role, GYM]);
      await db.query(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)`, [accountId, GYM, role]);
    }
    for (const athleteId of ['fake-a1', 'fake-a2', 'fake-a9']) {
      await db.query(
        `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
         values ($1, $2, $2, '2000-01-01', '75', 'active', 'contact', true, 'fake-coach-1', now(), now())`, [GYM, athleteId]);
    }
    for (const key of [LOW_GUARD, 'fake_square_feet']) {
      await db.query(`insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id) values ($1, $2, 'Fake behaviour', 'SK-JAB-01', 'fake-coach-1')`, [GYM, key]);
    }

    // The database's own ids are random: a policy is named by its kind and version, a snapshot by its place in the ladder.
    const policyName = new Map<string, string>();
    const named = (id: string | null, version: number | null) => (id === null ? null : { policyId: policyName.get(id), version });
    let made = 0;
    let lastId = '';
    const episode = (n: number) => `ep:00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const addTap = async (day: string, tap: Tap) => {
      made += 1;
      const id = `00000000-0000-4000-8000-${String(made).padStart(12, '0')}`;
      await db.query(
        `insert into pilot.behaviour_observations
           (organization_id, observation_id, athlete_id, behaviour_key, episode_id, session_key, task_context_key, task_constraint, polarity,
            attribution_target, attribution_certainty, source_type, source_quality, interpretation, observer_account_id, author_role, observed_at, supersedes_observation_id)
         values ($1, $2, $3, $4, $5, $6, $7, 'controlled', $8, 'athlete', 'probable', 'coach_tag', 'moderate', 'human_observed', $9, 'coach', $10, $11)`,
        [GYM, id, tap.athlete ?? 'fake-a1', tap.behaviour ?? LOW_GUARD, tap.key === undefined ? episode(tap.supersedes ? made - 1 : made) : episode(1000 + Number(tap.key)), tap.session ?? `day:${day}`, tap.context ?? 'context:pads',
          tap.shown === false ? 'counterexample' : 'occurrence', tap.coach, `${day}T22:00:00.000Z`, tap.supersedes ? lastId : null],
      );
      lastId = id;
    };
    const snapshotRows = async () => (await db.query(
      `select s.*, (select max(y.ladder_sequence) from pilot.knowledge_ladder_supersessions x join pilot.knowledge_ladder_snapshots y
                      on y.organization_id = x.organization_id and y.snapshot_id = x.superseding_snapshot_id
                     where x.organization_id = s.organization_id and x.superseded_snapshot_id = s.snapshot_id) as replaced_by
         from pilot.knowledge_ladder_snapshots s where s.organization_id = $1 order by s.ladder_sequence`, [GYM])).rows;

    let known: string[] = [];
    const cases: unknown[] = [];
    for (const step of STEPS) {
      for (const kind of step.ratify ?? []) {
        const row = await policies.ratifyLearningPolicy({
          organizationId: GYM, kind, parameters: kind === 'pattern_formation' ? APPROVED_PATTERN_FORMATION_V1 : APPROVED_OBSERVER_CALIBRATION_V1,
          citations: APPROVED_CITATIONS_V1[kind], ratifiedByAccountId: 'fake-office', ratifiedByRole: 'organization_admin',
        });
        policyName.set(row.policy_id, `${kind}-${row.version}`);
      }
      if (step.retire) await db.query(`update pilot.learning_policies set status = 'superseded' where organization_id = $1 and policy_kind = $2 and status = 'active'`, [GYM, step.retire]);
      for (const [day, tap] of step.taps ?? []) await addTap(day, tap);
      if (step.fork) {
        // Written past the writer, which cannot make one: a copy of the athlete's current snapshot beside it.
        await db.query(
          `insert into pilot.knowledge_ladder_snapshots (organization_id, athlete_id, behaviour_key, policy_kind, policy_id, policy_version, calibration_policy_id,
             calibration_policy_version, evidence_cutoff, algorithm_version, admitted_observation_ids, tier, evaluation)
           select organization_id, athlete_id, behaviour_key, policy_kind, policy_id, policy_version, calibration_policy_id, calibration_policy_version,
                  evidence_cutoff, algorithm_version, admitted_observation_ids, tier, evaluation
             from pilot.knowledge_ladder_snapshots where organization_id = $1 and athlete_id = 'fake-a1' and behaviour_key = $2 order by ladder_sequence desc limit 1`,
          [GYM, LOW_GUARD]);
      }
      // The reports as the app's own read returns them, told as what came and went since the step before.
      const client = await connect();
      const rows = [
        ...await observations.readBehaviourReadingsForEvaluation(client as never, GYM, LOW_GUARD),
        ...await observations.readBehaviourReadingsForEvaluation(client as never, GYM, 'fake_square_feet'),
      ];
      await client.end();
      const ids = rows.map((row) => row.observation_id);
      const added = rows.filter((row) => !known.includes(row.observation_id)).map((row) => [
        row.observation_id, row.athlete_id, row.behaviour_key, row.session_key, row.task_context_key, row.episode_id, new Date(row.observed_at).toISOString(),
        row.observer_account_id, row.polarity === 'occurrence', row.supersedes_observation_id]);
      const gone = known.filter((id) => !ids.includes(id));
      known = ids;
      const bars = (await db.query<{ policy_id: string; status: string }>('select policy_id, status from pilot.learning_policies where organization_id = $1 order by policy_kind, version', [GYM]))
        .rows.map((row) => [policyName.get(row.policy_id), row.status]);

      const asked = step.write ? { behaviour: LOW_GUARD, ...step.write } : null;
      const answer = asked
        ? await writer.writePatternSnapshots({ organizationId: GYM, athleteId: asked.athlete, behaviourKeys: [asked.behaviour], asOf: asked.asOf }, { env: ON }) : null;
      const stored = await snapshotRows();
      const place = new Map(stored.map((row, index) => [String(row.ladder_sequence), index + 1]));
      const states = (await reader.readKnowledgeLadderStates({ organizationId: GYM, role: 'coach' })).items;
      cases.push({
        id: step.id, covers: step.covers,
        input: { bars, added, gone, fork: step.fork ?? false, write: asked },
        expected: {
          write: answer && (answer.notEvaluated ? { notEvaluated: answer.notEvaluated } : { outcome: answer.writes[0].outcome, superseded: answer.writes[0].superseded }),
          replacedBy: stored.map((row) => (row.replaced_by === null ? null : place.get(String(row.replaced_by)))),
          newest: stored.length === 0 ? null : (({ policy_id, policy_version, calibration_policy_id, calibration_policy_version, admitted_observation_ids, tier, evaluation, evidence_cutoff }) => ({
            asOf: new Date(evidence_cutoff).toISOString(), patternBar: named(policy_id, policy_version), calibrationBar: named(calibration_policy_id, calibration_policy_version),
            admittedObservationIds: admitted_observation_ids, tier, evaluation,
          }))(stored[stored.length - 1]),
          states: states.map((state) => ({
            sequence: stored.findIndex((row) => row.snapshot_id === state.snapshot_id) + 1, athleteId: state.athlete_id, behaviourKey: state.behaviour_key,
            tier: state.tier, counted: state.counted, reasons: state.reasons,
          })),
        },
      });
    }

    const head = {
      schema: 1,
      sources: ['apps/web/src/server/pilot/knowledgeLadderWriter.ts', 'apps/web/src/server/pilot/knowledgeLadderReader.ts',
        'infra/azure/pilot_slice_postgres_knowledge_ladder_migration.sql'],
      generatedBy: 'apps/web/src/server/pilot/knowledgeLadderWriter.pg.test.ts',
      note: 'Synthetic parity fixtures: made-up reports, saved and read by the real code. Steps run in order on one ladder. The bars are the approved v1 ones; ratifying them here ratifies nothing.',
      tolerance: { relative: 0, absolute: 0 },
      gym: GYM, readingFields: FIELDS,
      parameters: { pattern_formation: APPROVED_PATTERN_FORMATION_V1, observer_calibration: APPROVED_OBSERVER_CALIBRATION_V1 },
    };
    const text = `${JSON.stringify(head, null, 1).slice(0, -2)},\n "steps": [\n${cases.map((entry) => `  ${JSON.stringify(entry)}`).join(',\n')}\n ]\n}\n`;
    const committed = fs.existsSync(GOLDEN_FILE) ? fs.readFileSync(GOLDEN_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
    // Read before anything is written, and never written in CI, as readersGolden.test.ts does.
    if (process.env.PPBF_WRITE_GOLDEN === '1' && !process.env.CI) fs.writeFileSync(GOLDEN_FILE, text);
    else expect(committed).toBe(text);
  });
});
