// Real PostgreSQL-backed test: cancelling a class is a soft cancel (#1536,
// F-059). "History, registrations and attendance kept" is a property of the
// UPDATE cancelSchedulerClass runs, and "a registration racing a cancel cannot
// land" is a property of the row lock registerForClassTransactionally takes,
// so only a real database can say whether either holds.
//
// Spins up the same disposable, local-only embedded Postgres the other pg
// suites use. It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

let activeClient: Client | null = null;

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows[0] ?? null;
  }),
  // A real BEGIN/COMMIT, as schedulerMembershipFlag.pg.test.ts does, so the
  // registration runs under the same row lock it takes in production.
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const client = activeClient;
    await client.query('BEGIN');
    try {
      const result = await fn({ query: (text: string, values: unknown[]) => client.query(text, values) });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }
  }),
}));

// The roster export and the scheduler route read their principal from here;
// the rest stays real.
jest.mock('./http', () => ({
  ...jest.requireActual('./http'),
  requireMicrosoftAuthenticatedPrincipal: jest.fn(),
  requirePrincipal: jest.fn(),
}));

import { GET as exportRosterGET } from '@/app/api/pilot/admin/export/roster/route';
import { GET as schedulerGET, POST as schedulerPOST } from '@/app/api/pilot/scheduler/route';

import { getClassAttendanceRoster, getOrganizationAttendanceSummary, getWeeklyAttendanceTrend } from './attendanceReporting';
import { writePilotAuditEvent } from './audit';
import { requireMicrosoftAuthenticatedPrincipal, requirePrincipal } from './http';
import { classCancelRefusal, coverTakenAtMs } from './schedulerCancelRule';
import {
  approveCoachingRequestWithSession,
  cancelSchedulerClass,
  cancelSchedulerRegistration,
  COACHING_REQUEST_WITHDRAW_SQL,
  getSchedulerClassById,
  listCoachDisplayNames,
  listLatestClassCoverAudits,
  registerForClassTransactionally,
  restoreSchedulerClass,
  markSchedulerRegistrationReviewed,
  setSchedulerClassCover,
  upsertSchedulerAttendance,
} from './schedulerDb';
import { loadPublicWallBoard, loadWallBoard } from './wallDisplayDb';

jest.setTimeout(180_000);

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-cancel-class-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const ORG_ID = 'org-cancel-class';
const COACH_ID = 'acct-coach-1';
const ADMIN_ID = 'acct-admin-1';
const ATHLETE_ACCOUNT_ID = 'acct-athlete-1';
const PARENT_ACCOUNT_ID = 'acct-parent-1';
const ATHLETE_ID = 'ATH-CANCEL-1';
const OTHER_ATHLETE_ID = 'ATH-CANCEL-2';
const CLASS_ID = 'class-1';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;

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
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, $1, 'active') on conflict do nothing`,
    [ORG_ID],
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'coach', $5, 'microsoft'),
            ($2, 'organization_admin', $5, 'microsoft'),
            ($3, 'athlete', $5, 'microsoft'),
            ($4, 'parent', $5, 'microsoft')`,
    [COACH_ID, ADMIN_ID, ATHLETE_ACCOUNT_ID, PARENT_ACCOUNT_ID, ORG_ID],
  );
  await client.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
     select account_id, organization_id, role, active_flag from pilot.accounts where organization_id = $1
     on conflict do nothing`,
    [ORG_ID],
  );
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Cancel Class Athlete', '2011-05-06', 'fly', 'active', 'contact', true, $3, now(), now()),
            ($1, $4, 'Second Athlete', '2012-03-04', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [ORG_ID, ATHLETE_ID, COACH_ID, OTHER_ATHLETE_ID],
  );
  await client.query(
    `insert into pilot.scheduler_classes (organization_id, class_id, title, start_at, end_at, location, capacity, scheduled_by_account_id, coach_account_id, status)
     values ($1, $2, 'Youth Boxing', now() + interval '1 day', now() + interval '1 day 1 hour', 'Main Floor', 10, $3, $3, 'open')`,
    [ORG_ID, CLASS_ID, COACH_ID],
  );
  activeClient = client;
  return client;
}

beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => { stderrOutput += chunk.toString(); });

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

  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = fullSchema.applyFullSchema as typeof applyFullSchema;
});

afterEach(() => { activeClient = null; });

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

async function registration(athleteId: string) {
  const now = new Date().toISOString();
  return registerForClassTransactionally(ORG_ID, CLASS_ID, athleteId, {
    registration_id: `reg-${athleteId}`,
    class_id: CLASS_ID,
    athlete_id: athleteId,
    requested_by_role: 'coach',
    requested_by_account_id: COACH_ID,
    parent_reviewed: false,
    created_at: now,
    updated_at: now,
  });
}

/** Every row the class owns, as stored: what a soft cancel must leave alone. */
async function classHistory(client: Client) {
  const registrations = await client.query(
    `select * from pilot.scheduler_registrations where organization_id = $1 and class_id = $2 order by registration_id`,
    [ORG_ID, CLASS_ID],
  );
  const attendance = await client.query(
    `select * from pilot.scheduler_attendance where organization_id = $1 and class_id = $2 order by athlete_id`,
    [ORG_ID, CLASS_ID],
  );
  return { registrations: registrations.rows, attendance: attendance.rows };
}

async function classRow(client: Client) {
  const result = await client.query(
    `select title, start_at, end_at, location, capacity, scheduled_by_account_id, coach_account_id,
            covering_coach_account_id, status, created_at, updated_at
     from pilot.scheduler_classes where organization_id = $1 and class_id = $2`,
    [ORG_ID, CLASS_ID],
  );
  return result.rows[0] as Record<string, unknown>;
}

describe('cancelling a class is a soft cancel', () => {
  test('the status reads cancelled; registrations and attendance are byte-identical', async () => {
    const client = await freshDatabase('cc_soft');
    try {
      expect((await registration(ATHLETE_ID)).outcome).toBe('registered');
      expect((await registration(OTHER_ATHLETE_ID)).outcome).toBe('registered');
      const now = new Date().toISOString();
      await upsertSchedulerAttendance(ORG_ID, {
        attendance_id: 'att-1',
        class_id: CLASS_ID,
        athlete_id: ATHLETE_ID,
        status: 'excused',
        method: 'coach_override',
        checked_in_by_role: 'coach',
        checked_in_by_account_id: COACH_ID,
        note: 'Told us ahead of time.',
        checked_in_at: now,
        updated_at: now,
      });
      const historyBefore = await classHistory(client);
      const classBefore = await classRow(client);

      expect(await cancelSchedulerClass(ORG_ID, CLASS_ID, '2030-01-01T00:00:00.000Z')).toBe(true);

      expect(await classHistory(client)).toEqual(historyBefore);
      const classAfter = await classRow(client);
      expect(classAfter.status).toBe('cancelled');
      // Only the status and its timestamp change; the class is still the class.
      expect({ ...classAfter, status: classBefore.status, updated_at: classBefore.updated_at }).toEqual(classBefore);
      expect(new Date(classAfter.updated_at as string).toISOString()).toBe('2030-01-01T00:00:00.000Z');
    } finally {
      await client.end();
    }
  });

  test('a second cancel writes nothing and says so', async () => {
    const client = await freshDatabase('cc_twice');
    try {
      expect(await cancelSchedulerClass(ORG_ID, CLASS_ID, '2030-01-01T00:00:00.000Z')).toBe(true);
      const after = await classRow(client);

      expect(await cancelSchedulerClass(ORG_ID, CLASS_ID, '2031-01-01T00:00:00.000Z')).toBe(false);
      expect(await classRow(client)).toEqual(after);
    } finally {
      await client.end();
    }
  });

  test('the update itself refuses a class whose start has passed (#1595: a cancel racing the start)', async () => {
    const client = await freshDatabase('cc_started');
    try {
      await client.query(
        `update pilot.scheduler_classes set start_at = now() - interval '1 minute' where organization_id = $1 and class_id = $2`,
        [ORG_ID, CLASS_ID],
      );
      const before = await classRow(client);

      expect(await cancelSchedulerClass(ORG_ID, CLASS_ID, new Date().toISOString())).toBe(false);
      expect(await classRow(client)).toEqual(before);
    } finally {
      await client.end();
    }
  });

  test("another gym's id cancels nothing", async () => {
    const client = await freshDatabase('cc_other_org');
    try {
      expect(await cancelSchedulerClass('org-someone-else', CLASS_ID, '2030-01-01T00:00:00.000Z')).toBe(false);
      expect((await classRow(client)).status).toBe('open');
    } finally {
      await client.end();
    }
  });
});

describe('a cancelled class takes no registration', () => {
  test('registering is refused as class_cancelled and inserts nothing', async () => {
    const client = await freshDatabase('cc_register');
    try {
      await cancelSchedulerClass(ORG_ID, CLASS_ID, new Date().toISOString());
      const before = await classHistory(client);

      expect(await registration(ATHLETE_ID)).toEqual({ outcome: 'class_cancelled' });
      expect(await classHistory(client)).toEqual(before);
      // And the class is not flipped back to open or full by the attempt.
      expect((await classRow(client)).status).toBe('cancelled');
    } finally {
      await client.end();
    }
  });

  test('a class that is full still cancels, and stays cancelled', async () => {
    const client = await freshDatabase('cc_full');
    try {
      await client.query(`update pilot.scheduler_classes set capacity = 1 where organization_id = $1 and class_id = $2`, [ORG_ID, CLASS_ID]);
      expect((await registration(ATHLETE_ID)).outcome).toBe('registered');
      expect((await classRow(client)).status).toBe('full');

      expect(await cancelSchedulerClass(ORG_ID, CLASS_ID, new Date().toISOString())).toBe(true);
      expect(await registration(OTHER_ATHLETE_ID)).toEqual({ outcome: 'class_cancelled' });
      expect((await classRow(client)).status).toBe('cancelled');
    } finally {
      await client.end();
    }
  });
});

// #1595: how long a cover has been held is read from the cover_class audit
// row (falling back to the class's updated_at). The query reads jsonb and
// timestamps as text, so only a real database can say it picks the newest
// cover row per class, in this gym only, and that the rule can read what it
// returns.
describe('how long a cover has been held (#1595)', () => {
  const OTHER_ORG = 'org-cancel-class-other';
  const COVER_A = 'acct-cover-a';
  const COVER_B = 'acct-cover-b';

  const event = (organizationId: string, classId: string, action: string, cover: string | null) => ({
    event_type: 'update' as const,
    actor_account_id: cover,
    actor_role: 'coach' as const,
    organization_id: organizationId,
    entity_type: 'scheduler_class',
    entity_id: classId,
    details: { action, class_id: classId, covering_coach_account_id: cover },
    shadow_mirror: false,
  });
  async function audit(organizationId: string, classId: string, action: string, cover: string | null) {
    await writePilotAuditEvent(event(organizationId, classId, action, cover));
  }
  const cover = (coach: string) =>
    setSchedulerClassCover(ORG_ID, CLASS_ID, coach, new Date().toISOString(), event(ORG_ID, CLASS_ID, 'cover_class', coach));
  const coverAuditCount = async (client: Client) =>
    Number((await client.query(
      `select count(*) from pilot.audit_events where organization_id = $1 and entity_id = $2 and details->>'action' = 'cover_class'`,
      [ORG_ID, CLASS_ID],
    )).rows[0].count);

  test('the newest cover_class row per class, in this gym only', async () => {
    const client = await freshDatabase('cc_cover_audit');
    try {
      await client.query(
        `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
        [OTHER_ORG],
      );
      await audit(ORG_ID, CLASS_ID, 'cover_class', COVER_A);
      await audit(ORG_ID, CLASS_ID, 'cover_class', COVER_B);
      await audit(ORG_ID, CLASS_ID, 'cancel_class', null);
      await audit(ORG_ID, 'class-2', 'cover_class', COVER_A);
      await audit(OTHER_ORG, CLASS_ID, 'cover_class', 'acct-elsewhere');

      const latest = await listLatestClassCoverAudits(ORG_ID, [CLASS_ID, 'class-2', 'class-none']);

      expect([...latest.keys()].sort()).toEqual([CLASS_ID, 'class-2']);
      expect(latest.get(CLASS_ID)?.covering_coach_account_id).toBe(COVER_B);
      expect(latest.get('class-2')?.covering_coach_account_id).toBe(COVER_A);
      expect(Number.isFinite(Date.parse(latest.get(CLASS_ID)!.created_at))).toBe(true);
      expect(await listLatestClassCoverAudits(ORG_ID, [])).toEqual(new Map());
    } finally {
      await client.end();
    }
  });

  test('a cover just taken cannot cancel; the same cover an hour and more later can', async () => {
    const client = await freshDatabase('cc_cover_age');
    try {
      await cover(COVER_A);
      expect(await coverAuditCount(client)).toBe(1);
      const actor = { accountId: COVER_A, isOffice: false, isCoach: true };

      const decide = async () => {
        const classItem = (await getSchedulerClassById(ORG_ID, CLASS_ID))!;
        const audits = await listLatestClassCoverAudits(ORG_ID, [CLASS_ID]);
        return classCancelRefusal(actor, classItem, coverTakenAtMs(classItem, audits.get(CLASS_ID) ?? null), Date.now());
      };

      expect(await decide()).toBe('cover_too_recent');

      await client.query(
        `update pilot.audit_events set created_at = now() - interval '61 minutes'
         where organization_id = $1 and entity_id = $2`,
        [ORG_ID, CLASS_ID],
      );
      await client.query(
        `update pilot.scheduler_classes set updated_at = now() - interval '61 minutes'
         where organization_id = $1 and class_id = $2`,
        [ORG_ID, CLASS_ID],
      );
      expect(await decide()).toBeNull();

      // Re-covered just now by the same coach, with the old matching row still there
      // (Codex P2): the re-cover writes its own row, so the hour starts again.
      await cover(COVER_A);
      expect(await coverAuditCount(client)).toBe(2);
      expect(await decide()).toBe('cover_too_recent');

      // A cover from before #1595 with no audit row: an old updated_at stands in.
      await client.query(`delete from pilot.audit_events where organization_id = $1`, [ORG_ID]);
      await client.query(
        `update pilot.scheduler_classes set updated_at = now() - interval '61 minutes'
         where organization_id = $1 and class_id = $2`,
        [ORG_ID, CLASS_ID],
      );
      expect(await decide()).toBeNull();
    } finally {
      await client.end();
    }
  });

  test('a cover lands only with its audit row: a failed audit insert rolls the cover back', async () => {
    const client = await freshDatabase('cc_cover_tx');
    try {
      const before = await classRow(client);
      // An audit row naming a gym that does not exist fails its foreign key.
      await expect(setSchedulerClassCover(
        ORG_ID, CLASS_ID, COVER_A, new Date().toISOString(), event('org-does-not-exist', CLASS_ID, 'cover_class', COVER_A),
      )).rejects.toThrow();
      expect(await classRow(client)).toEqual(before);
      expect(await coverAuditCount(client)).toBe(0);
    } finally {
      await client.end();
    }
  });

  test('a cancel allowed only by the cover does not land once the cover has passed to someone else', async () => {
    const client = await freshDatabase('cc_cover_moved');
    try {
      await cover(COVER_B);
      const before = await classRow(client);

      expect(await cancelSchedulerClass(ORG_ID, CLASS_ID, new Date().toISOString(), COVER_A)).toBe(false);
      expect(await classRow(client)).toEqual(before);

      expect(await cancelSchedulerClass(ORG_ID, CLASS_ID, new Date().toISOString(), COVER_B)).toBe(true);
      expect((await classRow(client)).status).toBe('cancelled');
    } finally {
      await client.end();
    }
  });
});

