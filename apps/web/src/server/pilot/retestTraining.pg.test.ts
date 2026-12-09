// Real PostgreSQL-backed test for the two SQL reads retestTraining.ts adds (lane
// ADAPT-1, CAP-D-009; docs/current/ADAPT1_PLAN.md). './db' is mocked to route into the
// embedded server, so the module's real SQL runs against the real
// pilot.v_training_attempts_effective view and pilot.training_holds, built by the
// full schema. The reused readers (assessment history, mobility readings, attendance
// days, rest marks) have their own suites.
//
// What it pins: the caller's gym and the requested athlete only (the same athlete id
// in another gym, and another athlete in this gym, do not cross); attempts counted
// per gym day and measure, the window's first and last gym days read whole and the
// days outside not at all; a hold's days are its placed day to its lifted or expiry
// day (whichever is first), open when it has neither, and only holds overlapping the
// window are read; nothing is written.
//
// It NEVER connects to production or staging: an embedded server on a free local
// port, in a throwaway data directory.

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

import { readAttemptDays, readHolds } from './retestTraining';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-retest-training-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const DATABASE_NAME = 'ppbf_test_retest_training';
const GYM_TZ = 'America/New_York';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let client: Client;
let gymToday: string;
let seq = 0;

const ORG = 'org-rt-main';
const OTHER_ORG = 'org-rt-other';
const ATHLETE = 'ath-rt-1';
const OTHER_ATHLETE = 'ath-rt-2';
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

