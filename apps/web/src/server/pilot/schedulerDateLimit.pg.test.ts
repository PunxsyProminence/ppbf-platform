// Real PostgreSQL-backed test: the schedule read can be asked for less than
// the gym's whole history (SCHEDWIN-1; App Overwatch GO on #2770). The
// narrowing is SQL in listSchedulerStore, and whether a narrowed answer is
// still a subset of the whole one for every role is a property of the route's
// role filter running on what was read, so this drives the real GET against a
// real database: no `from` answers as before, a narrowed answer never widens
// who sees what, and a bad ask is a 400.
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
  withTransaction: jest.fn(async () => {
    throw new Error('test bug: this suite only reads');
  }),
}));

jest.mock('./http', () => ({
  ...jest.requireActual('./http'),
  requirePrincipal: jest.fn(),
}));

import { GET as schedulerGET } from '@/app/api/pilot/scheduler/route';

import { requirePrincipal } from './http';

jest.setTimeout(180_000);

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-scheduler-date-limit-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const ORG_ID = 'org-sched-window';
const OTHER_ORG_ID = 'org-sched-window-other';
const COACH_ID = 'acct-win-coach';
const OTHER_COACH_ID = 'acct-win-coach-2';
const ORG_ADMIN_ID = 'acct-win-org-admin';
const ADMIN_ID = 'acct-win-admin';
const ATHLETE_ACCOUNT_ID = 'acct-win-athlete';
const PARENT_ACCOUNT_ID = 'acct-win-parent';
const ATHLETE_ID = 'ATH-WIN-1';
const SECOND_ATHLETE_ID = 'ATH-WIN-2';
const THIRD_ATHLETE_ID = 'ATH-WIN-3';

/* The limit day. 2026-03-10 is after the spring clock change (2026-03-08), so
   the gym is UTC-4 and its midnight is 04:00Z, not 00:00Z. */
const LIMIT_DAY = '2026-03-10';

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

type Klass = [classId: string, startAt: string, endAt: string, opts?: { org?: string; coachingRequestId?: string; status?: string }];

/* Each class, and why it is here:
   old              long ended: out of a limited read, with its booking and mark.
   eve              ended 22:00 at the gym the evening before the limit day
                    (02:00Z on the limit day): out. A UTC-midnight bound would
                    keep it, so this is the gym-day case.
   straddle         started 23:30 the evening before, ends 00:30 on the limit
                    day: in (started before the limit and had not ended).
   private-1        ATH-WIN-1's private session, booked from an old approved
                    request: in, and its family still sees it.
   private-2        ATH-WIN-2's private session: in, never shown to ATH-WIN-1's family.
   future           three bookings, so "Seats: 3/20" is checkable.
   recent           three days before now, for the class_id read.
   other-gym        the same kind of row in another organization.
   shared           one id in both organizations; only the other's is booked.
   cancelled-ended  cancelled, and over, inside the window. */
const CLASSES: Klass[] = [
  ['class-old', '2026-02-01T23:00:00Z', '2026-02-02T00:00:00Z'],
  ['class-eve', '2026-03-10T01:00:00Z', '2026-03-10T02:00:00Z'],
  ['class-straddle', '2026-03-10T03:30:00Z', '2026-03-10T04:30:00Z'],
  ['class-private-1', '2026-03-11T22:00:00Z', '2026-03-11T23:00:00Z', { coachingRequestId: 'req-approved-1' }],
  ['class-private-2', '2026-03-11T20:00:00Z', '2026-03-11T21:00:00Z', { coachingRequestId: 'req-approved-2' }],
  ['class-future', '2030-03-12T22:00:00Z', '2030-03-12T23:00:00Z'],
  ['class-other-gym', '2030-03-12T22:00:00Z', '2030-03-12T23:00:00Z', { org: OTHER_ORG_ID }],
  // The same id in both gyms, booked and marked in the other gym only.
  ['class-shared', '2030-03-13T22:00:00Z', '2030-03-13T23:00:00Z'],
  ['class-shared', '2030-03-13T22:00:00Z', '2030-03-13T23:00:00Z', { org: OTHER_ORG_ID }],
  // Cancelled and ended, after the limit day: a family is not sent it (familyView), staff are.
  ['class-cancelled-ended', '2026-03-10T22:00:00Z', '2026-03-10T23:00:00Z', { status: 'cancelled' }],
];

