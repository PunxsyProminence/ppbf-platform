// Real PostgreSQL-backed test for barrierReportHandledMarks.ts and the inbox order in
// intake.ts's listBarrierReports (lane COACHNEED-1, PR c; review finding 23B-F5; rules 1-7
// approved on #2629, the permission line on #2677). './db' is mocked to route into the embedded
// server (the stoppedComing.pg.test.ts pattern, withTransaction included), so the module's real
// SQL -- and audit.ts's, achievements.ts's, sessionStaffNotes.ts's and access.ts's -- runs against
// pilot.barrier_report_handled_marks as the full schema builds it, guard trigger and partial
// unique index included.
//
// What needs a real database to prove:
//   * a mark, a repeat, a take-back by another staff member and a mark again write the rows and
//     the audit rows the rules name, in the same transaction (a failed audit leaves no mark);
//   * only staff with an active membership here, for a barrier report of this gym whose athlete
//     they may read, can write; anything else writes nothing;
//   * the inbox lists open reports first and names the marker by staff name, never an account id.
//
// Disposable, local-only embedded Postgres. It NEVER connects to production or staging.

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

import type { PoolClient } from 'pg';

import * as access from './access';
import type { ActorIdentity } from './access';
import { describeHandledMarks, markBarrierReportHandled, setBarrierReportHandled } from './barrierReportHandledMarks';
import { queryOne } from './db';
import * as sessionStaffNotes from './sessionStaffNotes';
import type { PilotRole } from './contracts';
import { ForbiddenError, NotFoundError } from './errors';
import { listBarrierReports } from './intake';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-barrier-handled-module-pg-test-${process.pid}-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const DATABASE_NAME = 'ppbf_test_barrier_handled_module';
const T = 'pilot.barrier_report_handled_marks';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let client: Client;
let gymCount = 0;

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

interface Gym {
  organizationId: string;
  coach: ActorIdentity;
  coach2: ActorIdentity;
  admin: ActorIdentity;
  /** A coach account with no name on record. */
  nameless: ActorIdentity;
  guardianId: string;
  /** ada's home report, ada's ride report, ben's home report, and a non-barrier coach note about ada. */
  reports: { adaHome: string; adaRide: string; benHome: string; adaNote: string };
}

async function staffMember(organizationId: string, accountId: string, role: PilotRole, name: string | null, active = true) {
  await client.query('insert into pilot.accounts (account_id, role, organization_id) values ($1, $2, $3)', [accountId, role, organizationId]);
  await client.query(
    'insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, $4)',
    [accountId, organizationId, role, active],
  );
  if (name !== null) {
    await client.query(
      'insert into pilot.account_profiles (organization_id, account_id, staff_display_name) values ($1, $2, $3)',
      [organizationId, accountId, name],
    );
  }
}

async function report(organizationId: string, athleteId: string, authorId: string, noteType: string, minutesAgo: number): Promise<string> {
  const { rows } = await client.query(
    `insert into pilot.coach_observations (organization_id, note_id, athlete_id, coach_account_id, note_type, note_text, created_at)
     values ($1, gen_random_uuid(), $2, $3, $4, 'words of the report', now() - ($5 || ' minutes')::interval)
     returning note_id::text as note_id`,
    [organizationId, athleteId, authorId, noteType, String(minutesAgo)],
  );
  return rows[0].note_id as string;
}

