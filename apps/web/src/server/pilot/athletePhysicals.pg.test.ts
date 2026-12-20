// Real PostgreSQL-backed test for the athlete physicals route (Backbone P12;
// lane BB-2, PR BB2-10b). The route handlers run as written; only the session
// (requirePrincipal) and the pool (db.ts, pointed at the embedded server) are
// stand-ins.
//
// What needs a real database to prove:
//   * who: the member's coach and a gym admin; another gym's coach, an
//     athlete, a parent, platform_owner and board do not; ids cannot be probed;
//   * each form records what it prints (signer, outcome, Masters extras; a
//     commission physical with no outcome, Q7 A), and every rule the screen
//     cannot be trusted with is a 400 with nothing saved;
//   * rescind: once, on a live cleared outcome, dated from the exam to today;
//   * void: a gym admin only, by the session's role, before the row is read;
//   * a deleted member's physicals are never read; GET's reading; the audit
//     rows name fields only.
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

import { NextRequest } from 'next/server';
import { Client } from 'pg';

let activeClient: Client | null = null;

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
        const result = await fn({ query: (text: string, values: unknown[]) => client.query(text, values) });
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      }
    }),
  };
});

jest.mock('./http', () => {
  const actual = jest.requireActual('./http');
  return { ...actual, requirePrincipal: jest.fn() };
});

import { GET, POST } from '../../../app/api/pilot/coach/athlete-physicals/route';
import { listPhysicals } from './athletePhysicals';
import { requirePrincipal } from './http';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-physicals-route-pg-test-${process.pid}-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const mockPrincipal = requirePrincipal as jest.Mock;

const ORG_ID = 'org-physicals';
const OTHER_ORG_ID = 'org-physicals-elsewhere';
const ADMIN_ID = 'acct-physicals-admin';
const COACH_ID = 'acct-physicals-coach';
const OTHER_COACH_ID = 'acct-physicals-other-coach';
const ATHLETE_ID = 'ath-physicals-1';
const OTHER_ATHLETE_ID = 'ath-physicals-2';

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
  await client.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
     values ($1, $4, 'organization_admin', true), ($2, $4, 'coach', true), ($3, $5, 'coach', true)`,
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

const principal = (accountId: string, role: string, organizationId = ORG_ID, athleteId: string | null = null) => ({
  accountId, role, organizationId, athleteId, sessionToken: 'test-token', authProvider: 'microsoft',
});
const ADMIN = principal(ADMIN_ID, 'organization_admin');
const COACH = principal(COACH_ID, 'coach');
const OTHER_COACH = principal(OTHER_COACH_ID, 'coach', OTHER_ORG_ID);

function get(query: string) {
  return GET(new NextRequest(`http://localhost/api/pilot/coach/athlete-physicals${query}`));
}

function post(body: unknown) {
  return POST(new NextRequest('http://localhost/api/pilot/coach/athlete-physicals', {
    method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
  }));
}

/** An athlete form, cleared without restriction, signed by an MD 30 days ago; fields override. */
function physicalBody(fields: Record<string, unknown> = {}) {
  return {
    action: 'record', athlete_id: ATHLETE_ID, form_kind: 'usab_athlete', exam_date: addDays(today, -30),
    signer_credential: 'MD', outcome: 'cleared_without_restriction', ...fields,
  };
}
const mastersBody = (fields: Record<string, unknown> = {}) =>
  physicalBody({ form_kind: 'usab_masters', outcome: 'fit_to_box', ...fields });

type PhysicalJson = Record<string, unknown> & { physical_id: string };
type Reading = Record<'usab_athlete' | 'usab_masters' | 'commission_annual', Record<string, unknown>>;

/** A staff read of a minor's medical record is never cached. */
function expectNoStore(response: Response): void {
  expect(response.headers.get('cache-control')).toContain('no-store');
}

