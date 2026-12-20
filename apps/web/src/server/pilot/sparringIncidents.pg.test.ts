// Real PostgreSQL-backed test for the sparring incidents route and store
// (Backbone P20; lane BB-2, PR BB2-6). The route handlers run as written; only
// the session (requirePrincipal) and the pool (db.ts, pointed at the embedded
// server) are stand-ins.
//
// What needs a real database to prove:
//   * who: the member's coach and a gym admin record; another gym's coach, an
//     athlete, a parent, platform_owner and board do not; ids cannot be probed;
//   * notes: H2-H4 bring the USA Boxing report note, H3 also concussion
//     information; they come with the save and hold nothing;
//   * follow-up: the first day lost and a later return in one write; each fact
//     set once; the database's date rules surface as 400s;
//   * days lost read as returned (with the IOC band), still out, 0, or not
//     recorded -- never 0 for unknown; partner and "both" rows never count
//     against the segment's athlete;
//   * void: a gym admin only, by the session's role, before the row is read;
//   * the mouthpiece field on a segment: stored as sent, 'unknown' when not.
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

import { GET, POST } from '../../../app/api/pilot/coach/sparring-incidents/route';
import * as access from './access';
import { requirePrincipal } from './http';
import { recordSparringExposure } from './sparringExposure';

jest.setTimeout(180_000);

const mockPrincipal = requirePrincipal as jest.Mock;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-sparring-incidents-pg-test-${process.pid}-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-incidents';
const OTHER_ORG_ID = 'org-incidents-elsewhere';
const ADMIN_ID = 'acct-incidents-admin';
const COACH_ID = 'acct-incidents-coach';
const OTHER_COACH_ID = 'acct-incidents-other-coach';
const ATHLETE_ID = 'ath-incidents-1';
const PARTNER_ID = 'ath-incidents-partner';

const principal = (accountId: string, role: string, organizationId = ORG_ID, athleteId: string | null = null) => ({
  accountId, role, organizationId, athleteId, sessionToken: 'test-token', authProvider: 'microsoft',
});
const ADMIN = principal(ADMIN_ID, 'organization_admin');
const COACH = principal(COACH_ID, 'coach');
const OTHER_COACH = principal(OTHER_COACH_ID, 'coach', OTHER_ORG_ID);

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;

let currentDatabase = '';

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

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

let today: string;

/** Two gyms, an admin and a coach here, a coach there, the athlete and a partner here. */
async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  currentDatabase = name;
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
    [ORG_ID, ATHLETE_ID, COACH_ID],
    [ORG_ID, PARTNER_ID, COACH_ID],
    [OTHER_ORG_ID, ATHLETE_ID, OTHER_COACH_ID],
  ] as const) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Test Member', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
      [org, athleteId, coachId],
    );
  }
  activeClient = client;
  today = (await client.query(`select ((clock_timestamp() at time zone 'America/New_York')::date)::text as d`)).rows[0].d;
  return client;
}

/** A sparring segment through the real store, `daysAgo` gym days back. */
async function segment(opts: { daysAgo?: number; org?: string; partner?: string | null; mouthpiece?: 'yes' | 'no' | 'unknown' } = {}) {
  const row = await recordSparringExposure({
    organizationId: opts.org ?? ORG_ID,
    athleteId: ATHLETE_ID,
    sessionDate: addDays(today, -(opts.daysAgo ?? 10)),
    sparringType: 'technical',
    timeUnderImpactSec: 60,
    partnerAthleteId: opts.partner === undefined ? PARTNER_ID : opts.partner,
    coachObservedIntensity: 'light',
    coachObservedHeadContact: 'incidental',
    supervisingCoachAccountId: COACH_ID,
    ...(opts.mouthpiece ? { mouthpieceWorn: opts.mouthpiece } : {}),
  });
  return row;
}

function get(query: string) {
  return GET(new NextRequest(`http://localhost/api/pilot/coach/sparring-incidents${query}`));
}

function post(body: unknown) {
  return POST(
    new NextRequest('http://localhost/api/pilot/coach/sparring-incidents', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    }),
  );
}

/** The staff account ids (recorded, voided, or any later step recorded by) never leave the server; the roles, dates and notes stay. */
const NO_ACCOUNT_IDS = /_by_account_id/;

