// Real PostgreSQL-backed test: editing a class (CLASSEDIT-1, 12B-F11).
//
// App Overwatch's GO on #2724 asked two things of this suite: that a lowered
// capacity is compared with the registrations read under the same lock, and
// that two edits at once cannot both pass the stale-form check. Both are
// properties of the row lock editSchedulerClass takes, so each is driven here
// on two real connections, one of them held mid-transaction until the other is
// seen waiting on the lock. Also: what an edit leaves alone (registrations,
// attendance, the other classes of a weekly set), the waitlist a raised
// capacity seats, the refusals read on the database's clock, and the one audit
// row that is written with the edit or not at all.
//
// Spins up the same disposable, local-only embedded Postgres the other pg
// suites use. It NEVER connects to production or staging.

import { AsyncLocalStorage } from 'node:async_hooks';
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

// Which connection a call runs on: the one the test chose with mockConnection.run, else the default.
const mockConnection = new AsyncLocalStorage<Client>();
let mockDefaultClient: Client | null = null;
function mockClient(): Client {
  const client = mockConnection.getStore() ?? mockDefaultClient;
  if (!client) throw new Error('test bug: no active embedded client');
  return client;
}

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => (await mockClient().query(text, params)).rows),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => (await mockClient().query(text, params)).rows[0] ?? null),
  // A real BEGIN/COMMIT on the chosen connection, so the edit runs under the lock it takes in production.
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    const client = mockClient();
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

// The real audit writer, with two switches: fail the write, or hold it (so the
// edit's transaction, and its lock, stay open) until a test lets it go.
let mockFailAudit = false;
let mockAuditGate: Promise<void> | null = null;
jest.mock('./audit', () => {
  const actual = jest.requireActual('./audit');
  return {
    ...actual,
    writePilotAuditEvent: jest.fn(async (...args: Parameters<typeof actual.writePilotAuditEvent>) => {
      if (mockAuditGate) {
        const gate = mockAuditGate;
        mockAuditGate = null;
        await gate;
      }
      if (mockFailAudit) throw new Error('audit insert failed (test)');
      return actual.writePilotAuditEvent(...args);
    }),
  };
});

jest.mock('./http', () => ({
  ...jest.requireActual('./http'),
  requirePrincipal: jest.fn(),
}));

import { POST as schedulerPOST } from '@/app/api/pilot/scheduler/route';

import { requirePrincipal } from './http';
import { editSchedulerClass, type ClassEditFields, type EditClassOutcome } from './schedulerDb';

jest.setTimeout(180_000);

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-edit-class-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const ORG_ID = 'org-edit-class';
const OTHER_ORG_ID = 'org-edit-class-other';
const COACH_ID = 'acct-coach-1';
const OTHER_COACH_ID = 'acct-coach-2';
const ADMIN_ID = 'acct-admin-1';
const CLASS_ID = 'class-edit-1';
const NEXT_WEEK_ID = 'class-edit-2';
const ATHLETES = ['ATH-E1', 'ATH-E2', 'ATH-E3', 'ATH-E4', 'ATH-E5', 'ATH-E6'];

const OFFICE = { accountId: ADMIN_ID, isOffice: true, isCoach: false };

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

const openClients: Client[] = [];

async function connect(name: string): Promise<Client> {
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  openClients.push(client);
  return client;
}

/** A fresh database with one gym, its staff and athletes, and two classes a week apart. */
async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = await connect(name);
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, $1, 'active'), ($2, $2, 'active') on conflict do nothing`,
    [ORG_ID, OTHER_ORG_ID],
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, active_flag)
     values ($1, 'coach', $4, 'microsoft', true),
            ($2, 'coach', $4, 'microsoft', true),
            ($3, 'organization_admin', $4, 'microsoft', true)`,
    [COACH_ID, OTHER_COACH_ID, ADMIN_ID, ORG_ID],
  );
  // Staff belong to a gym by their membership there; a class names a coach by it.
  await client.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role)
     select account_id, organization_id, role from pilot.accounts where organization_id = $1`,
    [ORG_ID],
  );
  for (const [index, athleteId] of ATHLETES.entries()) {
    await client.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, $3, '2011-05-06', 'fly', 'active', 'contact', true, $4, now(), now())`,
      [ORG_ID, athleteId, `Edit Athlete ${index + 1}`, COACH_ID],
    );
  }
  await client.query(
    `insert into pilot.scheduler_classes (organization_id, class_id, title, start_at, end_at, location, capacity, scheduled_by_account_id, coach_account_id, status)
     values ($1, $2, 'Youth Boxing', date_trunc('minute', now()) + interval '1 day', date_trunc('minute', now()) + interval '1 day 1 hour', 'Main Floor', 10, $4, $5, 'open'),
            ($1, $3, 'Youth Boxing', date_trunc('minute', now()) + interval '8 days', date_trunc('minute', now()) + interval '8 days 1 hour', 'Main Floor', 10, $4, $5, 'open')`,
    [ORG_ID, CLASS_ID, NEXT_WEEK_ID, ADMIN_ID, COACH_ID],
  );
  mockDefaultClient = client;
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

