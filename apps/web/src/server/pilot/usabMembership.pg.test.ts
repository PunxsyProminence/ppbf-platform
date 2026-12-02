// Real PostgreSQL-backed test for the USA Boxing membership route (Backbone
// P12 as SP-3; lane BB-2, PR BB2-10a). The route handlers run as written; only
// the session (requirePrincipal) and the pool (db.ts, pointed at the embedded
// server) are stand-ins.
//
// What needs a real database to prove:
//   * who: the gym's coach, a gym admin and a legacy admin; an athlete, a
//     parent, platform_owner and board stop at the role gate; another gym's
//     coach reaches only their own gym's record;
//   * a first save creates the row the roster import's way; a save updates the
//     row the roster import made; the text a caller sends back does not depend
//     on session settings;
//   * a stale read, a row created since the read, and an id another roster
//     entry holds are each a 409 with its own code, changing nothing -- also
//     when the other write is still uncommitted (a real second session);
//   * strict bodies: every field is sent (null = not recorded), every rule is
//     a 400 with nothing saved;
//   * the audit row names the fields recorded and changed, never values;
//   * a deleted member is never read or written.
//
// Test data only. Disposable, local-only embedded Postgres; it NEVER connects
// to production or staging.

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

import { GET, POST } from '../../../app/api/pilot/coach/usab-membership/route';
import { requirePrincipal } from './http';
import { type RecordMembershipInput, readMembership, recordMembership } from './usabMembership';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-usab-membership-route-pg-test-${process.pid}-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const mockPrincipal = requirePrincipal as jest.Mock;

const ORG_ID = 'org-usab-route';
const OTHER_ORG_ID = 'org-usab-route-elsewhere';
const ADMIN_ID = 'acct-usab-admin';
const COACH_ID = 'acct-usab-coach';
const OTHER_COACH_ID = 'acct-usab-other-coach';
const ATHLETE_ID = 'ath-usab-1';
const OTHER_ATHLETE_ID = 'ath-usab-2';

const STALE = { code: 'USAB_MEMBERSHIP_STALE', error: "This member's USA Boxing record changed since it was read. Read it again, then save." };
const ROSTER_ID_TAKEN = {
  code: 'USAB_MEMBERSHIP_ROSTER_ID_TAKEN',
  error: "This athlete's roster entry id is already used by another roster entry, so nothing was saved. A gym admin checks the roster.",
};
const RECORDED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let currentDatabase = '';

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

/** Full production schema; two gyms; ATHLETE_ID in both (one id names a different child in each), OTHER_ATHLETE_ID here only. */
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
       values ($1, $2, 'Test Member', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
      [org, athleteId, coachId],
    );
  }
  activeClient = client;
  currentDatabase = name;
  return client;
}

/**
 * Another session runs `sql` and holds it uncommitted. `call` must wait on
 * its lock (still pending after half a second), then read what was committed.
 * Returns what `call` resolved or threw. (boutRecordsStore.pg.test.ts, 8c.)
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

/** The roster import's own insert for an athlete (rosterImport.ts, clubMembers.ts): no USA Boxing facts. */
async function importRow(athleteId = ATHLETE_ID) {
  await activeClient!.query(
    `insert into pilot.club_members (organization_id, member_id, athlete_id, full_name, membership_type, address_line1, city, state, postal_code, created_by_account_id)
     values ($1, $2, $2, null, 'athlete', '1 Main St', 'Punxsutawney', 'PA', '15767', $3)`,
    [ORG_ID, athleteId, ADMIN_ID],
  );
}

async function dbRow(athleteId = ATHLETE_ID, organizationId = ORG_ID) {
  const { rows } = await activeClient!.query(
    `select member_id, full_name, membership_type, also_masters, usab_member_id, usab_status, usab_expires_on::text as usab_expires_on,
            passbook_status, competed_as_professional, created_by_account_id, usab_recorded_by_account_id,
            usab_recorded_at::text as usab_recorded_at, address_line1
       from pilot.club_members where organization_id = $1 and athlete_id = $2`,
    [organizationId, athleteId],
  );
  return rows[0] ?? null;
}

