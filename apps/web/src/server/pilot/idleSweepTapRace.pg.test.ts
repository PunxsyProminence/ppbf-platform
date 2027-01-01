// Real PostgreSQL-backed suite for SWEEP-RACE-1 (Overwatch 8093955153): the idle sweep
// (sessionScriptRuns.ts closeIdleSessionRuns) and a save into the same live session, at the same
// moment, each on its own connection.
//   - A save that is in flight, or that commits while the sweep is on its way to the run, keeps the
//     run open.
//   - A behaviour report, a window tap or a new intervention that comes after the close is refused,
//     and nothing of it is written.
// The order in every case is held by real row locks: a third connection holds a row one side needs,
// and pg_stat_activity says when that side is waiting. No sleep decides an order; the short pause in
// waiting() only spaces its questions.
//
// NOT COVERED, and not claimed: a staff note not yet committed when the sweep locks the run
// (SWEEP-RACE-1b). A note takes no lock on the run.
//
// Runs against the whole production schema (scripts/lib/full-schema.mjs) on the disposable local
// embedded Postgres the other suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

import { closePool } from './db';

jest.setTimeout(240_000);

const DATA_DIR = path.join(os.tmpdir(), `ppbf-idle-sweep-tap-race-pg-test-${Date.now()}`);
const SERVER = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DB = 'ppbf_test_idle_sweep_tap_race';
const nativeDynamicImport = new Function('s', 'return import(s)') as (s: string) => Promise<Record<string, unknown>>;

const ORG = 'org-istr';
const KEY = 'bk_fixture_istr';
const PROTOCOL = 'prot-istr';
let port: number;
let server: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let count = 0;
let runs: typeof import('./sessionScriptRuns');
let writer: typeof import('./behaviourObservations');
let windows: typeof import('./behaviourSampleWindows');
let presence: typeof import('./sessionRunAthletes');
let timers: typeof import('./roundTimers');
let notes: typeof import('./sessionStaffNotes');
let work: typeof import('./interventionExecutions');

const url = (name: string) => `postgres://postgres:postgres@localhost:${port}/${name}`;

beforeAll(async () => {
  port = await new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port: p } = s.address() as net.AddressInfo;
      s.close(() => resolve(p));
    });
  });
  server = spawn(process.execPath, [SERVER, DATA_DIR, String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise<void>((resolve, reject) => {
    const rl = readline.createInterface({ input: server.stdout });
    rl.on('line', (line) => { if (line.includes('EMBEDDED_PG_READY')) { rl.close(); resolve(); } });
    server.once('exit', (code) => reject(new Error(`pg exited ${code}`)));
  });
  const admin = new Client({ connectionString: url('postgres') });
  await admin.connect();
  await admin.query(`create database ${DB}`);
  await admin.end();
  db = new Client({ connectionString: url(DB) });
  await db.connect();
  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA).href);
  await (helper.applyFullSchema as (c: Client, o: object) => Promise<unknown>)(db, { infraDir: INFRA_DIR });
  await db.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, 'Fixture Gym', 'active')`, [ORG]);
  await account('acct-istr-0');
  await db.query(
    `insert into pilot.behaviour_keys (organization_id, behaviour_key, label, skill_id, created_by_account_id)
     values ($1, $2, 'Fixture behaviour', 'SK-JAB-01', 'acct-istr-0')`, [ORG, KEY]);
  await db.query(
    `insert into pilot.intervention_protocols
       (organization_id, protocol_id, lineage_id, version, title, target_problem, hypothesis,
        intervention_description, expected_outcome, created_by_account_id)
     values ($1, $2, $2, 1, 'Fixture protocol', 'x', 'x', 'x', 'x', 'acct-istr-0')`, [ORG, PROTOCOL]);
  process.env.AZURE_POSTGRES_CONNECTION_STRING = url(DB);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  runs = await import('./sessionScriptRuns');
  writer = await import('./behaviourObservations');
  windows = await import('./behaviourSampleWindows');
  presence = await import('./sessionRunAthletes');
  timers = await import('./roundTimers');
  notes = await import('./sessionStaffNotes');
  work = await import('./interventionExecutions');
});

afterAll(async () => {
  await closePool().catch(() => {});
  await db?.end().catch(() => {});
  await new Promise<void>((resolve) => { server.once('exit', () => resolve()); server.kill('SIGTERM'); });
});

async function account(id: string) {
  await db.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`, [id, ORG]);
  await db.query(`insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`, [id, ORG]);
}