/* LANE LC (Jason, 2026-10-22: "then classes need to be able to be canceled").
   The office cancels a class after it has run; a coach still cannot. Its
   attendance then stops counting in every reader changed for it, and nothing
   is deleted. Two classes eight days ago at 22:00 UTC (the evening in the
   gym, so the start and its marks share a gym day): A, which the office
   cancels after it ran, and B, which stays. The athlete was marked present in
   A and absent in B; a second athlete present in B is the control that a
   count still counts. */
describe('the office cancels a class after it has run; its marks stop counting and stay (lane LC)', () => {
  const START = (() => {
    const at = new Date(Date.now() - 8 * 86_400_000);
    at.setUTCHours(22, 0, 0, 0);
    return at;
  })();
  const WALL_NOW = new Date(START.getTime() + 30 * 60_000);

  async function seedRanClasses(client: Client) {
    await client.query(
      `insert into pilot.scheduler_classes (organization_id, class_id, title, start_at, end_at, location, capacity, scheduled_by_account_id, coach_account_id, status)
       values ($1, 'class-a', 'Called Off After', $2, $3, 'Main Floor', 10, $4, $4, 'open'),
              ($1, 'class-b', 'Held', $2, $3, 'Main Floor', 10, $4, $4, 'open')`,
      [ORG_ID, START.toISOString(), new Date(START.getTime() + 3_600_000).toISOString(), COACH_ID],
    );
    await client.query(
      `insert into pilot.scheduler_registrations (organization_id, registration_id, class_id, athlete_id, requested_by_role, requested_by_account_id, status)
       values ($1, 'reg-a', 'class-a', $2, 'coach', $4, 'registered'),
              ($1, 'reg-b', 'class-b', $2, 'coach', $4, 'registered'),
              ($1, 'reg-b2', 'class-b', $3, 'coach', $4, 'registered')`,
      [ORG_ID, ATHLETE_ID, OTHER_ATHLETE_ID, COACH_ID],
    );
    await client.query(
      `insert into pilot.scheduler_attendance (organization_id, attendance_id, class_id, athlete_id, status, method, checked_in_by_role, checked_in_by_account_id, checked_in_at)
       values ($1, 'att-a', 'class-a', $2, 'present', 'coach_override', 'coach', $4, $5),
              ($1, 'att-b', 'class-b', $2, 'absent', 'coach_override', 'coach', $4, $5),
              ($1, 'att-b2', 'class-b', $3, 'present', 'coach_override', 'coach', $4, $5)`,
      [ORG_ID, ATHLETE_ID, OTHER_ATHLETE_ID, COACH_ID, new Date(START.getTime() + 10 * 60_000).toISOString()],
    );
  }

  const allRows = async (client: Client, table: 'scheduler_attendance' | 'scheduler_registrations', key: string) =>
    (await client.query(`select * from pilot.${table} where organization_id = $1 order by ${key}`, [ORG_ID])).rows;

  /** What every changed reader says about the two classes. */
  async function readers() {
    const summary = await getOrganizationAttendanceSummary(ORG_ID);
    const trend = await getWeeklyAttendanceTrend(ORG_ID);
    const publicBoard = await loadPublicWallBoard({ organizationId: ORG_ID, now: WALL_NOW, timeZone: 'America/New_York' });
    const pairedBoard = await loadWallBoard({ organizationId: ORG_ID, mode: 'initials', now: WALL_NOW, timeZone: 'America/New_York' });
    (requireMicrosoftAuthenticatedPrincipal as jest.Mock).mockResolvedValue({
      accountId: ADMIN_ID, role: 'organization_admin', organizationId: ORG_ID, athleteId: null, sessionToken: 'token', authProvider: 'microsoft',
    });
    const response = await exportRosterGET(new NextRequest('http://localhost/api/pilot/admin/export/roster'));
    expect(response.status).toBe(200);
    // Every roster cell is quoted; the seeded values hold no quote or comma.
    const [header, ...lines] = (await response.text()).replace(/^\uFEFF/, '').trim().split('\r\n')
      .map((line) => [...line.matchAll(/"([^"]*)"/g)].map((cell) => cell[1]));
    const rateAt = header.indexOf('Attendance rate');
    const athlete = summary.find((row) => row.athlete_id === ATHLETE_ID);
    const perClass = (sessions: readonly { key: string; on_floor: number }[]) =>
      Object.fromEntries(sessions.map((session) => [session.key, session.on_floor]));
    return {
      summary: { present: athlete?.present_count, absent: athlete?.absent_count, marked: athlete?.total_marked },
      // Every week of the window comes back; the weeks with marks are what changes.
      trend: trend.filter((week) => week.total_marked > 0).map((week) => ({ present: week.present_count, absent: week.absent_count, marked: week.total_marked })),
      publicBoard: { total: publicBoard.on_floor_total, perClass: perClass(publicBoard.sessions) },
      pairedBoard: { total: pairedBoard.on_floor_total, perClass: perClass(pairedBoard.sessions) },
      rosterRate: lines.find((cells) => cells.includes(ATHLETE_ID))?.[rateAt],
    };
  }

  test('before: every reader counts both classes (the control)', async () => {
    const client = await freshDatabase('cc_lc_before');
    try {
      await seedRanClasses(client);
      expect(await readers()).toEqual({
        summary: { present: 1, absent: 1, marked: 2 },
        trend: [{ present: 2, absent: 1, marked: 3 }],
        publicBoard: { total: 2, perClass: { 'class-a': 1, 'class-b': 1 } },
        pairedBoard: { total: 2, perClass: { 'class-a': 1, 'class-b': 1 } },
        rosterRate: '0.500',
      });
    } finally {
      await client.end();
    }
  });

  test("after the start the update refuses a coach's cancel and lands the office's; every row stays", async () => {
    const client = await freshDatabase('cc_lc_update');
    try {
      await seedRanClasses(client);
      const marksBefore = await allRows(client, 'scheduler_attendance', 'attendance_id');
      const registrationsBefore = await allRows(client, 'scheduler_registrations', 'registration_id');

      expect(await cancelSchedulerClass(ORG_ID, 'class-a', new Date().toISOString())).toBe(false);
      expect((await getSchedulerClassById(ORG_ID, 'class-a'))?.status).toBe('open');
      expect(await cancelSchedulerClass(ORG_ID, 'class-a', new Date().toISOString(), undefined, true)).toBe(true);
      expect((await getSchedulerClassById(ORG_ID, 'class-a'))?.status).toBe('cancelled');

      expect(await allRows(client, 'scheduler_attendance', 'attendance_id')).toEqual(marksBefore);
      expect(await allRows(client, 'scheduler_registrations', 'registration_id')).toEqual(registrationsBefore);
    } finally {
      await client.end();
    }
  });

  test("a class cancelled after it ran: every changed reader stops counting its marks; staff still read its register", async () => {
    const client = await freshDatabase('cc_lc_readers');
    try {
      await seedRanClasses(client);
      // Cancelled by status alone, so this test is about the readers, not the update.
      await client.query(`update pilot.scheduler_classes set status = 'cancelled' where organization_id = $1 and class_id = 'class-a'`, [ORG_ID]);

      expect(await readers()).toEqual({
        summary: { present: 0, absent: 1, marked: 1 },
        trend: [{ present: 1, absent: 1, marked: 2 }],
        publicBoard: { total: 1, perClass: { 'class-a': 0, 'class-b': 1 } },
        pairedBoard: { total: 1, perClass: { 'class-a': 0, 'class-b': 1 } },
        rosterRate: '0.000',
      });
      expect((await getClassAttendanceRoster(ORG_ID, 'class-a')).map((row) => [row.athlete_id, row.status]))
        .toEqual([[ATHLETE_ID, 'present']]);
    } finally {
      await client.end();
    }
  });

  /* LANE LRC (Jason, 2026-10-22: "go with your recommendation build restore
     class"). The office cancels class A after it ran, then restores it,
     through the route: every reader above, and the family's own read, count
     its marks again, and no row the class owns has changed. */
  describe('restoring it (lane LRC)', () => {
    const asCaller = (accountId: string, role: string, athleteId: string | null = null) =>
      (requirePrincipal as jest.Mock).mockResolvedValue({
        accountId, role, organizationId: ORG_ID, athleteId, sessionToken: 'token', authProvider: 'microsoft',
      });
    const post = async (body: Record<string, unknown>) => {
      const response = await schedulerPOST(new NextRequest('http://localhost/api/pilot/scheduler', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      }));
      return { status: response.status, body: await response.json() };
    };
    /** The guardian's own /schedule read: which classes, and whose marks on which class. */
    const familyRead = async () => {
      asCaller(PARENT_ACCOUNT_ID, 'parent');
      const body = await (await schedulerGET(new NextRequest('http://localhost/api/pilot/scheduler'))).json();
      return {
        classes: (body.classes as Array<{ class_id: string; status: string }>).map((item) => `${item.class_id}:${item.status}`).sort(),
        registrations: (body.registrations as Array<{ class_id: string }>).map((row) => row.class_id).sort(),
        marks: (body.attendance as Array<{ class_id: string; status: string }>).map((row) => `${row.class_id}:${row.status}`).sort(),
      };
    };
    async function linkGuardian(client: Client) {
      await client.query(
        `insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'parent-lrc', $2, 'Linked Guardian')`,
        [ORG_ID, PARENT_ACCOUNT_ID],
      );
      await client.query(
        `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, 'parent-lrc', $2, 'parent')`,
        [ORG_ID, ATHLETE_ID],
      );
    }
    const classAudits = async (client: Client) => (await client.query(
      `select actor_account_id, actor_role, details from pilot.audit_events
        where organization_id = $1 and entity_type = 'scheduler_class' and entity_id = 'class-a'
        order by created_at, audit_id`,
      [ORG_ID],
    )).rows;
    const classA = async (client: Client) =>
      (await client.query(`select * from pilot.scheduler_classes where organization_id = $1 and class_id = 'class-a'`, [ORG_ID])).rows[0];

    test('cancel then restore: the marks count again in the summary, the TV, the roster and the family view; the rows are unchanged; both are audited', async () => {
      const client = await freshDatabase('cc_lrc_restore');
      try {
        await seedRanClasses(client);
        await linkGuardian(client);
        const readersBefore = await readers();
        const familyBefore = await familyRead();
        const marksBefore = await allRows(client, 'scheduler_attendance', 'attendance_id');
        const registrationsBefore = await allRows(client, 'scheduler_registrations', 'registration_id');
        const classBefore = await classA(client);
        // class-1 is freshDatabase's upcoming class, with no registration.
        expect(familyBefore).toEqual({
          classes: ['class-1:open', 'class-a:open', 'class-b:open'],
          registrations: ['class-a', 'class-b'],
          marks: ['class-a:present', 'class-b:absent'],
        });

        asCaller(ADMIN_ID, 'organization_admin');
        expect(await post({ action: 'cancel_class', class_id: 'class-a' }))
          .toEqual({ status: 200, body: { ok: true, class_id: 'class-a', status: 'cancelled' } });
        // The control: the cancel did stop the counting.
        expect((await readers()).summary).toEqual({ present: 0, absent: 1, marked: 1 });
        expect(await familyRead()).toEqual({ classes: ['class-1:open', 'class-b:open'], registrations: ['class-b'], marks: ['class-b:absent'] });

        asCaller(ADMIN_ID, 'organization_admin');
        expect(await post({ action: 'restore_class', class_id: 'class-a' }))
          .toEqual({ status: 200, body: { ok: true, class_id: 'class-a', status: 'open' } });

        expect(await readers()).toEqual(readersBefore);
        expect(await familyRead()).toEqual(familyBefore);
        expect(await allRows(client, 'scheduler_attendance', 'attendance_id')).toEqual(marksBefore);
        expect(await allRows(client, 'scheduler_registrations', 'registration_id')).toEqual(registrationsBefore);
        // The class is the class it was; only its timestamp moved.
        expect({ ...(await classA(client)), updated_at: classBefore.updated_at }).toEqual(classBefore);

        expect(await classAudits(client)).toEqual([
          { actor_account_id: ADMIN_ID, actor_role: 'organization_admin', details: { action: 'cancel_class', class_id: 'class-a', previous_status: 'open', after_start: true } },
          { actor_account_id: ADMIN_ID, actor_role: 'organization_admin', details: { action: 'restore_class', class_id: 'class-a', previous_status: 'cancelled', status: 'open', after_start: true } },
        ]);
      } finally {
        await client.end();
      }
    });

    test.each([
      ['its coach', COACH_ID, 'coach', null],
      ['an athlete', ATHLETE_ACCOUNT_ID, 'athlete', ATHLETE_ID],
      ['a parent', PARENT_ACCOUNT_ID, 'parent', null],
    ])('%s is refused through the route: the class stays cancelled and no audit row is written', async (_who, accountId, role, athleteId) => {
      const client = await freshDatabase('cc_lrc_refused');
      try {
        await seedRanClasses(client);
        await client.query(`update pilot.scheduler_classes set status = 'cancelled' where organization_id = $1 and class_id = 'class-a'`, [ORG_ID]);
        const before = await classA(client);

        asCaller(accountId, role, athleteId);
        expect(await post({ action: 'restore_class', class_id: 'class-a' }))
          .toEqual({ status: 403, body: { error: 'Only the office can restore a cancelled class.' } });

        expect(await classA(client)).toEqual(before);
        expect(await classAudits(client)).toEqual([]);
      } finally {
        await client.end();
      }
    });
  });
});

