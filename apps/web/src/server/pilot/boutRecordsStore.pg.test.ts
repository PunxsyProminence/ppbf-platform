// Real PostgreSQL-backed test for the bout records store (Backbone P8; lane
// BB-2, PR BB2-8). The store runs as written; only the pool (db.ts, pointed at
// the embedded server) is a stand-in.
//
// What needs a real database to prove:
//   * one result per fight (plan Q5 A): a linked bout reads its entry's result,
//     not recorded until the entry has one; an unlinked bout keeps its own;
//   * what the database leaves to the app (BB2-2, #2312): a linked bout is the
//     competition's day, under its body, never in a cancelled competition; a
//     linked restriction is live, the member's, and starts on or after the bout;
//   * set-once writes with who and the database's time (the app's clock is
//     set to 2001 to tell them apart); a refused write leaves no audit row;
//     the audit row is written on the write's own transaction, field names only;
//   * the share locks: a cancel, a withdrawal or a restriction void another
//     session has not yet committed makes the write wait, then refuse;
//   * an entry with a live bout reads a readable refusal on withdrawal.
//
// Test data only. Disposable, local-only embedded Postgres; it NEVER connects
// to production or staging.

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
/** The client object the last transaction handed to the store. */
let mockLastTransaction: unknown = null;
/** When set, the next transaction to start stops before its COMMIT, says so, and waits for `release`. */
let mockHold: { atCommit: () => void; release: Promise<void> } | null = null;

jest.mock('./audit', () => {
  const actual = jest.requireActual('./audit');
  return { ...actual, writePilotAuditEvent: jest.fn(actual.writePilotAuditEvent) };
});

jest.mock('./db', () => {
  const actual = jest.requireActual('./db');
  return {
    ...actual,
    query: jest.fn(async (text: string, params: unknown[] = []) => {
      if (!activeClient) throw new Error('test bug: no active embedded client');
      return (await activeClient.query(text, params)).rows;
    }),
    queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
      if (!activeClient) throw new Error('test bug: no active embedded client');
      return (await activeClient.query(text, params)).rows[0] ?? null;
    }),
    withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
      if (!activeClient) throw new Error('test bug: no active embedded client');
      const client = activeClient;
      const hold = mockHold;
      mockHold = null;
      await client.query('BEGIN');
      try {
        mockLastTransaction = { query: (text: string, values: unknown[]) => client.query(text, values) };
        const result = await fn(mockLastTransaction);
        if (hold) {
          hold.atCommit();
          await hold.release;
        }
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      }
    }),
  };
});

import {
  type RecordBoutInput,
  answerBoutRestriction,
  getBoutById,
  linkBoutRestriction,
  listBouts,
  recordBout,
  voidBout,
} from './boutRecords';
import { writePilotAuditEvent } from './audit';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import { addCompetitionEntry, recordEntryResult, setCompetitionStatus, withdrawCompetitionEntry } from './externalCompetition';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-bout-records-store-pg-test-${process.pid}-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-bouts';
const ADMIN_ID = 'acct-bouts-admin';
const COACH_ID = 'acct-bouts-coach';
const ATHLETE_ID = 'ath-bouts-1';
const OTHER_ATHLETE_ID = 'ath-bouts-2';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let today: string;
let currentDatabase = '';

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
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
  const admin = new Client({ connectionString: `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/postgres` });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${name}` });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [ORG_ID]);
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id)
     values ($1, 'organization_admin', $3, 'microsoft', null), ($2, 'coach', $3, 'microsoft', null)`,
    [ADMIN_ID, COACH_ID, ORG_ID],
  );
  for (const athleteId of [ATHLETE_ID, OTHER_ATHLETE_ID]) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Test Member', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
      [ORG_ID, athleteId, COACH_ID],
    );
  }
  activeClient = client;
  currentDatabase = name;
  today = (await client.query(`select ((clock_timestamp() at time zone 'America/New_York')::date)::text as d`)).rows[0].d;
  return client;
}

