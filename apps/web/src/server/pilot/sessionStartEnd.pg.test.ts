// Real PostgreSQL-backed test for sessionStartEnd.ts (lane FATIGUE-1, CAP-D-021;
// OVERWATCH on #2520: 1b's READY condition). './db' is mocked to route into the
// embedded server, so the module's real SQL runs against the real
// pilot.v_training_attempts_effective view and pilot.training_attempt_partials,
// built by the full schema.
//
// What it pins: the caller's gym and the requested athlete only (the same
// athlete id in another gym, and another athlete in this gym, do not cross);
// context 'session' only; the effective interpretation (a correction's value
// counts, a disputed attempt is left out and counted, a partly-done mark is
// read); the stored direction (time read lower-is-better); a recorded session
// id groups ahead of the day; and the period starts at the gym's midnight N
// days ago, so that day is read whole and the evening before is not.
//
// It NEVER connects to production or staging: an embedded server on a free
// local port, in a throwaway data directory.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

let activeClient: Client | null = null;

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows;
  }),
}));

import { getSessionStartEnd } from './sessionStartEnd';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-session-start-end-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const DATABASE_NAME = 'ppbf_test_session_start_end';
const GYM_TZ = 'America/New_York';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let client: Client;
let gymToday: string;
let attemptSeq = 0;

const ORG = 'org-sse-main';
const OTHER_ORG = 'org-sse-other';
const ATHLETE = 'ath-sse-1';
const OTHER_ATHLETE = 'ath-sse-2';
const coachOf = (org: string) => `coach@${org}`;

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