afterEach(async () => {
  mockDefaultClient = null;
  mockFailAudit = false;
  mockAuditGate = null;
  while (openClients.length > 0) await openClients.pop()!.end().catch(() => {});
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

/** The class's six edit fields as stored now: what a form opened now would carry. */
async function stored(client: Client, classId = CLASS_ID): Promise<ClassEditFields> {
  const { rows } = await client.query(
    `select title, (extract(epoch from start_at) * 1000)::float8 as start_ms,
            (extract(epoch from end_at) * 1000)::float8 as end_ms, location, capacity, coach_account_id
       from pilot.scheduler_classes where organization_id = $1 and class_id = $2`,
    [ORG_ID, classId],
  );
  const row = rows[0];
  return {
    title: row.title,
    start_at: new Date(Number(row.start_ms)).toISOString(),
    end_at: new Date(Number(row.end_ms)).toISOString(),
    location: row.location,
    capacity: Number(row.capacity),
    coach_account_id: row.coach_account_id,
  };
}

async function register(client: Client, athleteId: string, status: 'registered' | 'waitlisted', createdAt: string) {
  await client.query(
    `insert into pilot.scheduler_registrations (organization_id, registration_id, class_id, athlete_id,
       requested_by_role, requested_by_account_id, parent_reviewed, status, created_at, updated_at)
     values ($1, $2, $3, $4, 'coach', $5, false, $6, $7::timestamptz, $7::timestamptz)`,
    [ORG_ID, `reg-${athleteId}`, CLASS_ID, athleteId, COACH_ID, status, createdAt],
  );
}

function edit(opened: ClassEditFields, next: ClassEditFields, actor = OFFICE): Promise<EditClassOutcome> {
  return editSchedulerClass({
    organizationId: ORG_ID,
    classId: CLASS_ID,
    actor,
    coverAudit: null,
    opened,
    next,
    updatedAt: new Date().toISOString(),
    audit: ({ before, after, movedUp }) => ({
      event_type: 'update',
      actor_account_id: actor.accountId,
      actor_role: actor.isOffice ? 'organization_admin' : 'coach',
      organization_id: ORG_ID,
      entity_type: 'scheduler_class',
      entity_id: CLASS_ID,
      details: {
        action: 'edit_class',
        class_id: CLASS_ID,
        before,
        after,
        moved_up: movedUp.map((row) => ({ registration_id: row.registrationId, athlete_id: row.athleteId })),
      },
      shadow_mirror: false,
    }),
  });
}

async function auditRows(client: Client) {
  const { rows } = await client.query(
    `select actor_account_id, details from pilot.audit_events
      where organization_id = $1 and entity_type = 'scheduler_class' and details->>'action' = 'edit_class'
      order by created_at`,
    [ORG_ID],
  );
  return rows;
}

/** Waits until `pid` is blocked on a lock, or fails the test after 10 s. */
async function waitUntilBlocked(observer: Client, pid: number): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const { rows } = await observer.query('select wait_event_type from pg_stat_activity where pid = $1', [pid]);
    if (rows[0]?.wait_event_type === 'Lock') return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`backend ${pid} never waited on a lock`);
}

async function backendPid(client: Client): Promise<number> {
  return Number((await client.query('select pg_backend_pid() as pid')).rows[0].pid);
}

