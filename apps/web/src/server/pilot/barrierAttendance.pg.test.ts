// Real PostgreSQL-backed test for barrierAttendance.ts (lane BARRIER-1a,
// CAP-AD-006; OVERWATCH: GO on #2518). './db' is mocked to route into the
// embedded server, so the module's real SQL runs against
// pilot.attendance_reconciled, pilot.athletes, pilot.coach_observations and the
// staff-membership check, built by the full schema.
//
// What it pins: the caller's gym only (an athlete id shared with another gym
// does not cross); deleted athletes out; a report counts in the quarter of its
// gym-local filing day; only the two barrier note types count; excused days,
// days outside the quarter, and reported athletes with no present or absent day
// are left out; a kind under the minimum group shows nothing for either group;
// and no staff membership here means nothing is read.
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
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows[0] ?? null;
  }),
}));

import type { ActorIdentity } from './access';
import { getBarrierAttendance, parseCompletePastQuarter } from './barrierAttendance';
import type { PilotRole } from './contracts';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-barrier-attendance-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const DATABASE_NAME = 'ppbf_test_barrier_attendance';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let client: Client;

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

function actor(organizationId: string, accountId: string, role: PilotRole): ActorIdentity {
  return { organizationId, accountId, role, athleteId: null };
}

interface Gym {
  organizationId: string;
  coach: ActorIdentity;
  admin: ActorIdentity;
  exCoach: ActorIdentity;
  parentAccountId: string;
}

/** A gym: a coach and an organization admin with active memberships, a coach whose membership ended, and a guardian account. */
async function newGym(organizationId: string): Promise<Gym> {
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [organizationId],
  );
  const accounts: Array<[string, PilotRole, boolean | null]> = [
    [`coach@${organizationId}`, 'coach', true],
    [`admin@${organizationId}`, 'organization_admin', true],
    [`excoach@${organizationId}`, 'coach', false],
    [`parent@${organizationId}`, 'parent', null],
  ];
  for (const [accountId, role, active] of accounts) {
    await client.query(`insert into pilot.accounts (account_id, role, organization_id) values ($1, $2, $3)`, [
      accountId, role, organizationId,
    ]);
    if (active !== null) {
      await client.query(
        `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, $4)`,
        [accountId, organizationId, role, active],
      );
    }
  }
  return {
    organizationId,
    coach: actor(organizationId, accounts[0][0], 'coach'),
    admin: actor(organizationId, accounts[1][0], 'organization_admin'),
    exCoach: actor(organizationId, accounts[2][0], 'coach'),
    parentAccountId: accounts[3][0],
  };
}

