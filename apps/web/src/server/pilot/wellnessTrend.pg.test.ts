// Real PostgreSQL test for the check-in wellness read behind the coach's
// "Load up, wellness down" suggestion (wellnessTrend.ts, Rule 7).
//
// What needs proving that reading the SQL or a mocked query cannot:
//
//   * the windows: the last 7 gym days (today included) against the 28 days
//     before, exactly the load read's weeks; future-dated rows and rows 35+
//     days back are left out;
//   * the gym time zone edge: with the server in UTC (as Azure is), an evening
//     in Punxsutawney is already tomorrow in UTC, and the window must still
//     follow the GYM's day;
//   * a skipped answer (null) is left out of both the average and the count;
//   * organization and athlete scoping;
//   * the end-to-end read through readWellnessDeclines.
//
// Spins up the same disposable, local-only embedded Postgres the other
// migration suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';

import { Client } from 'pg';

let activeClient: Client | null = null;

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows;
  }),
}));

import { getWellnessWindows, readWellnessDeclines } from './wellnessTrend';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-wellness-trend-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');

// Base check-in table (energy, soreness, focus live there).
const MIGRATIONS = ['pilot_slice_postgres_athlete_check_ins_migration.sql'];

const ORG_ID = 'org-wellness-trend';
const OTHER_ORG_ID = 'org-wellness-trend-other';
const COACH_ID = 'acct-wellness-trend-coach';
const ATHLETE_ID = 'ath-wellness-trend-1';
const OTHER_ATHLETE_ID = 'ath-wellness-trend-2';

// A fixed gym day far from the day this suite runs, on purpose: with a date
// near "now", a query that wrongly used the server's current_date would agree
// with the pinned instant by luck and pass. (It did, once: the first draft used
// the day it was written.) Mid-January keeps clear of daylight-saving changes.
// Noon in Punxsutawney on 2025-01-15 (EST, UTC-5).
const GYM_NOON = new Date('2025-01-15T17:00:00Z');
// 10:30pm in Punxsutawney on 2025-01-15 -- already 2025-01-16 in UTC.
const GYM_EVENING = new Date('2025-01-16T03:30:00Z');

/** The gym calendar date `days` before 2025-01-15 (negative = after). */
function gymDaysBefore(days: number): string {
  const base = Date.UTC(2025, 0, 15);
  return new Date(base - days * 86_400_000).toISOString().slice(0, 10);
}

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let baseSchemaSql: string;
let migrationSql: string[];
let client: Client;
let checkInSeq = 0;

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

async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const db = new Client({ connectionString: connectionStringFor(name) });
  await db.connect();
  // Azure Database for PostgreSQL runs in UTC; pin it so the time zone edge
  // below is tested against the server zone production actually has.
  await db.query(`set time zone 'UTC'`);
  await db.query(baseSchemaSql);
  for (const orgId of [ORG_ID, OTHER_ORG_ID]) {
    await db.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [orgId],
    );
  }
  await db.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'coach', $2, 'microsoft') on conflict do nothing`,
    [COACH_ID, ORG_ID],
  );
  for (const [orgId, athleteId] of [[ORG_ID, ATHLETE_ID], [ORG_ID, OTHER_ATHLETE_ID], [OTHER_ORG_ID, ATHLETE_ID]]) {
    await db.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Wellness Athlete', '2000-01-01', '75', 'active', 'contact', true, $3, now(), now())
       on conflict do nothing`,
      [orgId, athleteId, COACH_ID],
    );
  }
  for (const sql of migrationSql) {
    await db.query(sql);
  }
  return db;
}

