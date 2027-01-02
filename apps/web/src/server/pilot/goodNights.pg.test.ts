// WHICH NIGHTS LEAVE A STRIP OF TAPE, on a real PostgreSQL with the shipped schema. What reading the SQL cannot prove:
// that a best is a best over every earlier DAY, athlete by athlete and thing by thing; that the gym's day is New York's;
// and that the real effective-attempts view, partials, reviews, deletions and the running program are all heeded.
//
// Spins up the same disposable, local-only embedded Postgres the other suites use. NEVER production or staging.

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

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows;
  }),
}));

import { gymGoodNights, ownGoodNights } from './goodNights';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-good-nights-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const DATABASE_NAME = 'ppbf_test_good_nights';
const GYM_TZ = 'America/New_York';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let client: Client;
let gymToday: string;
let seq = 0;

const SPRINT = 'ppbf-sprint-10m';
const JUMP = 'ppbf-jump-cmj-height';
const SHUTTLE = 'ppbf-shuttle-20m';
const TURN = 'ppbf-cod-505-5m';
const HEIGHT = 'ppbf-standing-height';
const ORG = 'org-gn-main';
const OTHER_ORG = 'org-gn-other';
const ATHLETE = 'ath-gn-1';
const OTHER_ATHLETE = 'ath-gn-2';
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
  for (const org of [ORG, OTHER_ORG]) {
    for (const [protocol, version] of [[SPRINT, 1], [JUMP, 1], [JUMP, 2], [SHUTTLE, 1], [TURN, 1], [HEIGHT, 1]]) {
      await client.query(
        `insert into pilot.assessment_protocols (organization_id, protocol_id, protocol_version, name, measure_kind, quality_measured, protocol_summary)
         values ($1, $2, $3, $4, 'physical_test', 'q', 'made up')`,
        [org, protocol, version, `${protocol} ${version}`],
      );
    }
  }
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
  await client.query(`truncate pilot.training_attempt_partials, pilot.training_attempt_reviews, pilot.training_attempts,
    pilot.assessments, pilot.athlete_milestones, pilot.program_phases cascade`);
  await client.query('update pilot.athletes set deleted_at = null where deleted_at is not null');
});

interface Of { readonly org?: string; readonly athlete?: string }

async function tested(day: string, protocol: string, result: object, { org = ORG, athlete = ATHLETE, version = 1 }: Of & { version?: number } = {}) {
  seq += 1;
  await client.query(
    `insert into pilot.assessments (organization_id, assessment_id, athlete_id, assessor_account_id, assessment_type, result, protocol_id, protocol_version, administered_on)
     values ($1, $2, $3, $4, 'performance', $5, $6, $7, $8::date)`,
    [org, randomUUID(), athlete, coachOf(org), JSON.stringify(result), protocol, version, day],
  );
}
const jumped = (day: string, value: unknown, of: Of & { version?: number } = {}) => tested(day, JUMP, { value, unit: 'cm' }, of);

interface Attempt extends Of {
  readonly context?: string; readonly drill?: string | null; readonly kind?: string; readonly direction?: string;
  readonly held?: number; readonly review?: 'confirmed' | 'corrected' | 'disputed'; readonly corrected?: number;
}
/** One attempt, at a gym-local time 'YYYY-MM-DD HH:MM'. */
async function tried(at: string, value: number, over: Attempt = {}) {
  seq += 1;
  const { org = ORG, athlete = ATHLETE, context = 'drill_assignment', drill = 'da-1', kind = 'reps', direction = 'at_least', held, review, corrected } = over;
  await client.query(
    `insert into pilot.training_attempts (organization_id, attempt_id, athlete_id, context_type, context_id, metric_kind, direction, achieved_value, attempted_at, recorded_by_account_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamp at time zone '${GYM_TZ}', $10)`,
    [org, `at-${seq}`, athlete, context, drill, kind, direction, value, at, coachOf(org)],
  );
  if (held !== undefined) {
    await client.query('insert into pilot.training_attempt_partials (organization_id, attempt_id, held, did_not_hold, marked_by_account_id) values ($1, $2, $3, $4, $5)', [org, `at-${seq}`, held, value - held, coachOf(org)]);
  }
  if (review) {
    await client.query(
      `insert into pilot.training_attempt_reviews (organization_id, review_id, attempt_id, review_state, corrected_achieved_value, reason, reviewed_by_account_id)
       values ($1, $2, $3, $4, $5, 'a made-up reason', $6)`,
      [org, `rev-${seq}`, `at-${seq}`, review, corrected ?? null, coachOf(org)],
    );
  }
}