/** A live run started four hours ago with nothing recorded since. Its own coach (one live run each) and its own
 * athlete (opening a window joins the one the athlete already has open, whichever run it is on). */
async function idleRun() {
  count += 1;
  const coach = `acct-istr-${count}`;
  const runId = `run-istr-${count}`;
  await account(coach);
  const athleteId = `ath-istr-${count}`;
  await db.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact,
       active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Fixture Athlete', '2012-04-03', 'youth-60', 'active', 'Guardian', true, $3, now(), now())`, [ORG, athleteId, coach]);
  await db.query(
    `insert into pilot.session_script_runs (organization_id, run_id, delivered_by_account_id, delivered_on, run_state, started_at)
     values ($1, $2, $3, current_date, 'in_progress', now() - interval '4 hours')`, [ORG, runId, coach]);
  await db.query(
    `insert into pilot.session_run_athletes (organization_id, run_id, athlete_id, marked_by_account_id, marked_by_role, marked_at)
     values ($1, $2, $3, $4, 'coach', now() - interval '4 hours')`, [ORG, runId, athleteId, coach]);
  return { coach, runId, athleteId, actor: { accountId: coach, role: 'coach', organizationId: ORG, athleteId: null } as const };
}
const stateOf = async (runId: string) => (await db.query('select run_state from pilot.session_script_runs where run_id = $1', [runId])).rows[0].run_state;
type Idle = Awaited<ReturnType<typeof idleRun>>;
const report = ({ coach, runId, athleteId }: Idle) => writer.recordBehaviourObservation({
  organizationId: ORG, athleteId, behaviourKey: KEY, observerAccountId: coach, authorRole: 'coach',
  session: { runId }, context: { attemptContext: 'session' }, taskConstraint: 'controlled', polarity: 'occurrence',
  attributionTarget: 'unresolved', attributionCertainty: 'uncertain',
});
/** Holds rows on a connection of its own until released; `client` can write under the same hold. */
async function holding(sql: string, params: unknown[]) {
  const client = new Client({ connectionString: url(DB) });
  await client.connect();
  await client.query('begin');
  await client.query(sql, params);
  const release = async () => {
    held.delete(release);
    await client.query('commit');
    await client.end();
  };
  held.add(release);
  return { client, release };
}
const held = new Set<() => Promise<void>>();
// A case that failed while holding a row lets go of it, so it cannot hold up the next.
afterEach(async () => { for (const release of [...held]) await release(); });

/** True once `n` connections are waiting on a lock. */
async function waiting(n: number): Promise<boolean> {
  for (let asked = 0; asked < 400; asked += 1) {
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
    );
    if (rows[0].n >= n) return true;
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }
  return false;
}

/** What a save came to: 'saved', or the refusal's own words. */
const outcome = (save: Promise<unknown>) => save.then(() => 'saved', (error: Error) => error.message);

async function openWindow({ coach, runId, athleteId }: Idle) {
  const window = await windows.openBehaviourWindow({
    organizationId: ORG, athleteId, behaviourKey: KEY, runId, context: { attemptContext: 'session' },
    taskConstraint: 'controlled', openedByAccountId: coach, openedByRole: 'coach',
  });
  expect(window.run_id).toBe(runId);
  return window;
}