async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [org],
    );
  }
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'coach', $7, 'microsoft'), ($2, 'coach', $7, 'microsoft'),
            ($3, 'organization_admin', $7, 'microsoft'), ($4, 'admin', $7, 'microsoft'),
            ($5, 'athlete', $7, 'microsoft'), ($6, 'parent', $7, 'microsoft')`,
    [COACH_ID, OTHER_COACH_ID, ORG_ADMIN_ID, ADMIN_ID, ATHLETE_ACCOUNT_ID, PARENT_ACCOUNT_ID, ORG_ID],
  );
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Window Athlete One', '2011-05-06', 'fly', 'active', 'contact', true, $5, now(), now()),
            ($1, $3, 'Window Athlete Two', '2012-03-04', 'fly', 'active', 'contact', true, $5, now(), now()),
            ($1, $4, 'Window Athlete Three', '1990-03-04', 'fly', 'active', 'contact', true, $5, now(), now())`,
    [ORG_ID, ATHLETE_ID, SECOND_ATHLETE_ID, THIRD_ATHLETE_ID, COACH_ID],
  );
  await client.query(
    `insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, 'parent-win', $2, 'Linked Guardian')`,
    [ORG_ID, PARENT_ACCOUNT_ID],
  );
  await client.query(
    `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete) values ($1, 'parent-win', $2, 'parent')`,
    [ORG_ID, ATHLETE_ID],
  );

  // Coaching requests, all made long before the limit day.
  const requests: Array<[string, string, string]> = [
    ['req-pending-old', ATHLETE_ID, 'pending'],
    ['req-approved-1', ATHLETE_ID, 'approved'],
    ['req-approved-2', SECOND_ATHLETE_ID, 'approved'],
    ['req-approved-no-class', ATHLETE_ID, 'approved'],
    ['req-declined-old', ATHLETE_ID, 'declined'],
  ];
  for (const [requestId, athleteId, status] of requests) {
    await client.query(
      `insert into pilot.scheduler_coaching_requests
         (organization_id, request_id, athlete_id, requested_by_role, requested_by_account_id, preferred_at, goals, status,
          assigned_coach_account_id, created_at, updated_at)
       values ($1, $2, $3, 'parent', $4, '2026-01-20T17:00:00Z', 'Footwork', $5, $6, '2026-01-05T12:00:00Z', '2026-01-06T12:00:00Z')`,
      [ORG_ID, requestId, athleteId, PARENT_ACCOUNT_ID, status, status === 'approved' ? COACH_ID : null],
    );
  }

  for (const [classId, startAt, endAt, opts] of CLASSES) {
    await insertClass(client, classId, startAt, endAt, opts);
  }
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, 'ATH-OTHER-GYM', 'Other Gym Athlete', '2011-05-06', 'fly', 'active', 'contact', true, $2, now(), now())`,
    [OTHER_ORG_ID, COACH_ID],
  );
  for (const classId of ['class-shared', 'class-other-gym']) {
    await client.query(
      `insert into pilot.scheduler_registrations (organization_id, registration_id, class_id, athlete_id, requested_by_role, requested_by_account_id, status)
       values ($1, $2, $3, 'ATH-OTHER-GYM', 'coach', $4, 'registered')`,
      [OTHER_ORG_ID, `reg-other-${classId}`, classId, COACH_ID],
    );
    await client.query(
      `insert into pilot.scheduler_attendance (organization_id, attendance_id, class_id, athlete_id, status, method, checked_in_by_role, checked_in_by_account_id, note, checked_in_at)
       values ($1, $2, $3, 'ATH-OTHER-GYM', 'present', 'coach_override', 'coach', $4, 'Other gym note', now())`,
      [OTHER_ORG_ID, `att-other-${classId}`, classId, COACH_ID],
    );
  }
  await client.query(
    `insert into pilot.scheduler_coaching_requests
       (organization_id, request_id, athlete_id, requested_by_role, requested_by_account_id, preferred_at, goals, status)
     values ($1, 'req-approved-1', 'ATH-OTHER-GYM', 'coach', $2, '2026-01-20T17:00:00Z', 'Other gym goals', 'approved')`,
    [OTHER_ORG_ID, COACH_ID],
  );
  await client.query(`update pilot.scheduler_classes set coaching_request_id = 'req-approved-1' where organization_id = $1 and class_id = 'class-other-gym'`, [OTHER_ORG_ID]);
  await client.query(
    `insert into pilot.scheduler_classes (organization_id, class_id, title, start_at, end_at, location, capacity, scheduled_by_account_id, coach_account_id, status)
     values ($1, 'class-recent', 'Recent class', now() - interval '3 days', now() - interval '3 days' + interval '1 hour', 'Main Floor', 20, $2, $2, 'open')`,
    [ORG_ID, COACH_ID],
  );

  // Bookings and marks.
  const bookings: Array<[string, string]> = [
    ['class-old', ATHLETE_ID], ['class-old', SECOND_ATHLETE_ID],
    ['class-eve', ATHLETE_ID],
    ['class-straddle', ATHLETE_ID], ['class-straddle', SECOND_ATHLETE_ID],
    ['class-private-1', ATHLETE_ID], ['class-private-2', SECOND_ATHLETE_ID],
    ['class-future', ATHLETE_ID], ['class-future', SECOND_ATHLETE_ID], ['class-future', THIRD_ATHLETE_ID],
    ['class-recent', ATHLETE_ID], ['class-recent', SECOND_ATHLETE_ID],
    ['class-cancelled-ended', ATHLETE_ID],
  ];
  for (const [classId, athleteId] of bookings) {
    await client.query(
      `insert into pilot.scheduler_registrations (organization_id, registration_id, class_id, athlete_id, requested_by_role, requested_by_account_id, status, created_at, updated_at)
       values ($1, $2, $3, $4, 'coach', $5, 'registered', '2026-01-10T12:00:00Z', '2026-01-10T12:00:00Z')`,
      [ORG_ID, `reg-${classId}-${athleteId}`, classId, athleteId, COACH_ID],
    );
  }
  const marks: Array<[string, string, string]> = [
    ['class-old', ATHLETE_ID, 'present'], ['class-old', SECOND_ATHLETE_ID, 'absent'],
    ['class-eve', ATHLETE_ID, 'excused'],
    ['class-straddle', ATHLETE_ID, 'present'], ['class-straddle', SECOND_ATHLETE_ID, 'present'],
    ['class-recent', ATHLETE_ID, 'present'], ['class-recent', SECOND_ATHLETE_ID, 'absent'],
  ];
  for (const [classId, athleteId, status] of marks) {
    await client.query(
      `insert into pilot.scheduler_attendance (organization_id, attendance_id, class_id, athlete_id, status, method, checked_in_by_role, checked_in_by_account_id, note, checked_in_at)
       values ($1, $2, $3, $4, $5, 'coach_override', 'coach', $6, 'A coach note', now())`,
      [ORG_ID, `att-${classId}-${athleteId}`, classId, athleteId, status, COACH_ID],
    );
  }
  activeClient = client;
  return client;
}

async function insertClass(client: Client, ...[classId, startAt, endAt, opts]: Klass): Promise<void> {
  await client.query(
    `insert into pilot.scheduler_classes (organization_id, class_id, title, start_at, end_at, location, capacity, scheduled_by_account_id, coach_account_id, status, coaching_request_id)
     values ($1, $2, $2, $3, $4, 'Main Floor', 20, $5, $5, $6, $7)`,
    [opts?.org ?? ORG_ID, classId, startAt, endAt, COACH_ID, opts?.status ?? 'open', opts?.coachingRequestId ?? null],
  );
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

type Caller = { name: string; accountId: string; role: string; athleteId: string | null };
const CALLERS: Caller[] = [
  { name: 'athlete', accountId: ATHLETE_ACCOUNT_ID, role: 'athlete', athleteId: ATHLETE_ID },
  { name: 'parent', accountId: PARENT_ACCOUNT_ID, role: 'parent', athleteId: null },
  { name: 'coach who runs the classes', accountId: COACH_ID, role: 'coach', athleteId: null },
  { name: 'coach who runs none', accountId: OTHER_COACH_ID, role: 'coach', athleteId: null },
  { name: 'organization_admin', accountId: ORG_ADMIN_ID, role: 'organization_admin', athleteId: null },
  { name: 'admin', accountId: ADMIN_ID, role: 'admin', athleteId: null },
];

type Answer = { status: number; body: Record<string, unknown> };
async function read(caller: Caller, query = ''): Promise<Answer> {
  (requirePrincipal as jest.Mock).mockResolvedValue({
    accountId: caller.accountId,
    role: caller.role,
    organizationId: ORG_ID,
    athleteId: caller.athleteId,
    sessionToken: 'token',
    authProvider: 'microsoft',
  });
  const response = await schedulerGET(new NextRequest(`http://localhost/api/pilot/scheduler${query}`));
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const COLLECTIONS = {
  classes: 'class_id',
  registrations: 'registration_id',
  coaching_requests: 'request_id',
  attendance: 'attendance_id',
} as const;
type Collection = keyof typeof COLLECTIONS;