/** A competition `daysAgo` back, and an entry in it for the member. */
async function competitionEntry(opts: { daysAgo?: number; status?: string; body?: string; athleteId?: string; entryStatus?: string } = {}) {
  const competitionId = randomUUID();
  const entryId = randomUUID();
  await activeClient!.query(
    `insert into pilot.external_competitions (organization_id, competition_id, competition_name, competition_date, sanctioning_body, status, created_by_account_id)
     values ($1, $2, 'Test Open', $3::date, $4, $5, $6)`,
    [ORG_ID, competitionId, addDays(today, -(opts.daysAgo ?? 10)), opts.body ?? 'USA Boxing', opts.status ?? 'completed', ADMIN_ID],
  );
  await activeClient!.query(
    `insert into pilot.external_competition_entries (organization_id, entry_id, competition_id, athlete_id, status, created_by_account_id)
     values ($1, $2, $3, $4, $5, $6)`,
    [ORG_ID, entryId, competitionId, opts.athleteId ?? ATHLETE_ID, opts.entryStatus ?? 'entered', ADMIN_ID],
  );
  return { entryId, competitionId, competitionDate: addDays(today, -(opts.daysAgo ?? 10)) };
}

/**
 * Runs `call` (the app's own code) on a connection of its own; its transaction
 * stops before COMMIT. Returns once it is there, with `commit` to let it finish.
 */
async function heldOnAnotherConnection(call: () => Promise<unknown>): Promise<{ commit: () => Promise<unknown> }> {
  const other = new Client({ connectionString: `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${currentDatabase}` });
  await other.connect();
  let atCommit!: () => void;
  const reached = new Promise<void>((resolve) => { atCommit = resolve; });
  let release!: () => void;
  mockHold = { atCommit, release: new Promise<void>((resolve) => { release = resolve; }) };
  const main = activeClient;
  activeClient = other; // the transaction takes its connection as it starts, synchronously
  const result = call().then((value) => value, (error) => error);
  activeClient = main;
  await Promise.race([reached, result]); // a call refused before its COMMIT does not hang the test
  return {
    commit: async () => {
      release();
      const value = await result;
      await other.end();
      return value;
    },
  };
}

/** What the server session `pid` is waiting on, read on a connection of its own. */
async function waitEventOf(pid: number): Promise<string | null> {
  const probe = new Client({ connectionString: `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${currentDatabase}` });
  await probe.connect();
  try {
    return (await probe.query<{ wait_event_type: string | null }>(
      'select wait_event_type from pg_stat_activity where pid = $1', [pid],
    )).rows[0]?.wait_event_type ?? null;
  } finally {
    await probe.end();
  }
}

/**
 * `call` on the main connection: after half a second it is still pending and
 * its server session is waiting on a lock. Then `unblock` runs (also when a
 * check fails, so the held connection is let go); returns what `call` resolved or threw.
 */
async function waitsFor(call: () => Promise<unknown>, unblock: () => Promise<unknown>): Promise<unknown> {
  const pid = (await activeClient!.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0].pid;
  let settled = false;
  const pending = call().then((value) => value, (error) => error).finally(() => { settled = true; });
  try {
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(settled).toBe(false);
    expect(await waitEventOf(pid)).toBe('Lock');
  } finally {
    await unblock();
  }
  return pending;
}

/**
 * Another session runs `sql` and holds it uncommitted. `call` must wait on
 * its lock (still pending after half a second), then read what was committed.
 * Returns what `call` resolved or threw.
 */
async function whileAnotherSessionHolds(sql: string, params: unknown[], call: () => Promise<unknown>): Promise<unknown> {
  const other = new Client({ connectionString: `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${currentDatabase}` });
  await other.connect();
  try {
    await other.query('BEGIN');
    expect((await other.query(sql, params)).rowCount).toBe(1);
    let settled = false;
    const pending = call().then((value) => value, (error) => error).finally(() => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(settled).toBe(false);
    await other.query('COMMIT');
    return await pending;
  } finally {
    await other.end().catch(() => {});
  }
}

/** True when `stamp` is between `before` and now, both read from the database's clock. */
async function onDatabaseClock(stamp: string | null, before: string): Promise<boolean> {
  return (await activeClient!.query(
    `select $1::timestamptz between $2::timestamptz and clock_timestamp() as ok`, [stamp, before],
  )).rows[0].ok === true;
}

async function databaseNow(): Promise<string> {
  return (await activeClient!.query(`select clock_timestamp()::text as t`)).rows[0].t;
}

/** The app's own clock, set far from the database's: a time written by the app would read 2001. */
function appClockIn2001() {
  jest.useFakeTimers({
    now: new Date('2001-01-01T12:00:00Z'),
    doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
      'queueMicrotask', 'hrtime', 'performance'],
  });
}