/** How many reports and interventions are on record under the run. */
async function onRecord(runId: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select (select count(*) from pilot.behaviour_observations where session_key = 'run:' || $1::text)::int
          + (select count(*) from pilot.intervention_executions where session_run_id = $1)::int as n`,
    [runId],
  );
  return rows[0].n;
}

/** What each save needs set up first, all of it four hours old, and the save itself. */
async function saveOf(kind: string, run: Idle): Promise<() => Promise<unknown>> {
  const { coach, runId, athleteId, actor } = run;
  if (kind === 'plain report') return () => report(run);
  if (kind === 'window tap') {
    const window = await openWindow(run);
    return () => windows.recordWindowTap({
      organizationId: ORG, windowId: window.window_id, chance: 1, polarity: 'occurrence',
      observerAccountId: coach, authorRole: 'coach',
    });
  }
  if (kind === 'staff note') return () => notes.createRunStaffNote({ actor, runId, athleteId, note: 'Fixture note' });
  const start = (requestKey?: string) => work.startExecution({
    organizationId: ORG, athleteId, protocolId: PROTOCOL, sessionRunId: runId, recordedByAccountId: coach, requestKey,
  });
  if (kind === 'intervention start') return () => start();
  const execution = (await start())!;
  await db.query(
    `update pilot.intervention_executions set created_at = now() - interval '4 hours', updated_at = now() - interval '4 hours'
      where execution_id = $1`,
    [execution.execution_id],
  );
  const record = { organizationId: ORG, executionId: execution.execution_id };
  if (kind === 'intervention facts') return () => work.recordExecutionFacts({ ...record, notes: 'Fixture facts' });
  if (kind === 'intervention close') return () => work.closeExecution({ ...record, outcome: 'completed' });
  return () => work.correctExecution({ ...record, correctionReason: 'Fixture reason', correctedByAccountId: coach });
}

const INTO_A_RUN = ['plain report', 'window tap', 'intervention start'];
const ON_A_RECORD = ['intervention facts', 'intervention close', 'intervention correction'];

describe('the save is first: the run stays open', () => {
  test.each([...INTO_A_RUN, ...ON_A_RECORD, 'staff note'])(
    '%s that commits while the sweep waits for the run',
    async (kind) => {
      const run = await idleRun();
      const save = await saveOf(kind, run);
      const hold = await holding('select 1 from pilot.session_script_runs where run_id = $1 for share', [run.runId]);
      const sweep = runs.closeIdleSessionRuns(ORG);
      expect(await waiting(1)).toBe(true);
      await save();
      await hold.release();
      expect(await sweep).not.toContain(run.runId);
      expect(await stateOf(run.runId)).toBe('in_progress');
    },
  );

  test.each([...INTO_A_RUN, ...ON_A_RECORD])('%s still uncommitted when the sweep starts', async (kind) => {
    const run = await idleRun();
    const save = await saveOf(kind, run);
    // What stops the save after it has taken the run and before it commits: the row its own write needs.
    const [needed, params] = ON_A_RECORD.includes(kind)
      ? ['select 1 from pilot.intervention_executions where session_run_id = $1 for update', [run.runId]]
      : kind === 'intervention start'
        ? ['select 1 from pilot.athletes where athlete_id = $1 for update', [run.athleteId]]
        : ['select 1 from pilot.behaviour_keys where behaviour_key = $1 for update', [KEY]];
    const hold = await holding(needed, params);
    const saving = outcome(save());
    expect(await waiting(1)).toBe(true);
    const sweep = runs.closeIdleSessionRuns(ORG);
    const sweepWaited = await Promise.race([sweep.then(() => false), waiting(2)]);
    await hold.release();
    expect(await saving).toBe('saved');
    expect(await sweep).not.toContain(run.runId);
    expect(await stateOf(run.runId)).toBe('in_progress');
    expect(sweepWaited).toBe(true);
  });

  test.each(['presence mark', 'round clock'])('%s still uncommitted when the sweep starts', async (kind) => {
    const { coach, runId, athleteId, actor } = await idleRun();
    let hold: Awaited<ReturnType<typeof holding>>;
    let saving: Promise<string>;
    if (kind === 'presence mark') {
      hold = await holding('select 1 from pilot.athletes where organization_id = $1 and athlete_id = $2 for update', [ORG, athleteId]);
      saving = outcome(presence.setRunAthletePresent({ actor, runId, athleteId, present: false }));
    } else {
      await timers.configureRoundTimer(ORG, coach, runId, { roundSeconds: 120, restSeconds: 60, roundsTotal: 3 });
      await db.query(
        `update pilot.round_timers set created_at = now() - interval '4 hours', updated_at = now() - interval '4 hours' where run_id = $1`,
        [runId],
      );
      hold = await holding('select 1 from pilot.round_timers where run_id = $1 for update', [runId]);
      saving = outcome(timers.moveRoundTimer(ORG, coach, runId, 'start'));
    }
    expect(await waiting(1)).toBe(true);
    const sweep = runs.closeIdleSessionRuns(ORG);
    expect(await waiting(2)).toBe(true);
    await hold.release();
    expect(await saving).toBe('saved');
    expect(await sweep).not.toContain(runId);
    expect(await stateOf(runId)).toBe('in_progress');
  });
});

describe('the close is first: the save is told so, and nothing is written', () => {
  test.each(INTO_A_RUN)('%s that arrives while the close is still uncommitted', async (kind) => {
    const run = await idleRun();
    const save = await saveOf(kind, run);
    // An open window of the run, held: the close settles the run, then waits to close the window.
    if (kind !== 'window tap') await openWindow(run);
    const hold = await holding('select 1 from pilot.behaviour_observations_windows where run_id = $1 for update', [run.runId]);
    const sweep = runs.closeIdleSessionRuns(ORG);
    expect(await waiting(1)).toBe(true);
    const saving = outcome(save());
    const saveWaited = await Promise.race([saving.then(() => false), waiting(2)]);
    await hold.release();
    expect(await sweep).toContain(run.runId);
    expect(await saving).toBe('That session run has ended.');
    expect(await onRecord(run.runId)).toBe(0);
    expect(await stateOf(run.runId)).toBe('abandoned');
    expect(saveWaited).toBe(true);
  });

  test.each(INTO_A_RUN)('%s that comes later', async (kind) => {
    const run = await idleRun();
    const save = await saveOf(kind, run);
    expect(await runs.closeIdleSessionRuns(ORG)).toContain(run.runId);
    await expect(save()).rejects.toMatchObject({ message: 'That session run has ended.', status: 400 });
    expect(await onRecord(run.runId)).toBe(0);
  });

  // The same write arriving while the close is uncommitted: it waits, and saves. Also where the
  // server's default isolation is stricter: each side sets READ COMMITTED itself.
  test.each(['read committed', 'repeatable read'].flatMap((level) => ON_A_RECORD.map((kind) => [kind, level])))(
    '%s that arrives while the close is still uncommitted still saves (server default %s)',
    async (kind, level) => {
      const run = await idleRun();
      const save = await saveOf(kind, run);
      await openWindow(run);
      await db.query(`alter database ${DB} set default_transaction_isolation = '${level}'`);
      await closePool();
      try {
        const hold = await holding('select 1 from pilot.behaviour_observations_windows where run_id = $1 for update', [run.runId]);
        const sweep = runs.closeIdleSessionRuns(ORG);
        expect(await waiting(1)).toBe(true);
        const saving = outcome(save());
        const saveWaited = await Promise.race([saving.then(() => false), waiting(2)]);
        await hold.release();
        expect(await sweep).toContain(run.runId);
        expect(await saving).toBe('saved');
        expect(await stateOf(run.runId)).toBe('abandoned');
        expect(saveWaited).toBe(true);
      } finally {
        await db.query(`alter database ${DB} reset default_transaction_isolation`);
        await closePool();
      }
    },
  );

  // Finishing and correcting what was already recorded stay open after class (Q2 A).
  test.each(ON_A_RECORD)('%s on a record made before the close still saves', async (kind) => {
    const run = await idleRun();
    const save = await saveOf(kind, run);
    expect(await runs.closeIdleSessionRuns(ORG)).toContain(run.runId);
    expect(await outcome(save())).toBe('saved');
    expect(await stateOf(run.runId)).toBe('abandoned');
  });

  test('a start sent twice, whose first send saved before the close, is answered as its repeat', async () => {
    const { coach, runId, athleteId } = await idleRun();
    const start = () => work.startExecution({
      organizationId: ORG, athleteId, protocolId: PROTOCOL, sessionRunId: runId, recordedByAccountId: coach,
      requestKey: '7b0c3c52-6d1f-4c57-9d3e-0f2a4b6c8d10',
    });
    // The second send looks for its key, finds none, and waits for the run; the first send's record
    // and the end of the session then commit together.
    const hold = await holding('select 1 from pilot.session_script_runs where run_id = $1 for update', [runId]);
    const second = start();
    expect(await waiting(1)).toBe(true);
    await hold.client.query(
      `insert into pilot.intervention_executions
         (organization_id, execution_id, lineage_id, version, athlete_id, protocol_id, protocol_version, session_run_id,
          recorded_by_account_id, planned_exposure, planned_task_context, request_key)
       values ($1, 'exec-istr-first', 'exec-istr-first', 1, $2, $3, 1, $4, $5, '{}', '', '7b0c3c52-6d1f-4c57-9d3e-0f2a4b6c8d10')`,
      [ORG, athleteId, PROTOCOL, runId, coach],
    );
    await hold.client.query(`update pilot.session_script_runs set run_state = 'completed', ended_at = now() where run_id = $1`, [runId]);
    await hold.release();
    expect(await second).toMatchObject({ execution_id: 'exec-istr-first', replayed: true });
    expect(await onRecord(runId)).toBe(1);
  });
});

describe('the locks are taken in one order', () => {
  test.each(['finish', 'take-back'])('a report in flight and the coach\'s own %s both go through', async (kind) => {
    const run = await idleRun();
    const { coach, runId, athleteId, actor } = run;
    const hold = await holding('select 1 from pilot.behaviour_keys where behaviour_key = $1 for update', [KEY]);
    const saving = outcome(report(run));
    expect(await waiting(1)).toBe(true);
    const other = outcome(kind === 'finish'
      ? runs.finishSessionScriptRun(ORG, coach, runId, { runState: 'completed' })
      : presence.setRunAthletePresent({ actor, runId, athleteId, present: false }));
    const otherWaited = await Promise.race([other.then(() => false), waiting(2)]);
    await hold.release();
    expect([await saving, await other]).toEqual(['saved', 'saved']);
    expect(otherWaited).toBe(true);
    if (kind === 'finish') expect(await stateOf(runId)).toBe('completed');
  });

  test('two sweeps of two idle runs close each run once', async () => {
    const [first, second] = [await idleRun(), await idleRun()];
    const hold = await holding('select 1 from pilot.session_script_runs where run_id = any($1) for share', [[first.runId, second.runId]]);
    const sweeps = [runs.closeIdleSessionRuns(ORG), runs.closeIdleSessionRuns(ORG)];
    expect(await waiting(2)).toBe(true);
    await hold.release();
    const closed = (await Promise.all(sweeps)).flat();
    for (const { runId } of [first, second]) expect(closed.filter((id) => id === runId)).toEqual([runId]);
  });

  test('a sweep with nothing idle waits for no one', async () => {
    const { runId, coach } = await idleRun();
    await runs.closeIdleSessionRuns(ORG);
    await db.query(
      `insert into pilot.session_script_runs (organization_id, run_id, delivered_by_account_id, delivered_on, run_state, started_at)
       values ($1, $2, $3, current_date, 'in_progress', now())`,
      [ORG, `${runId}-busy`, coach],
    );
    const hold = await holding('select 1 from pilot.session_script_runs where run_id = $1 for update', [`${runId}-busy`]);
    const how = await Promise.race([runs.closeIdleSessionRuns(ORG), waiting(1)]);
    await hold.release();
    expect(how).toEqual([]);
  });
});
