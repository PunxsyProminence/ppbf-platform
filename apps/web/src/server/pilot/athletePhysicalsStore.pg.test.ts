// Real PostgreSQL-backed test for the athlete physicals store (Backbone P12;
// lane BB-2, PR BB2-10b). The store runs as written; only the pool (db.ts,
// pointed at the embedded server) is a stand-in.
//
// What needs a real database to prove:
//   * each form's row read back, with expires_on (12 months from the exam,
//     in SQL, a 29 February exam included) and the Masters eye exam's 5 years;
//   * every rule checkRecord holds, refused with nothing saved and no audit row;
//   * rescind: once, on a live cleared outcome, from the exam to today; a void:
//     once, and the record then takes nothing more; times are the database's;
//   * the readers: newest exam first, voided included, never another gym's
//     rows, never a deleted member's;
//   * the audit row rides the write's own transaction, field names only, with
//     shadow_mirror off; the trigger stands behind the store.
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
      await client.query('BEGIN');
      try {
        mockLastTransaction = { query: (text: string, values: unknown[]) => client.query(text, values) };
        const result = await fn(mockLastTransaction);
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
  type RecordPhysicalInput,
  getPhysicalById,
  listPhysicals,
  recordPhysical,
  rescindPhysical,
  voidPhysical,
} from './athletePhysicals';
import { writePilotAuditEvent } from './audit';
import { ConflictError, ValidationError } from './errors';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-physicals-store-pg-test-${process.pid}-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const mockAudit = writePilotAuditEvent as jest.Mock;