/** A calendar day `n` days before the gym's today (YYYY-MM-DD). */
function daysAgo(n: number): string {
  const d = new Date(`${gymToday}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

async function newGym(org: string): Promise<void> {
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [org],
  );
  await client.query(`insert into pilot.accounts (account_id, role, organization_id) values ($1, 'coach', $2)`, [
    coachOf(org), org,
  ]);
}

async function addAthlete(org: string, athleteId: string): Promise<void> {
  await client.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
        coach_id, created_at, updated_at)
     values ($1, $2, $2, '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
    [org, athleteId, coachOf(org)],
  );
}

interface AttemptSpec {
  org?: string;
  athlete?: string;
  /** Gym-local 'YYYY-MM-DD HH:MM:SS'. */
  at: string;
  value: number;
  metric?: string;
  direction?: 'at_least' | 'at_most';
  target?: number | null;
  context?: string;
  contextId?: string | null;
}

/** Inserts one source attempt; made is computed here the way the writer does. */
async function attempt(spec: AttemptSpec): Promise<string> {
  attemptSeq += 1;
  const id = `att-${attemptSeq}`;
  const direction = spec.direction ?? 'at_least';
  const target = spec.target === undefined ? 10 : spec.target;
  const made = target === null ? null : direction === 'at_least' ? spec.value >= target : spec.value <= target;
  const org = spec.org ?? ORG;
  await client.query(
    `insert into pilot.training_attempts
       (organization_id, attempt_id, athlete_id, context_type, context_id, metric_kind, direction,
        target_value, achieved_value, made, note, attempted_at, recorded_by_account_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'private note', $11::timestamp at time zone '${GYM_TZ}', $12)`,
    [org, id, spec.athlete ?? ATHLETE, spec.context ?? 'session', spec.contextId ?? null, spec.metric ?? 'reps',
      direction, target, spec.value, made, spec.at, coachOf(org)],
  );
  return id;
}

/** Six attempts a minute apart from `start` (gym-local 'YYYY-MM-DD HH:MM'). */
async function six(start: string, values: number[], extra: Partial<AttemptSpec> = {}): Promise<string[]> {
  const [day, hm] = start.split(' ');
  const [h, m] = hm.split(':').map(Number);
  const ids: string[] = [];
  for (const [i, value] of values.entries()) {
    const minute = m + i;
    const at = `${day} ${String(h + Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}:00`;
    ids.push(await attempt({ at, value, ...extra }));
  }
  return ids;
}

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
      reject(new Error(`Embedded Postgres process exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${DATABASE_NAME}`);
  await admin.query(`create database ${DATABASE_NAME}`);
  await admin.end();

  client = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
  await client.connect();
  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  await (fullSchema.applyFullSchema as (c: Client, o: { infraDir: string }) => Promise<unknown>)(client, { infraDir: INFRA_DIR });
  activeClient = client;

  const today = await client.query<{ day: string }>(`select ((now() at time zone '${GYM_TZ}')::date)::text as day`);
  gymToday = today.rows[0].day;
  await newGym(ORG);
  await newGym(OTHER_ORG);
  await addAthlete(ORG, ATHLETE);
  await addAthlete(ORG, OTHER_ATHLETE);
  // The same athlete id in another gym.
  await addAthlete(OTHER_ORG, ATHLETE);
});

afterAll(async () => {
  activeClient = null;
  await client?.end().catch(() => {});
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

beforeEach(async () => {
  await client.query('truncate pilot.training_attempt_partials, pilot.training_attempt_reviews, pilot.training_attempts cascade');
});

describe('getSessionStartEnd on the real effective view', () => {
  test('only this gym\'s and this athlete\'s session attempts are read', async () => {
    const day = daysAgo(2);
    await six(`${day} 10:00`, [12, 11, 12, 9, 10, 9]);
    // The same athlete id in another gym, another athlete here, and a non-session context: none may count.
    await six(`${day} 10:00`, [1, 1, 1, 50, 50, 50], { org: OTHER_ORG });
    await six(`${day} 10:00`, [1, 1, 1, 50, 50, 50], { athlete: OTHER_ATHLETE });
    await six(`${day} 10:00`, [1, 1, 1, 50, 50, 50], { context: 'open_floor' });

    const readout = await getSessionStartEnd(ORG, ATHLETE, 30);
    expect(readout.comparisons).toHaveLength(1);
    const [c] = readout.comparisons;
    expect(c.gym_day).toBe(day);
    expect(c.grouped_by).toBe('gym_day');
    expect(c.attempt_count).toBe(6);
    expect(c.first.map((a) => a.achieved)).toEqual([12, 11, 12]);
    expect(c.last.map((a) => a.achieved)).toEqual([9, 10, 9]);
    expect(c.reading).toBe('not_as_good');
    expect(readout.too_small_groups).toBe(0);
    expect(JSON.stringify(readout)).not.toContain('private note');

    // The other gym's own read sees only its own rows.
    const other = await getSessionStartEnd(OTHER_ORG, ATHLETE, 30);
    expect(other.comparisons[0].first.map((a) => a.achieved)).toEqual([1, 1, 1]);
  });

  test('a correction\'s value counts, a dispute is left out and counted, a partly-done mark is read', async () => {
    const day = daysAgo(3);
    const ids = await six(`${day} 18:00`, [12, 11, 12, 9, 10, 9]);
    const seventh = await attempt({ at: `${day} 18:10:00`, value: 9 });
    const coach = coachOf(ORG);
    // Correct the first attempt from 12 to 8 (a miss at target 10).
    await client.query(
      `insert into pilot.training_attempt_reviews
         (organization_id, review_id, attempt_id, review_state, corrected_target_value, corrected_achieved_value,
          corrected_made, reason, reviewed_by_account_id)
       values ($1, 'rev-1', $2, 'corrected', 10, 8, false, 'miscount confirmed on film', $3)`,
      [ORG, ids[0], coach],
    );
    // Dispute the second.
    await client.query(
      `insert into pilot.training_attempt_reviews (organization_id, review_id, attempt_id, review_state, reason, reviewed_by_account_id)
       values ($1, 'rev-2', $2, 'disputed', 'the count on video does not match', $3)`,
      [ORG, ids[1], coach],
    );
    // Mark the last partly done.
    await client.query(
      `insert into pilot.training_attempt_partials (organization_id, attempt_id, held, did_not_hold, marked_by_account_id)
       values ($1, $2, 'private held', 'private did not hold', $3)`,
      [ORG, seventh, coach],
    );

    const [c] = (await getSessionStartEnd(ORG, ATHLETE, 30)).comparisons;
    expect(c.attempt_count).toBe(6);
    expect(c.disputed_count).toBe(1);
    expect(c.partly_done_count).toBe(1);
    expect(c.first.map((a) => [a.achieved, a.outcome])).toEqual([[8, 'missed'], [12, 'met'], [9, 'missed']]);
    expect(c.last.map((a) => [a.achieved, a.outcome])).toEqual([[10, 'met'], [9, 'missed'], [9, 'partly_done']]);
    expect(c.last_tally).toEqual({ met: 1, targeted: 2 });
  });

  test('ATTREAD-1: a coach correction replaces the partly-done mark', async () => {
    const day = daysAgo(3);
    const ids = await six(`${day} 18:00`, [12, 11, 12, 9, 10, 9]);
    const coach = coachOf(ORG);
    for (const [n, id] of ids.entries()) {
      await client.query(
        `insert into pilot.training_attempt_partials (organization_id, attempt_id, held, did_not_hold, marked_by_account_id)
         values ($1, $2, 'h', 'd', $3)`, [ORG, id, coach]);
      if (n === 0) {
        await client.query(
          `insert into pilot.training_attempt_reviews
             (organization_id, review_id, attempt_id, review_state, corrected_target_value, corrected_achieved_value,
              corrected_made, reason, reviewed_by_account_id)
           values ($1, 'rev-pc', $2, 'corrected', 10, 11, true, 'counted again', $3)`, [ORG, id, coach]);
      }
    }
    const [c] = (await getSessionStartEnd(ORG, ATHLETE, 30)).comparisons;
    expect(c.partly_done_count).toBe(5);
    expect(c.first[0]).toMatchObject({ achieved: 11, outcome: 'met' });
  });

  test.each([
    [2000, false, 'keeps the oldest session whole'],
    [2001, true, 'leaves out the oldest session, which may be cut'],
  ])('ATTREAD-1: %i rows in the period: read_full %s, %s', async (total, readFull) => {
    const older = daysAgo(5);
    const newer = daysAgo(2);
    const rowsOlder = 10;
    // The newest day takes the rest, one attempt every 20 seconds from 06:00.
    const insert = (day: string, count: number, startSeconds: number) => client.query(
      `insert into pilot.training_attempts
         (organization_id, attempt_id, athlete_id, context_type, context_id, metric_kind, direction,
          target_value, achieved_value, made, note, attempted_at, recorded_by_account_id)
       select $1, 'bulk-' || $2::text || '-' || g, $3, 'session', null, 'reps', 'at_least', 10, 12, true, 'n',
              ($4::date + make_interval(secs => $5::int + g * 20))::timestamp at time zone '${GYM_TZ}', $6
         from generate_series(1, $7::int) g`,
      [ORG, day, ATHLETE, day, startSeconds, coachOf(ORG), count],
    );
    await insert(older, rowsOlder, 6 * 3600);
    await insert(newer, total - rowsOlder, 6 * 3600);
    const readout = await getSessionStartEnd(ORG, ATHLETE, 30);
    expect(readout.read_full).toBe(readFull);
    expect(readout.comparisons.map((x) => x.gym_day).sort()).toEqual(
      readFull ? [newer] : [older, newer].sort(),
    );
  });

  test('time is read by its stored at_most direction, and a recorded session id groups ahead of the day', async () => {
    const day = daysAgo(4);
    await six(`${day} 09:00`, [55, 56, 55, 62, 63, 64], { metric: 'time_seconds', direction: 'at_most', target: 60, contextId: 'sess-a' });
    // Three more on the same day with no session id: their own day group, too small.
    await six(`${day} 11:00`, [55, 56, 55], { metric: 'time_seconds', direction: 'at_most', target: 60 });

    const readout = await getSessionStartEnd(ORG, ATHLETE, 30);
    expect(readout.comparisons).toHaveLength(1);
    const [c] = readout.comparisons;
    expect(c.grouped_by).toBe('recorded_session');
    expect(c.direction).toBe('at_most');
    expect(c.reading).toBe('not_as_good');
    expect(c.first_tally).toEqual({ met: 3, targeted: 3 });
    expect(c.last_tally).toEqual({ met: 0, targeted: 3 });
    expect(readout.too_small_groups).toBe(1);
    expect(JSON.stringify(readout)).not.toContain('sess-a');
  });

  test('the period starts at the gym\'s midnight N days ago: that day is read whole, the evening before is not', async () => {
    await six(`${daysAgo(30)} 00:30`, [12, 11, 12, 9, 10, 9]);
    await six(`${daysAgo(31)} 23:30`, [12, 11, 12, 9, 10, 9]);

    const readout = await getSessionStartEnd(ORG, ATHLETE, 30);
    expect(readout.comparisons.map((c) => c.gym_day)).toEqual([daysAgo(30)]);
    expect(readout.too_small_groups).toBe(0);

    const wider = await getSessionStartEnd(ORG, ATHLETE, 60);
    expect(wider.comparisons.map((c) => c.gym_day)).toEqual([daysAgo(30), daysAgo(31)]);
  });
});