async function record(fields: Record<string, unknown> = {}, as = COACH, body = physicalBody): Promise<PhysicalJson> {
  mockPrincipal.mockResolvedValue(as);
  const response = await post(body(fields));
  expect(response.status).toBe(201);
  expectNoStore(response);
  const answer = (await response.json()) as { physical: PhysicalJson };
  // The staff account ids (recorded, rescinded or voided by) never leave the server; the role stays.
  expect(JSON.stringify(answer)).not.toMatch(/_by_account_id/);
  expect(answer.physical).toHaveProperty('recorded_by_role');
  return answer.physical;
}

async function list(athleteId = ATHLETE_ID): Promise<{ today: string; physicals: PhysicalJson[]; reading: Reading }> {
  mockPrincipal.mockResolvedValue(COACH);
  const response = await get(`?athlete_id=${athleteId}`);
  expect(response.status).toBe(200);
  expectNoStore(response);
  const answer = (await response.json()) as { today: string; physicals: PhysicalJson[]; reading: Reading };
  expect(JSON.stringify(answer)).not.toMatch(/_by_account_id/);
  return answer;
}

async function auditRows() {
  return (await activeClient!.query(
    `select event_type, actor_account_id, actor_role, entity_id, details from pilot.audit_events
      where entity_type = 'athlete_physical' order by audit_id`,
  )).rows as { event_type: string; actor_account_id: string; actor_role: string; entity_id: string; details: Record<string, unknown> }[];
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
  await activeClient?.end().catch(() => {});
  activeClient = null;
  mockPrincipal.mockReset();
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

test('who: the member\'s coach and a gym admin; not another gym, an athlete, a parent, platform_owner or board; ids cannot be probed', async () => {
  await freshDatabase('physicals_route_who');
  const mine = await record();
  await record({}, ADMIN);
  // Another gym's coach: a member of this gym is not theirs, and this gym's ids are not real to them.
  mockPrincipal.mockResolvedValue(OTHER_COACH);
  expect([403, 404]).toContain((await post(physicalBody({ athlete_id: OTHER_ATHLETE_ID }))).status);
  expect((await post({ action: 'rescind', physical_id: mine.physical_id, rescinded_on: today })).status).toBe(404);
  // Their own physical on the same athlete id in their gym is not this gym's either.
  const theirs = await record({}, OTHER_COACH);
  mockPrincipal.mockResolvedValue(ADMIN);
  for (const body of [
    { action: 'rescind', physical_id: theirs.physical_id, rescinded_on: today },
    { action: 'void', physical_id: theirs.physical_id, reason: 'probe' },
    { action: 'rescind', physical_id: randomUUID(), rescinded_on: today },
    { action: 'rescind', physical_id: 'not-a-uuid', rescinded_on: today },
  ]) {
    expect([body, (await post(body)).status]).toEqual([body, 404]);
  }
  for (const role of ['athlete', 'parent', 'platform_owner', 'board']) {
    mockPrincipal.mockResolvedValue(principal(`acct-${role}`, role, ORG_ID, role === 'athlete' ? ATHLETE_ID : null));
    expect((await post(physicalBody())).status).toBe(403);
    expect((await get(`?athlete_id=${ATHLETE_ID}`)).status).toBe(403);
  }
  mockPrincipal.mockResolvedValue(COACH);
  expect((await get('')).status).toBe(400);
  expect((await get(`?athlete_id=${'x'.repeat(201)}`)).status).toBe(400);
  expect((await get('?athlete_id=a%00b')).status).toBe(400);
  expect((await list()).physicals).toHaveLength(2);
  // The legacy admin role records and voids like a gym admin.
  const LEGACY_ADMIN = principal('acct-physicals-legacy-admin', 'admin');
  const legacy = await record({}, LEGACY_ADMIN);
  expect(legacy).toMatchObject({ recorded_by_role: 'admin' });
  const voided = await post({ action: 'void', physical_id: legacy.physical_id, reason: 'Duplicate' });
  expect(voided.status).toBe(200);
  expectNoStore(voided);
  expect(((await voided.json()) as { physical: PhysicalJson }).physical).toMatchObject({ voided_by_role: 'admin', void_reason: 'Duplicate' });
});

test('each form records what it prints; the athlete form signed by an NP or PA is recorded (the Handbook\'s MD or DO is a note)', async () => {
  await freshDatabase('physicals_route_record');
  const examDate = addDays(today, -30);
  for (const signer of ['MD', 'DO', 'NP', 'PA']) {
    expect(await record({ signer_credential: signer })).toMatchObject({ signer_credential: signer, form_kind: 'usab_athlete' });
  }
  expect(await record({ outcome: 'not_cleared_until_evaluation', note: 'line one\nline two\tend' }))
    .toMatchObject({ outcome: 'not_cleared_until_evaluation', note: 'line one\nline two\tend', recorded_by_role: 'coach' });
  const masters = await record({
    signer_credential: 'DO', eye_exam_on: '2023-05-01', ekg_result: 'passed', ekg_on: addDays(today, -40),
  }, ADMIN, mastersBody);
  expect(masters).toMatchObject({
    form_kind: 'usab_masters', outcome: 'fit_to_box', eye_exam_on: '2023-05-01', eye_exam_expires_on: '2028-05-01',
    ekg_result: 'passed', ekg_on: addDays(today, -40), exam_date: examDate, recorded_by_role: 'organization_admin',
  });
  // The Masters eye exam and EKG are optional: null is not recorded.
  expect(await record({ outcome: 'not_fit_to_box' }, COACH, mastersBody))
    .toMatchObject({ eye_exam_on: null, eye_exam_expires_on: null, ekg_result: null, ekg_on: null });
  const commission = await record({
    form_kind: 'commission_annual', outcome: undefined, signer_credential: 'PA', note: 'State commission', exam_date: '2025-06-15',
  });
  expect(commission).toMatchObject({ form_kind: 'commission_annual', outcome: null, signer_credential: 'PA' });
  // Annual is 12 months from the exam date; 29 February runs to 28 February. A blank outcome is no outcome.
  expect(commission.expires_on).toBe('2026-06-15');
  expect(await record({ form_kind: 'commission_annual', outcome: '  ', exam_date: '2024-02-29' }))
    .toMatchObject({ outcome: null, expires_on: '2025-02-28' });
  // Today is a valid exam date.
  expect(await record({ exam_date: today })).toMatchObject({ exam_date: today });
});

test('strict bodies and every rule the screen cannot be trusted with, each a 400 with nothing saved', async () => {
  await freshDatabase('physicals_route_rules');
  mockPrincipal.mockResolvedValue(COACH);
  const tomorrow = addDays(today, 1);
  const refusals: [unknown, string][] = [
    [physicalBody({ extra: 1 }), 'Unsupported field(s) for record: extra'],
    [physicalBody({ physical_id: randomUUID() }), 'Unsupported field(s) for record: physical_id'],
    [physicalBody({ athlete_id: undefined }), 'Missing athlete_id'],
    [physicalBody({ form_kind: 'school_sports' }), 'Unsupported form_kind'],
    [physicalBody({ exam_date: undefined }), 'Unsupported exam_date'],
    [physicalBody({ exam_date: '2026-02-30' }), 'Unsupported exam_date: not a real date'],
    [physicalBody({ exam_date: tomorrow }), 'Unsupported exam_date: cannot be after today'],
    [physicalBody({ signer_credential: 'RN' }), 'Unsupported signer_credential'],
    [physicalBody({ signer_credential: 'md' }), 'Unsupported signer_credential'],
    [mastersBody({ signer_credential: 'NP' }), 'Unsupported signer_credential: the Masters form is signed by an MD or DO'],
    [mastersBody({ signer_credential: 'PA' }), 'Unsupported signer_credential: the Masters form is signed by an MD or DO'],
    [physicalBody({ outcome: undefined }), 'Missing outcome: the athlete form prints'],
    [physicalBody({ outcome: 'fit_to_box' }), 'Unsupported outcome: the athlete form prints'],
    [physicalBody({ outcome: 'cleared' }), 'Unsupported outcome: the athlete form prints'],
    [physicalBody({ outcome: 42 }), 'Unsupported outcome: must be text'],
    [physicalBody({ outcome: ['cleared_without_restriction'] }), 'Unsupported outcome: must be text'],
    [physicalBody({ exam_date: '1899-12-31' }), 'Unsupported exam_date: before 1900'],
    [mastersBody({ eye_exam_on: '1899-12-31' }), 'Unsupported eye_exam_on: before 1900'],
    [mastersBody({ ekg_result: 'passed', ekg_on: '1899-12-31' }), 'Unsupported ekg_on: before 1900'],
    [mastersBody({ outcome: 'cleared_without_restriction' }), 'Unsupported outcome: the Masters form prints'],
    [mastersBody({ outcome: null }), 'Missing outcome: the Masters form prints'],
    [physicalBody({ form_kind: 'commission_annual' }), 'Unsupported outcome: a commission physical records its date and signer, no outcome'],
    [physicalBody({ eye_exam_on: addDays(today, -5) }), 'recorded on the Masters form only'],
    [physicalBody({ ekg_result: 'passed', ekg_on: addDays(today, -5) }), 'recorded on the Masters form only'],
    [physicalBody({ form_kind: 'commission_annual', outcome: undefined, ekg_result: 'failed', ekg_on: today }), 'recorded on the Masters form only'],
    [mastersBody({ ekg_result: 'passed' }), 'the EKG result is recorded with its date'],
    [mastersBody({ ekg_on: addDays(today, -5) }), 'the EKG result is recorded with its date'],
    [mastersBody({ ekg_result: 'normal', ekg_on: today }), 'Unsupported ekg_result'],
    [mastersBody({ eye_exam_on: tomorrow }), 'Unsupported eye_exam_on: cannot be after today'],
    [mastersBody({ ekg_result: 'passed', ekg_on: tomorrow }), 'Unsupported ekg_on: cannot be after today'],
    [mastersBody({ eye_exam_on: '2025-13-01' }), 'Unsupported eye_exam_on'],
    [physicalBody({ note: 'x'.repeat(501) }), 'Unsupported note: longer than 500 characters'],
    [physicalBody({ note: 'a\u0000b' }), 'Unsupported note: contains control characters'],
    [physicalBody({ note: 42 }), 'Unsupported note: must be text'],
  ];
  for (const [bad, words] of refusals) {
    const response = await post(bad);
    const { error } = (await response.json()) as { error: string };
    expect([bad, response.status, error]).toEqual([bad, 400, expect.stringContaining(words)]);
  }
  for (const action of ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'delete', 'update']) {
    expect((await post({ ...physicalBody(), action })).status).toBe(400);
  }
  expect((await post([physicalBody()])).status).toBe(400);
  expect((await list()).physicals).toEqual([]);
  expect(await auditRows()).toEqual([]);
  // A 500-character note, exactly, is recorded.
  expect((await record({ note: 'x'.repeat(500) })).note).toHaveLength(500);
});