async function auditRows() {
  return (await activeClient!.query(
    `select event_type, actor_account_id, actor_role, organization_id, entity_id, details
       from pilot.audit_events where entity_type = 'usab_membership' order by audit_id`,
  )).rows;
}

const principal = (accountId: string, role: string, organizationId = ORG_ID, athleteId: string | null = null) => ({
  accountId, role, organizationId, athleteId, sessionToken: 'test-token', authProvider: 'microsoft',
});
const ADMIN = principal(ADMIN_ID, 'organization_admin');
const COACH = principal(COACH_ID, 'coach');
const OTHER_COACH = principal(OTHER_COACH_ID, 'coach', OTHER_ORG_ID);

function get(query: string) {
  return GET(new NextRequest(`http://localhost/api/pilot/coach/usab-membership${query}`));
}

function post(body: unknown) {
  return POST(new NextRequest('http://localhost/api/pilot/coach/usab-membership', {
    method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json' },
  }));
}

const FULL = {
  membership_type: 'athlete', also_masters: true, usab_member_id: 'A1234567', usab_status: 'active',
  usab_expires_on: '2026-12-31', passbook_status: 'sent_to_lbc', competed_as_professional: 'no',
};

/** Every key sent; null is not recorded. */
function recordBody(fields: Record<string, unknown> = {}) {
  return {
    action: 'record', athlete_id: ATHLETE_ID, membership_type: 'athlete', also_masters: null, usab_member_id: null,
    usab_status: null, usab_expires_on: null, passbook_status: null, competed_as_professional: null,
    expected_recorded_at: null, ...fields,
  };
}

type MembershipJson = { usab_recorded_at: string | null } & Record<string, unknown>;

