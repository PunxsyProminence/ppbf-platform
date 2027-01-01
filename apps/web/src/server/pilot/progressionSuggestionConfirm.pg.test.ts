/**
 * Build item 18 (D7), against real PostgreSQL: two simultaneous confirms of one
 * suggestion file one gap. The real POST route, re-check, lock and insert run
 * on the real connection pool; only the sign-in is stubbed.
 *
 * Disposable, local-only embedded Postgres. It NEVER connects to production or
 * staging.
 */

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

/* ts-jest compiles a plain `await import()` down to require(), which cannot
   load an ES module here. Building it through Function keeps a real dynamic
   import in the emitted code, honored under --experimental-vm-modules. */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

jest.mock('./http', () => {
  const actual = jest.requireActual('./http');
  return { ...actual, requirePrincipal: jest.fn() };
});

// The real database clock, except where a test pins the instant it reads.
jest.mock('./databaseClock', () => {
  const actual = jest.requireActual('./databaseClock');
  return { databaseNow: jest.fn(actual.databaseNow) };
});

// Likewise the board's instant, which comes with its holds from one statement.
jest.mock('./trainingHolds', () => {
  const actual = jest.requireActual('./trainingHolds');
  return { ...actual, readBoardInstant: jest.fn(actual.readBoardInstant) };
});

import { NextRequest } from 'next/server';

import { gymDayIso } from '../../lib/gymTime';
import { POST } from '../../../app/api/pilot/progression/gaps/route';
import { GET as SUGGESTIONS } from '../../../app/api/pilot/progression/suggestions/route';
import type { PilotPrincipal } from './auth';
import { databaseNow } from './databaseClock';
import { closePool, query } from './db';
import { getDatedTransferReadout } from './falseProgress';
import { requirePrincipal } from './http';
import { assignDrill } from './progression';
import { getPerformanceRollup } from './performanceAnalytics';
import { deriveFromInputs, getGapSuggestions, getStalledAssignments, readSuggestionInputs } from './progressionSuggestions';
import { getActiveTrainingHold, getTrainingHoldAsOf, readBoardInstant } from './trainingHolds';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-suggestion-confirm-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DATABASE_NAME = 'ppbf_test_suggestion_confirm';

const SELF_REPORT = 'athlete_post_session_self_report';
const ORG_ID = 'org-confirm';
const COACH_ID = 'acct-confirm-coach';
const DRILL_ID = 'drill-confirm';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let seededClient: Client;