describe('editing a class (CLASSEDIT-1)', () => {
  test('an edit changes the six fields of this class only; registrations and the next week stay byte-identical', async () => {
    const client = await freshDatabase('edit_class_fields');
    await register(client, 'ATH-E1', 'registered', '2026-12-01T10:00:00Z');
    const nextWeekBefore = (await client.query(
      'select * from pilot.scheduler_classes where organization_id = $1 and class_id = $2', [ORG_ID, NEXT_WEEK_ID],
    )).rows;
    const registrationsBefore = (await client.query('select * from pilot.scheduler_registrations order by registration_id')).rows;

    const opened = await stored(client);
    const next: ClassEditFields = {
      title: 'Youth Boxing (moved)',
      start_at: new Date(Date.parse(opened.start_at) + 30 * 60_000).toISOString(),
      end_at: new Date(Date.parse(opened.end_at) + 45 * 60_000).toISOString(),
      location: 'Ring Two',
      capacity: 8,
      coach_account_id: OTHER_COACH_ID,
    };
    const result = await edit(opened, next);
    expect(result).toEqual(expect.objectContaining({ outcome: 'edited', status: 'open', movedUp: [] }));

    expect(await stored(client)).toEqual(next);
    expect((await client.query(
      'select * from pilot.scheduler_classes where organization_id = $1 and class_id = $2', [ORG_ID, NEXT_WEEK_ID],
    )).rows).toEqual(nextWeekBefore);
    expect((await client.query('select * from pilot.scheduler_registrations order by registration_id')).rows)
      .toEqual(registrationsBefore);

    const audits = await auditRows(client);
    expect(audits).toHaveLength(1);
    expect(audits[0].actor_account_id).toBe(ADMIN_ID);
    expect(audits[0].details).toEqual({
      action: 'edit_class',
      class_id: CLASS_ID,
      before: {
        title: opened.title, start_at: opened.start_at, end_at: opened.end_at,
        location: opened.location, capacity: opened.capacity, coach_account_id: opened.coach_account_id,
      },
      after: next,
      moved_up: [],
    });
  });

  test('a save that changes nothing writes nothing', async () => {
    const client = await freshDatabase('edit_class_unchanged');
    const before = (await client.query('select * from pilot.scheduler_classes order by class_id')).rows;
    const opened = await stored(client);
    expect(await edit(opened, opened)).toEqual({ outcome: 'unchanged', status: 'open' });
    expect((await client.query('select * from pilot.scheduler_classes order by class_id')).rows).toEqual(before);
    expect(await auditRows(client)).toHaveLength(0);
  });

  test('the audit row is written with the edit or not at all: a failed audit takes the edit back', async () => {
    const client = await freshDatabase('edit_class_audit_rollback');
    const opened = await stored(client);
    mockFailAudit = true;
    await expect(edit(opened, { ...opened, location: 'Ring Two' })).rejects.toThrow('audit insert failed (test)');
    expect(await stored(client)).toEqual(opened);
  });

  test('a capacity raised over a waitlist seats the earliest athletes under no all-training hold (Q3 = A)', async () => {
    const client = await freshDatabase('edit_class_waitlist');
    await client.query(`update pilot.scheduler_classes set capacity = 2, status = 'full' where class_id = $1`, [CLASS_ID]);
    await register(client, 'ATH-E1', 'registered', '2026-12-01T10:00:00Z');
    await register(client, 'ATH-E2', 'registered', '2026-12-01T10:01:00Z');
    await register(client, 'ATH-E3', 'waitlisted', '2026-12-01T10:02:00Z'); // held: skipped
    await register(client, 'ATH-E4', 'waitlisted', '2026-12-01T10:03:00Z');
    await register(client, 'ATH-E5', 'waitlisted', '2026-12-01T10:04:00Z');
    await register(client, 'ATH-E6', 'waitlisted', '2026-12-01T10:05:00Z');
    await client.query(
      `insert into pilot.training_holds (organization_id, hold_id, athlete_id, scope, reason_category,
         athlete_explanation, placed_by_account_id, placed_by_role, status)
       values ($1, 'hold-e3', 'ATH-E3', 'all_training', 'medical', 'Resting.', $2, 'coach', 'active')`,
      [ORG_ID, COACH_ID],
    );

    const opened = await stored(client);
    const result = await edit(opened, { ...opened, capacity: 4 });
    expect(result).toEqual(expect.objectContaining({
      outcome: 'edited',
      status: 'full',
      movedUp: [{ registrationId: 'reg-ATH-E4', athleteId: 'ATH-E4' }, { registrationId: 'reg-ATH-E5', athleteId: 'ATH-E5' }],
    }));
    const statuses = (await client.query(
      'select athlete_id, status from pilot.scheduler_registrations where class_id = $1 order by athlete_id', [CLASS_ID],
    )).rows;
    expect(statuses).toEqual([
      { athlete_id: 'ATH-E1', status: 'registered' },
      { athlete_id: 'ATH-E2', status: 'registered' },
      { athlete_id: 'ATH-E3', status: 'waitlisted' },
      { athlete_id: 'ATH-E4', status: 'registered' },
      { athlete_id: 'ATH-E5', status: 'registered' },
      { athlete_id: 'ATH-E6', status: 'waitlisted' },
    ]);
    expect((await auditRows(client))[0].details.moved_up).toEqual([
      { registration_id: 'reg-ATH-E4', athlete_id: 'ATH-E4' },
      { registration_id: 'reg-ATH-E5', athlete_id: 'ATH-E5' },
    ]);
  });

  test('a capacity lowered to the registered count reads full; any other edit moves nobody up', async () => {
    const client = await freshDatabase('edit_class_full');
    await register(client, 'ATH-E1', 'registered', '2026-12-01T10:00:00Z');
    await register(client, 'ATH-E2', 'registered', '2026-12-01T10:01:00Z');
    await register(client, 'ATH-E3', 'waitlisted', '2026-12-01T10:02:00Z');
    const opened = await stored(client);
    const result = await edit(opened, { ...opened, capacity: 2 });
    expect(result).toEqual(expect.objectContaining({ outcome: 'edited', status: 'full', movedUp: [] }));
    const again = await stored(client);
    expect(await edit(again, { ...again, title: 'Youth Boxing (renamed)' }))
      .toEqual(expect.objectContaining({ outcome: 'edited', status: 'full', movedUp: [] }));
    expect((await client.query(
      `select status from pilot.scheduler_registrations where registration_id = 'reg-ATH-E3'`,
    )).rows[0].status).toBe('waitlisted');
  });

  test('refused, read on the database: attendance taken, a class that has ended, a cancelled class; nothing written', async () => {
    const client = await freshDatabase('edit_class_refusals');
    const opened = await stored(client);

    await client.query(
      `insert into pilot.scheduler_attendance (organization_id, attendance_id, class_id, athlete_id, status, method,
         checked_in_by_role, checked_in_by_account_id, note, checked_in_at, updated_at)
       values ($1, 'att-1', $2, 'ATH-E1', 'present', 'coach_override', 'coach', $3, '', now(), now())`,
      [ORG_ID, CLASS_ID, COACH_ID],
    );
    expect(await edit(opened, { ...opened, location: 'Ring Two' })).toEqual({ outcome: 'refused', refusal: 'attendance_taken' });
    await client.query('delete from pilot.scheduler_attendance');

    await client.query(
      `update pilot.scheduler_classes set start_at = now() - interval '2 hours', end_at = now() - interval '1 hour' where class_id = $1`,
      [CLASS_ID],
    );
    const ended = await stored(client);
    expect(await edit(ended, { ...ended, location: 'Ring Two' })).toEqual({ outcome: 'refused', refusal: 'ended' });

    await client.query(`update pilot.scheduler_classes set status = 'cancelled', end_at = now() + interval '1 hour' where class_id = $1`, [CLASS_ID]);
    const cancelled = await stored(client);
    expect(await edit(cancelled, { ...cancelled, location: 'Ring Two' })).toEqual({ outcome: 'refused', refusal: 'cancelled' });

    expect((await stored(client)).location).toBe('Main Floor');
    expect(await auditRows(client)).toHaveLength(0);
  });

  test('a coach edits their own class before the start and cannot hand it to another coach', async () => {
    const client = await freshDatabase('edit_class_coach');
    const coach = { accountId: COACH_ID, isOffice: false, isCoach: true };
    const opened = await stored(client);
    expect(await edit(opened, { ...opened, coach_account_id: OTHER_COACH_ID }, coach))
      .toEqual({ outcome: 'refused', refusal: 'coach_office_only' });
    expect(await edit(opened, { ...opened, location: 'Ring Two' }, { accountId: OTHER_COACH_ID, isOffice: false, isCoach: true }))
      .toEqual({ outcome: 'refused', refusal: 'not_class_coach' });
    expect(await edit(opened, { ...opened, location: 'Ring Two' }, coach))
      .toEqual(expect.objectContaining({ outcome: 'edited' }));
  });

  test('a private session, read from its real coaching request: office only, start, end and place only (Q2 = A)', async () => {
    const client = await freshDatabase('edit_class_private');
    await client.query(
      `insert into pilot.scheduler_coaching_requests
         (organization_id, request_id, athlete_id, requested_by_role, requested_by_account_id, preferred_at, goals, status, assigned_coach_account_id)
       values ($1, 'req-1', 'ATH-E1', 'coach', $2, now() + interval '1 day', 'Footwork', 'approved', $2)`,
      [ORG_ID, COACH_ID],
    );
    await client.query(
      `update pilot.scheduler_classes set coaching_request_id = 'req-1', title = 'Private session', capacity = 1 where class_id = $1`,
      [CLASS_ID],
    );
    const opened = await stored(client);
    const coach = { accountId: COACH_ID, isOffice: false, isCoach: true };
    expect(await edit(opened, { ...opened, location: 'Ring Two' }, coach)).toEqual({ outcome: 'refused', refusal: 'private_session_office' });
    expect(await edit(opened, { ...opened, coach_account_id: OTHER_COACH_ID })).toEqual({ outcome: 'refused', refusal: 'private_session_fields' });
    expect(await edit(opened, { ...opened, location: 'Ring Two' })).toEqual(expect.objectContaining({ outcome: 'edited' }));
    expect((await client.query(
      `select coaching_request_id, coach_account_id from pilot.scheduler_classes where class_id = $1`, [CLASS_ID],
    )).rows[0]).toEqual({ coaching_request_id: 'req-1', coach_account_id: COACH_ID });
  });

  test('a session run tied to the class holds its start and end; its place can still change (Q4 = A)', async () => {
    const client = await freshDatabase('edit_class_tied_run');
    await client.query(
      `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
       values ($1, 'boxing', 'Boxing', 'striking', 'head_impact') on conflict do nothing`,
      [ORG_ID],
    );
    await client.query(
      `insert into pilot.session_scripts (organization_id, script_id, lineage_id, version, name, created_by_account_id)
       values ($1, 'scr-1', 'scr-1', 1, 'Plan', $2)`,
      [ORG_ID, COACH_ID],
    );
    await client.query(
      `insert into pilot.session_script_runs (organization_id, run_id, script_id, script_version, delivered_by_account_id, delivered_on, class_id)
       values ($1, 'run-1', 'scr-1', 1, $2, current_date, $3)`,
      [ORG_ID, COACH_ID, CLASS_ID],
    );
    const opened = await stored(client);
    const moved = new Date(Date.parse(opened.start_at) + 30 * 60_000).toISOString();
    expect(await edit(opened, { ...opened, start_at: moved })).toEqual({ outcome: 'refused', refusal: 'session_tied' });
    expect(await edit(opened, { ...opened, location: 'Ring Two' })).toEqual(expect.objectContaining({ outcome: 'edited' }));
    expect((await client.query(`select class_id from pilot.session_script_runs where run_id = 'run-1'`)).rows[0].class_id).toBe(CLASS_ID);
  });

  test("an edit never moves the class's updated_at backwards", async () => {
    const client = await freshDatabase('edit_class_updated_at');
    await client.query(`update pilot.scheduler_classes set updated_at = now() + interval '5 minutes' where class_id = $1`, [CLASS_ID]);
    const later = (await client.query(`select updated_at from pilot.scheduler_classes where class_id = $1`, [CLASS_ID])).rows[0].updated_at;
    const opened = await stored(client);
    await edit(opened, { ...opened, location: 'Ring Two' });
    const after = (await client.query(`select updated_at from pilot.scheduler_classes where class_id = $1`, [CLASS_ID])).rows[0].updated_at;
    expect(after.getTime()).toBeGreaterThanOrEqual(later.getTime());
  });

  test("another gym's id edits nothing", async () => {
    const client = await freshDatabase('edit_class_other_gym');
    const opened = await stored(client);
    const result = await editSchedulerClass({
      organizationId: OTHER_ORG_ID,
      classId: CLASS_ID,
      actor: OFFICE,
      coverAudit: null,
      opened,
      next: { ...opened, location: 'Ring Two' },
      updatedAt: new Date().toISOString(),
      audit: () => { throw new Error('no audit for a class that is not there'); },
    });
    expect(result).toEqual({ outcome: 'not_found' });
    expect((await stored(client)).location).toBe('Main Floor');
  });
});