describe('restoreSchedulerClass (lane LRC)', () => {
  test("open again, or full when its seats are taken; a class not cancelled, or another gym's id, is left alone", async () => {
    const client = await freshDatabase('cc_lrc_status');
    try {
      await client.query(`update pilot.scheduler_classes set capacity = 1 where organization_id = $1 and class_id = $2`, [ORG_ID, CLASS_ID]);
      // Not cancelled: nothing to restore, nothing written.
      const open = await classRow(client);
      expect(await restoreSchedulerClass(ORG_ID, CLASS_ID, '2030-01-01T00:00:00.000Z')).toBeNull();
      expect(await classRow(client)).toEqual(open);

      expect(await cancelSchedulerClass(ORG_ID, CLASS_ID, new Date().toISOString())).toBe(true);
      expect(await restoreSchedulerClass('org-someone-else', CLASS_ID, '2030-01-01T00:00:00.000Z')).toBeNull();
      expect((await classRow(client)).status).toBe('cancelled');

      expect(await restoreSchedulerClass(ORG_ID, CLASS_ID, '2030-01-01T00:00:00.000Z')).toBe('open');
      const restored = await classRow(client);
      expect(restored.status).toBe('open');
      expect(new Date(restored.updated_at as string).toISOString()).toBe('2030-01-01T00:00:00.000Z');

      // Its one seat taken: full before the cancel, full again after the restore.
      expect((await registration(ATHLETE_ID)).outcome).toBe('registered');
      expect((await classRow(client)).status).toBe('full');
      expect(await cancelSchedulerClass(ORG_ID, CLASS_ID, new Date().toISOString())).toBe(true);
      expect(await restoreSchedulerClass(ORG_ID, CLASS_ID, new Date().toISOString())).toBe('full');
      expect((await classRow(client)).status).toBe('full');
      // And it takes registrations again: the next one is waitlisted, as on any full class.
      expect((await registration(OTHER_ATHLETE_ID)).outcome).toBe('waitlisted');
    } finally {
      await client.end();
    }
  });

  test('two restores racing: one lands; the other waits on the row lock, then finds it not cancelled and writes nothing', async () => {
    const client = await freshDatabase('cc_lrc_race');
    const second = new Client({ connectionString: connectionStringFor('cc_lrc_race') });
    await second.connect();
    try {
      expect(await cancelSchedulerClass(ORG_ID, CLASS_ID, new Date().toISOString())).toBe(true);

      // The first restore, on its own connection, holds its transaction open.
      await second.query('BEGIN');
      activeClient = second;
      expect(await restoreSchedulerClass(ORG_ID, CLASS_ID, '2030-01-01T00:00:00.000Z')).toBe('open');

      // The second starts while the first is uncommitted, and waits for it.
      activeClient = client;
      let settled = false;
      const racing = restoreSchedulerClass(ORG_ID, CLASS_ID, '2031-01-01T00:00:00.000Z').finally(() => { settled = true; });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(settled).toBe(false);

      await second.query('COMMIT');
      expect(await racing).toBeNull();
      const after = await classRow(client);
      expect(after.status).toBe('open');
      // The first restore's write stands; the second wrote nothing.
      expect(new Date(after.updated_at as string).toISOString()).toBe('2030-01-01T00:00:00.000Z');
    } finally {
      await second.query('ROLLBACK').catch(() => {});
      await second.end();
      await client.end();
    }
  });
});