function connectionStringFor(database: string): string {
  return `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;
}

async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') {
        const { port } = address;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error('Could not determine a free port')));
      }
    });
  });
}

async function seededDatabase(): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${DATABASE_NAME}`);
  await admin.query(`create database ${DATABASE_NAME}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [ORG_ID],
  );
  await client.query(
    `insert into pilot.accounts (account_id, login_email, role, organization_id, auth_provider)
     values ($1, $1 || '@ppbf.test', 'coach', $2, 'microsoft')`,
    [COACH_ID, ORG_ID],
  );
  await client.query(
    `insert into pilot.drills (organization_id, drill_id, name, category, focus, difficulty, active, cues)
     values ($1, $2, 'Guard', 'defense', 'Mirror work', 'intermediate', true, '{"Fixture cue"}')`,
    [ORG_ID, DRILL_ID],
  );
  return client;
}

/** An athlete with one overdue assignment, so Rule 3 suggests a follow-through gap. */
async function seedStalledAthlete(athleteId: string): Promise<void> {
  await seededClient.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact,
        active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Confirm Athlete', '2000-05-06', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [ORG_ID, athleteId, COACH_ID],
  );
  await seededClient.query(
    `insert into pilot.progression_gaps
       (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
     values ($1, $2, $3, $4, 'technique', 'Drops the right hand', 'coach_observation')`,
    [`gap-${athleteId}`, ORG_ID, athleteId, COACH_ID],
  );
  await assignDrill({
    organizationId: ORG_ID, gapId: `gap-${athleteId}`, athleteId, assignedByAccountId: COACH_ID,
    drillId: DRILL_ID, repCount: 30, durationMinutes: 15, dueDate: '2026-10-01',
  });
}

/** What the page holds for this athlete's card, and sends back on Confirm. */
async function shownCard(athleteId: string) {
  const [card] = await getGapSuggestions(ORG_ID, [athleteId]);
  return {
    athlete_id: athleteId,
    gap_type: card.gap_type,
    gap_description: card.suggested_description,
    detected_from: `deterministic_rule:${card.rule}`,
    detection_data: card.evidence,
  };
}

async function send(card: Awaited<ReturnType<typeof shownCard>>): Promise<number> {
  const response = await POST(new NextRequest('http://localhost/api/pilot/progression/gaps', {
    method: 'POST',
    body: JSON.stringify(card),
  }));
  return response.status;
}

async function filed(athleteId: string): Promise<number> {
  const { rows } = await seededClient.query<{ count: number }>(
    `select count(*)::int as count from pilot.progression_gaps
      where organization_id = $1 and athlete_id = $2 and detected_from = 'deterministic_rule:assignments_stalled'`,
    [ORG_ID, athleteId],
  );
  return rows[0].count;
}

const realDatabaseNow = jest.requireActual<typeof import('./databaseClock')>('./databaseClock').databaseNow;

const realBoardInstant = jest.requireActual<typeof import('./trainingHolds')>('./trainingHolds').readBoardInstant;

/** Every clock but Date stays real, so the database connection still runs. */
const ONLY_DATE_FAKED = {
  doNotFake: [
    'nextTick', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout',
    'setInterval', 'clearInterval', 'hrtime', 'performance',
  ] as const,
};

/** Fakes the clock and has the database read it too, to choose the board's instant. */
function setBothClocks(now: Date): void {
  jest.useFakeTimers({ now, doNotFake: [...ONLY_DATE_FAKED.doNotFake] });
  (databaseNow as jest.Mock).mockImplementation(async () => new Date());
  (readBoardInstant as jest.Mock).mockImplementation(async (organizationId: string, athleteIds: string[]) => (
    { ...(await realBoardInstant(organizationId, athleteIds)), asOf: new Date() }
  ));
}

afterEach(() => {
  jest.useRealTimers();
  (databaseNow as jest.Mock).mockImplementation(realDatabaseNow);
  (readBoardInstant as jest.Mock).mockImplementation(realBoardInstant);
});

beforeEach(() => {
  (requirePrincipal as jest.Mock).mockResolvedValue({
    accountId: COACH_ID, role: 'coach', organizationId: ORG_ID, athleteId: null,
    sessionToken: 'token', authProvider: 'ppbf_local',
  } as PilotPrincipal);
});

beforeAll(async () => {
  PG_PORT = await findFreePort();

  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => {
    stderrOutput += chunk.toString();
  });

  await new Promise<void>((resolve, reject) => {
    const rl = readline.createInterface({ input: serverProcess.stdout });
    const timeout = setTimeout(() => {
      rl.close();
      reject(new Error(`Embedded Postgres did not become ready in time. stderr:\n${stderrOutput}`));
    }, 120_000);

    rl.on('line', (line) => {
      if (line.includes('EMBEDDED_PG_READY')) {
        clearTimeout(timeout);
        rl.close();
        resolve();
      }
    });

    serverProcess.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = helper.applyFullSchema as typeof applyFullSchema;

  seededClient = await seededDatabase();

  // The real pool, not a one-connection mock: the race needs two connections.
  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(DATABASE_NAME);
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
});

afterAll(async () => {
  await closePool();
  await seededClient?.end().catch(() => {});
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

it('two simultaneous confirms file one gap: one 201, one 409', async () => {
  // Several athletes, because one lucky interleaving would prove nothing.
  for (let n = 1; n <= 5; n += 1) {
    const athleteId = `ATH-RACE-${n}`;
    await seedStalledAthlete(athleteId);
    const card = await shownCard(athleteId);
    const statuses = await Promise.all([send(card), send(card)]);
    expect(statuses.sort()).toEqual([201, 409]);
    expect(await filed(athleteId)).toBe(1);
  }
});

it('a second confirm after the first is refused', async () => {
  await seedStalledAthlete('ATH-SEQ');
  const card = await shownCard('ATH-SEQ');
  expect(await send(card)).toBe(201);
  expect(await send(card)).toBe(409);
  expect(await filed('ATH-SEQ')).toBe(1);
});

it('refuses a card whose numbers changed after it was shown', async () => {
  await seedStalledAthlete('ATH-CHANGED');
  await assignDrill({
    organizationId: ORG_ID, gapId: 'gap-ATH-CHANGED', athleteId: 'ATH-CHANGED', assignedByAccountId: COACH_ID,
    drillId: DRILL_ID, repCount: 30, durationMinutes: 15, dueDate: '2026-10-02',
  });
  const card = await shownCard('ATH-CHANGED');
  await seededClient.query(
    `update pilot.drill_assignments set status = 'cancelled'
      where organization_id = $1 and athlete_id = 'ATH-CHANGED' and due_date = '2026-10-02'`,
    [ORG_ID],
  );
  expect(await send(card)).toBe(409);
  expect(await filed('ATH-CHANGED')).toBe(0);
  expect(await send(await shownCard('ATH-CHANGED'))).toBe(201);
});

// D7: the evidence is read after the lock, so a change made while a confirm waits is seen.
it('refuses a card whose evidence changed while the confirm waited for the lock', async () => {
  await seedStalledAthlete('ATH-WAIT');
  await assignDrill({
    organizationId: ORG_ID, gapId: 'gap-ATH-WAIT', athleteId: 'ATH-WAIT', assignedByAccountId: COACH_ID,
    drillId: DRILL_ID, repCount: 30, durationMinutes: 15, dueDate: '2026-10-02',
  });
  const card = await shownCard('ATH-WAIT');
  const lock = `(hashtextextended('pilot.progression_gap_confirm|' || $1 || '|' || $2, 0))`;
  await seededClient.query(`select pg_advisory_lock${lock}`, [ORG_ID, 'ATH-WAIT']);
  const pending = send(card);
  try {
    for (let tries = 0; ; tries += 1) {
      const { rows } = await seededClient.query(`select 1 from pg_locks where locktype = 'advisory' and not granted`);
      if (rows.length > 0) break;
      if (tries > 500) throw new Error('the confirm never waited for the lock');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await seededClient.query(
      `update pilot.drill_assignments set status = 'cancelled'
        where organization_id = $1 and athlete_id = 'ATH-WAIT' and due_date = '2026-10-02'`,
      [ORG_ID],
    );
  } finally {
    await seededClient.query(`select pg_advisory_unlock${lock}`, [ORG_ID, 'ATH-WAIT']);
  }
  expect(await pending).toBe(409);
  expect(await filed('ATH-WAIT')).toBe(0);
});

// D22: two dated rows behind each read; the card must carry the newer day.
it('reads the newest record day behind each rule from the real schema', async () => {
  await seedStalledAthlete('ATH-DATES');
  const day = (ago: number) => gymDayIso(new Date(Date.now() - ago * 86_400_000))!;
  const add = (table: string, columns: string, values: string, params: unknown[]) => seededClient.query(
    `insert into pilot.${table} (organization_id, athlete_id, ${columns}) values ($1, 'ATH-DATES', ${values})`,
    [ORG_ID, ...params],
  );
  for (const [n, ago] of [9, 3].entries()) {
    await add('readiness', 'readiness_id, score, category, measured_at, method, recorded_by_account_id, reliability_status, validity_status',
      `gen_random_uuid(), 3, 'general', ($2::date + time '12:00') at time zone 'America/New_York', 'staff_entered_intake', $3, 'ESTABLISHED', 'ESTABLISHED'`,
      [day(ago), COACH_ID]);
    await add('athlete_check_ins', 'check_in_id, checked_in_on, energy', `$2, $3::date, 3`, [`ci-${n}`, day(ago)]);
    await add('training_attempts', 'attempt_id, context_type, metric_kind, direction, target_value, achieved_value, made, recorded_by_account_id, attempted_at',
      `gen_random_uuid(), 'drill_assignment', 'rounds', 'at_least', 3, 4, true, $3, ($2::date + time '12:00') at time zone 'America/New_York'`,
      [day(ago), COACH_ID]);
  }
  await add('athlete_check_ins', 'check_in_id, checked_in_on, soreness', `'ci-sore', $2::date, 2`, [day(8)]);
  for (const ago of [6, 4]) {
    await add('attendance', 'attendance_id, attendance_date, status', `gen_random_uuid(), $2::date, 'present'`, [day(ago)]);
  }
  for (const [n, ago] of [6, 5].entries()) {
    await add('sessions', 'session_id, date, rpe, rpe_method, notes, completed_flag, created_at, updated_at, duration_minutes',
      `$2, $3::date, 5, $4, 'n', true, now(), now(), 30`, [`s-${n}`, day(ago), SELF_REPORT]);
  }
  // Open today and marked present: it counts as nothing attended yet, so it dates nothing.
  await add('sessions', 'session_id, date, rpe_method, notes, completed_flag, created_at, updated_at',
    `'s-open', $2::date, 'UNKNOWN', 'n', false, now(), now()`, [day(0)]);
  await add('attendance', 'attendance_id, attendance_date, status', `gen_random_uuid(), $2::date, 'present'`, [day(0)]);

  const inputs = await readSuggestionInputs(ORG_ID, ['ATH-DATES']);
  expect(inputs.rollup[0]).toMatchObject({ readiness_newest_day: day(3), training_newest_day: day(0) });
  expect(inputs.wellnessWindows[0]).toMatchObject({ energy_newest_day: day(3), soreness_newest_day: day(8) });
  expect(inputs.weeklyLoads.find((row) => row.week_index === 0)?.newest_day).toBe(day(5));
  expect(inputs.loadCoverage.find((row) => row.week_index === 0)?.newest_day).toBe(day(4));
  const transfer = await getDatedTransferReadout(ORG_ID, 'ATH-DATES');
  expect(transfer.find((row) => row.metric_kind === 'rounds')?.newest_day).toBe(day(3));
});

// SHADOW U5 design 7.2: the two reads that used the database clock take the
// re-check's instant.
it('judges overdue work and the transfer window as of a given instant', async () => {
  await seedStalledAthlete('ATH-ASOF');
  // The seeded work is due 2026-10-01. 23:59:59 at the gym that day is already
  // Oct 2 in UTC: not overdue yet. A day later it is.
  const onDueDay = new Date('2026-10-02T03:59:59Z');
  const stalled = async (asOf: Date) =>
    (await getStalledAssignments(ORG_ID, ['ATH-ASOF'], asOf))[0]?.newest_due_date;
  expect(await stalled(onDueDay)).toBeUndefined();
  expect(await stalled(new Date(onDueDay.getTime() + 86_400_000))).toBe('2026-10-01');

  await seededClient.query(
    `insert into pilot.training_attempts (organization_id, athlete_id, attempt_id, context_type, metric_kind, direction,
       target_value, achieved_value, made, recorded_by_account_id, attempted_at)
     values ($1, 'ATH-ASOF', gen_random_uuid(), 'drill_assignment', 'rounds', 'at_least', 3, 4, true, $2, now() - interval '59 days')`,
    [ORG_ID, COACH_ID],
  );
  const read = async (asOf?: Date) => (await getDatedTransferReadout(ORG_ID, 'ATH-ASOF', 60, asOf)).length;
  expect(await read()).toBe(1);
  expect(await read(new Date(Date.now() + 2 * 86_400_000))).toBe(0);
});

// The board and the confirm judge "overdue" by the same gym day. Only the app's
// clock is faked; the database's stays real and past the due dates used here,
// so a read that falls back to now()::date calls today's work overdue.
it('board and confirm agree on work due today, in the evening and after gym midnight', async () => {
  const DUE = '2026-11-10';
  for (const athleteId of ['ATH-EVENING', 'ATH-MIDNIGHT']) {
    await seedStalledAthlete(athleteId);
    await assignDrill({
      organizationId: ORG_ID, gapId: `gap-${athleteId}`, athleteId, assignedByAccountId: COACH_ID,
      drillId: DRILL_ID, repCount: 30, durationMinutes: 15, dueDate: DUE,
    });
  }
  const stalledCard = async (athleteId: string) => {
    const res = await SUGGESTIONS(new NextRequest('http://localhost/api/pilot/progression/suggestions'));
    expect(res.status).toBe(200);
    const { items } = (await res.json()) as { items: (Awaited<ReturnType<typeof getGapSuggestions>>[number])[] };
    return items.find((item) => item.athlete_id === athleteId && item.rule === 'assignments_stalled')!;
  };
  const confirm = async (athleteId: string, expected: Record<string, unknown>) => {
    const card = await stalledCard(athleteId);
    expect(card.evidence).toMatchObject(expected);
    return send({
      athlete_id: athleteId,
      gap_type: card.gap_type,
      gap_description: card.suggested_description,
      detected_from: `deterministic_rule:${card.rule}`,
      detection_data: card.evidence,
    });
  };

  setBothClocks(new Date('2026-11-11T01:30:00Z')); // 8:30pm Nov 10 at the gym.
  try {
    expect(await confirm('ATH-EVENING', { stalled_count: 1 })).toBe(201);
    jest.setSystemTime(new Date('2026-11-11T05:00:01Z')); // 00:00:01 Nov 11 at the gym.
    expect(await confirm('ATH-MIDNIGHT', { stalled_count: 2 })).toBe(201);
  } finally {
    jest.useRealTimers();
  }
});

// The transfer window is 60 whole days of UTC time; the gym moved its clocks on
// 2026-03-08. At gym midnight on Mar 12 the window reaches back to 23:00 on
// Jan 10, so a skill gap closed on Jan 10 still answers that evidence.
it('keeps a closed skill gap quiet for evidence still inside the window across a clock change', async () => {
  const attempts = (athleteId: string, context: string, made: boolean) => seededClient.query(
    `insert into pilot.training_attempts (organization_id, athlete_id, attempt_id, context_type, metric_kind, direction,
       target_value, achieved_value, made, recorded_by_account_id, attempted_at)
     select $1, $2, gen_random_uuid(), $3, 'rounds', 'at_least', 3, 4, $4, $5, '2026-01-11T04:30:00Z'
       from generate_series(1, 4)`,
    [ORG_ID, athleteId, context, made, COACH_ID],
  );
  for (const [athleteId, closedAt] of [['ATH-DST', '2026-01-10T18:00:00Z'], ['ATH-DST-OLD', '2026-01-09T18:00:00Z']]) {
    await seedStalledAthlete(athleteId);
    await seededClient.query(
      `insert into pilot.progression_gaps
         (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from, status, updated_at)
       values ($1, $2, $3, $4, 'skill', 'Closed', 'coach_observation', 'completed', $5)`,
      [`gap-closed-${athleteId}`, ORG_ID, athleteId, COACH_ID, closedAt],
    );
    await attempts(athleteId, 'session', true);
    await attempts(athleteId, 'open_sparring', false);
  }
  const asOf = new Date('2026-03-12T04:00:00Z'); // Gym midnight starting Mar 12.
  const transferCards = async (athleteId: string) => deriveFromInputs(
    ORG_ID, await readSuggestionInputs(ORG_ID, [athleteId], asOf), asOf,
  ).filter((card) => card.rule === 'transfer_check_failed').length;

  expect((await getDatedTransferReadout(ORG_ID, 'ATH-DST', 60, asOf))[0]?.state).toBe('not_transferring');
  expect(await transferCards('ATH-DST')).toBe(0);
  // Closed before the window's first day: the rule speaks.
  expect(await transferCards('ATH-DST-OLD')).toBe(1);
});

it('counts nothing dated after the asOf', async () => {
  await seedStalledAthlete('ATH-AFTER');
  const asOf = new Date(Date.now() - 3 * 86_400_000);
  const later = new Date(asOf.getTime() + 86_400_000);
  const add = (table: string, columns: string, values: string, params: unknown[]) => seededClient.query(
    `insert into pilot.${table} (organization_id, athlete_id, ${columns}) values ($1, 'ATH-AFTER', ${values})`,
    [ORG_ID, ...params],
  );
  await add('sessions', 'session_id, date, rpe_method, notes, completed_flag, created_at, updated_at',
    `'s-after', $2::date, 'UNKNOWN', 'n', true, now(), now()`, [gymDayIso(later)]);
  await add('attendance', 'attendance_id, attendance_date, status', `gen_random_uuid(), $2::date, 'present'`, [gymDayIso(later)]);
  await add('readiness', 'readiness_id, score, category, measured_at, method, recorded_by_account_id, reliability_status, validity_status',
    `gen_random_uuid(), 3, 'general', $2, 'staff_entered_intake', $3, 'ESTABLISHED', 'ESTABLISHED'`,
    [new Date(asOf.getTime() + 60_000).toISOString(), COACH_ID]);
  await add('training_attempts', 'attempt_id, context_type, metric_kind, direction, target_value, achieved_value, made, recorded_by_account_id, attempted_at',
    `gen_random_uuid(), 'session', 'rounds', 'at_least', 3, 4, true, $2, $3`,
    [COACH_ID, new Date(asOf.getTime() + 60_000).toISOString()]);

  // One assignment given before the instant; the seeded one (0 percent) is after it.
  await seededClient.query(
    `insert into pilot.drill_assignments
       (assignment_id, organization_id, gap_id, athlete_id, assigned_by_account_id, drill_name, drill_description,
        assigned_at, completion_percentage)
     values ('asg-before', $1, 'gap-ATH-AFTER', 'ATH-AFTER', $2, 'Guard', 'Mirror work', $3, 40)`,
    [ORG_ID, COACH_ID, new Date(asOf.getTime() - 86_400_000).toISOString()],
  );

  const counts = async (at?: Date) => {
    const [row] = await getPerformanceRollup(ORG_ID, ['ATH-AFTER'], 28, at);
    return {
      sessions: row.sessions_total,
      readiness: row.readiness_count,
      attendance: row.training_days_recorded,
      completion: row.avg_assignment_completion,
      attempts: (await getDatedTransferReadout(ORG_ID, 'ATH-AFTER', 60, at)).length,
    };
  };
  expect(await counts()).toEqual({ sessions: 1, readiness: 1, attendance: 1, completion: 20, attempts: 1 });
  expect(await counts(asOf)).toEqual({ sessions: 0, readiness: 0, attendance: 0, completion: 40, attempts: 0 });
});

// The board's warnings are judged at the board's instant. The database clock is
// real and past both boundaries used here.
it('judges a hold and a minor\'s limits at the board\'s instant, either side of a boundary', async () => {
  await seedStalledAthlete('ATH-WARN');
  // The limit and cap reads require a staff membership here.
  await seededClient.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
     values ($1, $2, 'coach', true) on conflict do nothing`,
    [COACH_ID, ORG_ID],
  );
  // Turns 18 on Nov 11; the hold runs out at gym midnight starting that day.
  await seededClient.query(
    `update pilot.athletes set dob = '2008-11-11' where organization_id = $1 and athlete_id = 'ATH-WARN'`,
    [ORG_ID],
  );
  await seededClient.query(
    `insert into pilot.training_holds (organization_id, hold_id, athlete_id, scope, reason_category, athlete_explanation,
       placed_by_account_id, placed_by_role, placed_at, expires_at)
     values ($1, 'hold-warn', 'ATH-WARN', 'contact_only', 'administrative', 'Paperwork first.', $2, 'coach',
       '2026-11-01T12:00:00Z', '2026-11-11T05:00:00Z')`,
    [ORG_ID, COACH_ID],
  );
  const warnings = async () => {
    const res = await SUGGESTIONS(new NextRequest('http://localhost/api/pilot/progression/suggestions'));
    const { items } = (await res.json()) as { items: { athlete_id: string; warnings: string[] }[] };
    return items.find((item) => item.athlete_id === 'ATH-WARN')!.warnings.join(' ');
  };

  setBothClocks(new Date('2026-11-11T04:59:59Z'));
  try {
    const before = await warnings();
    expect(before).toContain('Training hold on file (contact only)');
    expect(before).toContain('No coach-set limit recorded');
    jest.setSystemTime(new Date('2026-11-11T05:00:01Z'));
    const after = await warnings();
    expect(after).not.toContain('Training hold');
    expect(after).not.toContain('No coach-set limit recorded');
  } finally {
    jest.useRealTimers();
  }
});