async function restriction(opts: { startDaysAgo?: number; athleteId?: string; voided?: boolean } = {}) {
  const restrictionId = randomUUID();
  const start = addDays(today, -(opts.startDaysAgo ?? 5));
  await activeClient!.query(
    `insert into pilot.medical_restrictions (organization_id, restriction_id, athlete_id, source, loss_of_consciousness,
       start_date, minimum_end_date, recorded_by_account_id, recorded_by_role)
     values ($1, $2::uuid, $3, 'ringside_affidavit', 'none', $4::date, $5::date, $6, 'coach')`,
    [ORG_ID, restrictionId, opts.athleteId ?? ATHLETE_ID, start, addDays(start, 30), COACH_ID],
  );
  if (opts.voided) {
    await activeClient!.query(
      `update pilot.medical_restrictions set voided_at = now(), voided_by_account_id = $3, voided_by_role = 'organization_admin', void_reason = 'test'
        where organization_id = $1 and restriction_id = $2::uuid`,
      [ORG_ID, restrictionId, ADMIN_ID],
    );
  }
  return restrictionId;
}

const actor = { organizationId: ORG_ID, actorAccountId: COACH_ID, actorRole: 'coach' as const };

function boutInput(overrides: Partial<RecordBoutInput> = {}): RecordBoutInput {
  return {
    ...actor,
    athleteId: ATHLETE_ID,
    entryId: null,
    boutDate: addDays(today, -10),
    sanctioningBody: 'USA Boxing',
    boutType: 'competitive',
    scheduledRounds: 3,
    roundLengthSec: 120,
    roundsCompleted: 3,
    method: 'wp_unanimous',
    result: 'won',
    lessonNote: '',
    headgear: 'yes',
    gloveOz: 10,
    postBoutPresentation: 'normal',
    coachNote: '',
    restrictionIssued: null,
    ...overrides,
  };
}

async function auditRows() {
  return (await activeClient!.query(
    `select event_type, actor_account_id, entity_id, details from pilot.audit_events where entity_type = 'bout_record' order by audit_id`,
  )).rows;
}

beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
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
  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = fullSchema.applyFullSchema as typeof applyFullSchema;
});

