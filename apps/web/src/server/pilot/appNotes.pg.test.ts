// Real PostgreSQL-backed test for the P14 notes engine (Backbone P14; lane
// BB-2, PR BB2-12): appNotes.ts and the two tolerant readers it uses. Only the
// pool (db.ts, pointed at the embedded server) is a stand-in.
//
// What needs a real database to prove:
//   * the readers feed the evaluation real rows (membership columns, physical
//     dates), and read 'not_applied' while a migration is not applied;
//   * PK-01: a note shows in full once per member per rolling 7 days, then as
//     a badge, whoever it was shown to; the showing names the save and the
//     person saving;
//   * a refused showing leaves the others recorded (a savepoint each); with no
//     table, or a table locked past the lock timeout, every note still shows,
//     in full, unrecorded, and nothing throws;
//   * incident notes count against the hurt member;
//   * the seen tap: who and when, set once, in this gym only, never on a
//     deleted member's showing.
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
        const result = await fn({ query: (text: string, values?: unknown[]) => client.query(text, values) });
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      }
    }),
  };
});

import { getNoteEvent, markNoteSeen, recordShowings, sparringExposureNotes, sparringIncidentNotes } from './appNotes';
import { listPhysicalsIfApplied, recordPhysical } from './athletePhysicals';
import { ConflictError } from './errors';
import { recordSparringExposure } from './sparringExposure';
import { readMembershipIfApplied } from './usabMembership';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-app-notes-pg-test-${process.pid}-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-app-notes';
const OTHER_ORG_ID = 'org-app-notes-elsewhere';
const ADMIN_ID = 'acct-app-notes-admin';
const COACH_ID = 'acct-app-notes-coach';
const KID_ID = 'ath-app-notes-kid';
const TEEN_ID = 'ath-app-notes-teen';
const PARTNER_ID = 'ath-app-notes-partner';
const VET_ID = 'ath-app-notes-vet';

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
const yearsBefore = (day: string, years: number) => `${Number(day.slice(0, 4)) - years}${day.slice(4)}`;

/** Two gyms; an admin and a coach here; a 7-, two 16- and a 42-year-old here. */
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
     values ($1, 'organization_admin', $3, 'microsoft', null), ($2, 'coach', $3, 'microsoft', null)`,
    [ADMIN_ID, COACH_ID, ORG_ID],
  );
  today = (await client.query(`select ((clock_timestamp() at time zone 'America/New_York')::date)::text as d`)).rows[0].d;
  for (const [athleteId, years] of [[KID_ID, 7], [TEEN_ID, 16], [PARTNER_ID, 16], [VET_ID, 42]] as const) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Test Member', $3, '100', 'active', 'contact', true, $4, now(), now())`,
      [ORG_ID, athleteId, addDays(yearsBefore(today, years), -1), COACH_ID],
    );
  }
  activeClient = client;
  return client;
}

async function membership(athleteId: string, fields: { type?: string; status?: string | null; pro?: string } = {}) {
  await activeClient!.query(
    `insert into pilot.club_members (organization_id, member_id, athlete_id, membership_type, usab_status, usab_expires_on,
       competed_as_professional, created_by_account_id, usab_recorded_by_account_id, usab_recorded_at)
     values ($1, $2, $2, $3, $4, $5::date, $6, $7, $7, clock_timestamp())`,
    [ORG_ID, athleteId, fields.type ?? 'athlete', fields.status === undefined ? 'active' : fields.status,
      `${addDays(today, -1).slice(0, 4)}-12-31`, fields.pro ?? 'no', ADMIN_ID],
  );
}

async function physical(athleteId: string, formKind: 'usab_athlete' | 'usab_masters') {
  await recordPhysical({
    organizationId: ORG_ID, athleteId, formKind, examDate: addDays(today, -30), signerCredential: 'MD',
    outcome: formKind === 'usab_masters' ? 'fit_to_box' : 'cleared_without_restriction',
    eyeExamOn: null, ekgResult: null, ekgOn: null, note: '', actorAccountId: COACH_ID, actorRole: 'coach',
  });
}

async function segment(athleteId: string, partner: string | null = null) {
  return recordSparringExposure({
    organizationId: ORG_ID, athleteId, sessionDate: addDays(today, -1), sparringType: 'technical', timeUnderImpactSec: 60,
    partnerAthleteId: partner, coachObservedIntensity: 'light', coachObservedHeadContact: 'incidental', supervisingCoachAccountId: COACH_ID,
  });
}