test('rescind: once, on a live cleared outcome, from the exam date to today', async () => {
  await freshDatabase('physicals_route_rescind');
  const examDate = addDays(today, -30);
  const cleared = await record();
  const notCleared = await record({ outcome: 'not_cleared' });
  const commission = await record({ form_kind: 'commission_annual', outcome: undefined });
  mockPrincipal.mockResolvedValue(COACH);
  const rescind = (physical: PhysicalJson, rescindedOn: unknown, extra: Record<string, unknown> = {}) =>
    post({ action: 'rescind', physical_id: physical.physical_id, rescinded_on: rescindedOn, ...extra });
  for (const [physical, day, words] of [
    [notCleared, today, 'only a clearance is rescinded'],
    [commission, today, 'a commission physical records no clearance to rescind'],
    [cleared, addDays(examDate, -1), `Unsupported rescinded_on: before the exam on ${examDate}`],
    [cleared, addDays(today, 1), 'Unsupported rescinded_on: cannot be after today'],
    [cleared, '2026-02-30', 'Unsupported rescinded_on: not a real date'],
    [cleared, '1899-12-31', 'Unsupported rescinded_on: before 1900'],
    [cleared, undefined, 'Unsupported rescinded_on'],
  ] as const) {
    const response = await rescind(physical, day);
    expect([day, response.status, ((await response.json()) as { error: string }).error]).toEqual([day, 400, expect.stringContaining(words)]);
  }
  expect((await rescind(cleared, today, { reason: 'x' })).status).toBe(400);
  // The exam day itself is a valid rescission date.
  const response = await rescind(cleared, examDate);
  expect(response.status).toBe(200);
  expectNoStore(response);
  const body = (await response.json()) as { physical: PhysicalJson; reading: Reading; today: string };
  expect(body.physical).toMatchObject({ rescinded_on: examDate, outcome: 'cleared_without_restriction' });
  expect(JSON.stringify(body)).not.toMatch(/_by_account_id/);
  expect(body.today).toBe(today);
  // The latest athlete-form record is notCleared (same exam day, recorded later), so the reading stays
  // not_cleared; the rescission shows on its own row.
  expect(body.reading.usab_athlete).toMatchObject({ status: 'not_cleared', physical_id: notCleared.physical_id });
  // Set once: a second date is a conflict, and the first stays.
  const again = await rescind(cleared, today);
  expect(again.status).toBe(409);
  expect(((await again.json()) as { error: string }).error).toBe(`A rescission is already on file for this physical: ${examDate}.`);
  // A Masters fit to box is rescinded the same way, and then reads rescinded.
  const masters = await record({}, ADMIN, mastersBody);
  mockPrincipal.mockResolvedValue(ADMIN);
  const mastersRescinded = await rescind(masters, today);
  expect(mastersRescinded.status).toBe(200);
  expect(((await mastersRescinded.json()) as { reading: Reading }).reading.usab_masters)
    .toMatchObject({ status: 'rescinded', current: true, rescinded_on: today });
  // An expired clearance is rescinded too; the reading says expired first and keeps the date.
  const expired = await record({ exam_date: '2024-03-01' }, ADMIN, mastersBody);
  mockPrincipal.mockResolvedValue(COACH);
  const expiredRescinded = await rescind(expired, '2024-06-01');
  expect(expiredRescinded.status).toBe(200);
  const expiredBody = (await expiredRescinded.json()) as { physical: PhysicalJson };
  expect(expiredBody.physical).toMatchObject({ rescinded_on: '2024-06-01', expires_on: '2025-03-01' });
});