async function recordIncident(exposureId: string, fields: Record<string, unknown> = {}) {
  mockPrincipal.mockResolvedValue(COACH);
  const response = await post({ action: 'record', exposure_id: exposureId, incident_type: 'H1_harder_than_agreed', involved: 'athlete', ...fields });
  expect(response.status).toBe(201);
  const answer = (await response.json()) as { incident: { incident_id: string; notes: Array<{ key: string }> } & Record<string, unknown> };
  expect(JSON.stringify(answer)).not.toMatch(NO_ACCOUNT_IDS);
  return answer;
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

describe('sparring incidents: who records, and the notes', () => {
  test('the member\'s coach records; H2-H4 bring the report note, H3 also concussion information; the audit names fields only', async () => {
    await freshDatabase('incidents_record');
    const seg = await segment();
    const expected: Record<string, string[]> = {
      H1_harder_than_agreed: [],
      H2_knockdown_or_count: ['usab_incident_report'],
      H3_stopped_head_or_suspected_concussion: ['usab_incident_report', 'concussion_information'],
      H4_first_aid_injury: ['usab_incident_report'],
      H5_etiquette_breach: [],
      H6_gear_failure: [],
    };
    for (const [type, keys] of Object.entries(expected)) {
      const body = await recordIncident(seg.exposure_id, { incident_type: type, body_area: 'head', coach_note: 'secret words' });
      expect(body.incident.notes.map((note) => note.key)).toEqual(keys);
      expect(body.incident).toMatchObject({
        exposure_id: seg.exposure_id, athlete_id: ATHLETE_ID, partner_athlete_id: PARTNER_ID, incident_type: type,
        recorded_by_role: 'coach', days_lost: { status: 'not_recorded' },
        days_lost_count_against: 'athlete',
      });
    }
    const { rows } = await activeClient!.query(
      `select details::text as d from pilot.audit_events where entity_type = 'sparring_incident'`,
    );
    expect(rows).toHaveLength(6);
    for (const row of rows) expect(row.d).not.toMatch(/secret words|head/);

    // A gym admin records too.
    mockPrincipal.mockResolvedValue(ADMIN);
    const adminRecord = await post({ action: 'record', exposure_id: seg.exposure_id, incident_type: 'H6_gear_failure', involved: 'both' });
    expect(adminRecord.status).toBe(201);
  });

  test('another gym\'s coach, a missing segment and every other role are refused; nothing is written', async () => {
    await freshDatabase('incidents_who');
    const seg = await segment();
    const body = { action: 'record', exposure_id: seg.exposure_id, incident_type: 'H1_harder_than_agreed', involved: 'athlete' };
    mockPrincipal.mockResolvedValue(OTHER_COACH);
    expect((await post(body)).status).toBe(404);
    mockPrincipal.mockResolvedValue(COACH);
    expect((await post({ ...body, exposure_id: 'no-such-segment' })).status).toBe(404);
    for (const role of ['athlete', 'parent', 'platform_owner', 'board']) {
      mockPrincipal.mockResolvedValue(principal(`acct-${role}`, role, ORG_ID, role === 'athlete' ? ATHLETE_ID : null));
      expect((await post(body)).status).toBe(403);
      expect((await get(`?athlete_id=${ATHLETE_ID}`)).status).toBe(403);
    }
    mockPrincipal.mockResolvedValue(COACH);
    for (const bad of [
      { ...body, extra: 1 },
      { ...body, incident_type: 'H7' },
      { ...body, involved: 'coach' },
      { ...body, body_area: 'nose' },
      { ...body, coach_note: 'x'.repeat(2001) },
    ]) {
      expect((await post(bad)).status).toBe(400);
    }
    // An action named like an object's own property is an unknown action, not a 500.
    for (const action of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
      expect((await post({ ...body, action })).status).toBe(400);
    }
    expect((await get('')).status).toBe(400);
    expect((await activeClient!.query('select count(*)::int as n from pilot.sparring_incidents')).rows[0].n).toBe(0);
  });
});

describe('sparring incidents: follow-up, the report tap, void, the list', () => {
  test('day 1 and a later return in one write; each fact set once; the database\'s date rules come back as 400s', async () => {
    await freshDatabase('incidents_follow_up');
    const seg = await segment({ daysAgo: 10 });
    const { incident } = await recordIncident(seg.exposure_id, { incident_type: 'H4_first_aid_injury', body_area: 'hand' });
    const id = incident.incident_id;
    mockPrincipal.mockResolvedValue(COACH);
    // Day 1 must be after the sparring day; a return after the next day needs day 1.
    expect((await post({ action: 'follow_up', incident_id: id, time_loss_from: addDays(today, -10) })).status).toBe(400);
    expect((await post({ action: 'follow_up', incident_id: id, fully_available_on: addDays(today, -2) })).status).toBe(400);
    expect((await post({ action: 'follow_up', incident_id: id, time_loss_from: addDays(today, -9), fully_available_on: addDays(today, -9) })).status).toBe(400);
    expect((await post({ action: 'follow_up', incident_id: id })).status).toBe(400);
    expect((await post({ action: 'follow_up', incident_id: id, time_loss_from: '0000-01-01' })).status).toBe(400);

    const response = await post({
      action: 'follow_up', incident_id: id, time_loss_from: addDays(today, -9), fully_available_on: addDays(today, -2),
      follow_up_note: 'cleared by the doctor',
    });
    expect(response.status).toBe(200);
    const { incident: after } = await response.json();
    expect(after).toMatchObject({
      days_lost: { status: 'returned', days: 7, ioc_band: '1-7' },
      follow_up_note: 'cleared by the doctor',
    });
    // Who recorded the time lost, the return and the follow-up never leaves the server.
    expect(JSON.stringify(after)).not.toMatch(NO_ACCOUNT_IDS);
    for (const again of [
      { time_loss_from: addDays(today, -8) },
      { fully_available_on: addDays(today, -1) },
      { follow_up_note: 'another' },
    ]) {
      mockPrincipal.mockResolvedValue(ADMIN);
      expect((await post({ action: 'follow_up', incident_id: id, ...again })).status).toBe(409);
    }

    // Still out, then a return the next day with no day lost is 0.
    const second = (await recordIncident(seg.exposure_id)).incident.incident_id;
    const stillOut = await (await post({ action: 'follow_up', incident_id: second, time_loss_from: addDays(today, -3) })).json();
    expect(stillOut.incident.days_lost).toEqual({ status: 'still_out', first_day_lost: addDays(today, -3), days_so_far: 4 });
    const nextDaySeg = await segment({ daysAgo: 1 });
    const third = (await recordIncident(nextDaySeg.exposure_id)).incident.incident_id;
    const zero = await (await post({ action: 'follow_up', incident_id: third, fully_available_on: today })).json();
    expect(zero.incident.days_lost).toEqual({ status: 'returned', days: 0, ioc_band: '0' });
  });

  test('the report tap records today unless dated, once; a date before the sparring day or after today is refused', async () => {
    await freshDatabase('incidents_report');
    const seg = await segment({ daysAgo: 5 });
    const first = (await recordIncident(seg.exposure_id, { incident_type: 'H2_knockdown_or_count' })).incident.incident_id;
    mockPrincipal.mockResolvedValue(COACH);
    const tapped = await (await post({ action: 'usab_report', incident_id: first })).json();
    expect(tapped.incident).toMatchObject({ usab_report_filed_on: today });
    expect(JSON.stringify(tapped)).not.toMatch(NO_ACCOUNT_IDS);
    expect((await post({ action: 'usab_report', incident_id: first, usab_report_filed_on: today })).status).toBe(409);
    const second = (await recordIncident(seg.exposure_id, { incident_type: 'H2_knockdown_or_count' })).incident.incident_id;
    expect((await post({ action: 'usab_report', incident_id: second, usab_report_filed_on: addDays(today, -6) })).status).toBe(400);
    expect((await post({ action: 'usab_report', incident_id: second, usab_report_filed_on: addDays(today, 1) })).status).toBe(400);
    expect((await post({ action: 'usab_report', incident_id: second, usab_report_filed_on: 'yesterday' })).status).toBe(400);
    expect((await post({ action: 'usab_report', incident_id: second, usab_report_filed_on: '0000-01-01' })).status).toBe(400);
  });

  test('void: a gym admin only, by the session\'s own role, before the row is read; a voided record takes nothing more', async () => {
    await freshDatabase('incidents_void');
    const seg = await segment();
    const id = (await recordIncident(seg.exposure_id)).incident.incident_id;
    mockPrincipal.mockResolvedValue(COACH);
    expect((await post({ action: 'void', incident_id: id, reason: 'wrong member' })).status).toBe(403);
    // Refused before the row is read: a made-up id gets the same answer.
    expect((await post({ action: 'void', incident_id: '00000000-0000-4000-8000-000000000000', reason: 'x' })).status).toBe(403);
    mockPrincipal.mockResolvedValue(ADMIN);
    expect((await post({ action: 'void', incident_id: id })).status).toBe(400);
    expect((await post({ action: 'void', incident_id: id, reason: 'x'.repeat(501) })).status).toBe(400);
    const voided = await (await post({ action: 'void', incident_id: id, reason: 'wrong member' })).json();
    expect(voided.incident).toMatchObject({
      voided_by_role: 'organization_admin', void_reason: 'wrong member',
      days_lost: { status: 'voided' }, days_lost_count_against: null,
    });
    expect(JSON.stringify(voided)).not.toMatch(NO_ACCOUNT_IDS);
    expect((await post({ action: 'void', incident_id: id, reason: 'again' })).status).toBe(409);
    expect((await post({ action: 'follow_up', incident_id: id, follow_up_note: 'late' })).status).toBe(409);
    expect((await post({ action: 'usab_report', incident_id: id })).status).toBe(409);
  });

  test("the list, both sides: the member's own rounds, and the partner's list shows where the partner was hurt; whose days per member; a deleted partner reads null; ids cannot be probed", async () => {
    await freshDatabase('incidents_list');
    const seg = await segment();
    const athleteRow = (await recordIncident(seg.exposure_id, { involved: 'athlete' })).incident.incident_id;
    const partnerRow = (await recordIncident(seg.exposure_id, { involved: 'partner' })).incident.incident_id;
    const bothRow = (await recordIncident(seg.exposure_id, { involved: 'both' })).incident.incident_id;
    mockPrincipal.mockResolvedValue(COACH);
    const listed = await (await get(`?athlete_id=${ATHLETE_ID}`)).json();
    expect(listed.incidents.map((row: { incident_id: string }) => row.incident_id)).toEqual([bothRow, partnerRow, athleteRow]);
    expect(listed.incidents.map((row: { days_lost_count_against: string | null }) => row.days_lost_count_against)).toEqual([null, 'partner', 'athlete']);
    type Listed = { incident_id: string; member_side: string; days_lost_count_for_member: boolean };
    const sides = (rows: Listed[]) => rows.map((row) => [row.incident_id, row.member_side, row.days_lost_count_for_member]);
    expect(sides(listed.incidents)).toEqual([[bothRow, 'athlete', false], [partnerRow, 'athlete', false], [athleteRow, 'athlete', true]]);
    // Each listed incident carries its notes, so a reloaded page still shows the report tap.
    expect(listed.incidents.every((row: { notes: unknown[] }) => Array.isArray(row.notes))).toBe(true);
    expect(JSON.stringify(listed)).not.toMatch(NO_ACCOUNT_IDS);
    // The partner's list shows the rounds where the partner was hurt (partner
    // or both), not the athlete's own injury; the partner's days are theirs.
    expect(sides((await (await get(`?athlete_id=${PARTNER_ID}`)).json()).incidents)).toEqual([
      [bothRow, 'partner', false], [partnerRow, 'partner', true],
    ]);
    // Followed up from the partner's page: the partner's list reads it.
    expect((await post({ action: 'follow_up', incident_id: partnerRow, time_loss_from: addDays(today, -9) })).status).toBe(200);
    const partnersView = (await (await get(`?athlete_id=${PARTNER_ID}`)).json()).incidents[1];
    expect(partnersView).toMatchObject({ incident_id: partnerRow, days_lost: { status: 'still_out', first_day_lost: addDays(today, -9) } });

    await activeClient!.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG_ID, PARTNER_ID]);
    const afterDelete = await (await get(`?athlete_id=${ATHLETE_ID}`)).json();
    expect(afterDelete.incidents.every((row: { partner_athlete_id: string | null }) => row.partner_athlete_id === null)).toBe(true);

    // Another gym's coach: the same id there is their own member, with nothing
    // recorded; an incident id from here is a 404 like a made-up one.
    mockPrincipal.mockResolvedValue(OTHER_COACH);
    const elsewhere = await get(`?athlete_id=${ATHLETE_ID}`);
    expect(elsewhere.status).toBe(200);
    expect((await elsewhere.json()).incidents).toEqual([]);
    expect((await post({ action: 'follow_up', incident_id: athleteRow, follow_up_note: 'x' })).status).toBe(404);
    expect((await post({ action: 'follow_up', incident_id: 'not-a-uuid', follow_up_note: 'x' })).status).toBe(404);
  });
});