/** A gym with two named coaches, a named organization admin, a nameless coach, a guardian, athletes ada and ben, and four notes. */
async function newGym(label: string): Promise<Gym> {
  gymCount += 1;
  const organizationId = `org-barrier-${label}-${gymCount}`;
  await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [organizationId]);
  const ids = {
    coach: `acct-bh-coach-${gymCount}`, coach2: `acct-bh-coach2-${gymCount}`, admin: `acct-bh-admin-${gymCount}`,
    nameless: `acct-bh-nameless-${gymCount}`, guardian: `acct-bh-guardian-${gymCount}`,
  };
  await staffMember(organizationId, ids.coach, 'coach', 'Jordan');
  await staffMember(organizationId, ids.coach2, 'coach', 'Sam');
  await staffMember(organizationId, ids.admin, 'organization_admin', 'Pat');
  await staffMember(organizationId, ids.nameless, 'coach', null);
  await client.query('insert into pilot.accounts (account_id, role, organization_id) values ($1, $2, $3)', [ids.guardian, 'parent', organizationId]);
  for (const athleteId of ['ada', 'ben']) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
          coach_id, created_at, updated_at)
       values ($1, $2, $2, '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
      [organizationId, athleteId, ids.coach],
    );
  }
  const reports = {
    adaHome: await report(organizationId, 'ada', ids.guardian, 'home_barrier', 30),
    adaRide: await report(organizationId, 'ada', ids.guardian, 'transportation_barrier', 20),
    benHome: await report(organizationId, 'ben', ids.guardian, 'home_barrier', 10),
    adaNote: await report(organizationId, 'ada', ids.coach, 'coach_observation', 5),
  };
  const actor = (accountId: string, role: PilotRole): ActorIdentity => ({ organizationId, accountId, role, athleteId: null });
  return {
    organizationId,
    coach: actor(ids.coach, 'coach'),
    coach2: actor(ids.coach2, 'coach'),
    admin: actor(ids.admin, 'organization_admin'),
    nameless: actor(ids.nameless, 'coach'),
    guardianId: ids.guardian,
    reports,
  };
}

async function marks(gym: Gym, noteId: string) {
  const { rows } = await client.query(
    `select marked_by_account_id, marked_by_role, cleared_by_account_id, cleared_kind, cleared_at is not null as ended
       from ${T} where organization_id = $1 and note_id = $2::uuid order by marked_at, cleared_at nulls last`,
    [gym.organizationId, noteId],
  );
  return rows;
}

async function audits(gym: Gym) {
  const { rows } = await client.query(
    `select event_type, actor_account_id, actor_role, details
       from pilot.audit_events where organization_id = $1 and entity_type = 'barrier_report_handled_mark' order by audit_id`,
    [gym.organizationId],
  );
  return rows;
}

const markCount = async (gym: Gym) =>
  (await client.query(`select count(*)::int as n from ${T} where organization_id = $1`, [gym.organizationId])).rows[0].n as number;