test('void: a gym admin only, refused to a coach before the row is read; a reason; the record then takes nothing more', async () => {
  await freshDatabase('physicals_route_void');
  const physical = await record();
  mockPrincipal.mockResolvedValue(COACH);
  for (const id of [physical.physical_id, randomUUID(), 'not-a-uuid']) {
    expect((await post({ action: 'void', physical_id: id, reason: 'Wrong member' })).status).toBe(403);
  }
  mockPrincipal.mockResolvedValue(ADMIN);
  expect((await post({ action: 'void', physical_id: physical.physical_id })).status).toBe(400);
  expect((await post({ action: 'void', physical_id: physical.physical_id, reason: '   ' })).status).toBe(400);
  expect((await post({ action: 'void', physical_id: physical.physical_id, reason: 'x'.repeat(501) })).status).toBe(400);
  expect((await post({ action: 'void', physical_id: physical.physical_id, reason: 'Wrong', rescinded_on: today })).status).toBe(400);
  const voided = await post({ action: 'void', physical_id: physical.physical_id, reason: 'Wrong member' });
  expect(voided.status).toBe(200);
  expectNoStore(voided);
  const body = (await voided.json()) as { physical: PhysicalJson; reading: Reading };
  expect(body.physical).toMatchObject({ void_reason: 'Wrong member', voided_by_role: 'organization_admin' });
  expect(JSON.stringify(body)).not.toMatch(/_by_account_id/);
  expect(body.reading.usab_athlete).toMatchObject({ status: 'none', current: false });
  // Takes nothing more: no second void, no rescission.
  const again = await post({ action: 'void', physical_id: physical.physical_id, reason: 'again' });
  expect(again.status).toBe(409);
  expect(((await again.json()) as { error: string }).error).toBe('This physical is marked entered in error and takes nothing more.');
  mockPrincipal.mockResolvedValue(COACH);
  expect((await post({ action: 'rescind', physical_id: physical.physical_id, rescinded_on: today })).status).toBe(409);
  // The voided record stays in the staff history.
  expect((await list()).physicals).toEqual([expect.objectContaining({ physical_id: physical.physical_id, void_reason: 'Wrong member' })]);
});