async function notesFor(athleteId: string, partner: string | null = null, shownTo = COACH_ID) {
  const exposure = await segment(athleteId, partner);
  return { exposure, result: await sparringExposureNotes({ organizationId: ORG_ID, shownToAccountId: shownTo, exposure, day: addDays(today, -1) }) };
}

/** What a migration not yet applied looks like to the save path. */
async function unapplyMigrations() {
  await activeClient!.query(`drop table pilot.app_note_events; drop function pilot.app_note_events_guard()`);
  await activeClient!.query(`drop table pilot.athlete_physicals cascade`);
  await activeClient!.query(`drop trigger trg_club_members_usab_signed on pilot.club_members;
    alter table pilot.club_members drop column also_masters, drop column usab_member_id, drop column usab_status,
      drop column usab_expires_on, drop column passbook_status, drop column competed_as_professional,
      drop column usab_recorded_by_account_id, drop column usab_recorded_at`);
}

const showings = async () => (await activeClient!.query(
  `select note_key, athlete_id, source_kind, source_id, display, shown_to_account_id, seen_by_account_id
     from pilot.app_note_events order by shown_at, note_key`,
)).rows;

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

let quietErrors: jest.SpyInstance;
beforeEach(() => {
  // The engine logs each failure it tolerates (event name and code only).
  quietErrors = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  quietErrors.mockRestore();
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

describe('evaluation on real records', () => {
  test('an active member with a current physical, paired with a suspended member, shows only the pairing', async () => {
    await freshDatabase('app_notes_real_pairing');
    await membership(TEEN_ID);
    await membership(PARTNER_ID, { status: 'suspended' });
    await physical(TEEN_ID, 'usab_athlete');
    const { result } = await notesFor(TEEN_ID, PARTNER_ID);
    expect(result.unchecked).toEqual([]);
    expect(result.notes.map((note) => [note.key, note.athlete_id, note.display])).toEqual([['usab_pairing', TEEN_ID, 'full']]);
    expect(result.notes[0].lines.map((line) => line.text).slice(0, 2)).toEqual([
      'This member: USA Boxing member (active membership on file).', 'Partner: no active USA Boxing membership on file.',
    ]);
  });

  test('a 42-year-old Masters member with a current Masters physical shows nothing; with an athlete physical only, both physical notes', async () => {
    await freshDatabase('app_notes_real_masters');
    await membership(VET_ID, { type: 'masters' });
    await physical(VET_ID, 'usab_athlete');
    expect((await notesFor(VET_ID)).result.notes.map((note) => note.key)).toEqual(['no_current_physical', 'masters_check']);
    await physical(VET_ID, 'usab_masters');
    expect((await notesFor(VET_ID)).result).toEqual({
      notes: [],
      unchecked: [{ key: 'usab_pairing', athlete_id: VET_ID, reason: 'not_recorded', detail: 'No partner is named on this entry.' }],
    });
  });

  test('no records at all read as on file: no active membership, no current physical; the partner\'s unrecorded membership is unchecked', async () => {
    await freshDatabase('app_notes_real_none');
    const { result } = await notesFor(KID_ID, PARTNER_ID);
    expect(result.notes.map((note) => note.key)).toEqual(['under_8_contact', 'no_current_physical', 'not_covered_usab']);
    expect(result.unchecked.map(({ key, reason }) => `${key}:${reason}`)).toEqual(['usab_pairing:not_recorded']);
  });

  test('a member deleted after the save: the date of birth is not read, so the notes that need it could not be checked', async () => {
    await freshDatabase('app_notes_real_deleted');
    const exposure = await segment(KID_ID);
    await activeClient!.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG_ID, KID_ID]);
    const result = await sparringExposureNotes({ organizationId: ORG_ID, shownToAccountId: COACH_ID, exposure, day: addDays(today, -1) });
    expect(result.notes.map((note) => note.key)).not.toContain('under_8_contact');
    expect(result.unchecked.map(({ key, reason }) => `${key}:${reason}`))
      .toEqual(expect.arrayContaining(['under_8_contact:could_not_read', 'no_current_physical:could_not_read', 'masters_check:could_not_read']));
  });
});