describe('two at once: the class row lock (GO on #2724)', () => {
  test('a registration landing while the edit waits is counted: a capacity cut below it is refused', async () => {
    const client = await freshDatabase('edit_class_capacity_race');
    const registrar = await connect('edit_class_capacity_race');
    const editor = await connect('edit_class_capacity_race');
    for (const [index, athleteId] of ['ATH-E1', 'ATH-E2', 'ATH-E3'].entries()) {
      await register(client, athleteId, 'registered', `2026-12-01T10:0${index}:00Z`);
    }
    const opened = await stored(client);

    // A registration in flight, holding the class row as register_class does.
    await registrar.query('BEGIN');
    await registrar.query(
      `select 1 from pilot.scheduler_classes where organization_id = $1 and class_id = $2 for update`, [ORG_ID, CLASS_ID],
    );
    await registrar.query(
      `insert into pilot.scheduler_registrations (organization_id, registration_id, class_id, athlete_id,
         requested_by_role, requested_by_account_id, parent_reviewed, status, created_at, updated_at)
       values ($1, 'reg-ATH-E4', $2, 'ATH-E4', 'coach', $3, false, 'registered', now(), now())`,
      [ORG_ID, CLASS_ID, COACH_ID],
    );

    // The edit cuts capacity to the three it would see without the lock.
    const editorPid = await backendPid(editor);
    const pending = mockConnection.run(editor, () => edit(opened, { ...opened, capacity: 3 }));
    await waitUntilBlocked(client, editorPid);
    await registrar.query('COMMIT');

    expect(await pending).toEqual({ outcome: 'refused', refusal: 'capacity_below', registered: 4 });
    expect((await stored(client)).capacity).toBe(10);
  });

  test('two edits opened on the same values: the second waits, sees the first, and is refused as changed', async () => {
    const client = await freshDatabase('edit_class_edit_race');
    const first = await connect('edit_class_edit_race');
    const second = await connect('edit_class_edit_race');
    const opened = await stored(client);

    // The first edit is held at its audit write, inside its transaction, with the row locked.
    let release!: () => void;
    mockAuditGate = new Promise<void>((resolve) => { release = resolve; });
    const firstResult = mockConnection.run(first, () => edit(opened, { ...opened, title: 'First title' }));
    while (mockAuditGate) await new Promise((resolve) => setTimeout(resolve, 10));

    const secondPid = await backendPid(second);
    const secondResult = mockConnection.run(second, () => edit(opened, { ...opened, location: 'Second place' }));
    await waitUntilBlocked(client, secondPid);
    release();

    expect(await firstResult).toEqual(expect.objectContaining({ outcome: 'edited' }));
    expect(await secondResult).toEqual({
      outcome: 'refused',
      refusal: 'changed',
      current: { ...opened, title: 'First title' },
    });
    expect(await stored(client)).toEqual({ ...opened, title: 'First title' });
    expect(await auditRows(client)).toHaveLength(1);
  });
});