function rows(answer: Answer, collection: Collection): Array<Record<string, unknown>> {
  return answer.body[collection] as Array<Record<string, unknown>>;
}
function ids(answer: Answer, collection: Collection): string[] {
  return rows(answer, collection).map((row) => String(row[COLLECTIONS[collection]])).sort();
}

/** Every row of `part` is in `whole`, field for field; and the reader's own fields match. */
function expectSubset(part: Answer, whole: Answer): void {
  expect(part.status).toBe(200);
  expect(whole.status).toBe(200);
  for (const key of ['ok', 'role', 'athlete_id', 'viewer_is_adult']) {
    expect(part.body[key]).toEqual(whole.body[key]);
  }
  for (const collection of Object.keys(COLLECTIONS) as Collection[]) {
    const key = COLLECTIONS[collection];
    const wholeById = new Map(rows(whole, collection).map((row) => [row[key], row]));
    for (const row of rows(part, collection)) {
      expect(wholeById.get(row[key])).toEqual(row);
    }
  }
}

describe('a schedule read with no limit answers as before', () => {
  test('every role: the old class, its bookings and marks are all there', async () => {
    const client = await freshDatabase('sw_whole');
    try {
      const whole = await read(CALLERS[4]);
      expect(whole.status).toBe(200);
      expect(ids(whole, 'classes')).toEqual([
        'class-cancelled-ended', 'class-eve', 'class-future', 'class-old', 'class-private-1', 'class-private-2', 'class-recent',
        'class-shared', 'class-straddle',
      ]);
      expect(ids(whole, 'attendance')).toContain('att-class-old-ATH-WIN-1');
      expect(ids(whole, 'coaching_requests')).toHaveLength(5);
    } finally {
      await client.end();
    }
  });
});