async function placeHoldRow(athleteId: string, holdId: string, placedAt: Date, expiresAt: Date | null): Promise<void> {
  await seededClient.query(
    `insert into pilot.training_holds (organization_id, hold_id, athlete_id, scope, reason_category, athlete_explanation,
       placed_by_account_id, placed_by_role, placed_at, expires_at)
     values ($1, $2, $3, 'contact_only', 'administrative', 'Paperwork first.', $4, 'coach', $5, $6)`,
    [ORG_ID, holdId, athleteId, COACH_ID, placedAt.toISOString(), expiresAt?.toISOString() ?? null],
  );
}

async function holdStatus(holdId: string): Promise<string> {
  const { rows } = await seededClient.query<{ status: string }>(
    'select status from pilot.training_holds where organization_id = $1 and hold_id = $2', [ORG_ID, holdId],
  );
  return rows[0].status;
}

const fromNow = (ms: number) => new Date(Date.now() + ms);

it('keeps a hold on the board whose instant came before another request swept it', async () => {
  await seedStalledAthlete('ATH-SWEPT');
  const expiresAt = fromNow(-60_000);
  await placeHoldRow('ATH-SWEPT', 'hold-swept', fromNow(-86_400_000), expiresAt);
  const boardInstant = new Date(expiresAt.getTime() - 1_000);

  // Another request, on its own pool connection, sweeps and commits first.
  await expect(getActiveTrainingHold(ORG_ID, 'ATH-SWEPT')).resolves.toBeNull();
  expect(await holdStatus('hold-swept')).toBe('expired');

  await expect(getTrainingHoldAsOf(ORG_ID, 'ATH-SWEPT', boardInstant))
    .resolves.toMatchObject({ hold_id: 'hold-swept' });
  setBothClocks(boardInstant);
  try {
    const res = await SUGGESTIONS(new NextRequest('http://localhost/api/pilot/progression/suggestions'));
    const { items } = (await res.json()) as { items: { athlete_id: string; warnings: string[] }[] };
    expect(items.find((item) => item.athlete_id === 'ATH-SWEPT')!.warnings.join(' '))
      .toContain('Training hold on file (contact only)');
  } finally {
    jest.useRealTimers();
  }
});