/* SCHED-1 PR a. 22A-F1: a family cancels a registration before the class
   starts; the start is read on the database's clock under the class row lock,
   a cancelled row frees the active-registration unique index, and a freed seat
   goes to the earliest waitlisted athlete under no all-training hold, keeping
   that registration's parent-review state exactly (Overwatch GO, Q2 = A).
   20A-F2: a class that has ended takes no registration. Both athletes seeded
   above are minors (dob 2011 and 2012). */
describe('SCHED-1: a family cancels a registration; an ended class takes none', () => {
  const THIRD_ATHLETE_ID = 'ATH-CANCEL-3';

  async function register(athleteId: string, registrationId: string, reviewed = false) {
    const now = new Date().toISOString();
    return registerForClassTransactionally(ORG_ID, CLASS_ID, athleteId, {
      registration_id: registrationId,
      class_id: CLASS_ID,
      athlete_id: athleteId,
      requested_by_role: reviewed ? 'parent' : 'athlete',
      requested_by_account_id: reviewed ? PARENT_ACCOUNT_ID : ATHLETE_ACCOUNT_ID,
      parent_reviewed: reviewed,
      parent_reviewed_at: reviewed ? now : undefined,
      parent_reviewer_account_id: reviewed ? PARENT_ACCOUNT_ID : undefined,
      created_at: now,
      updated_at: now,
    });
  }
  const row = async (client: Client, registrationId: string) => (await client.query(
    `select status, parent_reviewed, parent_reviewed_at, parent_reviewer_account_id
       from pilot.scheduler_registrations where organization_id = $1 and registration_id = $2`,
    [ORG_ID, registrationId],
  )).rows[0] as { status: string; parent_reviewed: boolean; parent_reviewed_at: unknown; parent_reviewer_account_id: string | null };
  const setCapacity = (client: Client, capacity: number) =>
    client.query(`update pilot.scheduler_classes set capacity = $3 where organization_id = $1 and class_id = $2`, [ORG_ID, CLASS_ID, capacity]);
  const cancel = (registrationId: string) => cancelSchedulerRegistration(ORG_ID, registrationId, new Date().toISOString());

  test('a cancel before the start: the row reads cancelled, and the athlete can register again', async () => {
    const client = await freshDatabase('sc_cancel');
    try {
      expect((await register(ATHLETE_ID, 'reg-a1')).outcome).toBe('registered');

      expect(await cancel('reg-a1')).toEqual({
        outcome: 'cancelled', classId: CLASS_ID, athleteId: ATHLETE_ID, previousStatus: 'registered', promoted: null,
      });
      expect((await row(client, 'reg-a1')).status).toBe('cancelled');
      // The active-registration unique index skips a cancelled row.
      expect((await register(ATHLETE_ID, 'reg-a2')).outcome).toBe('registered');
    } finally {
      await client.end();
    }
  });

  test('a second cancel writes nothing and says already_cancelled', async () => {
    const client = await freshDatabase('sc_twice');
    try {
      await register(ATHLETE_ID, 'reg-a1');
      await cancel('reg-a1');
      const after = await classHistory(client);

      expect(await cancel('reg-a1')).toEqual({ outcome: 'already_cancelled' });
      expect(await classHistory(client)).toEqual(after);
    } finally {
      await client.end();
    }
  });

  test('a started class refuses, on the database clock, and nothing changes', async () => {
    const client = await freshDatabase('sc_started');
    try {
      await register(ATHLETE_ID, 'reg-a1');
      await client.query(
        `update pilot.scheduler_classes set start_at = now() - interval '1 minute' where organization_id = $1 and class_id = $2`,
        [ORG_ID, CLASS_ID],
      );
      const before = await classHistory(client);

      expect(await cancel('reg-a1')).toEqual({ outcome: 'class_started' });
      expect(await classHistory(client)).toEqual(before);
    } finally {
      await client.end();
    }
  });

  test('a cancelled class refuses, and nothing changes', async () => {
    const client = await freshDatabase('sc_class_off');
    try {
      await register(ATHLETE_ID, 'reg-a1');
      await cancelSchedulerClass(ORG_ID, CLASS_ID, new Date().toISOString());
      const before = await classHistory(client);

      expect(await cancel('reg-a1')).toEqual({ outcome: 'class_cancelled' });
      expect(await classHistory(client)).toEqual(before);
    } finally {
      await client.end();
    }
  });

  test("another gym's id, or an unknown one, is not_found", async () => {
    const client = await freshDatabase('sc_other_org');
    try {
      await register(ATHLETE_ID, 'reg-a1');
      expect(await cancelSchedulerRegistration('org-someone-else', 'reg-a1', new Date().toISOString())).toEqual({ outcome: 'not_found' });
      expect(await cancel('reg-made-up')).toEqual({ outcome: 'not_found' });
      expect((await row(client, 'reg-a1')).status).toBe('registered');
    } finally {
      await client.end();
    }
  });

  test("a booking the register already marks is not cancelled: no mark is left without its registration", async () => {
    const client = await freshDatabase('sc_marked');
    try {
      await register(ATHLETE_ID, 'reg-a1');
      const now = new Date().toISOString();
      await upsertSchedulerAttendance(ORG_ID, {
        attendance_id: 'att-1',
        class_id: CLASS_ID,
        athlete_id: ATHLETE_ID,
        status: 'present',
        method: 'self',
        checked_in_by_role: 'athlete',
        checked_in_by_account_id: ATHLETE_ACCOUNT_ID,
        note: '',
        checked_in_at: now,
        updated_at: now,
      });
      const before = await classHistory(client);

      expect(await cancel('reg-a1')).toEqual({ outcome: 'already_marked' });
      expect(await classHistory(client)).toEqual(before);
    } finally {
      await client.end();
    }
  });

  test('a full class with nobody waiting reads open again', async () => {
    const client = await freshDatabase('sc_reopen');
    try {
      await setCapacity(client, 1);
      await register(ATHLETE_ID, 'reg-a1');
      expect((await classRow(client)).status).toBe('full');

      await cancel('reg-a1');
      expect((await classRow(client)).status).toBe('open');
    } finally {
      await client.end();
    }
  });

  test("the freed seat goes to the earliest waitlisted minor, whose parent-review state is kept exactly", async () => {
    const client = await freshDatabase('sc_promote');
    try {
      await setCapacity(client, 1);
      await register(ATHLETE_ID, 'reg-a1');
      expect((await register(OTHER_ATHLETE_ID, 'reg-b1')).outcome).toBe('waitlisted');
      const reviewBefore = await row(client, 'reg-b1');
      expect(reviewBefore.parent_reviewed).toBe(false);

      const result = await cancel('reg-a1');

      expect(result).toMatchObject({ outcome: 'cancelled', promoted: { registrationId: 'reg-b1', athleteId: OTHER_ATHLETE_ID } });
      expect(await row(client, 'reg-b1')).toEqual({ ...reviewBefore, status: 'registered' });
      // Still a full class: the seat was given, not left open.
      expect((await classRow(client)).status).toBe('full');
    } finally {
      await client.end();
    }
  });

  test('a promoted registration a guardian already reviewed keeps that review, and its reviewer', async () => {
    const client = await freshDatabase('sc_promote_reviewed');
    try {
      await setCapacity(client, 1);
      await register(ATHLETE_ID, 'reg-a1');
      await register(OTHER_ATHLETE_ID, 'reg-b1');
      await markSchedulerRegistrationReviewed(ORG_ID, 'reg-b1', PARENT_ACCOUNT_ID, '2026-12-01T00:00:00.000Z');
      const reviewBefore = await row(client, 'reg-b1');
      expect(reviewBefore.parent_reviewed).toBe(true);

      await cancel('reg-a1');

      expect(await row(client, 'reg-b1')).toEqual({ ...reviewBefore, status: 'registered' });
    } finally {
      await client.end();
    }
  });

  test('an athlete under an active all-training hold is passed over for the next one waiting', async () => {
    const client = await freshDatabase('sc_promote_hold');
    try {
      await client.query(
        `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
         values ($1, $2, 'Third Athlete', '2010-01-02', 'fly', 'active', 'contact', true, $3, now(), now())`,
        [ORG_ID, THIRD_ATHLETE_ID, COACH_ID],
      );
      await setCapacity(client, 1);
      await register(ATHLETE_ID, 'reg-a1');
      await register(OTHER_ATHLETE_ID, 'reg-b1');
      await register(THIRD_ATHLETE_ID, 'reg-c1');
      // Placed after the second athlete joined the waitlist.
      await client.query(
        `insert into pilot.training_holds (organization_id, hold_id, athlete_id, scope, reason_category, athlete_explanation, placed_by_account_id, placed_by_role)
         values ($1, 'hold-1', $2, 'all_training', 'medical', 'Rest until the doctor says yes.', $3, 'coach')`,
        [ORG_ID, OTHER_ATHLETE_ID, COACH_ID],
      );

      const result = await cancel('reg-a1');

      expect(result).toMatchObject({ promoted: { registrationId: 'reg-c1', athleteId: THIRD_ATHLETE_ID } });
      expect((await row(client, 'reg-b1')).status).toBe('waitlisted');
      expect((await row(client, 'reg-c1')).status).toBe('registered');
    } finally {
      await client.end();
    }
  });

  test('a deleted athlete on the waitlist is passed over for the next one waiting', async () => {
    const client = await freshDatabase('sc_promote_deleted');
    try {
      await client.query(
        `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
         values ($1, $2, 'Third Athlete', '2010-01-02', 'fly', 'active', 'contact', true, $3, now(), now())`,
        [ORG_ID, THIRD_ATHLETE_ID, COACH_ID],
      );
      await setCapacity(client, 1);
      await register(ATHLETE_ID, 'reg-a1');
      await register(OTHER_ATHLETE_ID, 'reg-b1');
      await register(THIRD_ATHLETE_ID, 'reg-c1');
      await client.query(
        `update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`,
        [ORG_ID, OTHER_ATHLETE_ID],
      );

      const result = await cancel('reg-a1');

      expect(result).toMatchObject({ promoted: { registrationId: 'reg-c1', athleteId: THIRD_ATHLETE_ID } });
      expect((await row(client, 'reg-b1')).status).toBe('waitlisted');
    } finally {
      await client.end();
    }
  });

  test('a waitlisted cancel promotes nobody and leaves the class as it was', async () => {
    const client = await freshDatabase('sc_cancel_waiting');
    try {
      await setCapacity(client, 1);
      await register(ATHLETE_ID, 'reg-a1');
      await register(OTHER_ATHLETE_ID, 'reg-b1');
      const classBefore = await classRow(client);

      expect(await cancel('reg-b1')).toMatchObject({ outcome: 'cancelled', previousStatus: 'waitlisted', promoted: null });
      expect((await row(client, 'reg-a1')).status).toBe('registered');
      expect(await classRow(client)).toEqual(classBefore);
    } finally {
      await client.end();
    }
  });

  test('a class that has ended takes no registration; one still running does (20A-F2)', async () => {
    const client = await freshDatabase('sc_ended');
    try {
      await client.query(
        `update pilot.scheduler_classes set start_at = now() - interval '2 hours', end_at = now() - interval '1 hour'
          where organization_id = $1 and class_id = $2`,
        [ORG_ID, CLASS_ID],
      );
      const before = await classHistory(client);
      expect(await register(ATHLETE_ID, 'reg-a1')).toEqual({ outcome: 'class_ended' });
      expect(await classHistory(client)).toEqual(before);

      await client.query(
        `update pilot.scheduler_classes set end_at = now() + interval '1 hour' where organization_id = $1 and class_id = $2`,
        [ORG_ID, CLASS_ID],
      );
      expect((await register(ATHLETE_ID, 'reg-a1')).outcome).toBe('registered');
    } finally {
      await client.end();
    }
  });

  describe('through the route', () => {
    const asCaller = (accountId: string, role: string, athleteId: string | null = null) =>
      (requirePrincipal as jest.Mock).mockResolvedValue({
        accountId, role, organizationId: ORG_ID, athleteId, sessionToken: 'token', authProvider: 'microsoft',
      });
    const post = async (body: Record<string, unknown>) => {
      const response = await schedulerPOST(new NextRequest('http://localhost/api/pilot/scheduler', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      }));
      return { status: response.status, body: await response.json() };
    };
    const cancelAudits = async (client: Client) => (await client.query(
      `select entity_id, actor_role, details from pilot.audit_events
        where organization_id = $1 and details->>'action' = 'class_registration_cancelled'`,
      [ORG_ID],
    )).rows;

    test("the athlete cancels their own, with one audit row; another athlete's answers 404 and stays", async () => {
      const client = await freshDatabase('sc_route');
      try {
        await register(ATHLETE_ID, 'reg-a1');
        await register(OTHER_ATHLETE_ID, 'reg-b1');

        asCaller(ATHLETE_ACCOUNT_ID, 'athlete', ATHLETE_ID);
        expect(await post({ action: 'cancel_registration', registration_id: 'reg-b1' })).toEqual({ status: 404, body: { error: 'Not found' } });
        expect((await row(client, 'reg-b1')).status).toBe('registered');
        expect(await cancelAudits(client)).toEqual([]);

        expect(await post({ action: 'cancel_registration', registration_id: 'reg-a1' }))
          .toEqual({ status: 200, body: { ok: true, registration_id: 'reg-a1', status: 'cancelled' } });
        expect((await row(client, 'reg-a1')).status).toBe('cancelled');
        expect(await cancelAudits(client)).toEqual([{
          entity_id: 'reg-a1',
          actor_role: 'athlete',
          details: { action: 'class_registration_cancelled', athlete_id: ATHLETE_ID, class_id: CLASS_ID, previous_status: 'registered' },
        }]);
      } finally {
        await client.end();
      }
    });

    test('a coach is refused with the 404 an unknown id gets, and nothing changes', async () => {
      const client = await freshDatabase('sc_route_coach');
      try {
        await register(ATHLETE_ID, 'reg-a1');
        asCaller(COACH_ID, 'coach');

        expect(await post({ action: 'cancel_registration', registration_id: 'reg-a1' })).toEqual({ status: 404, body: { error: 'Not found' } });
        expect((await row(client, 'reg-a1')).status).toBe('registered');
      } finally {
        await client.end();
      }
    });
  });
});