describe(`from=${LIMIT_DAY}`, () => {
  test.each(CALLERS)('$name: a subset of the whole answer, with the days before the limit gone', async (caller) => {
    const client = await freshDatabase('sw_from_subset');
    try {
      const whole = await read(caller);
      const limited = await read(caller, `?from=${LIMIT_DAY}`);
      expectSubset(limited, whole);

      // The class that ended at 22:00 at the gym the evening before is out, though it ended after
      // UTC midnight; the class that started before the gym's midnight and ends after it is in.
      const classes = ids(limited, 'classes');
      expect(classes).not.toContain('class-old');
      expect(classes).not.toContain('class-eve');
      expect(classes).toContain('class-straddle');
      expect(classes).toContain('class-future');
      expect(classes).not.toContain('class-other-gym');
      for (const collection of ['registrations', 'attendance'] as const) {
        for (const row of rows(limited, collection)) {
          expect(['class-old', 'class-eve']).not.toContain(row.class_id);
        }
      }
      // Coaching requests are not narrowed by date (Overwatch Q2 = B on #2770).
      expect(ids(limited, 'coaching_requests')).toEqual(ids(whole, 'coaching_requests'));
    } finally {
      await client.end();
    }
  });

  test('the seat count is the whole one: a shown class comes with all of its bookings', async () => {
    const client = await freshDatabase('sw_from_seats');
    try {
      for (const caller of CALLERS) {
        const limited = await read(caller, `?from=${LIMIT_DAY}`);
        const whole = await read(caller);
        const seats = (answer: Answer, classId: string) =>
          rows(answer, 'classes').find((row) => row.class_id === classId)?.registered_count;
        expect(seats(limited, 'class-future')).toBe(3);
        expect(seats(limited, 'class-straddle')).toBe(seats(whole, 'class-straddle'));
      }
    } finally {
      await client.end();
    }
  });

  test('the staff answer holds every booking and mark of each shown class, and nothing else', async () => {
    const client = await freshDatabase('sw_from_staff');
    try {
      const limited = await read(CALLERS[4], `?from=${LIMIT_DAY}`);
      expect(ids(limited, 'registrations')).toEqual([
        'reg-class-cancelled-ended-ATH-WIN-1',
        'reg-class-future-ATH-WIN-1', 'reg-class-future-ATH-WIN-2', 'reg-class-future-ATH-WIN-3',
        'reg-class-private-1-ATH-WIN-1', 'reg-class-private-2-ATH-WIN-2',
        'reg-class-recent-ATH-WIN-1', 'reg-class-recent-ATH-WIN-2',
        'reg-class-straddle-ATH-WIN-1', 'reg-class-straddle-ATH-WIN-2',
      ]);
      expect(ids(limited, 'attendance')).toEqual([
        'att-class-recent-ATH-WIN-1', 'att-class-recent-ATH-WIN-2',
        'att-class-straddle-ATH-WIN-1', 'att-class-straddle-ATH-WIN-2',
      ]);
    } finally {
      await client.end();
    }
  });

  test('the pending request, a request with no class, and a shown private session\'s request stay; the family still sees its private session', async () => {
    const client = await freshDatabase('sw_from_private');
    try {
      const parent = await read(CALLERS[1], `?from=${LIMIT_DAY}`);
      expect(ids(parent, 'coaching_requests')).toEqual([
        'req-approved-1', 'req-approved-no-class', 'req-declined-old', 'req-pending-old',
      ]);
      expect(ids(parent, 'classes')).toContain('class-private-1');
      // Another family's private session never reaches this family, limited or not.
      expect(ids(parent, 'classes')).not.toContain('class-private-2');
    } finally {
      await client.end();
    }
  });
});