/** A success answer: private, no-store, with the gym's today. */
async function answer(response: Response, status = 200): Promise<{ membership: MembershipJson | null }> {
  expect(response.status).toBe(status);
  expect(response.headers.get('cache-control')).toContain('no-store');
  const body = (await response.json()) as { today: string; membership: MembershipJson | null };
  expect(body.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  return body;
}

async function save(fields: Record<string, unknown> = {}, as = COACH): Promise<MembershipJson> {
  mockPrincipal.mockResolvedValue(as);
  return (await answer(await post(recordBody(fields)))).membership!;
}

async function read(athleteId = ATHLETE_ID, as = COACH): Promise<MembershipJson | null> {
  mockPrincipal.mockResolvedValue(as);
  return (await answer(await get(`?athlete_id=${athleteId}`))).membership;
}

async function refusal(response: Response | unknown, status: number, expected: { code?: string; error?: string }) {
  const res = response as Response;
  expect(res.status).toBe(status);
  expect(await res.json()).toMatchObject(expected);
}

const NOT_RECORDED = {
  also_masters: null, usab_member_id: null, usab_status: null, usab_expires_on: null,
  passbook_status: 'unknown', competed_as_professional: 'unknown',
};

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

test("who: the gym's coach, a gym admin and a legacy admin; not an athlete, a parent, platform_owner or board; another gym's coach reaches only their own gym", async () => {
  await freshDatabase('usab_route_who');
  for (const role of ['athlete', 'parent', 'platform_owner', 'board']) {
    mockPrincipal.mockResolvedValue(principal(`acct-${role}`, role, ORG_ID, role === 'athlete' ? ATHLETE_ID : null));
    expect((await post(recordBody(FULL))).status).toBe(403);
    expect((await get(`?athlete_id=${ATHLETE_ID}`)).status).toBe(403);
  }
  // Another gym's coach: a member of this gym only is not theirs.
  mockPrincipal.mockResolvedValue(OTHER_COACH);
  expect((await post(recordBody({ ...FULL, athlete_id: OTHER_ATHLETE_ID }))).status).toBe(403);
  expect((await get(`?athlete_id=${OTHER_ATHLETE_ID}`)).status).toBe(403);
  expect(await dbRow(OTHER_ATHLETE_ID)).toBeNull();
  // The same id in their own gym is their own member: the write lands in their gym, never in this one.
  expect(await save({ usab_status: 'suspended' }, OTHER_COACH)).toMatchObject({ usab_status: 'suspended' });
  expect(await dbRow(ATHLETE_ID)).toBeNull();
  expect(await dbRow(ATHLETE_ID, OTHER_ORG_ID)).toMatchObject({ usab_status: 'suspended', usab_recorded_by_account_id: OTHER_COACH_ID });
  expect(await read(ATHLETE_ID, COACH)).toBeNull();

  // The gym's coach, a gym admin and a legacy `admin` account all record.
  const byCoach = await save(FULL);
  expect(byCoach).toMatchObject({ usab_recorded_by_account_id: COACH_ID });
  const byAdmin = await save({ ...FULL, usab_status: 'in_progress', expected_recorded_at: byCoach.usab_recorded_at }, ADMIN);
  expect(byAdmin).toMatchObject({ usab_status: 'in_progress', usab_recorded_by_account_id: ADMIN_ID });
  const legacy = principal('acct-usab-legacy-admin', 'admin');
  expect(await save({ ...FULL, usab_status: 'suspended', expected_recorded_at: byAdmin.usab_recorded_at }, legacy))
    .toMatchObject({ usab_status: 'suspended', usab_recorded_by_account_id: 'acct-usab-legacy-admin' });
  // GET's athlete_id is read like the body's: missing, or with a control or format character, is a 400.
  mockPrincipal.mockResolvedValue(COACH);
  for (const query of ['', '?athlete_id=', '?athlete_id=%00', '?athlete_id=ath%E2%80%8B-usab-1']) {
    expect([query, (await get(query)).status]).toEqual([query, 400]);
  }
});

test("a first save creates the row the roster import's way; a save updates the row the import made; the text sent back does not depend on session settings", async () => {
  await freshDatabase('usab_route_create_update');
  expect(await read()).toBeNull();
  const created = await save(FULL);
  expect(created).toMatchObject({ athlete_id: ATHLETE_ID, member_id: ATHLETE_ID, ...FULL, usab_recorded_by_account_id: COACH_ID });
  expect(created.usab_recorded_at).toMatch(RECORDED_AT);
  expect(await dbRow()).toMatchObject({ member_id: ATHLETE_ID, full_name: null, created_by_account_id: COACH_ID, address_line1: '' });
  expect(await read()).toEqual(created);

  // A row the roster import made reads as not recorded, never none, no or active; the first save updates it.
  await importRow(OTHER_ATHLETE_ID);
  expect(await read(OTHER_ATHLETE_ID)).toMatchObject({
    membership_type: 'athlete', ...NOT_RECORDED, usab_recorded_by_account_id: null, usab_recorded_at: null,
  });
  const updated = await save({
    athlete_id: OTHER_ATHLETE_ID, usab_member_id: '  B7654321  ', usab_status: 'medical_suspension', passbook_status: 'with_member',
  });
  expect(updated).toMatchObject({ member_id: OTHER_ATHLETE_ID, usab_member_id: 'B7654321', usab_status: 'medical_suspension',
    passbook_status: 'with_member' });
  expect(await dbRow(OTHER_ATHLETE_ID)).toMatchObject({ created_by_account_id: ADMIN_ID, address_line1: '1 Main St' });

  // Another time zone and date style on the session: the same text, and it still matches on save.
  await activeClient!.query(`set timezone to 'Pacific/Auckland'; set datestyle to 'SQL, DMY'`);
  expect(await read()).toEqual(created);
  const again = await save({ ...FULL, membership_type: 'masters', also_masters: null, expected_recorded_at: created.usab_recorded_at });
  expect(again).toMatchObject({ membership_type: 'masters', also_masters: null, usab_member_id: 'A1234567', usab_expires_on: '2026-12-31' });
  expect(again.usab_recorded_at).toMatch(RECORDED_AT);
  expect(again.usab_recorded_at! > created.usab_recorded_at!).toBe(true);
  await activeClient!.query('reset timezone; reset datestyle');
  expect(await read()).toEqual(again);
});

test('a stale read is a 409 and changes nothing; so is an id another roster entry already holds', async () => {
  await freshDatabase('usab_route_stale');
  const first = await save(FULL);
  const second = await save({ ...FULL, usab_status: 'suspended', expected_recorded_at: first.usab_recorded_at });
  const onFile = await dbRow();
  mockPrincipal.mockResolvedValue(COACH);
  for (const expected of [null, first.usab_recorded_at, '2001-01-01T00:00:00.000000Z', 'not a time']) {
    await refusal(await post(recordBody({ ...FULL, usab_status: 'active', expected_recorded_at: expected })), 409, STALE);
  }
  // A time when no row exists is stale too.
  await refusal(await post(recordBody({ athlete_id: OTHER_ATHLETE_ID, expected_recorded_at: second.usab_recorded_at })), 409, STALE);
  expect(await dbRow()).toEqual(onFile);
  expect(await dbRow(OTHER_ATHLETE_ID)).toBeNull();

  // The signature trigger's refusal (a time on file later than the clock) is the same conflict.
  await activeClient!.query(
    `update pilot.club_members set usab_status = 'active', usab_recorded_at = '2999-01-01 00:00:00+00' where organization_id = $1 and athlete_id = $2`,
    [ORG_ID, ATHLETE_ID],
  );
  const future = (await read())!.usab_recorded_at;
  expect(future).toBe('2999-01-01T00:00:00.000000Z');
  mockPrincipal.mockResolvedValue(COACH);
  await refusal(await post(recordBody({ ...FULL, usab_status: 'suspended', expected_recorded_at: future })), 409, STALE);
  expect((await dbRow()).usab_status).toBe('active');

  // Another roster entry already uses the athlete's id: its own conflict, nothing created.
  await activeClient!.query(
    `insert into pilot.club_members (organization_id, member_id, athlete_id, full_name, membership_type, created_by_account_id)
     values ($1, $2, null, 'Someone Else', 'non_athlete', $3)`,
    [ORG_ID, OTHER_ATHLETE_ID, ADMIN_ID],
  );
  await refusal(await post(recordBody({ athlete_id: OTHER_ATHLETE_ID })), 409, ROSTER_ID_TAKEN);
  expect(await dbRow(OTHER_ATHLETE_ID)).toBeNull();
  expect(await auditRows()).toHaveLength(2);
});

test('a write another session has not committed: the save waits, then a row made since the read is a 409 and a deletion a 404', async () => {
  await freshDatabase('usab_route_races');
  mockPrincipal.mockResolvedValue(COACH);
  // A roster entry for this athlete under another id (the one-per-athlete index).
  await refusal(await whileAnotherSessionHolds(
    `insert into pilot.club_members (organization_id, member_id, athlete_id, full_name, membership_type, created_by_account_id)
     values ($1, 'roster-77', $2, null, 'athlete', $3)`,
    [ORG_ID, ATHLETE_ID, ADMIN_ID],
    () => post(recordBody(FULL)),
  ), 409, STALE);
  // A roster entry for this athlete under the athlete's id (the insert's own conflict).
  await refusal(await whileAnotherSessionHolds(
    `insert into pilot.club_members (organization_id, member_id, athlete_id, full_name, membership_type, created_by_account_id)
     values ($1, $2, $2, null, 'athlete', $3)`,
    [ORG_ID, OTHER_ATHLETE_ID, ADMIN_ID],
    () => post(recordBody({ ...FULL, athlete_id: OTHER_ATHLETE_ID })),
  ), 409, STALE);
  for (const athleteId of [ATHLETE_ID, OTHER_ATHLETE_ID]) {
    expect(await dbRow(athleteId)).toMatchObject({ ...NOT_RECORDED, usab_recorded_at: null, created_by_account_id: ADMIN_ID });
  }
  // The athlete deleted in another session: the save waits on the athlete row, then refuses.
  await refusal(await whileAnotherSessionHolds(
    `update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`,
    [ORG_ID, ATHLETE_ID],
    () => post(recordBody(FULL)),
  ), 404, { error: 'Not found: no such member' });
  expect(await dbRow()).toMatchObject({ usab_recorded_at: null });
  expect(await auditRows()).toEqual([]);
});

test("no lost update: a save read before another session's uncommitted save waits on the row, then is a 409; the other save stands", async () => {
  await freshDatabase('usab_route_lost_update');
  const first = await save(FULL);
  mockPrincipal.mockResolvedValue(COACH);
  await refusal(await whileAnotherSessionHolds(
    `update pilot.club_members set usab_status = 'medical_suspension', passbook_status = 'with_member',
            usab_recorded_by_account_id = $3, usab_recorded_at = clock_timestamp()
      where organization_id = $1 and athlete_id = $2`,
    [ORG_ID, ATHLETE_ID, ADMIN_ID],
    () => post(recordBody({ ...FULL, usab_status: 'suspended', expected_recorded_at: first.usab_recorded_at })),
  ), 409, STALE);
  const after = await read();
  expect(after).toMatchObject({ usab_status: 'medical_suspension', passbook_status: 'with_member', usab_recorded_by_account_id: ADMIN_ID });
  expect(after!.usab_recorded_at! > first.usab_recorded_at!).toBe(true);
  expect(await auditRows()).toHaveLength(1);
});

test("an update touches this gym's roster entry only, when another gym's entry has the same id", async () => {
  await freshDatabase('usab_route_gym_scope');
  // ATHLETE_ID names a different child in each gym, so each gym's entry has member_id = ATHLETE_ID.
  const elsewhere = await save({ ...FULL, usab_member_id: 'Z9999999', usab_status: 'suspended' }, OTHER_COACH);
  const theirs = await dbRow(ATHLETE_ID, OTHER_ORG_ID);
  expect(theirs).toMatchObject({ member_id: ATHLETE_ID, usab_member_id: 'Z9999999', usab_status: 'suspended' });
  const created = await save(FULL);
  expect(await save({ ...FULL, usab_status: 'in_progress', passbook_status: 'not_issued', expected_recorded_at: created.usab_recorded_at }))
    .toMatchObject({ member_id: ATHLETE_ID, usab_status: 'in_progress', passbook_status: 'not_issued' });
  expect(await dbRow(ATHLETE_ID, OTHER_ORG_ID)).toEqual(theirs);
  // And the other way round.
  const mine = await dbRow();
  expect(await save({ ...FULL, usab_status: 'active', expected_recorded_at: elsewhere.usab_recorded_at }, OTHER_COACH))
    .toMatchObject({ usab_member_id: 'A1234567', usab_status: 'active' });
  expect(await dbRow()).toEqual(mine);
});

test('strict bodies: every field is sent, null is not recorded; every rule is a 400 with nothing saved', async () => {
  await freshDatabase('usab_route_rules');
  mockPrincipal.mockResolvedValue(COACH);
  const withoutKeys = (...keys: string[]) => {
    const body: Record<string, unknown> = recordBody(FULL);
    for (const key of keys) delete body[key];
    return body;
  };
  await refusal(await post(withoutKeys('usab_status', 'usab_expires_on')), 400,
    { error: 'Missing usab_status, usab_expires_on: send every field of the record (null = not recorded)' });
  for (const bad of [
    withoutKeys('expected_recorded_at'),
    withoutKeys('passbook_status'),
    withoutKeys('membership_type'),
    recordBody({ extra: 1 }),
    recordBody({ organization_id: OTHER_ORG_ID }),
    recordBody({ athlete_id: undefined }),
    recordBody({ athlete_id: '   ' }),
    recordBody({ membership_type: null }),
    recordBody({ membership_type: 'pro' }),
    recordBody({ also_masters: 'yes' }),
    recordBody({ membership_type: 'masters', also_masters: true }),
    recordBody({ membership_type: 'masters', also_masters: false }),
    recordBody({ membership_type: 'non_athlete', also_masters: true }),
    recordBody({ membership_type: 'adult_fitness_non_contact', also_masters: false }),
    recordBody({ usab_member_id: 'x'.repeat(41) }),
    recordBody({ usab_member_id: 'A12\u000034' }),
    recordBody({ usab_member_id: 'A12​34' }),
    recordBody({ usab_member_id: '‮A1234567' }),
    recordBody({ usab_member_id: 1234567 }),
    recordBody({ usab_status: 'cleared' }),
    recordBody({ usab_status: 'none' }),
    recordBody({ usab_expires_on: '2026-12-30' }),
    recordBody({ usab_expires_on: '2027-01-31' }),
    recordBody({ usab_expires_on: '2026-02-30' }),
    recordBody({ usab_expires_on: '12/31/2026' }),
    recordBody({ passbook_status: 'lost' }),
    recordBody({ competed_as_professional: 'maybe' }),
    recordBody({ competed_as_professional: false }),
    recordBody({ expected_recorded_at: 123 }),
    recordBody({ expected_recorded_at: '' }),
    recordBody({ expected_recorded_at: 'x'.repeat(65) }),
    'not json',
    [recordBody()],
  ]) {
    const response = await post(bad);
    expect([bad, response.status]).toEqual([bad, 400]);
  }
  for (const action of [undefined, 'toString', 'constructor', '__proto__', 'update', 'void']) {
    expect((await post({ ...recordBody(), action })).status).toBe(400);
  }
  expect(await read()).toBeNull();
  expect(await auditRows()).toEqual([]);

  // Past the route, the database's own checks come back in words, never the schema's names.
  const direct = (fields: Record<string, unknown>) => recordMembership({
    organizationId: ORG_ID, athleteId: ATHLETE_ID, membershipType: 'athlete', alsoMasters: null, usabMemberId: null,
    usabStatus: null, usabExpiresOn: null, passbookStatus: 'unknown', competedAsProfessional: 'unknown',
    expectedRecordedAt: null, actorAccountId: COACH_ID, actorRole: 'coach', ...fields,
  } as RecordMembershipInput);
  for (const [fields, words] of [
    [{ membershipType: 'masters', alsoMasters: true },
      /^Unsupported also_masters: only an athlete membership records whether it also holds a Masters membership$/],
    [{ usabExpiresOn: '2026-12-30' }, /^Unsupported usab_expires_on: a USA Boxing membership expires on 31 December$/],
    [{ usabExpiresOn: 'not a date' }, /^Unsupported usab_expires_on: not a real date$/],
    [{ usabMemberId: 'x'.repeat(41) }, /^Unsupported usab_member_id: 1 to 40 characters$/],
    [{ usabMemberId: '   ' }, /^Unsupported usab_member_id: 1 to 40 characters$/],
    [{ membershipType: 'pro' }, /^Unsupported membership_type: must be one of /],
    [{ usabStatus: 'cleared' }, /^Unsupported usab_status: must be one of /],
    [{ passbookStatus: 'lost' }, /^Unsupported passbook_status: must be one of /],
    [{ competedAsProfessional: 'maybe' }, /^Unsupported competed_as_professional: must be one of /],
  ] as const) {
    await expect(direct(fields)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(words) });
  }
  expect(await dbRow()).toBeNull();

  // What passes: 40 characters; "also Masters: no" on an athlete membership.
  const first = await save({ usab_member_id: 'x'.repeat(40), also_masters: false, usab_expires_on: '2027-12-31' });
  expect(first).toMatchObject({ usab_member_id: 'x'.repeat(40), also_masters: false, usab_expires_on: '2027-12-31' });
  const full = await save({ ...FULL, expected_recorded_at: first.usab_recorded_at });
  expect(full).toMatchObject(FULL);
  // Null is not recorded, and a blank member id is null: never none, no or active.
  const cleared = await save({ usab_member_id: '   ', expected_recorded_at: full.usab_recorded_at });
  expect(cleared).toMatchObject({ membership_type: 'athlete', ...NOT_RECORDED, usab_recorded_by_account_id: COACH_ID });
  expect(await dbRow()).toMatchObject(NOT_RECORDED);
});