async function addAthlete(gym: Gym, athleteId: string, { active = true, deleted = false } = {}) {
  await client.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
        coach_id, created_at, updated_at, deleted_at)
     values ($1, $2, $2, '2012-01-01', '100', 'active', 'contact', $3, $4, now(), now(), $5)`,
    [gym.organizationId, athleteId, active, gym.coach.accountId, deleted ? new Date() : null],
  );
}

/** Days in the legacy register (rank 3 of the reconciled view), one per day. */
async function registerDays(gym: Gym, athleteId: string, days: string[], status: 'present' | 'absent' | 'excused') {
  for (const day of days) {
    await client.query(
      `insert into pilot.attendance (organization_id, attendance_id, athlete_id, attendance_date, status)
       values ($1, gen_random_uuid(), $2, $3::date, $4)`,
      [gym.organizationId, athleteId, day, status],
    );
  }
}

/** A guardian's note of `noteType`, filed at `gymLocal` (YYYY-MM-DD HH:MM, gym time). */
async function note(gym: Gym, athleteId: string, noteType: string, gymLocal: string) {
  await client.query(
    `insert into pilot.coach_observations
       (organization_id, note_id, athlete_id, coach_account_id, author_role, note_type, note_text, created_at)
     values ($1, gen_random_uuid(), $2, $3, 'parent', $4, 'synthetic text', $5::timestamp at time zone 'America/New_York')`,
    [gym.organizationId, athleteId, gym.parentAccountId, noteType, gymLocal],
  );
}

const Q3 = parseCompletePastQuarter('2026-Q3', '2026-12-09')!;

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

describe('getBarrierAttendance on a real database', () => {
  test('who is counted, in which group, and what each group shows', async () => {
    const gym = await newGym('org-barrier-main');
    const other = await newGym('org-barrier-other');

    // Five home-barrier reporters in Q3: two present days and one absent each,
    // and an excused day and a day after the quarter that count for nothing.
    for (let i = 1; i <= 5; i += 1) {
      const id = `rep-${i}`;
      await addAthlete(gym, id);
      await registerDays(gym, id, ['2026-07-06', '2026-08-03'], 'present');
      await registerDays(gym, id, ['2026-09-07'], 'absent');
      await registerDays(gym, id, ['2026-08-10'], 'excused');
      await registerDays(gym, id, ['2026-10-01'], 'absent');
      // The last one is filed at 23:30 on the quarter's last day, gym time (03:30 UTC the next day): still Q3.
      await note(gym, id, 'home_barrier', i === 5 ? '2026-09-30 23:30' : '2026-08-15 10:00');
    }
    // A second report from the same family does not count them twice.
    await note(gym, 'rep-1', 'home_barrier', '2026-09-01 10:00');

    // Six who reported nothing, three present days each; one of them has a
    // parent message in Q3, which is not a barrier.
    for (let i = 1; i <= 6; i += 1) {
      const id = `none-${i}`;
      await addAthlete(gym, id);
      await registerDays(gym, id, ['2026-07-07', '2026-07-14', '2026-07-21'], 'present');
    }
    await note(gym, 'none-1', 'parent_message', '2026-08-01 10:00');

    // Filed at 23:30 on the day before the quarter, gym time (03:30 UTC on its first day): Q2, so not reported in Q3.
    await addAthlete(gym, 'early');
    await registerDays(gym, 'early', ['2026-07-08', '2026-07-15', '2026-07-22'], 'present');
    await note(gym, 'early', 'home_barrier', '2026-06-30 23:30');

    // Reported in Q3 but no present or absent day in Q3 (excused only): in neither group.
    await addAthlete(gym, 'excused-only');
    await registerDays(gym, 'excused-only', ['2026-07-09'], 'excused');
    await note(gym, 'excused-only', 'home_barrier', '2026-07-09 10:00');

    // A deleted athlete, reported and marked: not counted anywhere.
    await addAthlete(gym, 'gone', { deleted: true });
    await registerDays(gym, 'gone', ['2026-07-06'], 'absent');
    await note(gym, 'gone', 'home_barrier', '2026-07-06 10:00');

    // An inactive (not deleted) athlete still counts for a past quarter.
    await addAthlete(gym, 'inactive', { active: false });
    await registerDays(gym, 'inactive', ['2026-07-10', '2026-07-17', '2026-07-24'], 'present');

    // A staff note carrying a barrier type is not a family's report: 'none-4' stays not-reported.
    await client.query(
      `insert into pilot.coach_observations
         (organization_id, note_id, athlete_id, coach_account_id, author_role, note_type, note_text, created_at)
       values ($1, gen_random_uuid(), 'none-4', $2, 'coach', 'home_barrier', 'synthetic text', '2026-08-01 10:00-04')`,
      [gym.organizationId, gym.coach.accountId],
    );
    // A row with no recorded author role (written before the column existed) counts, as in the coach's inbox:
    // 'rep-2' is already a reporter, so this changes nothing but must not be dropped or doubled.
    await client.query(
      `insert into pilot.coach_observations
         (organization_id, note_id, athlete_id, coach_account_id, author_role, note_type, note_text, created_at)
       values ($1, gen_random_uuid(), 'rep-2', $2, null, 'home_barrier', 'synthetic text', '2026-08-02 10:00-04')`,
      [gym.organizationId, gym.parentAccountId],
    );

    // One transport reporter: under the minimum group.
    await note(gym, 'none-2', 'transportation_barrier', '2026-08-20 10:00');

    // The other gym: the same athlete ids, reported and absent. Nothing crosses.
    for (let i = 1; i <= 6; i += 1) {
      await addAthlete(other, `rep-${i}`);
      await registerDays(other, `rep-${i}`, ['2026-07-06', '2026-07-13'], 'absent');
      await note(other, `rep-${i}`, 'home_barrier', '2026-07-06 10:00');
    }
    // And a report in the other gym on an id that reported nothing here: it stays there.
    await addAthlete(other, 'none-3');
    await note(other, 'none-3', 'home_barrier', '2026-07-06 10:00');
    await note(other, 'none-3', 'transportation_barrier', '2026-07-06 10:00');

    for (const reader of [gym.coach, gym.admin]) {
      const answer = await getBarrierAttendance(reader, Q3);
      expect(answer).toEqual({
        scope: 'organization_aggregate',
        quarter: '2026-Q3',
        from: '2026-07-01',
        to: '2026-09-30',
        minimum_group_size: 5,
        time_zone: 'America/New_York',
        kinds: [
          {
            kind: 'home_barrier',
            status: 'available',
            // 5 athletes, 10 present and 5 absent days.
            reported: { athletes: 5, days_present_per_athlete: 2, present_share: 0.67 },
            // 6 + 'early' + 'inactive' = 8 athletes, 24 present days, none absent.
            not_reported: { athletes: 8, days_present_per_athlete: 3, present_share: 1 },
          },
          { kind: 'transportation_barrier', status: 'insufficient_data', reported: null, not_reported: null },
        ],
      });
      expect(JSON.stringify(answer)).not.toMatch(/rep-|none-|early|inactive|gone|synthetic/);
    }

    // The other gym, read by its own coach: six reporters, nobody else, so the
    // empty not-reported group holds both back.
    const otherAnswer = await getBarrierAttendance(other.coach, Q3);
    expect(otherAnswer.kinds[0]).toEqual({ kind: 'home_barrier', status: 'insufficient_data', reported: null, not_reported: null });
  });

  test('one reporter fewer than five holds back both groups', async () => {
    const gym = await newGym('org-barrier-four');
    for (let i = 1; i <= 10; i += 1) {
      await addAthlete(gym, `a-${i}`);
      await registerDays(gym, `a-${i}`, ['2026-07-06'], 'present');
      if (i <= 4) await note(gym, `a-${i}`, 'home_barrier', '2026-07-06 10:00');
    }
    const answer = await getBarrierAttendance(gym.coach, Q3);
    expect(answer.kinds[0]).toEqual({ kind: 'home_barrier', status: 'insufficient_data', reported: null, not_reported: null });

    await note(gym, 'a-5', 'home_barrier', '2026-07-07 10:00');
    const five = await getBarrierAttendance(gym.coach, Q3);
    expect(five.kinds[0]).toMatchObject({ status: 'available', reported: { athletes: 5 }, not_reported: { athletes: 5 } });
  });

  test('a quarter with no register marks is unavailable, not zero', async () => {
    const gym = await newGym('org-barrier-empty');
    await addAthlete(gym, 'only');
    await note(gym, 'only', 'home_barrier', '2026-07-06 10:00');
    const answer = await getBarrierAttendance(gym.coach, Q3);
    expect(answer.kinds.map((kind) => kind.status)).toEqual(['unavailable', 'unavailable']);
  });

  test('without an active staff membership in this gym, nothing is read', async () => {
    const gym = await newGym('org-barrier-gate');
    await expect(getBarrierAttendance(gym.exCoach, Q3)).rejects.toThrow(/^Forbidden/);
    await expect(getBarrierAttendance(actor(gym.organizationId, gym.parentAccountId, 'parent'), Q3)).rejects.toThrow(/^Forbidden/);
    // A coach of another gym, claiming this one.
    await expect(getBarrierAttendance(actor(gym.organizationId, 'coach@org-barrier-other', 'coach'), Q3)).rejects.toThrow(/^Forbidden/);
  });
});