describe('36-F4 and 36-F5 (App Overwatch on #2738)', () => {
  async function dbNowMs(client: Client): Promise<number> {
    const { rows } = await client.query('select (extract(epoch from now()) * 1000)::float8 as ms');
    return Number(rows[0].ms);
  }

  test('36-F4: moving a class so it ends at or before now is refused and writes nothing; a later time is taken', async () => {
    const client = await freshDatabase('edit_class_time_passed');
    const before = (await client.query('select * from pilot.scheduler_classes order by class_id')).rows;
    const opened = await stored(client);
    const now = await dbNowMs(client);
    const intoPast = {
      ...opened,
      start_at: new Date(now - 2 * 3600_000).toISOString(),
      end_at: new Date(now - 3600_000).toISOString(),
    };
    expect(await edit(opened, intoPast)).toEqual({ outcome: 'refused', refusal: 'time_passed' });
    // A start and end both moved, the end a minute before now.
    expect(await edit(opened, { ...opened, start_at: new Date(now - 3 * 3600_000).toISOString(), end_at: new Date(now - 60_000).toISOString() }))
      .toEqual({ outcome: 'refused', refusal: 'time_passed' });
    expect((await client.query('select * from pilot.scheduler_classes order by class_id')).rows).toEqual(before);
    expect(await auditRows(client)).toHaveLength(0);

    // The class can still be moved to a time to come, and so is never stuck.
    const later = { ...opened, start_at: new Date(now + 26 * 3600_000).toISOString(), end_at: new Date(now + 27 * 3600_000).toISOString() };
    expect(await edit(opened, later)).toEqual(expect.objectContaining({ outcome: 'edited' }));
    expect(await stored(client)).toEqual(later);
  });

  test('36-F4: a running class whose times are left alone still changes its place', async () => {
    const client = await freshDatabase('edit_class_running_place');
    await client.query(
      `update pilot.scheduler_classes set start_at = now() - interval '10 minutes', end_at = now() + interval '50 minutes' where class_id = $1`,
      [CLASS_ID],
    );
    const opened = await stored(client);
    expect(await edit(opened, { ...opened, location: 'Ring Two' })).toEqual(expect.objectContaining({ outcome: 'edited' }));
    expect((await stored(client)).location).toBe('Ring Two');
  });

  test('PR d item 1: a start moved to a time already gone is refused by the database clock, though the end is still to come', async () => {
    const client = await freshDatabase('edit_class_start_passed');
    const before = (await client.query('select * from pilot.scheduler_classes order by class_id')).rows;
    const opened = await stored(client);
    const now = await dbNowMs(client);
    const startGone = { ...opened, start_at: new Date(now - 60_000).toISOString(), end_at: new Date(now + 3600_000).toISOString() };
    const coach = { accountId: COACH_ID, isOffice: false, isCoach: true };
    expect(await edit(opened, startGone, coach)).toEqual({ outcome: 'refused', refusal: 'time_passed' });
    expect(await edit(opened, startGone)).toEqual({ outcome: 'refused', refusal: 'time_passed' });
    expect((await client.query('select * from pilot.scheduler_classes order by class_id')).rows).toEqual(before);
    expect(await auditRows(client)).toHaveLength(0);
  });

  test('PR d item 3: a private session moved past 480 minutes long is refused and writes nothing; 480 is taken', async () => {
    const client = await freshDatabase('edit_class_session_length');
    await client.query(
      `insert into pilot.scheduler_coaching_requests
         (organization_id, request_id, athlete_id, requested_by_role, requested_by_account_id, preferred_at, goals, status, assigned_coach_account_id)
       values ($1, 'req-1', 'ATH-E1', 'coach', $2, now() + interval '1 day', 'Footwork', 'approved', $2)`,
      [ORG_ID, COACH_ID],
    );
    await client.query(
      `update pilot.scheduler_classes set coaching_request_id = 'req-1', title = 'Private session', capacity = 1 where class_id = $1`,
      [CLASS_ID],
    );
    const opened = await stored(client);
    const start = Date.parse(opened.start_at);
    const before = (await client.query('select * from pilot.scheduler_classes order by class_id')).rows;
    expect(await edit(opened, { ...opened, end_at: new Date(start + 481 * 60_000).toISOString() }))
      .toEqual({ outcome: 'refused', refusal: 'session_too_long' });
    expect((await client.query('select * from pilot.scheduler_classes order by class_id')).rows).toEqual(before);
    expect(await auditRows(client)).toHaveLength(0);
    expect(await edit(opened, { ...opened, end_at: new Date(start + 480 * 60_000).toISOString() }))
      .toEqual(expect.objectContaining({ outcome: 'edited' }));
  });

  test('36-F5: a second press after a lost reply is unchanged, not "changed by someone else", and writes nothing', async () => {
    const client = await freshDatabase('edit_class_second_press');
    const opened = await stored(client);
    const next = { ...opened, title: 'Youth Boxing (moved)', location: 'Ring Two' };
    // The first press is saved; its answer never reaches the screen.
    expect(await edit(opened, next)).toEqual(expect.objectContaining({ outcome: 'edited' }));
    const afterFirst = (await client.query('select * from pilot.scheduler_classes order by class_id')).rows;

    // The second press carries the same form: opened on the old values, sending the new.
    expect(await edit(opened, next)).toEqual({ outcome: 'unchanged', status: 'open' });
    expect((await client.query('select * from pilot.scheduler_classes order by class_id')).rows).toEqual(afterFirst);
    expect(await auditRows(client)).toHaveLength(1);

    // Any other value from that stale form is still refused as changed.
    expect(await edit(opened, { ...next, capacity: 9 })).toEqual({ outcome: 'refused', refusal: 'changed', current: next });
  });
});