describe('COACHNEED-1 PR c: a family barrier report marked handled, on a real database', () => {
  test('a mark, a repeat, a take-back by another coach, a second take-back and a mark again: rows and audit rows as the rules say', async () => {
    const gym = await newGym('cycle');
    const note = gym.reports.adaHome;
    await expect(markBarrierReportHandled(gym.coach, note, true)).resolves.toBe('marked');
    // Rule 1: one mark for the report, gym-wide; a second staff member's mark writes nothing.
    await expect(markBarrierReportHandled(gym.coach2, note, true)).resolves.toBe('already_handled');
    // Rule 2: any current reader may take back anyone's mark.
    await expect(markBarrierReportHandled(gym.coach2, note, false)).resolves.toBe('taken_back');
    await expect(markBarrierReportHandled(gym.coach, note, false)).resolves.toBe('not_handled');
    // Rule 3: marking again is a new row; the ended one is kept.
    await expect(markBarrierReportHandled(gym.admin, note, true)).resolves.toBe('marked');

    expect(await marks(gym, note)).toEqual([
      { marked_by_account_id: gym.coach.accountId, marked_by_role: 'coach', cleared_by_account_id: gym.coach2.accountId, cleared_kind: 'taken_back', ended: true },
      { marked_by_account_id: gym.admin.accountId, marked_by_role: 'organization_admin', cleared_by_account_id: null, cleared_kind: null, ended: false },
    ]);
    // Rule 4: one audit row per write, nothing for the two that wrote nothing.
    expect(await audits(gym)).toEqual([
      { event_type: 'create', actor_account_id: gym.coach.accountId, actor_role: 'coach', details: { athlete_id: 'ada', note_id: note } },
      { event_type: 'update', actor_account_id: gym.coach2.accountId, actor_role: 'coach',
        details: { athlete_id: 'ada', note_id: note, action: 'clear', cleared_kind: 'taken_back' } },
      { event_type: 'create', actor_account_id: gym.admin.accountId, actor_role: 'organization_admin', details: { athlete_id: 'ada', note_id: note } },
    ]);
  });

  test('a failed audit write leaves no mark: the write and its record go together', async () => {
    const gym = await newGym('audit');
    await client.query(`create or replace function pilot.zz_refuse_handled_audit() returns trigger language plpgsql as $$
      begin
        if new.entity_type = 'barrier_report_handled_mark' then raise exception 'audit refused for the test'; end if;
        return new;
      end $$`);
    await client.query('create trigger zz_refuse_handled_audit before insert on pilot.audit_events for each row execute function pilot.zz_refuse_handled_audit()');
    try {
      await expect(markBarrierReportHandled(gym.coach, gym.reports.adaHome, true)).rejects.toThrow('audit refused for the test');
      expect(await markCount(gym)).toBe(0);
    } finally {
      await client.query('drop trigger zz_refuse_handled_audit on pilot.audit_events');
      await client.query('drop function pilot.zz_refuse_handled_audit()');
    }
    // And a take-back whose audit fails leaves the mark current.
    await expect(markBarrierReportHandled(gym.coach, gym.reports.adaHome, true)).resolves.toBe('marked');
    await client.query(`create or replace function pilot.zz_refuse_handled_audit() returns trigger language plpgsql as $$
      begin
        if new.entity_type = 'barrier_report_handled_mark' then raise exception 'audit refused for the test'; end if;
        return new;
      end $$`);
    await client.query('create trigger zz_refuse_handled_audit before insert on pilot.audit_events for each row execute function pilot.zz_refuse_handled_audit()');
    try {
      await expect(markBarrierReportHandled(gym.coach, gym.reports.adaHome, false)).rejects.toThrow('audit refused for the test');
      expect((await marks(gym, gym.reports.adaHome)).map((row) => row.ended)).toEqual([false]);
    } finally {
      await client.query('drop trigger zz_refuse_handled_audit on pilot.audit_events');
      await client.query('drop function pilot.zz_refuse_handled_audit()');
    }
  });

  test('who may not mark: a family or athlete role, staff with no active membership here, staff of another gym', async () => {
    const gym = await newGym('who');
    const other = await newGym('other');
    const note = gym.reports.adaHome;
    await expect(markBarrierReportHandled({ ...gym.coach, accountId: gym.guardianId, role: 'parent' }, note, true)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(markBarrierReportHandled({ ...gym.coach, role: 'athlete', athleteId: 'ada' }, note, true)).rejects.toBeInstanceOf(ForbiddenError);
    // A coach whose membership here is no longer active.
    await client.query('update pilot.organization_memberships set active_flag = false where account_id = $1 and organization_id = $2',
      [gym.coach2.accountId, gym.organizationId]);
    await expect(markBarrierReportHandled(gym.coach2, note, true)).rejects.toBeInstanceOf(ForbiddenError);
    // A coach of the other gym, naming this gym's report id from their own gym: not a report there.
    await expect(markBarrierReportHandled(other.coach, note, true)).rejects.toBeInstanceOf(NotFoundError);
    // A coach of the other gym claiming this gym in the actor: no membership here.
    await expect(markBarrierReportHandled({ ...other.coach, organizationId: gym.organizationId }, note, true)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await markCount(gym)).toBe(0);
    expect(await audits(gym)).toEqual([]);
  });

  test('what may not be marked: a note that is not a barrier report, an unknown or malformed id, a deleted athlete\'s report', async () => {
    const gym = await newGym('what');
    await expect(markBarrierReportHandled(gym.coach, gym.reports.adaNote, true)).rejects.toBeInstanceOf(NotFoundError);
    await expect(markBarrierReportHandled(gym.coach, '00000000-0000-4000-8000-000000000000', true)).rejects.toBeInstanceOf(NotFoundError);
    await expect(markBarrierReportHandled(gym.coach, 'not-a-uuid', true)).rejects.toBeInstanceOf(NotFoundError);
    await client.query('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [gym.organizationId, 'ben']);
    await expect(markBarrierReportHandled(gym.coach, gym.reports.benHome, true)).rejects.toBeInstanceOf(NotFoundError);
    expect(await markCount(gym)).toBe(0);
  });

  test('the inbox lists open reports first, each newest first, and names the marker by staff name, never an account id', async () => {
    const gym = await newGym('inbox');
    // The oldest report is handled by a named coach; the middle one by a coach with no name on record.
    await markBarrierReportHandled(gym.coach, gym.reports.adaHome, true);
    await markBarrierReportHandled(gym.nameless, gym.reports.adaRide, true);
    const page = await listBarrierReports(gym.organizationId, ['ada', 'ben'], 25);
    expect(page.reports.map((row) => row.note_id)).toEqual([gym.reports.benHome, gym.reports.adaRide, gym.reports.adaHome]);
    expect(page.reports.map((row) => row.handled_by_role)).toEqual([null, 'coach', 'coach']);
    // The non-barrier note is never in the inbox.
    expect(page.reports.map((row) => row.note_id)).not.toContain(gym.reports.adaNote);

    const named = await describeHandledMarks(gym.organizationId, page.reports.map((row) => (
      row.handled_at && row.handled_by_role
        ? { handled_at: row.handled_at, handled_by_account_id: row.handled_by_account_id, handled_by_role: row.handled_by_role }
        : null
    )));
    expect(named[0]).toBeNull();
    expect(named[1]).toEqual({ by_name: null, by_role: 'coach', at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) });
    expect(named[2]).toEqual({ by_name: 'Jordan', by_role: 'coach', at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) });
    expect(JSON.stringify(named)).not.toContain(gym.coach.accountId);

    // Taken back, the report is open again and moves back up among the open ones (newest first).
    await markBarrierReportHandled(gym.coach2, gym.reports.adaHome, false);
    const again = await listBarrierReports(gym.organizationId, ['ada', 'ben'], 25);
    expect(again.reports.map((row) => row.note_id)).toEqual([gym.reports.benHome, gym.reports.adaHome, gym.reports.adaRide]);

    // Cut off at two: both open reports are on the page.
    const cut = await listBarrierReports(gym.organizationId, ['ada', 'ben'], 2);
    expect(cut.truncated).toBe(true);
    expect(cut.reports.every((row) => row.handled_at === null)).toBe(true);
  });

  test('an organization admin is named as such when they cannot be named', async () => {
    const gym = await newGym('office');
    await client.query('delete from pilot.account_profiles where account_id = $1', [gym.admin.accountId]);
    await markBarrierReportHandled(gym.admin, gym.reports.benHome, true);
    const page = await listBarrierReports(gym.organizationId, ['ben'], 25);
    const [only] = await describeHandledMarks(gym.organizationId, page.reports.map((row) => (
      row.handled_at && row.handled_by_role
        ? { handled_at: row.handled_at, handled_by_account_id: row.handled_by_account_id, handled_by_role: row.handled_by_role }
        : null
    )));
    expect(only).toEqual({ by_name: null, by_role: 'office', at: expect.any(String) });
  });

  /* Review of #2677: nothing above runs two writes at once, or reaches the checks inside the
     transaction (they are shadowed by the checks before it). These do. */

  async function secondConnection(): Promise<{ other: Client; pid: number }> {
    const other = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
    await other.connect();
    const { rows } = await other.query('select pg_backend_pid() as pid');
    return { other, pid: rows[0].pid as number };
  }

  async function waitUntilBlocked(pid: number) {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const { rows } = await client.query('select wait_event_type from pg_stat_activity where pid = $1', [pid]);
      if (rows[0]?.wait_event_type === 'Lock') return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`backend ${pid} never waited on a lock`);
  }

  async function write(on: Client, actor: ActorIdentity, noteId: string, athleteId: string, handled: boolean) {
    await on.query('BEGIN');
    try {
      const outcome = await setBarrierReportHandled(on as unknown as PoolClient, { actor, role: 'coach', noteId, athleteId, handled });
      await on.query('COMMIT');
      return outcome;
    } catch (error) {
      await on.query('ROLLBACK').catch(() => {});
      throw error;
    }
  }

  test('two coaches marking at once: the second waits, then answers already handled; one current mark, one audit row', async () => {
    const gym = await newGym('race-mark');
    const note = gym.reports.adaHome;
    const { other, pid } = await secondConnection();
    try {
      await client.query('BEGIN');
      await expect(setBarrierReportHandled(client as unknown as PoolClient, { actor: gym.coach, role: 'coach', noteId: note, athleteId: 'ada', handled: true }))
        .resolves.toBe('marked');
      const second = write(other, gym.coach2, note, 'ada', true);
      await waitUntilBlocked(pid);
      await client.query('COMMIT');
      await expect(second).resolves.toBe('already_handled');
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      await other.end();
    }
    expect((await marks(gym, note)).filter((row) => !row.ended)).toHaveLength(1);
    expect(await audits(gym)).toHaveLength(1);
  });

  test('two coaches taking back at once: the second waits, then answers not handled; ended once, one audit row for it', async () => {
    const gym = await newGym('race-back');
    const note = gym.reports.adaHome;
    await markBarrierReportHandled(gym.coach, note, true);
    const { other, pid } = await secondConnection();
    try {
      await client.query('BEGIN');
      await expect(setBarrierReportHandled(client as unknown as PoolClient, { actor: gym.coach, role: 'coach', noteId: note, athleteId: 'ada', handled: false }))
        .resolves.toBe('taken_back');
      const second = write(other, gym.coach2, note, 'ada', false);
      await waitUntilBlocked(pid);
      await client.query('COMMIT');
      await expect(second).resolves.toBe('not_handled');
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      await other.end();
    }
    expect(await marks(gym, note)).toEqual([expect.objectContaining({ cleared_by_account_id: gym.coach.accountId, ended: true })]);
    expect((await audits(gym)).map((row) => row.event_type)).toEqual(['create', 'update']);
  });

  test('inside the transaction: a membership ended after the first check stops the write', async () => {
    const gym = await newGym('relock-member');
    await client.query('update pilot.organization_memberships set active_flag = false where account_id = $1 and organization_id = $2',
      [gym.coach.accountId, gym.organizationId]);
    // The first check answered before the membership ended.
    const spy = jest.spyOn(sessionStaffNotes, 'staffNoteRoleInOrganization').mockResolvedValueOnce('coach');
    try {
      await expect(markBarrierReportHandled(gym.coach, gym.reports.adaHome, true)).rejects.toBeInstanceOf(ForbiddenError);
    } finally {
      spy.mockRestore();
    }
    expect(await markCount(gym)).toBe(0);
  });

  test('inside the transaction: an athlete soft-deleted after the first check stops the write', async () => {
    const gym = await newGym('relock-athlete');
    await client.query('update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2', [gym.organizationId, 'ada']);
    // The reader check answered before the athlete was deleted.
    const spy = jest.spyOn(access, 'assertActorCanAccessAthlete').mockResolvedValueOnce(undefined);
    try {
      await expect(markBarrierReportHandled(gym.coach, gym.reports.adaHome, true)).rejects.toBeInstanceOf(NotFoundError);
    } finally {
      spy.mockRestore();
    }
    expect(await markCount(gym)).toBe(0);
  });

  test('inside the transaction: a report deleted after it was found stops the write', async () => {
    const gym = await newGym('relock-report');
    const note = gym.reports.adaHome;
    const original = jest.mocked(queryOne).getMockImplementation();
    let deleted = false;
    jest.mocked(queryOne).mockImplementation((async (text: string, params: unknown[] = []) => {
      const found = await client.query(text, params);
      // The report goes right after the module's own lookup of it, before the transaction.
      if (!deleted && /from pilot\.coach_observations/.test(text)) {
        deleted = true;
        await client.query('delete from pilot.coach_observations where organization_id = $1 and note_id = $2::uuid', [gym.organizationId, note]);
      }
      return found.rows[0] ?? null;
    }) as never);
    try {
      await expect(markBarrierReportHandled(gym.coach, note, true)).rejects.toBeInstanceOf(NotFoundError);
    } finally {
      jest.mocked(queryOne).mockImplementation(original as never);
    }
    expect(deleted).toBe(true);
    expect(await markCount(gym)).toBe(0);
  });
});