it('reads a hold by when it was placed and lifted', async () => {
  await seedStalledAthlete('ATH-LIFT');
  const placedAt = fromNow(-3_600_000);
  await placeHoldRow('ATH-LIFT', 'hold-lift', placedAt, null);
  const liftedAt = fromNow(-60_000);
  await seededClient.query(
    `update pilot.training_holds set status = 'lifted', lifted_by_account_id = $2, lifted_at = $3
     where organization_id = $1 and hold_id = 'hold-lift'`,
    [ORG_ID, COACH_ID, liftedAt.toISOString()],
  );
  const at = async (instant: Date) => (await getTrainingHoldAsOf(ORG_ID, 'ATH-LIFT', instant))?.hold_id ?? null;

  expect(await at(new Date(placedAt.getTime() - 1))).toBeNull();
  expect(await at(placedAt)).toBe('hold-lift');
  expect(await at(new Date(liftedAt.getTime() - 1))).toBe('hold-lift');
  expect(await at(liftedAt)).toBeNull();
});

it('expires nothing early when the application clock is ahead of the database clock', async () => {
  await seedStalledAthlete('ATH-AHEAD');
  const expiresAt = fromNow(3_600_000);
  await placeHoldRow('ATH-AHEAD', 'hold-ahead', fromNow(-3_600_000), expiresAt);

  // A hold the database still holds warns, whatever instant is asked about ...
  await expect(getTrainingHoldAsOf(ORG_ID, 'ATH-AHEAD', fromNow(7_200_000)))
    .resolves.toMatchObject({ hold_id: 'hold-ahead' });
  // ... and the stored hold still follows the database clock.
  expect(await holdStatus('hold-ahead')).toBe('active');
  await expect(getActiveTrainingHold(ORG_ID, 'ATH-AHEAD')).resolves.toMatchObject({ hold_id: 'hold-ahead' });
});