describe("the hurt partner's follow-up when the round's athlete is deleted (App Overwatch answer B on #2324)", () => {
  const deleteMember = (athleteId: string) => activeClient!.query(
    `update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG_ID, athleteId],
  );
  type Listed = { incident_id: string } & Record<string, unknown>;

  test('partner hurt, standing on the partner: the follow-up and the report tap write; the deleted id is not given back', async () => {
    await freshDatabase('incidents_partner_write');
    const seg = await segment();
    const partnerRow = (await recordIncident(seg.exposure_id, { incident_type: 'H2_knockdown_or_count', involved: 'partner' })).incident.incident_id;
    const bothRow = (await recordIncident(seg.exposure_id, { involved: 'both' })).incident.incident_id;
    const athleteRow = (await recordIncident(seg.exposure_id, { involved: 'athlete' })).incident.incident_id;
    await deleteMember(ATHLETE_ID);
    mockPrincipal.mockResolvedValue(COACH);
    const followUp = await post({
      action: 'follow_up', incident_id: partnerRow, time_loss_from: addDays(today, -9), fully_available_on: addDays(today, -2),
    });
    expect(followUp.status).toBe(200);
    expect((await followUp.json()).incident).toMatchObject({ athlete_id: null, days_lost: { status: 'returned', days: 7 } });
    const report = await post({ action: 'usab_report', incident_id: partnerRow });
    expect(report.status).toBe(200);
    expect((await report.json()).incident).toMatchObject({ athlete_id: null, usab_report_filed_on: today });
    expect((await post({ action: 'follow_up', incident_id: bothRow, follow_up_note: 'Seen by the doctor.' })).status).toBe(200);
    // The partner's list reads what was written.
    const listed: Listed[] = (await (await get(`?athlete_id=${PARTNER_ID}`)).json()).incidents;
    expect(listed.find((row) => row.incident_id === partnerRow)).toMatchObject({
      athlete_id: null, member_side: 'partner', usab_report_filed_on: today, days_lost: { status: 'returned', days: 7 },
    });
    expect(listed.find((row) => row.incident_id === bothRow)).toMatchObject({ follow_up_note: 'Seen by the doctor.' });
    // The audit rows of these writes name the partner, whom they are for, not the deleted athlete.
    const audited = (await activeClient!.query(
      `select details->>'athlete_id' as athlete_id from pilot.audit_events
        where entity_type = 'sparring_incident' and details->>'action' in ('follow_up', 'usab_report')`,
    )).rows.map((row) => row.athlete_id);
    expect(audited).toEqual([PARTNER_ID, PARTNER_ID, PARTNER_ID]);
    // The partner was not hurt (involved = athlete): still refused, like an id the caller cannot reach.
    expect((await post({ action: 'follow_up', incident_id: athleteRow, follow_up_note: 'x' })).status).toBe(404);
    expect((await post({ action: 'usab_report', incident_id: athleteRow })).status).toBe(404);
  });

  test('void, another gym, and no standing on the partner keep the old rule; nothing is written', async () => {
    await freshDatabase('incidents_partner_write_refused');
    const seg = await segment();
    const partnerRow = (await recordIncident(seg.exposure_id, { incident_type: 'H2_knockdown_or_count', involved: 'partner' })).incident.incident_id;
    await deleteMember(ATHLETE_ID);
    // Void is unchanged: the same 404 a gym admin got before this change.
    mockPrincipal.mockResolvedValue(ADMIN);
    expect((await post({ action: 'void', incident_id: partnerRow, reason: 'Wrong member' })).status).toBe(404);
    mockPrincipal.mockResolvedValue(OTHER_COACH);
    expect((await post({ action: 'follow_up', incident_id: partnerRow, follow_up_note: 'x' })).status).toBe(404);
    // No standing on the partner: staff reach every live member of their gym, so the partner deleted too.
    await deleteMember(PARTNER_ID);
    mockPrincipal.mockResolvedValue(COACH);
    expect((await post({ action: 'follow_up', incident_id: partnerRow, follow_up_note: 'x' })).status).toBe(404);
    expect((await post({ action: 'usab_report', incident_id: partnerRow })).status).toBe(404);
    const stored = (await activeClient!.query(
      `select follow_up_note, usab_report_filed_on, voided_at from pilot.sparring_incidents where incident_id = $1::uuid`, [partnerRow],
    )).rows[0];
    expect(stored).toEqual({ follow_up_note: '', usab_report_filed_on: null, voided_at: null });
  });

  test('a partner id that names no member is refused by the standing check; a deletion not yet committed makes the write wait, then refuse', async () => {
    await freshDatabase('incidents_partner_write_standing');
    // The partner column takes any id (no foreign key): this one names no member.
    const stray = await segment({ partner: 'ath-not-a-member' });
    const strayRow = (await recordIncident(stray.exposure_id, { involved: 'partner' })).incident.incident_id;
    const seg = await segment({ daysAgo: 9 });
    const partnerRow = (await recordIncident(seg.exposure_id, { involved: 'partner' })).incident.incident_id;
    await deleteMember(ATHLETE_ID);
    mockPrincipal.mockResolvedValue(COACH);
    expect((await post({ action: 'follow_up', incident_id: strayRow, follow_up_note: 'x' })).status).toBe(404);
    expect((await post({ action: 'usab_report', incident_id: strayRow })).status).toBe(404);
    // A live partner the caller has no standing on (a narrower rule than today's, which
    // admits every live member of the gym): the route's own check refuses it.
    const standing = jest.spyOn(access, 'assertActorCanAccessAthlete').mockRejectedValue(new Error('Forbidden: no standing in this test'));
    try {
      expect((await post({ action: 'follow_up', incident_id: partnerRow, follow_up_note: 'x' })).status).toBe(404);
      expect((await post({ action: 'usab_report', incident_id: partnerRow })).status).toBe(404);
      expect(standing).toHaveBeenLastCalledWith(expect.objectContaining({ role: 'coach' }), PARTNER_ID);
    } finally {
      standing.mockRestore();
    }

    // Another session deletes the partner and has not committed: the write waits on it, then reads the partner deleted.
    const other = new Client({ connectionString: connectionStringFor(currentDatabase) });
    await other.connect();
    try {
      await other.query('BEGIN');
      await other.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG_ID, PARTNER_ID]);
      let settled = false;
      const pending = post({ action: 'follow_up', incident_id: partnerRow, follow_up_note: 'x' }).finally(() => { settled = true; });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(settled).toBe(false);
      await other.query('COMMIT');
      expect((await pending).status).toBe(404);
    } finally {
      await other.end().catch(() => {});
    }
    const stored = (await activeClient!.query(
      `select incident_id::text as id, follow_up_note, usab_report_filed_on from pilot.sparring_incidents order by recorded_at`,
    )).rows;
    expect(stored).toEqual([
      { id: strayRow, follow_up_note: '', usab_report_filed_on: null },
      { id: partnerRow, follow_up_note: '', usab_report_filed_on: null },
    ]);
  });
});

describe('the mouthpiece on a segment', () => {
  test('stored as sent; not sent reads unknown', async () => {
    await freshDatabase('incidents_mouthpiece');
    expect((await segment({ mouthpiece: 'yes' })).mouthpiece_worn).toBe('yes');
    expect((await segment({ mouthpiece: 'no' })).mouthpiece_worn).toBe('no');
    expect((await segment()).mouthpiece_worn).toBe('unknown');
  });
});
