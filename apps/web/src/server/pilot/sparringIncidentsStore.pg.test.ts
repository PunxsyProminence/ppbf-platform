// Real PostgreSQL-backed test for the sparring incidents store
// (sparringIncidents.ts; Backbone P20; lane BB-2, PR BB2-6a). The store runs
// as written against the sparring-incidents migration; only the pool (db.ts)
// is pointed at the embedded server. The route and who may call it are
// BB2-6b's suite.
//
// What this proves:
//   * the readers: days lost from the two dates (returned with its IOC band,
//     still out through today, 0, or not recorded -- never 0 for unknown);
//     whose days they are; which notes an incident brings;
//   * writes: one transaction with its audit row, FIELD NAMES ONLY; a refused
//     write leaves no audit row;
//   * each follow-up fact is set once, guarded on the UPDATE itself, and the
//     database's date rules come back as validation errors, a fact on file as
//     a conflict;
//   * void: marks the row and takes nothing more;
//   * reads are scoped to the organization; a deleted partner reads null.
//
// Test data only. Disposable, local-only embedded Postgres; it NEVER connects
// to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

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

import { ConflictError, ValidationError } from './errors';
import { recordSparringExposure } from './sparringExposure';
import {
  INCIDENT_TYPES,
  type IncidentType,
  daysLostCountAgainst,
  daysLostCountForMember,
  getSparringIncidentById,
  iocBand,
  listSparringIncidents,
  notesForIncident,
  readDaysLost,
  recordIncidentFollowUp,
  recordSparringIncident,
  recordUsabReport,
  sparringSegmentAthlete,
  voidSparringIncident,
} from './sparringIncidents';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-sparring-incidents-store-pg-test-${process.pid}-${Date.now()}`);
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
const MISSING_ID = '00000000-0000-4000-8000-000000000000';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let today: string;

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

async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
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

async function segment(opts: { daysAgo?: number; org?: string; athleteId?: string; partner?: string | null } = {}) {
  return recordSparringExposure({
    organizationId: opts.org ?? ORG_ID,
    athleteId: opts.athleteId ?? ATHLETE_ID,
    sessionDate: addDays(today, -(opts.daysAgo ?? 10)),
    sparringType: 'technical',
    timeUnderImpactSec: 60,
    partnerAthleteId: opts.partner === undefined ? PARTNER_ID : opts.partner,
    coachObservedIntensity: 'light',
    coachObservedHeadContact: 'incidental',
    supervisingCoachAccountId: opts.org === OTHER_ORG_ID ? OTHER_COACH_ID : COACH_ID,
  });
}

const COACH = { organizationId: ORG_ID, actorAccountId: COACH_ID, actorRole: 'coach' as const };
const ADMIN = { organizationId: ORG_ID, actorAccountId: ADMIN_ID, actorRole: 'organization_admin' as const };

function incident(exposureId: string, over: Partial<{ incidentType: IncidentType; involved: 'athlete' | 'partner' | 'both'; bodyArea: 'head' | 'hand' | null; coachNote: string }> = {}) {
  return recordSparringIncident({
    ...COACH,
    exposureId,
    incidentType: over.incidentType ?? 'H1_harder_than_agreed',
    involved: over.involved ?? 'athlete',
    bodyArea: over.bodyArea ?? null,
    coachNote: over.coachNote ?? '',
  });
}

async function auditRows() {
  return (await activeClient!.query(
    `select event_type, actor_account_id, actor_role, entity_id, details
       from pilot.audit_events where entity_type = 'sparring_incident' order by audit_id`,
  )).rows;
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

describe('readers (no database)', () => {
  test('days lost: returned with its IOC band, 0, still out through today, not recorded -- unknown is never 0', () => {
    expect(readDaysLost({ time_loss_from: '2026-11-02', fully_available_on: '2026-11-09', voided_at: null }, '2026-12-01')).toEqual({
      status: 'returned', days: 7, ioc_band: '1-7',
    });
    expect(readDaysLost({ time_loss_from: null, fully_available_on: '2026-11-02', voided_at: null }, '2026-12-01')).toEqual({
      status: 'returned', days: 0, ioc_band: '0',
    });
    // Across a month end and a US clock change: whole calendar days, not hours.
    expect(readDaysLost({ time_loss_from: '2026-10-30', fully_available_on: '2026-11-03', voided_at: null }, '2026-12-01')).toEqual({
      status: 'returned', days: 4, ioc_band: '1-7',
    });
    expect(readDaysLost({ time_loss_from: '2026-11-28', fully_available_on: null, voided_at: null }, '2026-12-01')).toEqual({
      status: 'still_out', first_day_lost: '2026-11-28', days_so_far: 4,
    });
    expect(readDaysLost({ time_loss_from: '2026-12-01', fully_available_on: null, voided_at: null }, '2026-12-01')).toEqual({
      status: 'still_out', first_day_lost: '2026-12-01', days_so_far: 1,
    });
    // Recorded on the sparring day, day 1 can be tomorrow: nothing lost yet.
    expect(readDaysLost({ time_loss_from: '2026-12-02', fully_available_on: null, voided_at: null }, '2026-12-01')).toEqual({
      status: 'still_out', first_day_lost: '2026-12-02', days_so_far: 0,
    });
    expect(readDaysLost({ time_loss_from: null, fully_available_on: null, voided_at: null }, '2026-12-01')).toEqual({ status: 'not_recorded' });
    // Entered in error: never read as a time loss.
    expect(readDaysLost({ time_loss_from: '2026-11-02', fully_available_on: null, voided_at: '2026-11-03 10:00:00+00' }, '2026-12-01'))
      .toEqual({ status: 'voided' });
  });

  test('IOC bands at every edge', () => {
    expect([0, 1, 7, 8, 28, 29, 400].map(iocBand)).toEqual(['0', '1-7', '1-7', '8-28', '8-28', 'over_28', 'over_28']);
  });

  test('whose days: the athlete\'s, the partner\'s, or no one person; a voided record nobody\'s', () => {
    expect(daysLostCountAgainst({ involved: 'athlete', voided_at: null })).toBe('athlete');
    expect(daysLostCountAgainst({ involved: 'partner', voided_at: null })).toBe('partner');
    expect(daysLostCountAgainst({ involved: 'both', voided_at: null })).toBeNull();
    expect(daysLostCountAgainst({ involved: 'athlete', voided_at: '2026-12-01 10:00:00+00' })).toBeNull();
  });

  test('notes: H2-H4 the USA Boxing report, H3 also concussion information, the rest none; each names its sources', () => {
    const keys = Object.fromEntries(INCIDENT_TYPES.map((type) => [type, notesForIncident(type).map((note) => note.key)]));
    expect(keys).toEqual({
      H1_harder_than_agreed: [],
      H2_knockdown_or_count: ['usab_incident_report'],
      H3_stopped_head_or_suspected_concussion: ['usab_incident_report', 'concussion_information'],
      H4_first_aid_injury: ['usab_incident_report'],
      H5_etiquette_breach: [],
      H6_gear_failure: [],
    });
    // The two texts and their sources, pinned. They are the frozen Backbone
    // spine's app_notes (spine.json, read 2026-12-02), word for word; a change
    // here is checked against that file first.
    const both = notesForIncident('H3_stopped_head_or_suspected_concussion');
    expect(both.map((note) => note.text.length)).toEqual([465, 723]);
    expect(both.map((note) => note.sources)).toEqual([
      ['Jason 2026-10-25', 'EXT-USAB-INS-2025', 'EXT-USAB-2026'],
      ['Jason 2026-10-25', 'EXT-CRT6-2023', 'EXT-PATRICIOS2023', 'EXT-USAB-2026'],
    ]);
    expect(createHash('sha256').update(JSON.stringify(both)).digest('hex'))
      .toBe('a24622899927d3033c7cfb072a457c4579c81e4362fbedd63d7b88b863e0bd8f');
  });
});

describe('record', () => {
  test('one row and its audit row, field names only; the segment supplies the athlete, partner and number', async () => {
    await freshDatabase('incidents_store_record');
    const seg = await segment();
    const row = await incident(seg.exposure_id, { incidentType: 'H4_first_aid_injury', bodyArea: 'hand', coachNote: 'secret words' });
    expect(row).toMatchObject({
      exposure_id: seg.exposure_id, athlete_id: ATHLETE_ID, partner_athlete_id: PARTNER_ID, segment_number: seg.segment_number,
      // 5B-F7: the segment's day sparred, not the day the incident was recorded.
      sparring_day: addDays(today, -10),
      incident_type: 'H4_first_aid_injury', involved: 'athlete', body_area: 'hand', coach_note: 'secret words',
      time_loss_from: null, fully_available_on: null, follow_up_note: '', usab_report_filed_on: null,
      recorded_by_account_id: COACH_ID, recorded_by_role: 'coach', voided_at: null,
    });
    const plain = await incident(seg.exposure_id);
    const audit = await auditRows();
    expect(audit).toHaveLength(2);
    const byId = Object.fromEntries(audit.map((r) => [r.entity_id, r]));
    expect(byId[row.incident_id]).toMatchObject({ event_type: 'create', actor_account_id: COACH_ID, actor_role: 'coach' });
    expect(byId[row.incident_id].details).toEqual({
      athlete_id: ATHLETE_ID, action: 'record', fields: ['incident_type', 'involved', 'body_area', 'coach_note'],
    });
    expect(byId[plain.incident_id].details).toEqual({ athlete_id: ATHLETE_ID, action: 'record', fields: ['incident_type', 'involved'] });
    expect(JSON.stringify(audit)).not.toMatch(/secret words|"hand"/);
  });
});

describe('follow-up, the report date, void', () => {
  test('day 1 and a later return in one write; each fact set once on the UPDATE itself; a refused write leaves no audit row', async () => {
    await freshDatabase('incidents_store_follow_up');
    const seg = await segment({ daysAgo: 10 });
    const { incident_id: id } = await incident(seg.exposure_id);
    const both = await recordIncidentFollowUp({ ...COACH, incidentId: id, timeLossFrom: addDays(today, -9), fullyAvailableOn: addDays(today, -2) });
    expect(both).toMatchObject({
      time_loss_from: addDays(today, -9), fully_available_on: addDays(today, -2),
      time_loss_recorded_by_account_id: COACH_ID, return_recorded_by_account_id: COACH_ID, follow_up_note: '',
    });
    expect(readDaysLost(both!, today)).toEqual({ status: 'returned', days: 7, ioc_band: '1-7' });

    const auditBefore = (await auditRows()).length;
    await expect(recordIncidentFollowUp({ ...ADMIN, incidentId: id, timeLossFrom: addDays(today, -8) }))
      .rejects.toThrow(new ConflictError('Already on file for this incident: time_loss_from.'));
    // A note with a fact already on file: refused whole, the note is not written.
    await expect(recordIncidentFollowUp({ ...ADMIN, incidentId: id, fullyAvailableOn: addDays(today, -1), followUpNote: 'late' }))
      .rejects.toThrow(new ConflictError('Already on file for this incident: fully_available_on.'));
    const stored = await getSparringIncidentById(ORG_ID, id);
    expect(stored).toMatchObject({ time_loss_from: addDays(today, -9), fully_available_on: addDays(today, -2), follow_up_note: '' });
    expect((await auditRows()).length).toBe(auditBefore);

    const noted = await recordIncidentFollowUp({ ...ADMIN, incidentId: id, followUpNote: 'cleared by the doctor' });
    expect(noted).toMatchObject({ follow_up_note: 'cleared by the doctor', follow_up_recorded_by_account_id: ADMIN_ID });
    await expect(recordIncidentFollowUp({ ...COACH, incidentId: id, followUpNote: 'again' }))
      .rejects.toThrow(new ConflictError('Already on file for this incident: follow_up_note.'));
    const audit = (await auditRows()).filter((r) => r.entity_id === id && r.event_type === 'update');
    expect(audit.map((r) => r.details)).toEqual([
      { athlete_id: ATHLETE_ID, action: 'follow_up', fields: ['time_loss_from', 'fully_available_on'] },
      { athlete_id: ATHLETE_ID, action: 'follow_up', fields: ['follow_up_note'] },
    ]);
    expect(JSON.stringify(audit)).not.toMatch(/cleared by the doctor|\d{4}-\d{2}-\d{2}/);
  });

  test('the database\'s date rules come back as validation errors, and write nothing', async () => {
    await freshDatabase('incidents_store_dates');
    const seg = await segment({ daysAgo: 10 });
    const { incident_id: id } = await incident(seg.exposure_id);
    const refusals: Array<[Parameters<typeof recordIncidentFollowUp>[0], RegExp]> = [
      [{ ...COACH, incidentId: id, timeLossFrom: addDays(today, -10) }, /^SPARRING_INCIDENT_TIME_LOSS_BEFORE_DAY_1/],
      [{ ...COACH, incidentId: id, timeLossFrom: addDays(today, 2) }, /^SPARRING_INCIDENT_DATE_IN_FUTURE/],
      [{ ...COACH, incidentId: id, fullyAvailableOn: addDays(today, -11) }, /^SPARRING_INCIDENT_RETURN_BEFORE_DAY/],
      [{ ...COACH, incidentId: id, fullyAvailableOn: addDays(today, 1) }, /^SPARRING_INCIDENT_DATE_IN_FUTURE/],
      [{ ...COACH, incidentId: id, fullyAvailableOn: addDays(today, -2) }, /^SPARRING_INCIDENT_DAY_1_MISSING/],
      [{ ...COACH, incidentId: id, timeLossFrom: addDays(today, -5), fullyAvailableOn: addDays(today, -5) }, /the return must be after the first day lost/],
      // JavaScript accepts year 0000; PostgreSQL does not.
      [{ ...COACH, incidentId: id, timeLossFrom: '0000-01-01' }, /not a real date/],
    ];
    for (const [input, message] of refusals) {
      const error = await recordIncidentFollowUp(input).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as Error).message).toMatch(message);
    }
    await expect(recordIncidentFollowUp({ ...COACH, incidentId: id })).rejects.toBeInstanceOf(ValidationError);
    await expect(recordUsabReport({ ...COACH, incidentId: id, filedOn: addDays(today, -11) })).rejects.toThrow(/^SPARRING_INCIDENT_REPORT_BEFORE_DAY/);
    await expect(recordUsabReport({ ...COACH, incidentId: id, filedOn: addDays(today, 1) })).rejects.toBeInstanceOf(ValidationError);
    await expect(recordUsabReport({ ...COACH, incidentId: id, filedOn: '0000-01-01' })).rejects.toThrow(/not a real date/);
    expect(await getSparringIncidentById(ORG_ID, id)).toMatchObject({ time_loss_from: null, fully_available_on: null, usab_report_filed_on: null });
    expect((await auditRows()).filter((r) => r.event_type === 'update')).toEqual([]);

    // The edges the rules allow: day 1 the day after sparring, a return on
    // the next day with no day lost, a report filed on the sparring day.
    const edge = (await incident(seg.exposure_id)).incident_id;
    expect(await recordIncidentFollowUp({ ...COACH, incidentId: edge, timeLossFrom: addDays(today, -9) })).toMatchObject({ time_loss_from: addDays(today, -9) });
    const next = (await incident(seg.exposure_id)).incident_id;
    const zero = await recordIncidentFollowUp({ ...COACH, incidentId: next, fullyAvailableOn: addDays(today, -9) });
    expect(readDaysLost(zero!, today)).toEqual({ status: 'returned', days: 0, ioc_band: '0' });
    expect(await recordUsabReport({ ...COACH, incidentId: next, filedOn: addDays(today, -10) })).toMatchObject({ usab_report_filed_on: addDays(today, -10) });
  });

  test('the report date is set once; void marks the row, records who and why, and the row takes nothing more', async () => {
    await freshDatabase('incidents_store_void');
    const seg = await segment();
    const { incident_id: id } = await incident(seg.exposure_id, { incidentType: 'H2_knockdown_or_count' });
    // No date: the gym's today, by the database's clock.
    expect(await recordUsabReport({ ...COACH, incidentId: id, filedOn: null })).toMatchObject({
      usab_report_filed_on: today, usab_report_recorded_by_account_id: COACH_ID,
    });
    await expect(recordUsabReport({ ...ADMIN, incidentId: id, filedOn: addDays(today, -1) }))
      .rejects.toThrow(new ConflictError('A USA Boxing report date is already on file for this incident.'));

    const voided = await voidSparringIncident({ ...ADMIN, incidentId: id, reason: 'wrong member', actorRole: 'organization_admin' });
    expect(voided).toMatchObject({ voided_by_account_id: ADMIN_ID, voided_by_role: 'organization_admin', void_reason: 'wrong member' });
    expect(voided!.voided_at).not.toBeNull();
    expect(daysLostCountAgainst(voided!)).toBeNull();
    expect(readDaysLost(voided!, today)).toEqual({ status: 'voided' });
    await expect(voidSparringIncident({ ...ADMIN, incidentId: id, reason: 'again', actorRole: 'organization_admin' }))
      .rejects.toThrow(new ConflictError('This incident is marked entered in error and takes nothing more.'));
    await expect(recordIncidentFollowUp({ ...COACH, incidentId: id, followUpNote: 'late' })).rejects.toBeInstanceOf(ConflictError);
    const second = (await incident(seg.exposure_id)).incident_id;
    await voidSparringIncident({ ...ADMIN, incidentId: second, reason: 'duplicate', actorRole: 'organization_admin' });
    await expect(recordUsabReport({ ...COACH, incidentId: second, filedOn: today })).rejects.toBeInstanceOf(ConflictError);
    const voidAudit = (await auditRows()).filter((r) => r.details.action === 'void');
    expect(voidAudit.map((r) => r.details)).toEqual([
      { athlete_id: ATHLETE_ID, action: 'void', fields: ['voided_at', 'void_reason'] },
      { athlete_id: ATHLETE_ID, action: 'void', fields: ['voided_at', 'void_reason'] },
    ]);
    expect(JSON.stringify(voidAudit)).not.toMatch(/wrong member|duplicate/);
  });

  test('an id that is not in this organization is not found, and nothing is written there', async () => {
    await freshDatabase('incidents_store_scope');
    const seg = await segment();
    const { incident_id: id } = await incident(seg.exposure_id);
    const elsewhere = { organizationId: OTHER_ORG_ID, actorAccountId: OTHER_COACH_ID, actorRole: 'coach' as const };
    expect(await recordIncidentFollowUp({ ...elsewhere, incidentId: id, followUpNote: 'x' })).toBeNull();
    expect(await recordUsabReport({ ...elsewhere, incidentId: id, filedOn: today })).toBeNull();
    expect(await voidSparringIncident({ ...elsewhere, incidentId: id, reason: 'x', actorRole: 'organization_admin' })).toBeNull();
    expect(await recordIncidentFollowUp({ ...COACH, incidentId: MISSING_ID, followUpNote: 'x' })).toBeNull();
    expect(await getSparringIncidentById(OTHER_ORG_ID, id)).toBeNull();
    expect(await getSparringIncidentById(ORG_ID, id)).toMatchObject({ follow_up_note: '', usab_report_filed_on: null, voided_at: null });
    expect(await sparringSegmentAthlete(ORG_ID, seg.exposure_id)).toBe(ATHLETE_ID);
    expect(await sparringSegmentAthlete(OTHER_ORG_ID, seg.exposure_id)).toBeNull();
    expect((await auditRows()).filter((r) => r.event_type === 'update')).toEqual([]);
  });
});

describe('the list', () => {
  test("both sides: the member's own segments, and a partner's injury on the partner's list too; newest first; voided kept; whose days per member", async () => {
    await freshDatabase('incidents_store_list');
    const seg = await segment(); // the athlete's round, PARTNER_ID as partner
    const first = (await incident(seg.exposure_id, { involved: 'athlete' })).incident_id;
    const second = (await incident(seg.exposure_id, { involved: 'partner' })).incident_id;
    const third = (await incident(seg.exposure_id, { involved: 'both' })).incident_id;
    await voidSparringIncident({ ...ADMIN, incidentId: first, reason: 'duplicate', actorRole: 'organization_admin' });
    const partnerSeg = await segment({ athleteId: PARTNER_ID, partner: ATHLETE_ID, daysAgo: 3 }); // the partner's round
    const partnersOwn = (await incident(partnerSeg.exposure_id, { involved: 'athlete' })).incident_id;
    const athleteHurtThere = (await incident(partnerSeg.exposure_id, { involved: 'partner' })).incident_id;
    const otherGymSeg = await segment({ org: OTHER_ORG_ID, partner: null });
    await recordSparringIncident({
      organizationId: OTHER_ORG_ID, actorAccountId: OTHER_COACH_ID, actorRole: 'coach', exposureId: otherGymSeg.exposure_id,
      incidentType: 'H1_harder_than_agreed', involved: 'athlete', bodyArea: null, coachNote: '',
    });
    const view = (rows: Awaited<ReturnType<typeof listSparringIncidents>>) =>
      rows.map((row) => [row.incident_id, row.member_side, daysLostCountForMember(row)]);

    // The athlete: everything on their own round, and the partner's round
    // where they were the one hurt -- not the partner's own injury there.
    const athletes = await listSparringIncidents(ORG_ID, ATHLETE_ID);
    expect(view(athletes)).toEqual([
      [athleteHurtThere, 'partner', true],
      [third, 'athlete', false],
      [second, 'athlete', false],
      [first, 'athlete', false], // voided: nobody's days
    ]);
    expect(athletes[3].voided_at).not.toBeNull();
    expect(athletes[0]).toMatchObject({ athlete_id: PARTNER_ID, partner_athlete_id: ATHLETE_ID });
    // 5B-F7: each row carries its own segment's day sparred, either side.
    expect(athletes.map((row) => row.sparring_day)).toEqual([addDays(today, -3), ...Array(3).fill(addDays(today, -10))]);

    // The partner: their own round, and the athlete's round where they were hurt.
    expect(view(await listSparringIncidents(ORG_ID, PARTNER_ID))).toEqual([
      [athleteHurtThere, 'athlete', false],
      [partnersOwn, 'athlete', true],
      [third, 'partner', false], // both: no one person
      [second, 'partner', true],
    ]);
    expect(await listSparringIncidents(OTHER_ORG_ID, ATHLETE_ID)).toHaveLength(1);
    expect(await listSparringIncidents(OTHER_ORG_ID, PARTNER_ID)).toEqual([]);

    // The partner deleted: their list is empty; on the athlete's list their id
    // reads null on either side, and the athlete's partner-side row stays.
    await activeClient!.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG_ID, PARTNER_ID]);
    expect(await listSparringIncidents(ORG_ID, PARTNER_ID)).toEqual([]);
    const afterDelete = await listSparringIncidents(ORG_ID, ATHLETE_ID);
    expect(afterDelete.map((row) => [row.incident_id, row.athlete_id, row.partner_athlete_id])).toEqual([
      [athleteHurtThere, null, ATHLETE_ID],
      [third, ATHLETE_ID, null],
      [second, ATHLETE_ID, null],
      [first, ATHLETE_ID, null],
    ]);
    expect((await getSparringIncidentById(ORG_ID, second))!.partner_athlete_id).toBeNull();

    // The athlete deleted too: the readers return none of their incidents.
    await activeClient!.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG_ID, ATHLETE_ID]);
    expect(await listSparringIncidents(ORG_ID, ATHLETE_ID)).toEqual([]);
    expect(await getSparringIncidentById(ORG_ID, second)).toBeNull();
    expect(await listSparringIncidents(OTHER_ORG_ID, ATHLETE_ID)).toHaveLength(1);
  });
});