// Committed after the board took its instant, before the board read holds.
it('warns of a hold placed after the board took its instant', async () => {
  await seedStalledAthlete('ATH-LATE');
  (readBoardInstant as jest.Mock).mockImplementationOnce(async (organizationId: string, athleteIds: string[]) => {
    const board = await realBoardInstant(organizationId, athleteIds);
    await placeHoldRow('ATH-LATE', 'hold-late', new Date(board.asOf.getTime() + 20), null);
    return board;
  });
  const res = await SUGGESTIONS(new NextRequest('http://localhost/api/pilot/progression/suggestions'));
  const { items } = (await res.json()) as { items: { athlete_id: string; warnings: string[] }[] };
  expect(items.find((item) => item.athlete_id === 'ATH-LATE')!.warnings.join(' '))
    .toContain('Training hold on file (contact only)');
});

// A lift stamps lifted_at with its transaction's start. This one begins before
// the board's instant and commits after the board's snapshot.
it('warns of a hold whose lift had not committed at the board\'s snapshot', async () => {
  await seedStalledAthlete('ATH-LIFTING');
  await placeHoldRow('ATH-LIFTING', 'hold-lifting', fromNow(-3_600_000), null);
  const lifter = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
  await lifter.connect();
  try {
    await lifter.query('begin');
    await lifter.query(
      `update pilot.training_holds set status = 'lifted', lifted_by_account_id = $2, lifted_at = now()
       where organization_id = $1 and hold_id = 'hold-lifting'`,
      [ORG_ID, COACH_ID],
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    (readBoardInstant as jest.Mock).mockImplementationOnce(async (organizationId: string, athleteIds: string[]) => {
      const board = await realBoardInstant(organizationId, athleteIds);
      await lifter.query('commit');
      return board;
    });
    const res = await SUGGESTIONS(new NextRequest('http://localhost/api/pilot/progression/suggestions'));
    const { items } = (await res.json()) as { items: { athlete_id: string; warnings: string[] }[] };
    expect(await holdStatus('hold-lifting')).toBe('lifted');
    expect(items.find((item) => item.athlete_id === 'ATH-LIFTING')!.warnings.join(' '))
      .toContain('Training hold on file (contact only)');
  } finally {
    await lifter.end();
  }
});

it('ends a hold at its expiry instant, not after it', async () => {
  await seedStalledAthlete('ATH-EXPIRY');
  const expiresAt = fromNow(-60_000);
  await placeHoldRow('ATH-EXPIRY', 'hold-expiry', fromNow(-3_600_000), expiresAt);
  const at = async (instant: Date) => (await getTrainingHoldAsOf(ORG_ID, 'ATH-EXPIRY', instant))?.hold_id ?? null;

  expect(await at(new Date(expiresAt.getTime() - 1))).toBe('hold-expiry');
  expect(await at(expiresAt)).toBeNull();
});

it('takes the confirm instant after it holds the athlete lock', async () => {
  await seedStalledAthlete('ATH-LOCK');
  const card = await shownCard('ATH-LOCK');
  let taken: Date | undefined;
  (databaseNow as jest.Mock).mockImplementationOnce(async (client) => {
    taken = await realDatabaseNow(client);
    return taken;
  });
  const lock = `(hashtextextended('pilot.progression_gap_confirm|' || $1 || '|' || $2, 0))`;
  await seededClient.query(`select pg_advisory_lock${lock}`, [ORG_ID, 'ATH-LOCK']);
  const pending = send(card);
  let released: Date;
  try {
    for (let tries = 0; ; tries += 1) {
      const { rows } = await seededClient.query(`select 1 from pg_locks where locktype = 'advisory' and not granted`);
      if (rows.length > 0) break;
      if (tries > 500) throw new Error('the confirm never waited for the lock');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    released = (await seededClient.query<{ now: Date }>('select clock_timestamp() as now')).rows[0].now;
  } finally {
    await seededClient.query(`select pg_advisory_unlock${lock}`, [ORG_ID, 'ATH-LOCK']);
  }
  expect(await pending).toBe(201);
  expect(taken!.getTime()).toBeGreaterThanOrEqual(released.getTime());
});

// The application's clock two hours out, either way. The database stamped these
// holds and expires them, and the board follows it.
it.each([
  ['ahead', 7_200_000],
  ['behind', -7_200_000],
])('shows the holds the database holds with the application clock %s', async (name, skew) => {
  const running = `ATH-SKEW-${name}`;
  const over = `ATH-SKEW-OVER-${name}`;
  await seedStalledAthlete(running);
  await seedStalledAthlete(over);
  await placeHoldRow(running, `hold-${running}`, fromNow(-60_000), fromNow(3_600_000));
  await placeHoldRow(over, `hold-${over}`, fromNow(-86_400_000), fromNow(-3_600_000));
  await expect(getActiveTrainingHold(ORG_ID, running)).resolves.not.toBeNull();
  await expect(getActiveTrainingHold(ORG_ID, over)).resolves.toBeNull();

  jest.useFakeTimers({ now: fromNow(skew), doNotFake: [...ONLY_DATE_FAKED.doNotFake] });
  const res = await SUGGESTIONS(new NextRequest('http://localhost/api/pilot/progression/suggestions'));
  const { items } = (await res.json()) as { items: { athlete_id: string; warnings: string[] }[] };
  const warned = (athleteId: string) => items.find((item) => item.athlete_id === athleteId)!.warnings.join(' ');
  expect(warned(running)).toContain('Training hold on file');
  expect(warned(over)).not.toContain('Training hold');
});

it('stamps the database\'s gym day when the application clock is days out', async () => {
  await seedStalledAthlete('ATH-STAMP');
  const card = await shownCard('ATH-STAMP');
  const before = gymDayIso(new Date());
  jest.useFakeTimers({ now: fromNow(3 * 86_400_000), doNotFake: [...ONLY_DATE_FAKED.doNotFake] });
  expect(await send(card)).toBe(201);
  jest.useRealTimers();
  const { rows } = await seededClient.query<{ day: string }>(
    `select detection_data->>'evaluated_on' as day from pilot.progression_gaps
      where organization_id = $1 and athlete_id = 'ATH-STAMP' and detected_from = 'deterministic_rule:assignments_stalled'`,
    [ORG_ID],
  );
  expect([before, gymDayIso(new Date())]).toContain(rows[0].day);
});

// More confirms than the pool has connections (10): each must hold only its
// transaction's one, or they all wait on each other forever.
it('twelve simultaneous confirms for different athletes all file, and the pool still answers', async () => {
  const athletes = Array.from({ length: 12 }, (_, n) => `ATH-MANY-${n}`);
  for (const athleteId of athletes) await seedStalledAthlete(athleteId);

  const cards = await Promise.all(athletes.map(shownCard));
  expect(await Promise.all(cards.map(send))).toEqual(athletes.map(() => 201));
  await expect(query<{ one: number }>('select 1 as one')).resolves.toEqual([{ one: 1 }]);
  expect(await Promise.all(cards.map(send))).toEqual(athletes.map(() => 409));
}, 20_000);