describe('through the route', () => {
  function post(body: Record<string, unknown>) {
    return schedulerPOST(new NextRequest('http://localhost/api/pilot/scheduler', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }));
  }

  test('the office moves a class and names another active coach; the row and its one audit row agree', async () => {
    const client = await freshDatabase('edit_class_route');
    (requirePrincipal as jest.Mock).mockResolvedValue({
      accountId: ADMIN_ID, role: 'organization_admin', organizationId: ORG_ID, athleteId: null,
      sessionToken: 'token', authProvider: 'microsoft',
    });
    const opened = await stored(client);
    const next = { ...opened, location: 'Ring Two', coach_account_id: OTHER_COACH_ID };
    const res = await post({ action: 'edit_class', class_id: CLASS_ID, ...next, opened });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, class_id: CLASS_ID, changed: true, status: 'open', moved_up: 0 });
    expect(await stored(client)).toEqual(next);
    const audits = await auditRows(client);
    expect(audits).toHaveLength(1);
    expect(audits[0].details).toEqual({
      action: 'edit_class',
      class_id: CLASS_ID,
      before: { location: 'Main Floor', coach_account_id: COACH_ID },
      after: { location: 'Ring Two', coach_account_id: OTHER_COACH_ID },
      moved_up: [],
    });
  });

  test('36-F4 through the route: a time already passed is refused with the ruling\'s words, nothing written', async () => {
    const client = await freshDatabase('edit_class_route_time_passed');
    (requirePrincipal as jest.Mock).mockResolvedValue({
      accountId: ADMIN_ID, role: 'organization_admin', organizationId: ORG_ID, athleteId: null,
      sessionToken: 'token', authProvider: 'microsoft',
    });
    const opened = await stored(client);
    const past = Date.now() - 24 * 3600_000;
    const res = await post({
      action: 'edit_class', class_id: CLASS_ID, ...opened,
      start_at: new Date(past).toISOString(), end_at: new Date(past + 3600_000).toISOString(), opened,
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(expect.objectContaining({ error: 'That time has already passed. Pick a later one.' }));
    expect(await stored(client)).toEqual(opened);
    expect(await auditRows(client)).toHaveLength(0);
  });

  // 18A-F5 (CLASSEDIT-1 PR c), in this lane's suite: the register's stored note through the route.
  test('18A-F5: a staff mark with no note keeps the stored note, an empty note erases it, a typed one replaces it', async () => {
    const client = await freshDatabase('attendance_note_route');
    (requirePrincipal as jest.Mock).mockResolvedValue({
      accountId: ADMIN_ID, role: 'organization_admin', organizationId: ORG_ID, athleteId: null,
      sessionToken: 'token', authProvider: 'microsoft',
    });
    await register(client, 'ATH-E1', 'registered', '2026-12-01T10:00:00Z');
    const stored = async () => (await client.query(
      'select status, note from pilot.scheduler_attendance where organization_id = $1 and class_id = $2 and athlete_id = $3',
      [ORG_ID, CLASS_ID, 'ATH-E1'],
    )).rows[0];
    const mark = async (extra: Record<string, unknown>) => {
      const res = await post({ action: 'attendance_checkin', class_id: CLASS_ID, athlete_id: 'ATH-E1', ...extra });
      expect(res.status).toBe(200);
    };

    await mark({ status: 'absent', note: '  Away at a tournament  ' });
    expect(await stored()).toEqual({ status: 'absent', note: 'Away at a tournament' });

    await mark({ status: 'excused' });
    expect(await stored()).toEqual({ status: 'excused', note: 'Away at a tournament' });

    await mark({ status: 'excused', note: 'Back Friday' });
    expect(await stored()).toEqual({ status: 'excused', note: 'Back Friday' });

    await mark({ status: 'present', note: '' });
    expect(await stored()).toEqual({ status: 'present', note: '' });

    // The bulk action: an entry with no note keeps it too.
    await mark({ status: 'present', note: 'Kept by bulk' });
    const bulk = await post({ action: 'bulk_attendance_checkin', class_id: CLASS_ID, entries: [{ athlete_id: 'ATH-E1', status: 'absent' }] });
    expect(bulk.status).toBe(200);
    expect(await stored()).toEqual({ status: 'absent', note: 'Kept by bulk' });
  });

  test("another gym's office cannot reach the class", async () => {
    const client = await freshDatabase('edit_class_route_other_gym');
    (requirePrincipal as jest.Mock).mockResolvedValue({
      accountId: 'acct-other-admin', role: 'organization_admin', organizationId: OTHER_ORG_ID, athleteId: null,
      sessionToken: 'token', authProvider: 'microsoft',
    });
    const opened = await stored(client);
    const res = await post({ action: 'edit_class', class_id: CLASS_ID, ...opened, location: 'Ring Two', opened });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Missing class record' });
    expect((await stored(client)).location).toBe('Main Floor');
  });
});