describe('recording the showings (PK-01)', () => {
  test('full once per member per rolling 7 days, then a badge, whoever it was shown to; the showing names the save', async () => {
    await freshDatabase('app_notes_pk01');
    const first = await notesFor(KID_ID);
    expect(first.result.notes.map((note) => note.display)).toEqual(['full', 'full', 'full']);
    for (const note of first.result.notes) expect(note.event_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await showings()).toEqual(['under_8_contact', 'no_current_physical', 'not_covered_usab'].map((key) => ({
      note_key: key, athlete_id: KID_ID, source_kind: 'sparring_exposure', source_id: first.exposure.exposure_id,
      display: 'full', shown_to_account_id: COACH_ID, seen_by_account_id: null,
    })));

    // The same member, another save, another member of staff: badges.
    const second = await notesFor(KID_ID, null, ADMIN_ID);
    expect(second.result.notes.map((note) => note.display)).toEqual(['badge', 'badge', 'badge']);
    // Another member: full.
    expect((await notesFor(TEEN_ID)).result.notes.map((note) => [note.key, note.display]))
      .toEqual([['no_current_physical', 'full'], ['not_covered_usab', 'full']]);

    const backdate = (days: number) => activeClient!.query(
      `alter table pilot.app_note_events disable trigger trg_app_note_events_guard;
       update pilot.app_note_events set shown_at = shown_at - interval '${days} days' where athlete_id = '${KID_ID}' and display = 'full';
       alter table pilot.app_note_events enable trigger trg_app_note_events_guard`,
    );
    await backdate(6);
    expect((await notesFor(KID_ID)).result.notes.map((note) => note.display)).toEqual(['badge', 'badge', 'badge']);
    await backdate(2);
    expect((await notesFor(KID_ID)).result.notes.map((note) => note.display)).toEqual(['full', 'full', 'full']);
  });

  test('a save answered as a replay shows its notes again, in full, and records no second showing (lane SAVEFAIL-P3, Q2 A)', async () => {
    await freshDatabase('app_notes_replay');
    const first = await notesFor(KID_ID);
    const recorded = await showings();
    expect(recorded).toHaveLength(3);
    const again = await sparringExposureNotes({
      organizationId: ORG_ID, shownToAccountId: COACH_ID, exposure: first.exposure, day: addDays(today, -1), record: false,
    });
    expect(again.notes.map((note) => [note.key, note.display, note.event_id]))
      .toEqual(first.result.notes.map((note) => [note.key, 'full', null]));
    expect(again.unchecked).toEqual(first.result.unchecked);
    expect(await showings()).toEqual(recorded);
  });

  test('a refused showing leaves the others recorded (a savepoint each)', async () => {
    await freshDatabase('app_notes_savepoint');
    const base = { text: 't', sources: [] };
    const shown = await recordShowings(
      { organizationId: ORG_ID, shownToAccountId: COACH_ID, sourceKind: 'sparring_exposure', sourceId: 'exp-1' },
      [{ ...base, key: 'under_8_contact', athlete_id: 'ath-not-a-member' }, { ...base, key: 'under_8_contact', athlete_id: KID_ID }],
    );
    expect(shown[0]).toMatchObject({ athlete_id: 'ath-not-a-member', display: 'full', event_id: null });
    expect(shown[1]).toMatchObject({ athlete_id: KID_ID, display: 'full', event_id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect((await showings()).map((row) => row.athlete_id)).toEqual([KID_ID]);
  });

  test('incident notes record against the hurt member: H3 both, a later H2 a badge; H1 none; a hurt partner\'s own', async () => {
    await freshDatabase('app_notes_incident');
    type Incident = Parameters<typeof sparringIncidentNotes>[0]['incident'];
    const incident = (type: Incident['incident_type'], involved: Incident['involved'] = 'athlete', partner: string | null = PARTNER_ID) =>
      sparringIncidentNotes({
        organizationId: ORG_ID, shownToAccountId: COACH_ID,
        incident: { incident_id: randomUUID(), athlete_id: TEEN_ID, partner_athlete_id: partner, involved, incident_type: type },
      });
    const h3 = await incident('H3_stopped_head_or_suspected_concussion');
    expect(h3.map((note) => [note.key, note.athlete_id, note.display])).toEqual([
      ['usab_incident_report', TEEN_ID, 'full'], ['concussion_information', TEEN_ID, 'full'],
    ]);
    expect(h3[0].text).toMatch(/^USA Boxing reports: an Incident Report/);
    expect((await incident('H2_knockdown_or_count')).map((note) => note.display)).toEqual(['badge']);
    expect(await incident('H1_harder_than_agreed')).toEqual([]);
    // The partner was hurt: the partner's own showing, in full. 'both', or a partner
    // with no member id: the segment's member, once per note.
    expect((await incident('H2_knockdown_or_count', 'partner')).map((note) => [note.athlete_id, note.display])).toEqual([[PARTNER_ID, 'full']]);
    expect((await incident('H2_knockdown_or_count', 'both')).map((note) => [note.athlete_id, note.display])).toEqual([[TEEN_ID, 'badge']]);
    expect((await incident('H2_knockdown_or_count', 'partner', null)).map((note) => [note.athlete_id, note.display]))
      .toEqual([[TEEN_ID, 'badge']]);
    expect((await showings()).map((row) => row.athlete_id)).toEqual([TEEN_ID, TEEN_ID, TEEN_ID, PARTNER_ID, TEEN_ID, TEEN_ID]);
    expect((await showings()).every((row) => row.source_kind === 'sparring_incident')).toBe(true);
  });
});

describe('a table locked by someone else', () => {
  test('the showing waits at most the lock timeout, then shows in full, unrecorded; nothing throws', async () => {
    await freshDatabase('app_notes_locked');
    const holder = new Client({ connectionString: connectionStringFor('app_notes_locked') });
    await holder.connect();
    try {
      await holder.query('begin; lock table pilot.app_note_events in access exclusive mode');
      const started = Date.now();
      const shown = await recordShowings(
        { organizationId: ORG_ID, shownToAccountId: COACH_ID, sourceKind: 'sparring_exposure', sourceId: 'exp-1' },
        [{ text: 't', sources: [], key: 'under_8_contact', athlete_id: KID_ID }],
      );
      expect(shown).toEqual([expect.objectContaining({ athlete_id: KID_ID, display: 'full', event_id: null })]);
      expect(Date.now() - started).toBeLessThan(15_000);
      await holder.query('rollback');
    } finally {
      await holder.end();
    }
    expect(await showings()).toEqual([]);
  });
});

describe('before the migrations are applied', () => {
  test('the readers say not applied; notes still show, in full and unrecorded, and the rest read unchecked; nothing throws', async () => {
    await freshDatabase('app_notes_unapplied');
    await unapplyMigrations();
    expect(await listPhysicalsIfApplied(ORG_ID, KID_ID)).toBe('not_applied');
    expect(await readMembershipIfApplied(ORG_ID, KID_ID)).toBe('not_applied');
    const { result } = await notesFor(KID_ID, PARTNER_ID);
    expect(result.notes.map((note) => [note.key, note.display, note.event_id])).toEqual([['under_8_contact', 'full', null]]);
    expect(result.unchecked.map(({ key, reason }) => `${key}:${reason}`)).toEqual([
      'no_current_physical:could_not_read', 'not_covered_usab:could_not_read', 'usab_pairing:could_not_read',
    ]);
    const h3 = await sparringIncidentNotes({
      organizationId: ORG_ID, shownToAccountId: COACH_ID,
      incident: { incident_id: randomUUID(), athlete_id: TEEN_ID, partner_athlete_id: null, involved: 'athlete',
        incident_type: 'H3_stopped_head_or_suspected_concussion' },
    });
    expect(h3.map((note) => [note.key, note.display, note.event_id])).toEqual([
      ['usab_incident_report', 'full', null], ['concussion_information', 'full', null],
    ]);
    expect(await getNoteEvent(ORG_ID, randomUUID())).toBeNull();
  });
});

describe('the seen tap', () => {
  test('who and when, set once; another gym or a deleted member\'s showing reads as none', async () => {
    await freshDatabase('app_notes_seen');
    const [note] = (await notesFor(TEEN_ID)).result.notes;
    const eventId = note.event_id!;
    const seen = await markNoteSeen({ organizationId: ORG_ID, eventId, accountId: COACH_ID });
    expect(seen).toMatchObject({ event_id: eventId, athlete_id: TEEN_ID, seen_by_account_id: COACH_ID });
    expect(seen!.seen_at! >= seen!.shown_at).toBe(true);
    await expect(markNoteSeen({ organizationId: ORG_ID, eventId, accountId: ADMIN_ID })).rejects.toBeInstanceOf(ConflictError);
    expect((await getNoteEvent(ORG_ID, eventId))?.seen_by_account_id).toBe(COACH_ID);

    expect(await getNoteEvent(OTHER_ORG_ID, eventId)).toBeNull();
    const [other] = (await notesFor(TEEN_ID)).result.notes;
    expect(await markNoteSeen({ organizationId: OTHER_ORG_ID, eventId: other.event_id!, accountId: ADMIN_ID })).toBeNull();
    await activeClient!.query(`update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`, [ORG_ID, TEEN_ID]);
    expect(await getNoteEvent(ORG_ID, other.event_id!)).toBeNull();
    expect(await markNoteSeen({ organizationId: ORG_ID, eventId: other.event_id!, accountId: COACH_ID })).toBeNull();
    expect((await activeClient!.query(`select seen_by_account_id from pilot.app_note_events where event_id = $1`, [other.event_id])).rows)
      .toEqual([{ seen_by_account_id: null }]);
  });
});