test('the audit row names the fields recorded and the fields this save changed, never their values; a refused save writes none', async () => {
  await freshDatabase('usab_route_audit');
  const created = await save(FULL);
  const same = await save({ ...FULL, expected_recorded_at: created.usab_recorded_at });
  const held = await save({ ...FULL, usab_status: 'administrative_hold', expected_recorded_at: same.usab_recorded_at });
  expect(held).toMatchObject({ usab_status: 'administrative_hold' });
  await save({ membership_type: 'adult_fitness_non_contact', passbook_status: 'not_issued', expected_recorded_at: held.usab_recorded_at }, ADMIN);
  const all = ['membership_type', 'also_masters', 'usab_member_id', 'usab_status', 'usab_expires_on', 'passbook_status', 'competed_as_professional'];
  const event = (eventType: string, actor: string, role: string, fields: string[], changed: string[]) => ({
    event_type: eventType, actor_account_id: actor, actor_role: role, organization_id: ORG_ID, entity_id: ATHLETE_ID,
    details: { athlete_id: ATHLETE_ID, action: 'record', fields, changed },
  });
  const rows = await auditRows();
  expect(rows).toEqual([
    event('create', COACH_ID, 'coach', all, all),
    event('update', COACH_ID, 'coach', all, []),
    event('update', COACH_ID, 'coach', all, ['usab_status']),
    event('update', ADMIN_ID, 'organization_admin', ['membership_type', 'passbook_status'], all),
  ]);
  for (const row of rows) {
    expect(JSON.stringify(row.details)).not.toMatch(/A1234567|2026-12-31|sent_to_lbc|not_issued|active|administrative_hold|adult_fitness/);
  }
  // A refused save writes no audit row.
  mockPrincipal.mockResolvedValue(COACH);
  await refusal(await post(recordBody({ ...FULL, expected_recorded_at: created.usab_recorded_at })), 409, STALE);
  expect(await auditRows()).toHaveLength(4);
});