/* SCHED-1 PR b (20A-F1): the name a family reads for the coach who took its
   coaching request. The gym-typed name counts only for an active staff member
   of this organization; otherwise the login's name; "Your coach" when that
   names nobody. Never the id or the login itself (OD-2026-10-06-025 ruling 2). */
describe('the coach name a family reads for a coaching request (SCHED-1 20A-F1)', () => {
  test('typed name, login fallback, another organization, an ended membership, a role login, an unknown id', async () => {
    const client = await freshDatabase('sc_coach_names');
    try {
      const OTHER_ORG = 'org-other-gym';
      await client.query(
        `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
        [OTHER_ORG],
      );
      await client.query(
        `insert into pilot.accounts (account_id, login_email, role, organization_id, auth_provider)
         values ('acct-typed', 'pat.r@gym.example', 'coach', $1, 'microsoft'),
                ('acct-login', 'jordan.lee7@gym.example', 'coach', $1, 'microsoft'),
                ('acct-elsewhere', 'sam.w@gym.example', 'coach', $2, 'microsoft'),
                ('acct-left', 'casey@gym.example', 'coach', $1, 'microsoft'),
                ('acct-role', 'coach@gym.example', 'coach', $1, 'microsoft'),
                ('acct-gone', 'robin.q@gym.example', 'coach', $1, 'microsoft'),
                ('acct-guardian-role', 'alex.m@gym.example', 'coach', $1, 'microsoft')`,
        [ORG_ID, OTHER_ORG],
      );
      await client.query(
        `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
         values ('acct-typed', $1, 'coach', true),
                ('acct-login', $1, 'coach', true),
                ('acct-elsewhere', $2, 'coach', true),
                ('acct-left', $1, 'coach', false),
                ('acct-role', $1, 'coach', true),
                ('acct-gone', $1, 'coach', true),
                ('acct-guardian-role', $1, 'parent', true)`,
        [ORG_ID, OTHER_ORG],
      );
      await client.query(
        `insert into pilot.account_profiles (organization_id, account_id, staff_display_name)
         values ($1, 'acct-typed', 'Pat Rivera'),
                ($2, 'acct-elsewhere', 'Morgan Typed Elsewhere'),
                ($1, 'acct-left', 'Taylor Typed Before Leaving'),
                ($1, 'acct-gone', 'Drew Typed Before Deletion'),
                ($1, 'acct-guardian-role', 'Jamie Typed As Guardian')`,
        [ORG_ID, OTHER_ORG],
      );

      await client.query(`update pilot.accounts set deleted_at = now() where account_id = 'acct-gone'`);

      const names = await listCoachDisplayNames(ORG_ID, [
        'acct-typed', 'acct-login', 'acct-elsewhere', 'acct-left', 'acct-role', 'acct-nobody', 'acct-typed',
        'acct-gone', 'acct-guardian-role',
      ]);

      expect(Object.fromEntries(names)).toEqual({
        'acct-typed': 'Coach Pat Rivera',
        'acct-login': 'Coach Jordan Lee',
        // Another gym's coach: neither that gym's typed name nor its login names anybody here.
        'acct-elsewhere': 'Your coach',
        // A membership that has ended no longer lends the typed name.
        'acct-left': 'Coach Casey',
        'acct-role': 'Your coach',
        'acct-nobody': 'Your coach',
        // A deleted account's typed name is not read; neither is one typed for a non-staff membership.
        'acct-gone': 'Coach Robin Q',
        'acct-guardian-role': 'Coach Alex M',
      });
      for (const name of names.values()) {
        expect(name).not.toMatch(/@|acct-|gym\.example/);
      }
      expect(await listCoachDisplayNames(ORG_ID, [])).toEqual(new Map());
    } finally {
      await client.end();
    }
  });
});

/* SCHED-1 PR c (22B-F1, Overwatch GO on #2597: Q1 = A, Q2 = A). Approving a
   coaching request books a private session: one transaction locks the request
   on 'pending', refuses an athlete under an all-training hold (the request
   stays pending) and a start that has passed (on the database clock), then
   writes a capacity-1 class with the assigned coach, the athlete's
   registration and the approval -- all of them or none. */
describe('approving a coaching request books its session (SCHED-1 22B-F1)', () => {
  const REQUEST_ID = 'req-1';

  const insertRequest = (client: Client, requestId = REQUEST_ID, athleteId = ATHLETE_ID) => client.query(
    `insert into pilot.scheduler_coaching_requests
       (organization_id, request_id, athlete_id, requested_by_role, requested_by_account_id, preferred_at, goals, status)
     values ($1, $2, $3, 'parent', $4, now() + interval '2 days', 'Footwork', 'pending')`,
    [ORG_ID, requestId, athleteId, PARENT_ACCOUNT_ID],
  );
  const requestRow = async (client: Client, requestId = REQUEST_ID) => (await client.query(
    `select status, assigned_coach_account_id from pilot.scheduler_coaching_requests
      where organization_id = $1 and request_id = $2`,
    [ORG_ID, requestId],
  )).rows[0] as { status: string; assigned_coach_account_id: string | null };
  const sessions = async (client: Client) => (await client.query(
    `select class_id, title, location, capacity, status, coach_account_id, scheduled_by_account_id, coaching_request_id,
            extract(epoch from (end_at - start_at))::int as seconds
       from pilot.scheduler_classes where organization_id = $1 and class_id <> $2 order by class_id`,
    [ORG_ID, CLASS_ID],
  )).rows;
  const sessionRegistrations = async (client: Client) => (await client.query(
    `select registration_id, class_id, athlete_id, status, requested_by_role, requested_by_account_id, parent_reviewed
       from pilot.scheduler_registrations where organization_id = $1 and class_id <> $2 order by registration_id`,
    [ORG_ID, CLASS_ID],
  )).rows;
  const approvalAudits = async (client: Client) => (await client.query(
    `select entity_id, actor_role, details from pilot.audit_events
      where organization_id = $1 and details->>'action' = 'coaching_request_approved'`,
    [ORG_ID],
  )).rows;
  const approveDirect = (
    startAt: string,
    ids: { classId?: string; registrationId?: string } = {},
    eventType: 'update' | 'not-an-event-type' = 'update',
  ) =>
    approveCoachingRequestWithSession({
      organizationId: ORG_ID,
      requestId: REQUEST_ID,
      assignedCoachAccountId: COACH_ID,
      session: {
        class_id: ids.classId ?? 'class-private-1',
        title: 'Private session',
        start_at: startAt,
        end_at: new Date(Date.parse(startAt) + 3_600_000).toISOString(),
        location: 'Ring 2',
        scheduled_by_account_id: ADMIN_ID,
      },
      registration: {
        registration_id: ids.registrationId ?? 'reg-private-1',
        requested_by_role: 'organization_admin',
        requested_by_account_id: ADMIN_ID,
        parent_reviewed: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      resolvedAt: new Date().toISOString(),
      audit: {
        event_type: eventType as 'update',
        actor_account_id: ADMIN_ID,
        actor_role: 'organization_admin',
        organization_id: ORG_ID,
        entity_type: 'scheduler_coaching_request',
        entity_id: REQUEST_ID,
        details: { action: 'coaching_request_approved', athlete_id: ATHLETE_ID, class_id: ids.classId ?? 'class-private-1' },
        shadow_mirror: false,
      },
    });
  const inADay = () => new Date(Date.now() + 86_400_000).toISOString();

  describe('through the route', () => {
    const asAdmin = () => (requirePrincipal as jest.Mock).mockResolvedValue({
      accountId: ADMIN_ID, role: 'organization_admin', organizationId: ORG_ID, athleteId: null, sessionToken: 'token', authProvider: 'microsoft',
    });
    const post = async (body: Record<string, unknown>) => {
      const response = await schedulerPOST(new NextRequest('http://localhost/api/pilot/scheduler', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      }));
      return { status: response.status, body: await response.json() };
    };
    const approve = (extra: Record<string, unknown> = {}) => post({
      action: 'review_coaching_request', request_id: REQUEST_ID, decision: 'approve',
      assigned_coach_account_id: COACH_ID, start_at: inADay(), length_minutes: 45, location: 'Ring 2', ...extra,
    });

    test('the approval books one capacity-1 session with the coach, registers the athlete, and its audit row names both', async () => {
      const client = await freshDatabase('sc_approve_books');
      try {
        await insertRequest(client);
        asAdmin();

        const answer = await approve();

        expect(answer.status).toBe(200);
        const classId = answer.body.class_id as string;
        expect(await sessions(client)).toEqual([{
          class_id: classId, title: 'Private session', location: 'Ring 2', capacity: 1, status: 'full',
          coach_account_id: COACH_ID, scheduled_by_account_id: ADMIN_ID, coaching_request_id: REQUEST_ID, seconds: 45 * 60,
        }]);
        const [registered] = await sessionRegistrations(client);
        expect(registered).toMatchObject({
          class_id: classId, athlete_id: ATHLETE_ID, status: 'registered',
          requested_by_role: 'organization_admin', requested_by_account_id: ADMIN_ID, parent_reviewed: false,
        });
        expect(await requestRow(client)).toEqual({ status: 'approved', assigned_coach_account_id: COACH_ID });
        expect(await approvalAudits(client)).toEqual([{
          entity_id: REQUEST_ID,
          actor_role: 'organization_admin',
          details: {
            action: 'coaching_request_approved', athlete_id: ATHLETE_ID, assigned_coach_account_id: COACH_ID,
            class_id: classId, registration_id: registered.registration_id,
          },
        }]);

        // Q3 = A, (a): nobody else books it, not even onto a waitlist.
        const other = await registerForClassTransactionally(ORG_ID, classId, OTHER_ATHLETE_ID, {
          registration_id: 'reg-other', class_id: classId, athlete_id: OTHER_ATHLETE_ID,
          requested_by_role: 'coach', requested_by_account_id: COACH_ID, parent_reviewed: false,
          created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        });
        expect(other).toEqual({ outcome: 'private_session', sessionAthleteId: ATHLETE_ID });
        expect(await sessionRegistrations(client)).toHaveLength(1);

        // A second approval of the same request books nothing more.
        expect((await approve()).status).toBe(400);
        expect(await sessions(client)).toHaveLength(1);
      } finally {
        await client.end();
      }
    });

    test('Q3 = A: another family neither sees nor books it, no coach covers it, and the public wall leaves it off', async () => {
      const client = await freshDatabase('sc_private_session');
      try {
        await insertRequest(client);
        await client.query(
          `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ('acct-coach-2', 'coach', $1, 'microsoft')`,
          [ORG_ID],
        );
        asAdmin();
        const classId = (await approve()).body.class_id as string;
        // Today, beside an ordinary class: the wall's control.
        await client.query(
          `update pilot.scheduler_classes set start_at = now(), end_at = now() + interval '1 hour'
            where organization_id = $1 and class_id = any($2::text[])`,
          [ORG_ID, [classId, CLASS_ID]],
        );
        const callAs = (accountId: string, role: string, athleteId: string | null = null) =>
          (requirePrincipal as jest.Mock).mockResolvedValue({
            accountId, role, organizationId: ORG_ID, athleteId, sessionToken: 'token', authProvider: 'microsoft',
          });
        const readClasses = async () => ((await (await schedulerGET(new NextRequest('http://localhost/api/pilot/scheduler'))).json())
          .classes as Array<{ class_id: string }>).map((row) => row.class_id).sort();

        // (b) The approved athlete sees it; another athlete of the gym does not; staff do.
        callAs(ATHLETE_ACCOUNT_ID, 'athlete', ATHLETE_ID);
        expect(await readClasses()).toEqual([classId, CLASS_ID].sort());
        callAs('acct-athlete-2', 'athlete', OTHER_ATHLETE_ID);
        expect(await readClasses()).toEqual([CLASS_ID]);
        callAs('acct-coach-2', 'coach');
        expect(await readClasses()).toEqual([classId, CLASS_ID].sort());

        // (a) and (b) for another family: a guardian linked only to the other
        // athlete neither sees it nor books their child onto it, and neither
        // does that athlete themself. Each hears exactly what an unknown class
        // id gets, so the refusal does not confirm a session they cannot read.
        await client.query(
          `insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'parent-other', $2, 'Other Guardian')`,
          [ORG_ID, PARENT_ACCOUNT_ID],
        );
        await client.query(
          `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, 'parent-other', $2, 'parent')`,
          [ORG_ID, OTHER_ATHLETE_ID],
        );
        callAs(PARENT_ACCOUNT_ID, 'parent');
        expect(await readClasses()).toEqual([CLASS_ID]);
        const unknownForParent = await post({ action: 'register_class', class_id: 'class-nobody-has', athlete_id: OTHER_ATHLETE_ID });
        expect(unknownForParent.status).toBe(400);
        expect(await post({ action: 'register_class', class_id: classId, athlete_id: OTHER_ATHLETE_ID })).toEqual(unknownForParent);
        callAs('acct-athlete-2', 'athlete', OTHER_ATHLETE_ID);
        const unknownForAthlete = await post({ action: 'register_class', class_id: 'class-nobody-has' });
        expect(await post({ action: 'register_class', class_id: classId })).toEqual(unknownForAthlete);
        // The session's own athlete hears the words.
        callAs(ATHLETE_ACCOUNT_ID, 'athlete', ATHLETE_ID);
        expect(await post({ action: 'register_class', class_id: classId }))
          .toEqual({ status: 409, body: { error: 'This is a private session. It takes no other bookings.' } });
        // The control: the same guardian books the same child onto the ordinary class.
        callAs(PARENT_ACCOUNT_ID, 'parent');
        expect((await post({ action: 'register_class', class_id: CLASS_ID, athlete_id: OTHER_ATHLETE_ID })).status).toBe(200);
        await client.query(
          `delete from pilot.scheduler_registrations where organization_id = $1 and class_id = $2 and athlete_id = $3`,
          [ORG_ID, CLASS_ID, OTHER_ATHLETE_ID],
        );
        callAs('acct-coach-2', 'coach');

        // (a) A coach cannot book another athlete onto it.
        expect(await post({ action: 'register_class', class_id: classId, athlete_id: OTHER_ATHLETE_ID }))
          .toEqual({ status: 409, body: { error: 'This is a private session. It takes no other bookings.' } });
        // (c) Another coach cannot cover it; neither can the office.
        expect(await post({ action: 'cover_class', class_id: classId }))
          .toEqual({ status: 409, body: { error: 'A private session keeps the coach the office assigned.' } });
        asAdmin();
        expect((await post({ action: 'cover_class', class_id: classId })).status).toBe(409);
        expect(await sessionRegistrations(client)).toHaveLength(1);
        expect((await client.query(
          `select covering_coach_account_id from pilot.scheduler_classes where organization_id = $1 and class_id = $2`,
          [ORG_ID, classId],
        )).rows).toEqual([{ covering_coach_account_id: null }]);

        // (d) The signed-out wall lists the ordinary class and not the session.
        const wall = await loadPublicWallBoard({ organizationId: ORG_ID });
        expect(wall.sessions.map((row) => row.key)).toEqual([CLASS_ID]);
      } finally {
        await client.end();
      }
    });

    /* SCHED-2 31B-F2 (App Overwatch GO on #2700): staff read whose private session it is on the
       Schedule screen, built there from what staff already read. Nothing new is stored or sent:
       the title stays "Private session", and no other family and no signed-out screen receives
       the session's name, title or time. */
    test('SCHED-2: the stored title stays, and another family and the public wall receive nothing of the session', async () => {
      const client = await freshDatabase('sc_private_title');
      try {
        await insertRequest(client);
        asAdmin();
        const classId = (await approve()).body.class_id as string;
        // Today, beside the ordinary class, so the wall would list it if it listed private sessions.
        // The two start a minute apart, so the session's own time is not also the ordinary class's.
        await client.query(
          `update pilot.scheduler_classes set start_at = now(), end_at = now() + interval '1 hour'
            where organization_id = $1 and class_id = $2`,
          [ORG_ID, CLASS_ID],
        );
        await client.query(
          `update pilot.scheduler_classes set start_at = now() - interval '1 minute', end_at = now() + interval '59 minutes'
            where organization_id = $1 and class_id = $2`,
          [ORG_ID, classId],
        );
        // The time in the form the route and the wall send it (start_at::text, schedulerDb.ts and wallDisplayDb.ts).
        const stored = (await client.query(
          `select title, start_at::text as start_text from pilot.scheduler_classes where organization_id = $1 and class_id = $2`,
          [ORG_ID, classId],
        )).rows[0] as { title: string; start_text: string };
        expect(stored.title).toBe('Private session');
        const startText = stored.start_text;

        const callAs = (accountId: string, role: string, athleteId: string | null = null) =>
          (requirePrincipal as jest.Mock).mockResolvedValue({
            accountId, role, organizationId: ORG_ID, athleteId, sessionToken: 'token', authProvider: 'microsoft',
          });
        const readBody = async () => JSON.stringify(await (await schedulerGET(new NextRequest('http://localhost/api/pilot/scheduler'))).json());

        // Staff: the same stored title, and no athlete name added to the class.
        callAs(COACH_ID, 'coach');
        const staffBody = await readBody();
        const staff = JSON.parse(staffBody) as { classes: Array<{ class_id: string; title: string }> };
        expect(staff.classes.find((row) => row.class_id === classId)?.title).toBe('Private session');
        // The control for the time check below: staff do receive it, in this form.
        expect(staffBody).toContain(startText);

        // Another family: a guardian linked only to the other athlete, and that athlete.
        await client.query(
          `insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'parent-other', $2, 'Other Guardian')`,
          [ORG_ID, PARENT_ACCOUNT_ID],
        );
        await client.query(
          `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, 'parent-other', $2, 'parent')`,
          [ORG_ID, OTHER_ATHLETE_ID],
        );
        for (const [accountId, role, athleteId] of [[PARENT_ACCOUNT_ID, 'parent', null], ['acct-athlete-2', 'athlete', OTHER_ATHLETE_ID]] as const) {
          callAs(accountId, role, athleteId);
          const body = await readBody();
          expect(body).toContain(CLASS_ID); // the control: the ordinary class is there
          expect(body).not.toContain(classId);
          expect(body).not.toContain('Private session');
          expect(body).not.toContain('Cancel Class Athlete');
          expect(body).not.toContain(startText);
          expect(body).not.toContain(REQUEST_ID);
        }

        // The signed-out wall: the ordinary class only, and nothing of the session anywhere in it.
        const wall = JSON.stringify(await loadPublicWallBoard({ organizationId: ORG_ID }));
        expect(wall).toContain(CLASS_ID);
        expect(wall).not.toContain(classId);
        expect(wall).not.toContain('Private session');
        expect(wall).not.toContain('Cancel Class Athlete');
        expect(wall).not.toContain(REQUEST_ID);
        expect(wall).not.toContain(startText);
      } finally {
        await client.end();
      }
    });

    test("an all-training hold refuses the approval with the hold's words; the request stays pending and nothing is written", async () => {
      const client = await freshDatabase('sc_approve_hold');
      try {
        await insertRequest(client);
        await client.query(
          `insert into pilot.training_holds (organization_id, hold_id, athlete_id, scope, reason_category, athlete_explanation, placed_by_account_id, placed_by_role)
           values ($1, 'hold-1', $2, 'all_training', 'medical', 'Rest until the doctor says yes.', $3, 'coach')`,
          [ORG_ID, ATHLETE_ID, COACH_ID],
        );
        asAdmin();

        const answer = await approve();

        expect(answer.status).toBe(403);
        expect(answer.body).toMatchObject({
          error: 'Training hold: registration is paused for this athlete',
          athlete_explanation: 'Rest until the doctor says yes.',
        });
        expect(await requestRow(client)).toEqual({ status: 'pending', assigned_coach_account_id: null });
        expect(await sessions(client)).toEqual([]);
        expect(await sessionRegistrations(client)).toEqual([]);
        expect(await approvalAudits(client)).toEqual([]);
      } finally {
        await client.end();
      }
    });

    test('a start that has passed is refused; the request stays pending and nothing is written', async () => {
      const client = await freshDatabase('sc_approve_past');
      try {
        await insertRequest(client);
        asAdmin();

        const answer = await approve({ start_at: new Date(Date.now() - 60_000).toISOString() });

        expect(answer).toEqual({ status: 409, body: { error: 'That start time has already passed. Choose a later time.' } });
        expect(await requestRow(client)).toEqual({ status: 'pending', assigned_coach_account_id: null });
        expect(await sessions(client)).toEqual([]);
        expect(await sessionRegistrations(client)).toEqual([]);
        expect(await approvalAudits(client)).toEqual([]);
      } finally {
        await client.end();
      }
    });
  });

  test('the migration and its runner: a re-run is ready under any search_path; a missing, non-unique or defaulted mark is refused and rolled back', async () => {
    const client = await freshDatabase('sc_mark_migration');
    try {
      const runner = await nativeDynamicImport(pathToFileURL(
        path.resolve(__dirname, '../../../scripts/pilot-apply-scheduler-class-coaching-request-migration.mjs'),
      ).href) as { applyMigrationTransaction: (c: Client, sql: string) => Promise<void> };
      const sql = await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres_scheduler_class_coaching_request_migration.sql'), 'utf8');
      const notReady = (what: string) => `SCHEDULER_CLASS_COACHING_REQUEST_NOT_READY:${what}`;

      // Applied by the full schema; a re-run is a no-op that reads ready, also
      // with the session's search_path holding pilot.
      await client.query('set search_path to pilot, public');
      await expect(runner.applyMigrationTransaction(client, sql)).resolves.toBeUndefined();
      await client.query('reset search_path');

      await client.query('drop index pilot.pilot_scheduler_classes_coaching_request');
      await expect(runner.applyMigrationTransaction(client, 'select 1')).rejects.toThrow(notReady('coaching_request_index_ready'));
      await client.query(`create index pilot_scheduler_classes_coaching_request on pilot.scheduler_classes(organization_id, coaching_request_id)
                            where coaching_request_id is not null`);
      await expect(runner.applyMigrationTransaction(client, 'select 1')).rejects.toThrow(notReady('coaching_request_index_ready'));
      await client.query('drop index pilot.pilot_scheduler_classes_coaching_request');
      await expect(runner.applyMigrationTransaction(client, sql)).resolves.toBeUndefined();

      await client.query(`alter table pilot.scheduler_classes alter column coaching_request_id set default 'x'`);
      await expect(runner.applyMigrationTransaction(client, sql)).rejects.toThrow(notReady('coaching_request_column_ready'));
      await client.query('alter table pilot.scheduler_classes alter column coaching_request_id drop default');

      // The index holds one session per request, whatever the app sends.
      await insertRequest(client);
      expect((await approveDirect(inADay())).outcome).toBe('approved');
      await expect(client.query(
        `insert into pilot.scheduler_classes (organization_id, class_id, title, start_at, end_at, location, capacity,
           scheduled_by_account_id, coach_account_id, status, coaching_request_id)
         values ($1, 'class-dup', 'Private session', now() + interval '1 day', now() + interval '25 hours', 'Ring 2', 1, $2, $3, 'full', $4)`,
        [ORG_ID, ADMIN_ID, COACH_ID, REQUEST_ID],
      )).rejects.toThrow(/pilot_scheduler_classes_coaching_request/);
    } finally {
      await client.end();
    }
  });

  test('all or nothing: a registration that cannot be written leaves no class and the request pending', async () => {
    const client = await freshDatabase('sc_approve_atomic');
    try {
      await insertRequest(client);
      // A registration id already taken in this gym makes the registration insert fail.
      await registration(ATHLETE_ID);

      await expect(approveDirect(inADay(), { registrationId: `reg-${ATHLETE_ID}` })).rejects.toThrow();

      expect(await sessions(client)).toEqual([]);
      expect(await requestRow(client)).toEqual({ status: 'pending', assigned_coach_account_id: null });
    } finally {
      await client.end();
    }
  });

  test('all or nothing: an audit row that cannot be written leaves no class, no registration and the request pending', async () => {
    const client = await freshDatabase('sc_approve_audit_atomic');
    try {
      await insertRequest(client);

      // An event type the audit table's check constraint refuses.
      await expect(approveDirect(inADay(), {}, 'not-an-event-type')).rejects.toThrow();

      expect(await sessions(client)).toEqual([]);
      expect(await sessionRegistrations(client)).toEqual([]);
      expect(await requestRow(client)).toEqual({ status: 'pending', assigned_coach_account_id: null });
      expect(await approvalAudits(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test('a held athlete with a start that has passed hears the hold, as register_class orders it', async () => {
    const client = await freshDatabase('sc_approve_hold_first');
    try {
      await insertRequest(client);
      await client.query(
        `insert into pilot.training_holds (organization_id, hold_id, athlete_id, scope, reason_category, athlete_explanation, placed_by_account_id, placed_by_role)
         values ($1, 'hold-1', $2, 'all_training', 'medical', 'Rest until the doctor says yes.', $3, 'coach')`,
        [ORG_ID, ATHLETE_ID, COACH_ID],
      );

      expect((await approveDirect(new Date(Date.now() - 60_000).toISOString())).outcome).toBe('training_hold');
      expect(await sessions(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test('a withdraw that commits first: the approval waits on the row lock, then finds it withdrawn and books nothing', async () => {
    const client = await freshDatabase('sc_approve_race');
    const second = new Client({ connectionString: connectionStringFor('sc_approve_race') });
    await second.connect();
    try {
      await insertRequest(client);

      await second.query('BEGIN');
      expect((await second.query(COACHING_REQUEST_WITHDRAW_SQL, [ORG_ID, REQUEST_ID, new Date().toISOString()])).rowCount).toBe(1);

      let settled = false;
      const racing = approveDirect(inADay()).finally(() => { settled = true; });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(settled).toBe(false);

      await second.query('COMMIT');
      expect(await racing).toEqual({ outcome: 'not_pending' });
      expect(await sessions(client)).toEqual([]);
      expect(await sessionRegistrations(client)).toEqual([]);
      expect((await requestRow(client)).status).toBe('withdrawn');
    } finally {
      await second.query('ROLLBACK').catch(() => {});
      await second.end();
      await client.end();
    }
  });

  test('a withdraw after the approval has committed changes nothing, and the session stands', async () => {
    const client = await freshDatabase('sc_approve_then_withdraw');
    try {
      await insertRequest(client);

      expect((await approveDirect(inADay())).outcome).toBe('approved');

      expect((await client.query(COACHING_REQUEST_WITHDRAW_SQL, [ORG_ID, REQUEST_ID, new Date().toISOString()])).rowCount).toBe(0);
      expect(await requestRow(client)).toEqual({ status: 'approved', assigned_coach_account_id: COACH_ID });
      expect(await sessions(client)).toHaveLength(1);
      expect(await sessionRegistrations(client)).toHaveLength(1);
    } finally {
      await client.end();
    }
  });
});