test('GET: newest exam first, voided included, the reading per kind; a deleted member\'s physicals are never read', async () => {
  await freshDatabase('physicals_route_get');
  expect((await list()).reading).toMatchObject({
    usab_athlete: { status: 'none', current: false }, usab_masters: { status: 'none' }, commission_annual: { status: 'none' },
  });
  const expired = await record({ exam_date: addDays(today, -400) });
  const current = await record({ exam_date: addDays(today, -10), outcome: 'cleared_with_recommendation' });
  const commission = await record({ form_kind: 'commission_annual', outcome: undefined, exam_date: addDays(today, -20) });
  const masters = await record({ outcome: 'not_fit_to_box', exam_date: addDays(today, -5) }, COACH, mastersBody);
  const got = await list();
  expect(got.today).toBe(today);
  expect(got.physicals.map((p) => p.physical_id)).toEqual([masters.physical_id, current.physical_id, commission.physical_id, expired.physical_id]);
  expect(got.reading).toMatchObject({
    usab_athlete: { status: 'cleared', current: true, physical_id: current.physical_id, outcome: 'cleared_with_recommendation' },
    usab_masters: { status: 'not_cleared', current: true, physical_id: masters.physical_id },
    commission_annual: { status: 'recorded', current: true, physical_id: commission.physical_id },
  });
  expect(got.reading.commission_annual).not.toHaveProperty('cleared');
  expect(got.reading.usab_athlete).not.toHaveProperty('cleared');
  // Only the old one on file: expired, never "not cleared".
  mockPrincipal.mockResolvedValue(ADMIN);
  for (const p of [current, commission, masters]) {
    expect((await post({ action: 'void', physical_id: p.physical_id, reason: 'test' })).status).toBe(200);
  }
  expect((await list()).reading.usab_athlete).toMatchObject({ status: 'expired', current: false, exam_date: addDays(today, -400) });
  // Another member's physicals are their own.
  expect((await list(OTHER_ATHLETE_ID)).physicals).toEqual([]);

  // Deleted: GET refused, the id not real, and the store never returns the rows.
  await activeClient!.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG_ID, ATHLETE_ID]);
  mockPrincipal.mockResolvedValue(ADMIN);
  expect((await get(`?athlete_id=${ATHLETE_ID}`)).status).toBe(403);
  expect((await post(physicalBody())).status).toBe(403);
  expect((await post({ action: 'rescind', physical_id: expired.physical_id, rescinded_on: today })).status).toBe(404);
  expect((await post({ action: 'void', physical_id: expired.physical_id, reason: 'test' })).status).toBe(404);
  expect(await listPhysicals(ORG_ID, ATHLETE_ID)).toEqual([]);
});

test('the audit: one row per write, in the write\'s transaction, field names only', async () => {
  await freshDatabase('physicals_route_audit');
  const masters = await record({
    note: 'secret words', eye_exam_on: '2024-01-01', ekg_result: 'failed', ekg_on: addDays(today, -3), signer_credential: 'DO',
  }, COACH, mastersBody);
  mockPrincipal.mockResolvedValue(COACH);
  expect((await post({ action: 'rescind', physical_id: masters.physical_id, rescinded_on: today })).status).toBe(200);
  mockPrincipal.mockResolvedValue(ADMIN);
  expect((await post({ action: 'void', physical_id: masters.physical_id, reason: 'private reason' })).status).toBe(200);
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
  expect(JSON.stringify(rows)).not.toMatch(/secret words|private reason|fit_to_box|failed|DO"/);
  // A refused write leaves no audit row.
  expect((await post({ action: 'void', physical_id: masters.physical_id, reason: 'again' })).status).toBe(409);
  expect(await auditRows()).toHaveLength(3);
});