test('a deleted member is never read or written', async () => {
  await freshDatabase('usab_route_deleted');
  const recorded = await save(FULL);
  await activeClient!.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG_ID, ATHLETE_ID]);
  const onFile = await dbRow();
  for (const as of [COACH, ADMIN]) {
    mockPrincipal.mockResolvedValue(as);
    expect((await get(`?athlete_id=${ATHLETE_ID}`)).status).toBe(403);
    expect((await post(recordBody({ ...FULL, usab_status: 'suspended', expected_recorded_at: recorded.usab_recorded_at }))).status).toBe(403);
  }
  // The store holds the same line on its own.
  expect(await readMembership(ORG_ID, ATHLETE_ID)).toBeNull();
  await expect(recordMembership({
    organizationId: ORG_ID, athleteId: ATHLETE_ID, membershipType: 'athlete', alsoMasters: null, usabMemberId: null,
    usabStatus: 'suspended', usabExpiresOn: null, passbookStatus: 'unknown', competedAsProfessional: 'unknown',
    expectedRecordedAt: recorded.usab_recorded_at, actorAccountId: COACH_ID, actorRole: 'coach',
  })).rejects.toMatchObject({ status: 404 });
  expect(await dbRow()).toEqual(onFile);
  expect(await auditRows()).toHaveLength(1);
});