const ORG_ID = 'org-physicals-store';
const OTHER_ORG_ID = 'org-physicals-store-elsewhere';
const ADMIN_ID = 'acct-physicals-store-admin';
const COACH_ID = 'acct-physicals-store-coach';
const OTHER_COACH_ID = 'acct-physicals-store-other-coach';
const ATHLETE_ID = 'ath-physicals-store-1';
const OTHER_ATHLETE_ID = 'ath-physicals-store-2';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let today: string;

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
  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [org]);
  }
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id)
     values ($1, 'organization_admin', $4, 'microsoft', null), ($2, 'coach', $4, 'microsoft', null),
            ($3, 'coach', $5, 'microsoft', null)`,
    [ADMIN_ID, COACH_ID, OTHER_COACH_ID, ORG_ID, OTHER_ORG_ID],
  );
  for (const [org, athleteId, coachId] of [
    [ORG_ID, ATHLETE_ID, COACH_ID], [ORG_ID, OTHER_ATHLETE_ID, COACH_ID], [OTHER_ORG_ID, ATHLETE_ID, OTHER_COACH_ID],
  ] as const) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Test Member', '1985-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
      [org, athleteId, coachId],
    );
  }
  activeClient = client;
  today = (await client.query(`select ((clock_timestamp() at time zone 'America/New_York')::date)::text as d`)).rows[0].d;
  return client;
}

async function databaseNow(): Promise<string> {
  return (await activeClient!.query(`select clock_timestamp()::text as t`)).rows[0].t;
}

/** True when `stamp` is between `before` and now, both read from the database's clock. */
async function onDatabaseClock(stamp: string | null, before: string): Promise<boolean> {
  return (await activeClient!.query(
    `select $1::timestamptz between $2::timestamptz and clock_timestamp() as ok`, [stamp, before],
  )).rows[0].ok === true;
}

const actor = { organizationId: ORG_ID, actorAccountId: COACH_ID, actorRole: 'coach' as const };
const ADMIN = { organizationId: ORG_ID, actorAccountId: ADMIN_ID, actorRole: 'organization_admin' as const };

/** An athlete form, cleared without restriction, signed by an MD 30 days ago; fields override. */
function physicalInput(overrides: Partial<RecordPhysicalInput> = {}): RecordPhysicalInput {
  return {
    ...actor,
    athleteId: ATHLETE_ID,
    formKind: 'usab_athlete',
    examDate: addDays(today, -30),
    signerCredential: 'MD',
    outcome: 'cleared_without_restriction',
    eyeExamOn: null,
    ekgResult: null,
    ekgOn: null,
    note: '',
    ...overrides,
  };
}
const mastersInput = (overrides: Partial<RecordPhysicalInput> = {}) =>
  physicalInput({ formKind: 'usab_masters', outcome: 'fit_to_box', ...overrides });

async function auditRows() {
  return (await activeClient!.query(
    `select event_type, actor_account_id, actor_role, entity_id, details from pilot.audit_events
      where entity_type = 'athlete_physical' order by audit_id`,
  )).rows as { event_type: string; actor_account_id: string; actor_role: string; entity_id: string; details: Record<string, unknown> }[];
}

async function sqlDay(expression: string, day: string): Promise<string> {
  return (await activeClient!.query(`select ($1::date + interval '${expression}')::date::text as d`, [day])).rows[0].d;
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
  mockAudit.mockClear();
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

test('each form read back: expires_on 12 months on in SQL (29 February included), the Masters eye exam 5 years on, the database\'s time', async () => {
  await freshDatabase('physicals_store_record');
  const before = await databaseNow();
  const athlete = await recordPhysical(physicalInput({ examDate: '2025-06-15', signerCredential: 'NP', note: 'line one\nline two' }));
  expect(athlete).toMatchObject({
    athlete_id: ATHLETE_ID, form_kind: 'usab_athlete', exam_date: '2025-06-15', signer_credential: 'NP',
    outcome: 'cleared_without_restriction', note: 'line one\nline two', eye_exam_on: null, eye_exam_expires_on: null,
    ekg_result: null, ekg_on: null, rescinded_on: null, voided_at: null, recorded_by_account_id: COACH_ID, recorded_by_role: 'coach',
    expires_on: '2026-06-15',
  });
  expect(await onDatabaseClock(athlete.recorded_at, before)).toBe(true);
  expect(await getPhysicalById(ORG_ID, athlete.physical_id)).toEqual(athlete);

  const masters = await recordPhysical(mastersInput({
    ...ADMIN, signerCredential: 'DO', eyeExamOn: '2023-05-01', ekgResult: 'passed', ekgOn: addDays(today, -40),
  }));
  expect(masters).toMatchObject({
    form_kind: 'usab_masters', outcome: 'fit_to_box', eye_exam_on: '2023-05-01', eye_exam_expires_on: '2028-05-01',
    ekg_result: 'passed', ekg_on: addDays(today, -40), recorded_by_role: 'organization_admin',
  });
  expect(await recordPhysical(mastersInput({ outcome: 'not_fit_to_box' })))
    .toMatchObject({ eye_exam_on: null, eye_exam_expires_on: null, ekg_result: null, ekg_on: null });

  const commission = await recordPhysical(physicalInput({ formKind: 'commission_annual', outcome: null, signerCredential: 'PA' }));
  expect(commission).toMatchObject({ form_kind: 'commission_annual', outcome: null, signer_credential: 'PA' });

  // 29 February: the exam's year plus 12 months is 28 February; the eye exam's plus 5 years likewise.
  const leap = await recordPhysical(mastersInput({ examDate: '2024-02-29', eyeExamOn: '2024-02-29' }));
  expect(leap).toMatchObject({ expires_on: '2025-02-28', eye_exam_expires_on: '2029-02-28' });
  expect(leap.expires_on).toBe(await sqlDay('12 months', '2024-02-29'));
  expect(leap.eye_exam_expires_on).toBe(await sqlDay('5 years', '2024-02-29'));
  // A year that spans 29 February is 366 days: 12 months on, not 365 days on.
  expect(await recordPhysical(physicalInput({ examDate: '2024-01-10' }))).toMatchObject({ expires_on: '2025-01-10' });
  // Today is a valid exam date.
  expect(await recordPhysical(physicalInput({ examDate: today }))).toMatchObject({ exam_date: today });
});

test('every rule checkRecord holds: refused with the words, nothing saved, no audit row', async () => {
  await freshDatabase('physicals_store_rules');
  const tomorrow = addDays(today, 1);
  const refusals: [Partial<RecordPhysicalInput>, string | RegExp][] = [
    [{ formKind: 'usab_masters', outcome: 'fit_to_box', signerCredential: 'NP' }, 'Unsupported signer_credential: the Masters form is signed by an MD or DO'],
    [{ outcome: 'fit_to_box' }, /^Unsupported outcome: the athlete form prints cleared_without_restriction, /],
    [{ formKind: 'usab_masters', outcome: 'cleared_without_restriction' }, 'Unsupported outcome: the Masters form prints fit_to_box, not_fit_to_box'],
    [{ outcome: null }, /^Missing outcome: the athlete form prints /],
    [{ formKind: 'commission_annual', outcome: 'cleared_without_restriction' }, 'Unsupported outcome: a commission physical records its date and signer, no outcome'],
    [{ eyeExamOn: addDays(today, -5) }, 'Unsupported eye_exam_on, ekg_result, ekg_on: recorded on the Masters form only'],
    [{ formKind: 'usab_masters', outcome: 'fit_to_box', ekgResult: 'passed' }, 'Unsupported ekg_result, ekg_on: the EKG result is recorded with its date'],
    [{ formKind: 'usab_masters', outcome: 'fit_to_box', ekgOn: addDays(today, -5) }, 'Unsupported ekg_result, ekg_on: the EKG result is recorded with its date'],
    [{ examDate: tomorrow }, 'Unsupported exam_date: cannot be after today'],
    [{ formKind: 'usab_masters', outcome: 'fit_to_box', eyeExamOn: tomorrow }, 'Unsupported eye_exam_on: cannot be after today'],
    [{ formKind: 'usab_masters', outcome: 'fit_to_box', ekgResult: 'failed', ekgOn: tomorrow }, 'Unsupported ekg_on: cannot be after today'],
    [{ note: 'x'.repeat(501) }, 'Unsupported note: longer than 500 characters'],
  ];
  for (const [overrides, words] of refusals) {
    const error = await recordPhysical(physicalInput(overrides)).catch((e) => e);
    expect([overrides, error instanceof ValidationError]).toEqual([overrides, true]);
    if (typeof words === 'string') expect(error.message).toBe(words);
    else expect(error.message).toMatch(words);
  }
  expect(await listPhysicals(ORG_ID, ATHLETE_ID)).toEqual([]);
  expect(await auditRows()).toEqual([]);
  expect(mockAudit).not.toHaveBeenCalled();
  // A 500-character note, exactly, is recorded.
  expect((await recordPhysical(physicalInput({ note: 'x'.repeat(500) }))).note).toHaveLength(500);
});

test('rescind: once, with who and the database\'s time; only a live cleared outcome, from the exam date to today', async () => {
  await freshDatabase('physicals_store_rescind');
  const examDate = addDays(today, -30);
  const cleared = await recordPhysical(physicalInput());
  const notCleared = await recordPhysical(physicalInput({ outcome: 'not_cleared_until_evaluation' }));
  const notFit = await recordPhysical(mastersInput({ outcome: 'not_fit_to_box' }));
  const commission = await recordPhysical(physicalInput({ formKind: 'commission_annual', outcome: null }));
  const rescind = (physicalId: string, rescindedOn: string) => rescindPhysical({ ...actor, physicalId, rescindedOn });
  const refused = async (physicalId: string, day: string, kind: typeof ValidationError | typeof ConflictError, words: string) => {
    const error = await rescind(physicalId, day).catch((e) => e);
    expect([words, error instanceof kind, error.message]).toEqual([words, true, words]);
  };
  await refused(notCleared.physical_id, today, ValidationError, 'Unsupported action: only a clearance is rescinded, and this physical is on file as not cleared');
  await refused(notFit.physical_id, today, ValidationError, 'Unsupported action: only a clearance is rescinded, and this physical is on file as not fit to box');
  await refused(commission.physical_id, today, ValidationError, 'Unsupported action: a commission physical records no clearance to rescind');
  await refused(cleared.physical_id, addDays(examDate, -1), ValidationError, `Unsupported rescinded_on: before the exam on ${examDate}`);
  await refused(cleared.physical_id, addDays(today, 1), ValidationError, 'Unsupported rescinded_on: cannot be after today');
  expect(await rescind(randomUUID(), today)).toBeNull();
  expect(await auditRows()).toHaveLength(4);

  const before = await databaseNow();
  const rescinded = await rescind(cleared.physical_id, examDate);
  expect(rescinded).toMatchObject({ rescinded_on: examDate, rescinded_by_account_id: COACH_ID, outcome: 'cleared_without_restriction' });
  expect(await onDatabaseClock(rescinded!.rescinded_at, before)).toBe(true);
  expect(mockAudit).toHaveBeenLastCalledWith(expect.objectContaining({ entity_id: cleared.physical_id, shadow_mirror: false }), mockLastTransaction);
  // Set once: the second is a conflict naming the date on file, and the first stays.
  await refused(cleared.physical_id, today, ConflictError, `A rescission is already on file for this physical: ${examDate}.`);
  expect((await getPhysicalById(ORG_ID, cleared.physical_id))!.rescinded_on).toBe(examDate);
  // A voided clearance takes no rescission.
  const voided = await recordPhysical(mastersInput());
  await voidPhysical({ ...ADMIN, physicalId: voided.physical_id, reason: 'Wrong member' });
  await refused(voided.physical_id, today, ConflictError, 'This physical is marked entered in error and takes nothing more.');
  expect((await getPhysicalById(ORG_ID, voided.physical_id))!.rescinded_on).toBeNull();
  // A Masters fit to box is rescinded the same way, on today.
  const masters = await recordPhysical(mastersInput());
  expect(await rescind(masters.physical_id, today)).toMatchObject({ rescinded_on: today });
  // An expired clearance is still rescinded (expired reads first; rescinded_on stays on the row).
  const expired = await recordPhysical(physicalInput({ examDate: '2024-03-01' }));
  expect(expired.expires_on).toBe('2025-03-01');
  expect(await rescind(expired.physical_id, '2024-06-01')).toMatchObject({ rescinded_on: '2024-06-01', expires_on: '2025-03-01' });
  expect((await auditRows()).filter((row) => row.details.action === 'rescind')).toHaveLength(3);
});

test('void: saved with who, why and the database\'s time; a second is a conflict; then no rescission', async () => {
  await freshDatabase('physicals_store_void');
  const physical = await recordPhysical(physicalInput());
  const before = await databaseNow();
  const voided = await voidPhysical({ ...ADMIN, physicalId: physical.physical_id, reason: 'Wrong member' });
  expect(voided).toMatchObject({ voided_by_account_id: ADMIN_ID, voided_by_role: 'organization_admin', void_reason: 'Wrong member' });
  expect(await onDatabaseClock(voided!.voided_at, before)).toBe(true);
  const again = await voidPhysical({ ...ADMIN, actorRole: 'admin', physicalId: physical.physical_id, reason: 'again' }).catch((e) => e);
  expect(again).toBeInstanceOf(ConflictError);
  expect(again.message).toBe('This physical is marked entered in error and takes nothing more.');
  const rescinded = await rescindPhysical({ ...actor, physicalId: physical.physical_id, rescindedOn: today }).catch((e) => e);
  expect(rescinded).toBeInstanceOf(ConflictError);
  expect(rescinded.message).toBe('This physical is marked entered in error and takes nothing more.');
  expect(await voidPhysical({ ...ADMIN, physicalId: randomUUID(), reason: 'x' })).toBeNull();
  expect(await getPhysicalById(ORG_ID, physical.physical_id)).toMatchObject({ void_reason: 'Wrong member', rescinded_on: null });
  expect((await auditRows()).map((row) => row.details.action)).toEqual(['record', 'void']);
});

test('readers: newest exam first, then the latest recorded; voided included; never another gym\'s rows or a deleted member\'s', async () => {
  await freshDatabase('physicals_store_readers');
  const first = await recordPhysical(physicalInput({ examDate: addDays(today, -10) }));
  const second = await recordPhysical(physicalInput({ examDate: addDays(today, -10), outcome: 'not_cleared' }));
  const newest = await recordPhysical(physicalInput({ examDate: addDays(today, -5), formKind: 'commission_annual', outcome: null }));
  const oldest = await recordPhysical(mastersInput({ examDate: addDays(today, -100) }));
  await voidPhysical({ ...ADMIN, physicalId: oldest.physical_id, reason: 'test' });
  const otherMember = await recordPhysical(physicalInput({ athleteId: OTHER_ATHLETE_ID }));
  const elsewhere = await recordPhysical(physicalInput({ organizationId: OTHER_ORG_ID, actorAccountId: OTHER_COACH_ID }));

  const listed = await listPhysicals(ORG_ID, ATHLETE_ID);
  expect(listed.map((row) => row.physical_id)).toEqual([newest.physical_id, second.physical_id, first.physical_id, oldest.physical_id]);
  expect(listed[3]).toMatchObject({ void_reason: 'test' });
  expect((await listPhysicals(ORG_ID, OTHER_ATHLETE_ID)).map((row) => row.physical_id)).toEqual([otherMember.physical_id]);
  expect((await listPhysicals(OTHER_ORG_ID, ATHLETE_ID)).map((row) => row.physical_id)).toEqual([elsewhere.physical_id]);
  // The same athlete id in another gym is another member: its rows are not this gym's, by list or by id.
  expect(await getPhysicalById(ORG_ID, elsewhere.physical_id)).toBeNull();
  expect(await getPhysicalById(OTHER_ORG_ID, first.physical_id)).toBeNull();
  expect(await getPhysicalById(OTHER_ORG_ID, elsewhere.physical_id)).toMatchObject({ physical_id: elsewhere.physical_id });

  // A deleted member's physicals are never read; the other gym's member of the same id is untouched.
  await activeClient!.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG_ID, ATHLETE_ID]);
  expect(await listPhysicals(ORG_ID, ATHLETE_ID)).toEqual([]);
  expect(await getPhysicalById(ORG_ID, first.physical_id)).toBeNull();
  expect(await listPhysicals(OTHER_ORG_ID, ATHLETE_ID)).toHaveLength(1);
  expect(await listPhysicals(ORG_ID, OTHER_ATHLETE_ID)).toHaveLength(1);

  // The same exam day and the same recorded time (written directly): the greater id first.
  const [low, high] = ['00000000-0000-4000-8000-000000000001', 'ffffffff-0000-4000-8000-000000000001'];
  for (const id of [low, high]) {
    await activeClient!.query(
      `insert into pilot.athlete_physicals (organization_id, physical_id, athlete_id, form_kind, exam_date, signer_credential,
         outcome, recorded_by_account_id, recorded_by_role, recorded_at)
       values ($1, $2::uuid, $3, 'usab_athlete', '2020-01-01', 'MD', 'not_cleared', $4, 'coach', '2020-01-02T00:00:00Z')`,
      [ORG_ID, id, OTHER_ATHLETE_ID, COACH_ID],
    );
  }
  expect((await listPhysicals(ORG_ID, OTHER_ATHLETE_ID)).map((row) => row.physical_id)).toEqual([otherMember.physical_id, high, low]);
});

test('the audit: one row per write on the write\'s own transaction, field names only, shadow_mirror off', async () => {
  await freshDatabase('physicals_store_audit');
  const masters = await recordPhysical(mastersInput({
    signerCredential: 'DO', note: 'secret words', eyeExamOn: '2024-01-01', ekgResult: 'failed', ekgOn: addDays(today, -3),
  }));
  await rescindPhysical({ ...actor, physicalId: masters.physical_id, rescindedOn: today });
  await voidPhysical({ ...ADMIN, physicalId: masters.physical_id, reason: 'private reason' });
  expect(mockAudit).toHaveBeenCalledTimes(3);
  // Each on a transaction's client, never the pool; the last on the void's own.
  for (const [event, client] of mockAudit.mock.calls) {
    expect(event).toMatchObject({ entity_type: 'athlete_physical', entity_id: masters.physical_id, organization_id: ORG_ID, shadow_mirror: false });
    expect(client).toEqual({ query: expect.any(Function) });
  }
  expect(mockAudit.mock.calls[2][1]).toBe(mockLastTransaction);
  const rows = await auditRows();
  expect(rows).toEqual([
    { event_type: 'create', actor_account_id: COACH_ID, actor_role: 'coach', entity_id: masters.physical_id,
      details: { athlete_id: ATHLETE_ID, action: 'record',
        fields: ['form_kind', 'exam_date', 'signer_credential', 'outcome', 'eye_exam_on', 'ekg_result', 'ekg_on', 'note'] } },
    { event_type: 'update', actor_account_id: COACH_ID, actor_role: 'coach', entity_id: masters.physical_id,
      details: { athlete_id: ATHLETE_ID, action: 'rescind', fields: ['rescinded_on'] } },
    { event_type: 'update', actor_account_id: ADMIN_ID, actor_role: 'organization_admin', entity_id: masters.physical_id,
      details: { athlete_id: ATHLETE_ID, action: 'void', fields: ['voided_at', 'void_reason'] } },
  ]);
  const text = JSON.stringify(rows);
  for (const value of ['secret words', 'private reason', 'usab_masters', 'fit_to_box', 'failed', '"DO"', '2024-01-01', today]) {
    expect([value, text.includes(value)]).toEqual([value, false]);
  }
});

test('the database stands behind the store: a fixed fact edited by direct SQL is refused by the trigger', async () => {
  await freshDatabase('physicals_store_guard');
  const physical = await recordPhysical(physicalInput({ outcome: 'not_cleared' }));
  await expect(activeClient!.query(
    `update pilot.athlete_physicals set outcome = 'cleared_without_restriction' where organization_id = $1 and physical_id = $2::uuid`,
    [ORG_ID, physical.physical_id],
  )).rejects.toThrow(/^ATHLETE_PHYSICAL_FIXED_FIELDS:/);
  expect(await getPhysicalById(ORG_ID, physical.physical_id)).toMatchObject({ outcome: 'not_cleared' });
});