async function marked(at: string, by: 'coach' | 'self', { org = ORG, athlete = ATHLETE }: Of = {}) {
  seq += 1;
  await client.query(
    `insert into pilot.athlete_milestones (organization_id, athlete_id, milestone_key, awarded_by_role, awarded_by_account_id, awarded_at)
     values ($1, $2, $3, $4, $5, $6::timestamp at time zone '${GYM_TZ}')`,
    [org, athlete, `mark-${seq}`, by, coachOf(org), at],
  );
  return `mark-${seq}`;
}

async function program(startedOn: string, endedOn: string | null, org = ORG) {
  seq += 1;
  await client.query(
    `insert into pilot.program_phases (organization_id, phase_id, program_name, phase_name, started_on, ended_on, created_by_account_id)
     values ($1, $2, $2, 'Winter', $3::date, $4::date, $5)`,
    [org, `ph-${seq}`, startedOn, endedOn, coachOf(org)],
  );
}

const own = () => ownGoodNights(ORG, ATHLETE);

describe('a test', () => {
  test('a best beats every earlier day: not the first one, not a tie, not a second go the same night, not one worse', async () => {
    await jumped(daysAgo(40), 30);
    await jumped(daysAgo(40), 35); // the same night
    await jumped(daysAgo(30), 35); // a tie
    await jumped(daysAgo(20), 36);
    await jumped(daysAgo(15), 33);
    await jumped(daysAgo(10), 35.5); // better than the last one, not the best
    await jumped(daysAgo(5), 37);
    expect(await own()).toEqual([daysAgo(5), daysAgo(20)]);
  });

  test('a run is better when it is quicker; the shuttle counts its level first', async () => {
    await tested(daysAgo(40), SPRINT, { value: 2.4, unit: 's', method: 'stopwatch' });
    await tested(daysAgo(30), SPRINT, { value: 2.5, unit: 's', method: 'stopwatch' });
    await tested(daysAgo(20), SPRINT, { value: 2.3, unit: 's', method: 'stopwatch' });
    await tested(daysAgo(18), SHUTTLE, { level: 4, shuttle: 8 });
    await tested(daysAgo(12), SHUTTLE, { level: 5, shuttle: 1 });
    await tested(daysAgo(6), SHUTTLE, { level: 4, shuttle: 9 });
    expect(await own()).toEqual([daysAgo(12), daysAgo(20)]);
  });

  test('only against the same test: its version, its method and its side', async () => {
    const turn = (day: string, value: number, more: object) => tested(day, TURN, { value, unit: 's', method: 'stopwatch', side: 'left', ...more });
    await turn(daysAgo(40), 2.9, {});
    await turn(daysAgo(30), 2.7, { side: 'right' });
    await turn(daysAgo(29), 2.7, { method: 'timing_gate' });
    await jumped(daysAgo(28), 30);
    await jumped(daysAgo(27), 40, { version: 2 });
    expect(await own()).toEqual([]);
    await turn(daysAgo(3), 2.8, {});
    expect(await own()).toEqual([daysAgo(3)]);
  });

  test('a height, and a result that is not a number, are not read', async () => {
    await tested(daysAgo(20), HEIGHT, { value: 150, unit: 'cm' });
    await tested(daysAgo(10), HEIGHT, { value: 152, unit: 'cm' });
    await jumped(daysAgo(20), 30);
    await jumped(daysAgo(10), 'forty');
    await tested(daysAgo(10), JUMP, {});
    expect(await own()).toEqual([]);
  });
});