afterEach(async () => {
  jest.useRealTimers();
  await activeClient?.end().catch(() => {});
  activeClient = null;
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

test('an unlinked bout keeps its own result; one row and its audit row, field names only; the time is the database\'s', async () => {
  await freshDatabase('bouts_unlinked');
  const before = await databaseNow();
  appClockIn2001();
  const row = await recordBout(boutInput({ result: 'lost', lessonNote: 'secret lesson words', coachNote: 'secret coach words' }));
  expect(row).toMatchObject({ athlete_id: ATHLETE_ID, entry_id: null, result: 'lost', lesson_note: 'secret lesson words', result_from: 'bout',
    bout_type: 'competitive', glove_oz: 10, restriction_issued: null, voided_at: null });
  expect(await onDatabaseClock(row.recorded_at, before)).toBe(true);
  // The audit row went through the write's own transaction, not the pool.
  expect(writePilotAuditEvent).toHaveBeenLastCalledWith(expect.objectContaining({ entity_id: row.bout_id }), mockLastTransaction);
  const audit = await auditRows();
  expect(audit).toEqual([expect.objectContaining({ event_type: 'create', actor_account_id: COACH_ID, entity_id: row.bout_id })]);
  expect(audit[0].details.fields).toEqual(expect.arrayContaining(['method', 'result', 'lesson_note', 'coach_note']));
  expect(JSON.stringify(audit)).not.toMatch(/secret/);
});

test('a linked bout reads its entry\'s result, not recorded until the entry has one; the day and body come from the competition', async () => {
  await freshDatabase('bouts_linked');
  const { entryId, competitionDate } = await competitionEntry({ daysAgo: 12, body: 'USA Boxing' });
  const row = await recordBout(boutInput({ entryId, boutDate: null, sanctioningBody: null, result: null }));
  expect(row).toMatchObject({ entry_id: entryId, bout_date: competitionDate, sanctioning_body: 'USA Boxing', result: null,
    result_from: 'entry', competition_name: 'Test Open', competition_date: competitionDate });
  await recordEntryResult({ organizationId: ORG_ID, entryId, result: 'lost', lessonNote: 'keep the hands up' });
  expect((await getBoutById(ORG_ID, row.bout_id))).toMatchObject({ result: 'lost', lesson_note: 'keep the hands up', result_from: 'entry' });
  // Same day and same body may be sent; a second live bout on the entry is refused.
  await expect(recordBout(boutInput({ entryId, boutDate: competitionDate, sanctioningBody: 'USA Boxing', result: null })))
    .rejects.toThrow(ConflictError);
});

test('a linked bout: cancelled, another day, another body, another member, withdrawn, no body on file, no such entry', async () => {
  await freshDatabase('bouts_linked_refusals');
  const refused = async (overrides: Partial<RecordBoutInput>, kind: typeof ValidationError | typeof NotFoundError, words: RegExp) => {
    const error = await recordBout(boutInput({ result: null, boutDate: null, sanctioningBody: null, ...overrides })).catch((e) => e);
    expect(error).toBeInstanceOf(kind);
    expect(String(error.message)).toMatch(words);
  };
  await refused({ entryId: (await competitionEntry({ status: 'cancelled' })).entryId }, ValidationError, /^Unsupported entry_id: the competition was cancelled$/);
  const open = await competitionEntry({ daysAgo: 10 });
  await refused({ entryId: open.entryId, boutDate: addDays(today, -9) }, ValidationError, /^Unsupported bout_date: a bout linked to this entry is dated the competition's day/);
  await refused({ entryId: open.entryId, sanctioningBody: 'WBC' }, ValidationError, /^Unsupported sanctioning_body: the competition's is USA Boxing$/);
  await refused({ entryId: (await competitionEntry({ athleteId: OTHER_ATHLETE_ID })).entryId }, ValidationError, /^Unsupported entry_id: the competition entry is for another member$/);
  await refused({ entryId: (await competitionEntry({ entryStatus: 'withdrawn' })).entryId }, ValidationError, /^Unsupported entry_id: the competition entry was withdrawn$/);
  const blank = await competitionEntry({ body: '' });
  await refused({ entryId: blank.entryId }, ValidationError, /^Missing sanctioning_body: the competition has none on file$/);
  await refused({ entryId: randomUUID() }, NotFoundError, /^Not found: no such competition entry$/);
  await refused({ entryId: (await competitionEntry({ body: 'x'.repeat(201) })).entryId }, ValidationError,
    /^Unsupported entry_id: the competition's sanctioning body is longer than 200 characters/);
  expect(await listBouts(ORG_ID, ATHLETE_ID)).toEqual([]);
  expect(await auditRows()).toEqual([]);
  // A blank body on file takes the one sent.
  expect(await recordBout(boutInput({ entryId: blank.entryId, result: null, boutDate: null, sanctioningBody: 'Golden Gloves' })))
    .toMatchObject({ sanctioning_body: 'Golden Gloves' });
});

test('"was a restriction issued?": unknown to yes once, with who and the database\'s time; a won KO answers too', async () => {
  await freshDatabase('bouts_answer');
  const ko = await recordBout(boutInput({ method: 'ko', result: 'won', restrictionIssued: 'unknown' }));
  const before = await databaseNow();
  appClockIn2001();
  const answered = await answerBoutRestriction({ ...actor, actorAccountId: ADMIN_ID, actorRole: 'organization_admin', boutId: ko.bout_id, answer: 'yes' });
  expect(answered).toMatchObject({ restriction_issued: 'yes', restriction_answered_by_account_id: ADMIN_ID });
  expect(await onDatabaseClock(answered!.restriction_answered_at, before)).toBe(true);
  jest.useRealTimers();
  const again = await answerBoutRestriction({ ...actor, boutId: ko.bout_id, answer: 'no' }).catch((e) => e);
  expect(again).toBeInstanceOf(ConflictError);
  expect(again.message).toBe('Whether a restriction was issued is already on file: yes.');
  // Not asked on a points bout: a refusal of the request (400), not a conflict.
  const points = await recordBout(boutInput());
  const notAsked = await answerBoutRestriction({ ...actor, boutId: points.bout_id, answer: 'yes' }).catch((e) => e);
  expect(notAsked).toBeInstanceOf(ValidationError);
  expect(notAsked.message).toBe('Unsupported restriction_issued: asked on a KO, RSC or RSC-I bout only');
  expect(await answerBoutRestriction({ ...actor, boutId: randomUUID(), answer: 'yes' })).toBeNull();
  expect((await auditRows()).filter((r) => r.event_type === 'update')).toHaveLength(1);
});

test('linking a restriction: live, the member\'s, on or after the bout; after yes where asked; once', async () => {
  await freshDatabase('bouts_link');
  const rsc = await recordBout(boutInput({ method: 'rsc', result: 'lost', lessonNote: 'lesson', restrictionIssued: 'unknown', boutDate: addDays(today, -10) }));
  const link = (restrictionId: string, boutId = rsc.bout_id) => linkBoutRestriction({ ...actor, boutId, restrictionId });
  await expect(link(await restriction({ startDaysAgo: 10 }))).rejects.toThrow(/Answer whether a restriction was issued/);
  await answerBoutRestriction({ ...actor, boutId: rsc.bout_id, answer: 'yes' });
  await expect(link(await restriction({ startDaysAgo: 10, voided: true }))).rejects.toThrow(ValidationError);
  await expect(link(await restriction({ startDaysAgo: 11 }))).rejects.toThrow(/before the bout/);
  await expect(link(await restriction({ startDaysAgo: 10, athleteId: OTHER_ATHLETE_ID }))).rejects.toThrow(NotFoundError);
  await expect(link(randomUUID())).rejects.toThrow(NotFoundError);
  const ok = await restriction({ startDaysAgo: 10 });
  const before = await databaseNow();
  appClockIn2001();
  const linked = await link(ok);
  expect(linked).toMatchObject({ restriction_id: ok, restriction_linked_by_account_id: COACH_ID });
  expect(await onDatabaseClock(linked!.restriction_linked_at, before)).toBe(true);
  jest.useRealTimers();
  await expect(link(await restriction({ startDaysAgo: 9 }))).rejects.toThrow(/already linked/);
  // A points bout links any later restriction (an unsanctioned-event suspension); a "no" answer links none.
  const points = await recordBout(boutInput({ boutDate: addDays(today, -20) }));
  expect(await link(await restriction({ startDaysAgo: 3 }), points.bout_id)).toMatchObject({ restriction_issued: null });
  const no = await recordBout(boutInput({ method: 'ko', result: 'lost', lessonNote: 'lesson', restrictionIssued: 'no' }));
  await expect(link(await restriction({ startDaysAgo: 3 }), no.bout_id)).rejects.toThrow(/no restriction issued/);
});

test('void: once, with who and why; afterwards the record takes nothing more', async () => {
  await freshDatabase('bouts_void');
  const ko = await recordBout(boutInput({ method: 'ko', result: 'won', restrictionIssued: 'unknown' }));
  const before = await databaseNow();
  appClockIn2001();
  const voided = await voidBout({ ...actor, actorAccountId: ADMIN_ID, actorRole: 'organization_admin', boutId: ko.bout_id, reason: 'Wrong member' });
  expect(voided).toMatchObject({ voided_by_account_id: ADMIN_ID, voided_by_role: 'organization_admin', void_reason: 'Wrong member' });
  expect(await onDatabaseClock(voided!.voided_at, before)).toBe(true);
  jest.useRealTimers();
  await expect(voidBout({ ...actor, actorRole: 'admin', boutId: ko.bout_id, reason: 'again' })).rejects.toThrow(/marked entered in error/);
  await expect(answerBoutRestriction({ ...actor, boutId: ko.bout_id, answer: 'yes' })).rejects.toThrow(/marked entered in error/);
  await expect(linkBoutRestriction({ ...actor, boutId: ko.bout_id, restrictionId: await restriction() })).rejects.toThrow(/marked entered in error/);
  expect(await listBouts(ORG_ID, ATHLETE_ID)).toEqual([expect.objectContaining({ bout_id: ko.bout_id, voided_at: expect.any(String) })]);
});

test('an entry with a live bout is not withdrawn, in words; after the void it is', async () => {
  await freshDatabase('bouts_withdraw');
  const { entryId } = await competitionEntry();
  const bout = await recordBout(boutInput({ entryId, result: null, boutDate: null, sanctioningBody: null }));
  const error = await withdrawCompetitionEntry({ organizationId: ORG_ID, entryId }).catch((e) => e);
  expect(error).toBeInstanceOf(ConflictError);
  expect(error).toMatchObject({ status: 409, code: 'COMPETITION_ENTRY_HAS_BOUT' });
  expect(error.message).toMatch(/^This entry has a recorded bout, so it stays entered\./);
  await voidBout({ ...actor, actorAccountId: ADMIN_ID, actorRole: 'organization_admin', boutId: bout.bout_id, reason: 'test' });
  expect(await withdrawCompetitionEntry({ organizationId: ORG_ID, entryId })).toMatchObject({ status: 'withdrawn' });
});

test('the database\'s own refusals read as validation errors; a deleted member\'s bouts are not returned', async () => {
  await freshDatabase('bouts_refusals');
  await expect(recordBout(boutInput({ boutDate: addDays(today, 1) }))).rejects.toThrow(ValidationError);
  await expect(recordBout(boutInput({ boutDate: '0000-01-01' }))).rejects.toThrow(ValidationError);
  // A check the caller can reach reads in words; any other stays a plain error, its name not given to the caller.
  await expect(recordBout(boutInput({ scheduledRounds: 3, roundsCompleted: 4 })))
    .rejects.toThrow(/^Unsupported rounds_completed: 0 to 15, and not more than the rounds scheduled$/);
  const unmapped = await recordBout(boutInput({ gloveOz: 8 })).catch((e) => e);
  expect(unmapped).toBeInstanceOf(Error);
  expect(unmapped).not.toBeInstanceOf(ValidationError);
  const row = await recordBout(boutInput());
  await activeClient!.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG_ID, ATHLETE_ID]);
  expect(await listBouts(ORG_ID, ATHLETE_ID)).toEqual([]);
  expect(await getBoutById(ORG_ID, row.bout_id)).toBeNull();
});

test('the share locks: a cancel, a withdrawal or a restriction void not yet committed makes the write wait, then refuse', async () => {
  await freshDatabase('bouts_races');
  const cancelled = await competitionEntry({ status: 'planned' });
  const afterCancel = await whileAnotherSessionHolds(
    `update pilot.external_competitions set status = 'cancelled' where organization_id = $1 and competition_id = $2`,
    [ORG_ID, cancelled.competitionId],
    () => recordBout(boutInput({ entryId: cancelled.entryId, result: null, boutDate: null, sanctioningBody: null })),
  );
  expect(afterCancel).toBeInstanceOf(ValidationError);
  expect((afterCancel as Error).message).toBe('Unsupported entry_id: the competition was cancelled');

  const withdrawn = await competitionEntry({ status: 'planned' });
  const afterWithdraw = await whileAnotherSessionHolds(
    `update pilot.external_competition_entries set status = 'withdrawn' where organization_id = $1 and entry_id = $2`,
    [ORG_ID, withdrawn.entryId],
    () => recordBout(boutInput({ entryId: withdrawn.entryId, result: null, boutDate: null, sanctioningBody: null })),
  );
  expect(afterWithdraw).toBeInstanceOf(ValidationError);
  expect((afterWithdraw as Error).message).toBe('Unsupported entry_id: the competition entry was withdrawn');

  const ko = await recordBout(boutInput({ method: 'ko', result: 'lost', lessonNote: 'lesson', restrictionIssued: 'yes' }));
  const restrictionId = await restriction({ startDaysAgo: 5 });
  const afterVoid = await whileAnotherSessionHolds(
    `update pilot.medical_restrictions set voided_at = now(), voided_by_account_id = $3, voided_by_role = 'organization_admin', void_reason = 'test'
      where organization_id = $1 and restriction_id = $2::uuid`,
    [ORG_ID, restrictionId, ADMIN_ID],
    () => linkBoutRestriction({ ...actor, boutId: ko.bout_id, restrictionId }),
  );
  expect(afterVoid).toBeInstanceOf(ValidationError);
  expect((afterVoid as Error).message).toBe('Unsupported restriction_id: that restriction is marked entered in error');
  expect(await listBouts(ORG_ID, ATHLETE_ID)).toEqual([expect.objectContaining({ bout_id: ko.bout_id, restriction_id: null })]);
});

describe('cancelling a competition with a recorded bout (App Overwatch answer A on #2326)', () => {
  const cancel = (competitionId: string) => setCompetitionStatus({ organizationId: ORG_ID, competitionId, status: 'cancelled' });
  const entryCount = async (competitionId: string) => (await activeClient!.query(
    'select count(*)::int as n from pilot.external_competition_entries where organization_id = $1 and competition_id = $2', [ORG_ID, competitionId])).rows[0].n as number;
  const resultOf = async (entryId: string) => (await activeClient!.query(
    'select result from pilot.external_competition_entries where organization_id = $1 and entry_id = $2', [ORG_ID, entryId])).rows[0].result as string | null;
  const statusOf = async (competitionId: string) => (await activeClient!.query(
    `select status from pilot.external_competitions where organization_id = $1 and competition_id = $2`, [ORG_ID, competitionId],
  )).rows[0].status;
  const linkedBout = (entryId: string) => recordBout(boutInput({ entryId, result: null, boutDate: null, sanctioningBody: null }));

  test('refused in words while a live bout links an entry; allowed once it is entered in error, and with no bout; completing is unaffected', async () => {
    await freshDatabase('bouts_cancel_guard');
    const meet = await competitionEntry({ status: 'planned' });
    const bout = await linkedBout(meet.entryId);
    const refused = await cancel(meet.competitionId).catch((e) => e);
    expect(refused).toBeInstanceOf(ConflictError);
    expect(refused).toMatchObject({ status: 409, code: 'COMPETITION_HAS_BOUT' });
    expect(refused.message).toBe('This competition has a recorded bout. A gym admin marks that bout entered in error first.');
    expect(await statusOf(meet.competitionId)).toBe('planned');

    // Only this competition's bouts count: another with no bout cancels while that bout is live.
    const empty = await competitionEntry({ status: 'planned' });
    expect(await cancel(empty.competitionId)).toMatchObject({ status: 'cancelled' });
    expect(await statusOf(empty.competitionId)).toBe('cancelled');

    const held = await competitionEntry({ status: 'planned' });
    await linkedBout(held.entryId);
    expect(await setCompetitionStatus({ organizationId: ORG_ID, competitionId: held.competitionId, status: 'completed' }))
      .toMatchObject({ status: 'completed' });
    expect(await statusOf(held.competitionId)).toBe('completed');

    await voidBout({ ...actor, actorAccountId: ADMIN_ID, actorRole: 'organization_admin', boutId: bout.bout_id, reason: 'test' });
    expect(await cancel(meet.competitionId)).toMatchObject({ status: 'cancelled' });
    expect(await statusOf(meet.competitionId)).toBe('cancelled');
  });

  test('a bout and a cancel at the same moment cannot both commit, in either order', async () => {
    await freshDatabase('bouts_cancel_race');
    // The bout first: the cancel waits on it, then reads it and is refused.
    const first = await competitionEntry({ status: 'planned' });
    const bout = await heldOnAnotherConnection(() => linkedBout(first.entryId));
    const cancelAfterBout = await waitsFor(() => cancel(first.competitionId), bout.commit);
    expect(cancelAfterBout).toBeInstanceOf(ConflictError);
    expect(cancelAfterBout).toMatchObject({ code: 'COMPETITION_HAS_BOUT' });
    expect(await statusOf(first.competitionId)).toBe('planned');
    expect(await listBouts(ORG_ID, ATHLETE_ID)).toHaveLength(1);

    // The cancel first: the bout waits on it, then reads the competition cancelled and is refused.
    const second = await competitionEntry({ status: 'planned' });
    const cancelled = await heldOnAnotherConnection(() => cancel(second.competitionId));
    const boutAfterCancel = await waitsFor(() => linkedBout(second.entryId), cancelled.commit);
    expect(boutAfterCancel).toBeInstanceOf(ValidationError);
    expect((boutAfterCancel as Error).message).toBe('Unsupported entry_id: the competition was cancelled');
    expect(await statusOf(second.competitionId)).toBe('cancelled');
    expect(await listBouts(ORG_ID, ATHLETE_ID)).toHaveLength(1);
  });

  test('an entry added while a cancel is in flight waits for it, then is refused (COMP-1; replaces the #2328 no-wait case, App Overwatch GO on #2623)', async () => {
    await freshDatabase('bouts_status_entry_add');
    const meet = await competitionEntry({ status: 'planned', athleteId: OTHER_ATHLETE_ID });
    const cancelled = await heldOnAnotherConnection(() => cancel(meet.competitionId));
    const add = await waitsFor(
      () => addCompetitionEntry({ organizationId: ORG_ID, competitionId: meet.competitionId, athleteId: ATHLETE_ID, createdByAccountId: ADMIN_ID }),
      cancelled.commit,
    );
    expect(add).toBeInstanceOf(ValidationError);
    expect(await statusOf(meet.competitionId)).toBe('cancelled');
    expect(await entryCount(meet.competitionId)).toBe(1);
  });

  test('COMP-1 cancelled competition: no new entry, no re-entry, no first result; correction, withdraw and earlier records stay', async () => {
    await freshDatabase('comp1_cancelled');
    const meet = await competitionEntry({ status: 'planned', athleteId: OTHER_ATHLETE_ID });
    await recordEntryResult({ organizationId: ORG_ID, entryId: meet.entryId, result: 'won' });
    const withdrawn = await competitionEntry({ status: 'planned', entryStatus: 'withdrawn' });
    const noResult = await competitionEntry({ status: 'planned' });
    await Promise.all([meet, withdrawn, noResult].map((m) => cancel(m.competitionId)));

    const add = (competitionId: string, athleteId: string) =>
      addCompetitionEntry({ organizationId: ORG_ID, competitionId, athleteId, createdByAccountId: ADMIN_ID }).catch((e) => e);
    expect(await add(meet.competitionId, ATHLETE_ID)).toMatchObject({ message: 'Unsupported competition_id: the competition was cancelled' });
    expect(await add(withdrawn.competitionId, ATHLETE_ID)).toBeInstanceOf(ValidationError); // re-entry
    expect(await entryCount(meet.competitionId)).toBe(1);

    const first = await recordEntryResult({ organizationId: ORG_ID, entryId: noResult.entryId, result: 'won' }).catch((e) => e);
    expect(first).toBeInstanceOf(ValidationError);
    expect(await resultOf(noResult.entryId)).toBeNull();

    // The result made before the cancellation stays; correcting it is allowed.
    expect(await resultOf(meet.entryId)).toBe('won');
    expect(await recordEntryResult({ organizationId: ORG_ID, entryId: meet.entryId, result: 'draw' })).toMatchObject({ result: 'draw' });
    // A withdrawn entry still reads as not found for a result.
    expect(await recordEntryResult({ organizationId: ORG_ID, entryId: withdrawn.entryId, result: 'won' })).toBeNull();
    expect(await withdrawCompetitionEntry({ organizationId: ORG_ID, entryId: meet.entryId })).toMatchObject({ status: 'withdrawn' });

    // Reopened to planned, entering works again.
    await setCompetitionStatus({ organizationId: ORG_ID, competitionId: noResult.competitionId, status: 'planned' });
    expect(await add(noResult.competitionId, OTHER_ATHLETE_ID)).toMatchObject({ athlete_id: OTHER_ATHLETE_ID, status: 'entered' });
  });
});