describe('class_id=', () => {
  test.each(CALLERS)('$name: a subset of the whole answer, holding only that class', async (caller) => {
    const client = await freshDatabase('sw_class_subset');
    try {
      const whole = await read(caller);
      for (const classId of ['class-straddle', 'class-old', 'class-private-1', 'class-private-2', 'class-recent', 'class-shared', 'class-cancelled-ended']) {
        const one = await read(caller, `?class_id=${classId}`);
        expectSubset(one, whole);
        for (const collection of ['classes', 'registrations', 'attendance'] as const) {
          for (const row of rows(one, collection)) expect(row.class_id).toBe(classId);
        }
        // Everything the whole answer had for this class, the class read has too.
        for (const collection of ['classes', 'registrations', 'attendance'] as const) {
          expect(ids(one, collection)).toEqual(
            rows(whole, collection).filter((row) => row.class_id === classId).map((row) => String(row[COLLECTIONS[collection]])).sort(),
          );
        }
      }
    } finally {
      await client.end();
    }
  });

  test('a class from three days ago reads whole, though a from=today read would leave it out', async () => {
    const client = await freshDatabase('sw_class_recent');
    try {
      const coach = CALLERS[2];
      const one = await read(coach, '?class_id=class-recent');
      expect(ids(one, 'classes')).toEqual(['class-recent']);
      expect(ids(one, 'registrations')).toEqual(['reg-class-recent-ATH-WIN-1', 'reg-class-recent-ATH-WIN-2']);
      expect(ids(one, 'attendance')).toEqual(['att-class-recent-ATH-WIN-1', 'att-class-recent-ATH-WIN-2']);
      expect(rows(one, 'classes')[0].registered_count).toBe(2);
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
      expect(ids(await read(coach, `?from=${today}`), 'classes')).not.toContain('class-recent');
    } finally {
      await client.end();
    }
  });

  test('a private session comes with the request it was booked from, and only that one', async () => {
    const client = await freshDatabase('sw_class_private');
    try {
      const parent = await read(CALLERS[1], '?class_id=class-private-1');
      expect(ids(parent, 'classes')).toEqual(['class-private-1']);
      expect(ids(parent, 'coaching_requests')).toEqual(['req-approved-1']);
      const admin = await read(CALLERS[4], '?class_id=class-straddle');
      expect(ids(admin, 'coaching_requests')).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test("another gym's class, or one that does not exist, answers with no class", async () => {
    const client = await freshDatabase('sw_class_absent');
    try {
      for (const classId of ['class-other-gym', 'class-missing']) {
        const answer = await read(CALLERS[4], `?class_id=${classId}`);
        expect(answer.status).toBe(200);
        for (const collection of Object.keys(COLLECTIONS) as Collection[]) {
          expect(rows(answer, collection)).toEqual([]);
        }
      }
    } finally {
      await client.end();
    }
  });
});

describe('what a narrowed read still leaves out', () => {
  test("one id in two gyms: only this gym's class, and none of the other gym's bookings, marks or requests", async () => {
    const client = await freshDatabase('sw_shared_id');
    try {
      for (const query of ['?class_id=class-shared', `?from=${LIMIT_DAY}`, '?class_id=class-other-gym']) {
        const answer = await read(CALLERS[4], query);
        for (const row of rows(answer, 'registrations')) expect(row.athlete_id).not.toBe('ATH-OTHER-GYM');
        for (const row of rows(answer, 'attendance')) expect(row.athlete_id).not.toBe('ATH-OTHER-GYM');
        for (const row of rows(answer, 'coaching_requests')) expect(row.athlete_id).not.toBe('ATH-OTHER-GYM');
      }
      const shared = await read(CALLERS[4], '?class_id=class-shared');
      expect(ids(shared, 'classes')).toEqual(['class-shared']);
      expect(rows(shared, 'classes')[0].registered_count).toBe(0);
      expect(rows(shared, 'registrations')).toEqual([]);
      expect(rows(shared, 'attendance')).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test('a cancelled class that has ended reaches staff, not a family, under from and class_id alike', async () => {
    const client = await freshDatabase('sw_cancelled_ended');
    try {
      for (const query of [`?from=${LIMIT_DAY}`, '?class_id=class-cancelled-ended']) {
        expect(ids(await read(CALLERS[4], query), 'classes')).toContain('class-cancelled-ended');
        for (const family of [CALLERS[0], CALLERS[1]]) {
          const answer = await read(family, query);
          expect(ids(answer, 'classes')).not.toContain('class-cancelled-ended');
          for (const row of rows(answer, 'registrations')) expect(row.class_id).not.toBe('class-cancelled-ended');
        }
      }
    } finally {
      await client.end();
    }
  });

  test("a deleted athlete's bookings, marks and requests stay out of a narrowed read", async () => {
    const client = await freshDatabase('sw_deleted');
    try {
      await client.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG_ID, SECOND_ATHLETE_ID]);
      for (const query of ['', `?from=${LIMIT_DAY}`, '?class_id=class-straddle', '?class_id=class-private-2']) {
        const answer = await read(CALLERS[4], query);
        for (const collection of ['registrations', 'attendance', 'coaching_requests'] as const) {
          for (const row of rows(answer, collection)) expect(row.athlete_id).not.toBe(SECOND_ATHLETE_ID);
        }
      }
      const seats = rows(await read(CALLERS[4], '?class_id=class-future'), 'classes')[0].registered_count;
      expect(seats).toBe(2);
    } finally {
      await client.end();
    }
  });

  test('the board role is refused before any ask is read, good or bad', async () => {
    const client = await freshDatabase('sw_board');
    try {
      const board: Caller = { name: 'board', accountId: 'acct-win-board', role: 'board', athleteId: null };
      const whole = await read(board);
      expect(whole.status).toBe(403);
      for (const query of [`?from=${LIMIT_DAY}`, '?class_id=class-straddle', '?from=bad', '?from=1&class_id=2']) {
        const answer = await read(board, query);
        expect({ status: answer.status, body: answer.body }).toEqual({ status: whole.status, body: whole.body });
      }
    } finally {
      await client.end();
    }
  });
});

describe('a bad ask is a 400 that says what is wrong, never everything', () => {
  const BAD: Array<[string, string]> = [
    ['?from=', 'from must be one gym day written YYYY-MM-DD'],
    ['?from=2026-13-01', 'from must be one gym day written YYYY-MM-DD'],
    ['?from=2026-02-30', 'from must be one gym day written YYYY-MM-DD'],
    ['?from=yesterday', 'from must be one gym day written YYYY-MM-DD'],
    ['?from=2026-03-10&from=2026-03-11', 'from must be one gym day written YYYY-MM-DD'],
    ['?class_id=', 'class_id must be one class id'],
    ['?class_id=a&class_id=b', 'class_id must be one class id'],
    ['?from=2026-03-10&class_id=class-straddle', 'Ask for from or class_id, not both'],
  ];
  test('every role, every bad ask', async () => {
    const client = await freshDatabase('sw_bad');
    try {
      for (const [query, words] of BAD) {
        for (const caller of CALLERS) {
          const answer = await read(caller, query);
          expect({ query, caller: caller.name, status: answer.status, error: answer.body.error }).toEqual({
            query, caller: caller.name, status: 400, error: words,
          });
          expect(answer.body.classes).toBeUndefined();
        }
      }
    } finally {
      await client.end();
    }
  });
});