describe('an attempt', () => {
  test('one drill, counted one way; fewer is better where the coach asked for at most; the day is the gym\'s', async () => {
    await tried(`${daysAgo(30)} 18:00`, 20);
    await tried(`${daysAgo(20)} 23:50`, 25); // already tomorrow in UTC
    await tried(`${daysAgo(19)} 18:00`, 99, { drill: 'da-2' });
    await tried(`${daysAgo(18)} 18:00`, 99, { kind: 'time_seconds' });
    await tried(`${daysAgo(15)} 18:00`, 9, { drill: 'da-3', kind: 'time_seconds', direction: 'at_most' });
    await tried(`${daysAgo(14)} 18:00`, 10, { drill: 'da-3', kind: 'time_seconds', direction: 'at_most' });
    await tried(`${daysAgo(13)} 18:00`, 8, { drill: 'da-3', kind: 'time_seconds', direction: 'at_most' });
    expect(await own()).toEqual([daysAgo(13), daysAgo(20)]);
  });

  test('nothing from sparring, the open floor, a session or film', async () => {
    for (const context of ['technical_sparring', 'open_floor', 'session', 'film_study']) {
      await tried(`${daysAgo(20)} 18:00`, 5, { context, drill: 'x' });
      await tried(`${daysAgo(10)} 18:00`, 9, { context, drill: 'x' });
    }
    expect(await own()).toEqual([]);
  });

  test('a disputed or partly done one is no result; what a coach corrected is read as corrected', async () => {
    await tried(`${daysAgo(30)} 18:00`, 20);
    await tried(`${daysAgo(25)} 18:00`, 40, { review: 'disputed' });
    await tried(`${daysAgo(24)} 18:00`, 40, { held: 12 });
    await tried(`${daysAgo(23)} 18:00`, 40, { review: 'corrected', corrected: 19 });
    expect(await own()).toEqual([]);
    await tried(`${daysAgo(22)} 18:00`, 15, { held: 12, review: 'corrected', corrected: 21 });
    await tried(`${daysAgo(21)} 18:00`, 22, { review: 'confirmed' });
    expect(await own()).toEqual([daysAgo(21), daysAgo(22)]);
  });
});

test('a milestone a coach marked counts, on the gym\'s day; one the athlete marked does not', async () => {
  await marked(`${daysAgo(9)} 23:30`, 'coach');
  await marked(`${daysAgo(8)} 18:00`, 'self');
  expect(await own()).toEqual([daysAgo(9)]);
});

describe("the gym's", () => {
  test('each athlete against their own; one strip a night, however many; the other gym\'s and a deleted athlete\'s are left out', async () => {
    await program(daysAgo(50), null);
    await jumped(daysAgo(40), 30);
    await jumped(daysAgo(39), 50, { athlete: OTHER_ATHLETE }); // better than the other athlete's: a first all the same
    await jumped(daysAgo(20), 31);
    await jumped(daysAgo(20), 51, { athlete: OTHER_ATHLETE });
    await marked(`${daysAgo(20)} 18:00`, 'coach');
    await jumped(daysAgo(10), 52, { athlete: OTHER_ATHLETE });
    await jumped(daysAgo(40), 10, { org: OTHER_ORG });
    await jumped(daysAgo(4), 60, { org: OTHER_ORG });
    expect(await gymGoodNights(ORG)).toEqual([daysAgo(10), daysAgo(20)]);
    expect(await own()).toEqual([daysAgo(20)]);
    await client.query('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [ORG, OTHER_ATHLETE]);
    expect(await gymGoodNights(ORG)).toEqual([daysAgo(20)]);
  });

  test('from the first day of the program that is running; a best before it still has to be beaten; none running, none', async () => {
    await jumped(daysAgo(60), 30);
    await jumped(daysAgo(50), 40);
    await jumped(daysAgo(20), 35);
    await jumped(daysAgo(10), 41);
    expect(await gymGoodNights(ORG)).toEqual([]);
    await program(daysAgo(90), daysAgo(31)); // over
    await program(daysAgo(-5), null); // not begun
    expect(await gymGoodNights(ORG)).toEqual([]);
    await program(daysAgo(30), null);
    expect(await gymGoodNights(ORG)).toEqual([daysAgo(10)]);
    expect(await own()).toEqual([daysAgo(10), daysAgo(50)]);
    await program(daysAgo(9), daysAgo(-30)); // the one with a last day is the one the walls wear by
    expect(await gymGoodNights(ORG)).toEqual([]);
  });

  test('a program\'s first day is in it; the newest fifteen hang', async () => {
    await program(daysAgo(20), daysAgo(-20));
    for (let n = 21; n >= 0; n -= 1) await jumped(daysAgo(n), 60 - n);
    expect(await gymGoodNights(ORG)).toEqual(Array.from({ length: 15 }, (_, n) => daysAgo(n)));
    await client.query('delete from pilot.assessments where administered_on between $1::date and $2::date', [daysAgo(19), daysAgo(0)]);
    expect(await gymGoodNights(ORG)).toEqual([daysAgo(20)]);
  });
});