/** A calendar day `n` days after the gym's today (YYYY-MM-DD). */
function addDaysFromToday(n: number): string {
  const d = new Date(`${gymToday}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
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
  await client.query('truncate pilot.training_holds cascade');
});

/** One attempt at a gym-local time 'YYYY-MM-DD HH:MM:SS'. */
async function attempt(at: string, metric = 'reps', org = ORG, athlete = ATHLETE): Promise<void> {
  seq += 1;
  await client.query(
    `insert into pilot.training_attempts
       (organization_id, attempt_id, athlete_id, context_type, context_id, metric_kind, direction,
        target_value, achieved_value, made, note, attempted_at, recorded_by_account_id)
     values ($1, $2, $3, 'open_floor', null, $4, 'at_least', null, 5, null, 'private note',
             $5::timestamp at time zone '${GYM_TZ}', $6)`,
    [org, `att-${seq}`, athlete, metric, at, coachOf(org)],
  );
}

interface HoldSpec {
  placed: string;
  lifted?: string | null;
  expires?: string | null;
  status?: 'active' | 'lifted' | 'expired';
  scope?: string;
  org?: string;
  athlete?: string;
}

/** One hold; times are gym-local 'YYYY-MM-DD HH:MM:SS'. */
async function hold(spec: HoldSpec): Promise<void> {
  seq += 1;
  const org = spec.org ?? ORG;
  await client.query(
    `insert into pilot.training_holds
       (organization_id, hold_id, athlete_id, scope, reason_category, reason_text, athlete_explanation,
        lift_condition_text, placed_by_account_id, placed_by_role, placed_at, expires_at, lifted_at, status)
     values ($1, $2, $3, $4, 'medical', 'private reason', 'private explanation', 'private lift', $5, 'coach',
             $6::timestamp at time zone '${GYM_TZ}', $7::timestamp at time zone '${GYM_TZ}',
             $8::timestamp at time zone '${GYM_TZ}', $9)`,
    [org, `hold-${seq}`, spec.athlete ?? ATHLETE, spec.scope ?? 'contact_only', coachOf(org), spec.placed,
      spec.expires ?? null, spec.lifted ?? null, spec.status ?? 'lifted'],
  );
}

const sortRows = <T extends Record<string, unknown>>(rows: T[]) =>
  [...rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

describe('readAttemptDays on the real effective view', () => {
  test('counts per gym day and measure, this gym and this athlete only, the window\'s days read whole', async () => {
    const from = daysAgo(10);
    const to = daysAgo(5);
    await attempt(`${daysAgo(11)} 23:59:00`); // the evening before the window: out
    await attempt(`${from} 00:01:00`); // first minute of the first day: in
    await attempt(`${from} 18:00:00`);
    await attempt(`${from} 18:05:00`, 'time_seconds');
    await attempt(`${to} 23:58:00`); // last minutes of the last day: in
    await attempt(`${daysAgo(4)} 00:02:00`); // the day after: out
    await attempt(`${from} 12:00:00`, 'reps', OTHER_ORG, ATHLETE); // same id, other gym: out
    await attempt(`${from} 12:00:00`, 'reps', ORG, OTHER_ATHLETE); // other athlete: out

    const rows = await readAttemptDays(ORG, ATHLETE, from, to);
    expect(sortRows(rows)).toEqual(sortRows([
      { day: from, metric_kind: 'reps', n: 2 },
      { day: from, metric_kind: 'time_seconds', n: 1 },
      { day: to, metric_kind: 'reps', n: 1 },
    ]));
  });

  test('returns nothing but day, measure and count', async () => {
    await attempt(`${daysAgo(7)} 10:00:00`);
    const rows = await readAttemptDays(ORG, ATHLETE, daysAgo(8), daysAgo(6));
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]).sort()).toEqual(['day', 'metric_kind', 'n']);
  });
});

describe('readHolds on the real table', () => {
  test('holds overlapping the window, with their gym days, this gym and athlete only, and nothing written', async () => {
    const from = daysAgo(20);
    const to = daysAgo(10);
    // Ended the evening before the window: out.
    await hold({ placed: `${daysAgo(30)} 09:00:00`, lifted: `${daysAgo(21)} 22:00:00` });
    // Ended on the window's first day: in, ending that day.
    await hold({ placed: `${daysAgo(25)} 09:00:00`, lifted: `${from} 08:00:00`, scope: 'all_training' });
    // Lifted before its expiry: ends the lifted day.
    await hold({ placed: `${daysAgo(18)} 09:00:00`, expires: `${daysAgo(2)} 09:00:00`, lifted: `${daysAgo(15)} 17:00:00`, scope: 'conditioning_only' });
    // Ended by its expiry clock: ends the expiry day.
    await hold({ placed: `${daysAgo(14)} 09:00:00`, expires: `${daysAgo(12)} 09:00:00`, status: 'expired' });
    // Placed after the window: out.
    await hold({ placed: `${daysAgo(9)} 00:30:00`, status: 'lifted', lifted: `${daysAgo(8)} 10:00:00` });
    // Open-ended, placed inside: in, no end.
    await hold({ placed: `${to} 23:00:00`, status: 'active' });
    // Same athlete id in another gym, and another athlete here: out.
    await hold({ placed: `${daysAgo(15)} 09:00:00`, org: OTHER_ORG, status: 'active' });
    await hold({ placed: `${daysAgo(15)} 09:00:00`, athlete: OTHER_ATHLETE, status: 'active' });

    const before = await client.query('select hold_id, status, updated_at::text from pilot.training_holds order by hold_id');
    const rows = await readHolds(ORG, ATHLETE, from, to);
    expect(rows).toEqual([
      { scope: 'all_training', placed_day: daysAgo(25), end_day: from },
      { scope: 'conditioning_only', placed_day: daysAgo(18), end_day: daysAgo(15) },
      { scope: 'contact_only', placed_day: daysAgo(14), end_day: daysAgo(12) },
      { scope: 'contact_only', placed_day: to, end_day: null },
    ]);
    const after = await client.query('select hold_id, status, updated_at::text from pilot.training_holds order by hold_id');
    expect(after.rows).toEqual(before.rows);
  });

  test('a hold still on with its expiry ahead shows no end yet', async () => {
    await hold({ placed: `${daysAgo(11)} 09:00:00`, expires: `${addDaysFromToday(5)} 09:00:00`, status: 'active', scope: 'all_training' });
    const rows = await readHolds(ORG, ATHLETE, daysAgo(20), daysAgo(1));
    expect(rows).toEqual([{ scope: 'all_training', placed_day: daysAgo(11), end_day: null }]);
  });
});