async function addCheckIn(values: {
  date: string;
  energy: number | null;
  soreness: number | null;
  athleteId?: string;
  orgId?: string;
}) {
  checkInSeq += 1;
  await client.query(
    `insert into pilot.athlete_check_ins
       (organization_id, check_in_id, athlete_id, checked_in_on, energy, soreness)
     values ($1, $2, $3, $4::date, $5, $6)`,
    [
      values.orgId ?? ORG_ID,
      `chk-${checkInSeq}`,
      values.athleteId ?? ATHLETE_ID,
      values.date,
      values.energy,
      values.soreness,
    ],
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

  baseSchemaSql = await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8');
  migrationSql = await Promise.all(MIGRATIONS.map((file) => fs.readFile(path.join(INFRA_DIR, file), 'utf8')));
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

beforeEach(async () => {
  client = await freshDatabase(`wellness_trend_${checkInSeq + 1}`);
  activeClient = client;
});

afterEach(async () => {
  activeClient = null;
  await client.end();
});

describe('check-in wellness windows on real Postgres', () => {
  test('recent is the last 7 gym days, today included; prior is the 28 before; the rest is left out', async () => {
    await addCheckIn({ date: gymDaysBefore(-1), energy: 1, soreness: 5 }); // future: left out
    await addCheckIn({ date: gymDaysBefore(0), energy: 2, soreness: 4 }); // today: recent
    await addCheckIn({ date: gymDaysBefore(6), energy: 3, soreness: 3 }); // 6 days back: recent
    await addCheckIn({ date: gymDaysBefore(7), energy: 4, soreness: 2 }); // 7 days back: prior
    await addCheckIn({ date: gymDaysBefore(34), energy: 5, soreness: 1 }); // 34 days back: prior
    await addCheckIn({ date: gymDaysBefore(35), energy: 1, soreness: 5 }); // 35 days back: left out

    const [row] = await getWellnessWindows(ORG_ID, [ATHLETE_ID], GYM_NOON);
    expect({
      energy_recent_avg: Number(row.energy_recent_avg),
      energy_recent_count: row.energy_recent_count,
      energy_prior_avg: Number(row.energy_prior_avg),
      energy_prior_count: row.energy_prior_count,
      soreness_recent_avg: Number(row.soreness_recent_avg),
      soreness_prior_avg: Number(row.soreness_prior_avg),
    }).toEqual({
      energy_recent_avg: 2.5,
      energy_recent_count: 2,
      energy_prior_avg: 4.5,
      energy_prior_count: 2,
      soreness_recent_avg: 3.5,
      soreness_prior_avg: 1.5,
    });
  });

  test('a gym evening follows the gym day even though the UTC server is already on tomorrow', async () => {
    const { rows: [clock] } = await client.query<{ utc_date: string; gym_date: string }>(
      `select ($1::timestamptz)::date::text as utc_date,
              ($1::timestamptz at time zone 'America/New_York')::date::text as gym_date`,
      [GYM_EVENING.toISOString()],
    );
    expect(clock).toEqual({ utc_date: '2025-01-16', gym_date: '2025-01-15' });

    await addCheckIn({ date: gymDaysBefore(6), energy: 3, soreness: null }); // 6 gym days back: recent
    await addCheckIn({ date: gymDaysBefore(-1), energy: 1, soreness: null }); // tomorrow in the gym: left out

    const [row] = await getWellnessWindows(ORG_ID, [ATHLETE_ID], GYM_EVENING);
    expect(row.energy_recent_count).toBe(1);
    expect(Number(row.energy_recent_avg)).toBe(3);
    expect(row.energy_prior_count).toBe(0);
  });

  test('a skipped answer is left out of the average and the count, item by item', async () => {
    await addCheckIn({ date: gymDaysBefore(1), energy: 4, soreness: null });
    await addCheckIn({ date: gymDaysBefore(2), energy: null, soreness: 2 });
    await addCheckIn({ date: gymDaysBefore(3), energy: 2, soreness: null });

    const [row] = await getWellnessWindows(ORG_ID, [ATHLETE_ID], GYM_NOON);
    expect(row.energy_recent_count).toBe(2);
    expect(Number(row.energy_recent_avg)).toBe(3);
    expect(row.soreness_recent_count).toBe(1);
    expect(Number(row.soreness_recent_avg)).toBe(2);
  });

  test('scoped to the organization and to the athletes asked for', async () => {
    await addCheckIn({ date: gymDaysBefore(1), energy: 4, soreness: 2 });
    await addCheckIn({ date: gymDaysBefore(1), energy: 1, soreness: 5, orgId: OTHER_ORG_ID });
    await addCheckIn({ date: gymDaysBefore(1), energy: 1, soreness: 5, athleteId: OTHER_ATHLETE_ID });

    const rows = await getWellnessWindows(ORG_ID, [ATHLETE_ID], GYM_NOON);
    expect(rows.map((row) => [row.athlete_id, Number(row.energy_recent_avg)])).toEqual([[ATHLETE_ID, 4]]);
  });

  test('real rows through readWellnessDeclines: energy down a point and soreness up a point both read', async () => {
    for (const days of [10, 15, 20]) await addCheckIn({ date: gymDaysBefore(days), energy: 4, soreness: 2 });
    for (const days of [1, 3]) await addCheckIn({ date: gymDaysBefore(days), energy: 3, soreness: 3 });

    const rows = await getWellnessWindows(ORG_ID, [ATHLETE_ID], GYM_NOON);
    expect(readWellnessDeclines(rows).map((d) => [d.item, d.prior_avg, d.recent_avg, d.prior_count, d.recent_count]))
      .toEqual([
        ['energy', 4, 3, 3, 2],
        ['soreness', 2, 3, 3, 2],
      ]);
  });
});

// ── Golden file for the simulation lane (research/sim/ppbf_sim/day_windows.py) ──
// The queries above have no pure half a unit suite could run, so their answers on made-up records
// are written here, by the real SQL, and the Python copy is held to them. Regenerate after a
// deliberate change to a query:
//   PPBF_WRITE_GOLDEN=1 npm run test:migrations:wellness-trend
// then run `python3 -m pytest research/sim` and commit both.
const GOLDEN_FILE = path.resolve(__dirname, '../../../../../research/sim/golden/wellness_windows.json');
const FAKE_ATHLETES = ['FAKE-A1', 'FAKE-A2', 'FAKE-A3'];

/** The gym day at `asOf`, by the server, and a day `n` before it. */
async function goldenDays(asOf: string) {
  const { rows: [row] } = await client.query<{ day: string }>(
    `select ($1::timestamptz at time zone 'America/New_York')::date::text as day`, [asOf],
  );
  const base = Date.parse(`${row.day}T00:00:00Z`);
  return { gymToday: row.day, before: (n: number) => new Date(base - n * 86_400_000).toISOString().slice(0, 10) };
}

async function addFakeAthletes() {
  for (const athleteId of FAKE_ATHLETES) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, $2, '2000-01-01', '75', 'active', 'contact', true, $3, now(), now())`,
      [ORG_ID, athleteId, COACH_ID],
    );
  }
}

async function expectGolden(cases: readonly unknown[], sources: readonly string[], generatedBy: string) {
  const text = `${JSON.stringify({
    schema: 1,
    sources,
    generatedBy,
    note: 'Synthetic parity fixtures: made-up records read by the real SQL. No value is a ratified threshold.',
    tolerance: { relative: 0, absolute: 0 },
    cases,
  }, null, 1)}\n`;
  const committed = await fs.readFile(GOLDEN_FILE, 'utf8').then((file) => file.replace(/\r\n/g, '\n'), () => '');
  // Read before anything is written, and never written in CI, as readersGolden.test.ts does.
  if (process.env.PPBF_WRITE_GOLDEN === '1' && !process.env.CI) {
    await fs.writeFile(GOLDEN_FILE, text);
    return;
  }
  expect(committed).toBe(text);
}

// Noon; a gym evening already tomorrow in UTC; and each side of midnight around both clock changes.
const GOLDEN_INSTANTS = [
  ['noon', '2025-01-15T17:00:00.000Z'],
  ['evening', '2025-01-16T03:30:00.000Z'],
  ['before-spring-midnight', '2025-03-09T04:59:59.999Z'],
  ['spring-midnight', '2025-03-09T05:00:00.000Z'],
  ['before-first-summer-midnight', '2025-03-10T03:59:59.999Z'],
  ['first-summer-midnight', '2025-03-10T04:00:00.000Z'],
  ['before-autumn-midnight', '2025-11-02T03:59:59.999Z'],
  ['autumn-midnight', '2025-11-02T04:00:00.000Z'],
  ['before-first-winter-midnight', '2025-11-03T04:59:59.999Z'],
  ['first-winter-midnight', '2025-11-03T05:00:00.000Z'],
  // Another year: the clock changes on March 14 and November 7, not on 2025's dates.
  ['winter-in-2027', '2027-03-12T04:30:00.000Z'],
  ['summer-in-2027', '2027-11-05T04:30:00.000Z'],
] as const;

interface FakeCheckIn { athlete_id: string; date: string; energy: number | null; soreness: number | null }
type CheckInSpec = readonly [athlete: number, daysBack: number, energy: number | null, soreness: number | null];

// Every day from tomorrow to 36 days back, so each window edge has a value of its own beside it.
const EVERY_DAY: CheckInSpec[] = Array.from({ length: 38 }, (_, i) => [0, i - 1, (i % 5) + 1, ((i * 3) % 5) + 1]);
const WELLNESS_CASES: { id: string; covers: string; asOf: string; ask: number[]; checkIns: CheckInSpec[] }[] = [
  ...GOLDEN_INSTANTS.map(([name, asOf]) => ({
    id: `every-day-${name}`, covers: 'the 7-day and 28-day edges, future and day 35 left out', asOf, ask: [0], checkIns: EVERY_DAY,
  })),
  {
    id: 'averages-to-the-last-bit', covers: 'averages that sum / count gets wrong in the last digit (9 answers adding to 11, and longer ones)',
    asOf: GOLDEN_INSTANTS[0][1], ask: [0, 1, 2],
    checkIns: [
      ...Array.from({ length: 9 }, (_, i): CheckInSpec => [0, 7 + i, i < 2 ? 2 : 1, i < 7 ? 1 : 3]),
      ...Array.from({ length: 23 }, (_, i): CheckInSpec => [1, 7 + i, (i % 5) + 1, i < 3 ? 5 : 2]),
      ...Array.from({ length: 28 }, (_, i): CheckInSpec => [2, 7 + i, i < 11 ? 4 : 1, (i % 3) + 1]),
    ],
  },
  {
    id: 'averages-round-half-up', covers: 'the 16th decimal rounds up, not down: 3 answers adding to 5, 9 adding to 32, 6 adding to 7 and to 10',
    asOf: GOLDEN_INSTANTS[0][1], ask: [0, 1],
    checkIns: [
      [0, 0, 1, 1], [0, 1, 2, 2], [0, 2, 2, 2],
      ...Array.from({ length: 9 }, (_, i): CheckInSpec => [0, 7 + i, i < 5 ? 4 : 3, 1]),
      ...Array.from({ length: 6 }, (_, i): CheckInSpec => [1, i, i < 1 ? 2 : 1, i < 4 ? 2 : 1]),
    ],
  },
  {
    id: 'skipped-answers', covers: 'a skipped answer is in neither average, count nor newest day, item by item',
    asOf: GOLDEN_INSTANTS[0][1], ask: [0],
    checkIns: [[0, 0, null, 2], [0, 1, 4, null], [0, 2, 3, 5], [0, 6, 3, 5], [0, 8, null, 1], [0, 9, 5, null], [0, 34, 1, null]],
  },
  {
    id: 'all-skipped', covers: 'check-ins with no answer still give a row, with no average',
    asOf: GOLDEN_INSTANTS[0][1], ask: [0], checkIns: [[0, 1, null, null], [0, 10, null, null]],
  },
  {
    id: 'one-side-only', covers: 'recent answers only for one athlete, prior only for another',
    asOf: GOLDEN_INSTANTS[0][1], ask: [0, 1], checkIns: [[0, 0, 2, 4], [0, 6, 3, 3], [1, 7, 4, 2], [1, 34, 5, 1]],
  },
  {
    id: 'outside-only', covers: 'an athlete whose check-ins are all outside the 35 days has no row',
    asOf: GOLDEN_INSTANTS[0][1], ask: [0, 1], checkIns: [[0, -1, 1, 5], [0, 35, 1, 5], [1, 3, 4, 2]],
  },
  {
    id: 'only-those-asked', covers: 'an athlete not asked for is left out, and one with no records has no row',
    asOf: GOLDEN_INSTANTS[0][1], ask: [0, 2], checkIns: [[0, 1, 4, 2], [1, 1, 1, 5]],
  },
];

test('the committed golden file holds what getWellnessWindows answers', async () => {
  await addFakeAthletes();
  const cases = [];
  for (const spec of WELLNESS_CASES) {
    const { gymToday, before } = await goldenDays(spec.asOf);
    const checkIns: FakeCheckIn[] = spec.checkIns.map(([athlete, back, energy, soreness]) => (
      { athlete_id: FAKE_ATHLETES[athlete], date: before(back), energy, soreness }));
    const ask = spec.ask.map((athlete) => FAKE_ATHLETES[athlete]);
    await client.query('begin');
    for (const { athlete_id: athleteId, ...row } of checkIns) await addCheckIn({ athleteId, ...row });
    const windows = await getWellnessWindows(ORG_ID, ask, new Date(spec.asOf));
    await client.query('rollback');
    windows.sort((left, right) => ask.indexOf(left.athlete_id) - ask.indexOf(right.athlete_id));
    cases.push({ id: spec.id, covers: spec.covers, asOf: spec.asOf, gymToday, ask, checkIns, windows });
  }
  await expectGolden(cases, ['apps/web/src/server/pilot/wellnessTrend.ts'], 'apps/web/src/server/pilot/wellnessTrend.pg.test.ts');
});
