// Real PostgreSQL-backed test for the P14 notes on the save routes and the
// one-tap "seen" route (Backbone P14; lane BB-2, PR BB2-12). The route handlers
// run as written; only the session (requirePrincipal) and the pool (db.ts,
// pointed at the embedded server) are stand-ins.
//
// What needs a real database to prove:
//   * the coach Sparring Exposure save and the sparring-incident save return
//     their notes recorded (full, then a badge the same week) with the event
//     to tap;
//   * before the migrations these reads need are applied (app note events,
//     physicals, the USA Boxing membership columns), both saves keep working
//     and keep their answers; a notes failure never fails a save;
//   * the seen tap: coach, organization_admin and admin, only on a member they
//     can reach; one tap, who and when, set once; ids cannot be probed.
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

jest.mock('./http', () => {
  const actual = jest.requireActual('./http');
  return { ...actual, requirePrincipal: jest.fn() };
});

import { POST as postSeen } from '../../../app/api/pilot/coach/app-notes/route';
import { POST as postExposure } from '../../../app/api/pilot/coach/sparring-exposure/route';
import { POST as postIncident } from '../../../app/api/pilot/coach/sparring-incidents/route';
import * as access from './access';
import * as appNotes from './appNotes';
import { requirePrincipal } from './http';
import { notesForIncident } from './sparringIncidents';

jest.setTimeout(180_000);

const mockPrincipal = requirePrincipal as jest.Mock;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-app-notes-routes-pg-test-${process.pid}-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-notes-routes';
const OTHER_ORG_ID = 'org-notes-routes-elsewhere';
const ADMIN_ID = 'acct-notes-routes-admin';
const COACH_ID = 'acct-notes-routes-coach';
const UNRELATED_COACH_ID = 'acct-notes-routes-unrelated';
const OTHER_COACH_ID = 'acct-notes-routes-other';
const KID_ID = 'ath-notes-routes-kid';
const PARTNER_ID = 'ath-notes-routes-partner';

const principal = (accountId: string, role: string, organizationId = ORG_ID, athleteId: string | null = null) => ({
  accountId, role, organizationId, athleteId, sessionToken: 'test-token', authProvider: 'microsoft',
});
const ADMIN = principal(ADMIN_ID, 'organization_admin');
const COACH = principal(COACH_ID, 'coach');
const UNRELATED_COACH = principal(UNRELATED_COACH_ID, 'coach');
const OTHER_COACH = principal(OTHER_COACH_ID, 'coach', OTHER_ORG_ID);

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

/** Two gyms; an admin, the kid's coach and an unrelated coach here, a coach there; a 7-year-old and a partner here. */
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
  for (const [accountId, role, org] of [[ADMIN_ID, 'organization_admin', ORG_ID], [COACH_ID, 'coach', ORG_ID],
    [UNRELATED_COACH_ID, 'coach', ORG_ID], [OTHER_COACH_ID, 'coach', OTHER_ORG_ID]] as const) {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id) values ($1, $2, $3, 'microsoft', null)`,
      [accountId, role, org],
    );
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, true)`,
      [accountId, org, role],
    );
  }
  today = (await client.query(`select ((clock_timestamp() at time zone 'America/New_York')::date)::text as d`)).rows[0].d;
  for (const [athleteId, dob] of [[KID_ID, `${Number(today.slice(0, 4)) - 7}-01-01`], [PARTNER_ID, '2010-01-01']] as const) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Test Member', $3, '100', 'active', 'contact', true, $4, now(), now())`,
      [ORG_ID, athleteId, dob, COACH_ID],
    );
  }
  activeClient = client;
  return client;
}

/** What a migration not yet applied looks like to the save paths. */
async function unapplyMigrations() {
  await activeClient!.query(`drop table pilot.app_note_events; drop function pilot.app_note_events_guard()`);
  await activeClient!.query(`drop table pilot.athlete_physicals cascade`);
  await activeClient!.query(`drop trigger trg_club_members_usab_signed on pilot.club_members;
    alter table pilot.club_members drop column also_masters, drop column usab_member_id, drop column usab_status,
      drop column usab_expires_on, drop column passbook_status, drop column competed_as_professional,
      drop column usab_recorded_by_account_id, drop column usab_recorded_at`);
}

function request(url: string, body: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

type Note = { key: string; display: string; event_id: string | null } & Record<string, unknown>;

async function sparringSave(as = COACH) {
  mockPrincipal.mockResolvedValue(as);
  const response = await postExposure(request('/api/pilot/coach/sparring-exposure', {
    athlete_id: KID_ID, partner_athlete_id: PARTNER_ID, sparring_type: 'technical', time_under_impact_sec: 60,
    coach_observed_intensity: 'light', coach_observed_head_contact: 'incidental', athlete_presentation: 'normal',
  }));
  expect(response.status).toBe(201);
  return (await response.json()) as {
    entry: { exposure_id: string; athlete_id: string }; cap_check: unknown;
    app_notes: { notes: Note[]; unchecked: Array<{ key: string; reason: string }> } | null;
  };
}

async function incidentSave(exposureId: string, incidentType: string) {
  mockPrincipal.mockResolvedValue(COACH);
  const response = await postIncident(request('/api/pilot/coach/sparring-incidents', {
    action: 'record', exposure_id: exposureId, incident_type: incidentType, involved: 'athlete',
  }));
  expect(response.status).toBe(201);
  return ((await response.json()) as { incident: { notes: Note[] } }).incident;
}

const seen = (body: unknown, as: ReturnType<typeof principal>) => {
  mockPrincipal.mockResolvedValue(as);
  return postSeen(request('/api/pilot/coach/app-notes', body));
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

let quietErrors: jest.SpyInstance;
beforeEach(() => {
  // The engine logs each failure it tolerates (event name and code only).
  quietErrors = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  quietErrors.mockRestore();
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

describe('the saves return their notes, recorded', () => {
  test('a sparring save: the member\'s notes in full with the event to tap, then badges the same week', async () => {
    await freshDatabase('notes_routes_sparring');
    const first = await sparringSave();
    expect(first.entry.athlete_id).toBe(KID_ID);
    expect(first.cap_check).toEqual(expect.objectContaining({ cap_state: expect.any(String) }));
    expect(first.app_notes!.notes.map((note) => [note.key, note.display])).toEqual([
      ['under_8_contact', 'full'], ['no_current_physical', 'full'], ['not_covered_usab', 'full'],
    ]);
    expect(first.app_notes!.unchecked.map(({ key, reason }) => `${key}:${reason}`)).toEqual(['usab_pairing:not_recorded']);
    const rows = (await activeClient!.query(
      `select event_id::text as event_id, source_kind, source_id, shown_to_account_id from pilot.app_note_events order by shown_at`,
    )).rows;
    expect(rows).toEqual(first.app_notes!.notes.map((note) => ({
      event_id: note.event_id, source_kind: 'sparring_exposure', source_id: first.entry.exposure_id, shown_to_account_id: COACH_ID,
    })));
    const second = await sparringSave(ADMIN);
    expect(second.app_notes!.notes.map((note) => note.display)).toEqual(['badge', 'badge', 'badge']);
  });

  test('an incident save: P20\'s notes keep their texts and gain full or badge and the event', async () => {
    await freshDatabase('notes_routes_incident');
    const { entry } = await sparringSave();
    const h3 = await incidentSave(entry.exposure_id, 'H3_stopped_head_or_suspected_concussion');
    expect(h3.notes.map(({ key, text, sources, display }) => ({ key, text, sources, display }))).toEqual(
      notesForIncident('H3_stopped_head_or_suspected_concussion').map((note) => ({ ...note, display: 'full' })),
    );
    for (const note of h3.notes) expect(note.event_id).toMatch(/^[0-9a-f-]{36}$/);
    expect((await incidentSave(entry.exposure_id, 'H2_knockdown_or_count')).notes.map((note) => note.display)).toEqual(['badge']);
  });
});

describe('before the migrations are applied, and when the notes fail', () => {
  test('both saves keep working and keep their answers; notes show unrecorded, in full; the tap finds nothing', async () => {
    await freshDatabase('notes_routes_unapplied');
    await unapplyMigrations();
    const saved = await sparringSave();
    expect(Object.keys(saved).sort()).toEqual(['app_notes', 'cap_check', 'entry']);
    expect(saved.app_notes!.notes.map((note) => [note.key, note.display, note.event_id])).toEqual([['under_8_contact', 'full', null]]);
    expect(saved.app_notes!.unchecked.map(({ key, reason }) => `${key}:${reason}`)).toEqual([
      'no_current_physical:could_not_read', 'not_covered_usab:could_not_read', 'usab_pairing:could_not_read',
    ]);
    const h3 = await incidentSave(saved.entry.exposure_id, 'H3_stopped_head_or_suspected_concussion');
    expect(h3.notes.map((note) => [note.key, note.display, note.event_id])).toEqual([
      ['usab_incident_report', 'full', null], ['concussion_information', 'full', null],
    ]);
    expect((await seen({ event_id: randomUUID() }, COACH)).status).toBe(404);
  });

  test('a notes failure never fails a save: the sparring save says null, the incident keeps its notes as before', async () => {
    await freshDatabase('notes_routes_failure');
    const exposureSpy = jest.spyOn(appNotes, 'sparringExposureNotes').mockRejectedValue(new Error('boom'));
    const incidentSpy = jest.spyOn(appNotes, 'sparringIncidentNotes').mockRejectedValue(new Error('boom'));
    try {
      const saved = await sparringSave();
      expect(saved.app_notes).toBeNull();
      const h2 = await incidentSave(saved.entry.exposure_id, 'H2_knockdown_or_count');
      expect(h2.notes).toEqual(notesForIncident('H2_knockdown_or_count'));
      expect(exposureSpy).toHaveBeenCalledTimes(1);
      expect(incidentSpy).toHaveBeenCalledTimes(1);
    } finally {
      exposureSpy.mockRestore();
      incidentSpy.mockRestore();
    }
    expect((await activeClient!.query('select count(*)::int as n from pilot.sparring_incidents')).rows[0].n).toBe(1);
  });
});

describe('the seen tap', () => {
  test('who may tap, and where: one tap records who and when, once; ids cannot be probed', async () => {
    await freshDatabase('notes_routes_seen');
    const eventId = (await sparringSave()).app_notes!.notes[0].event_id!;
    for (const role of ['athlete', 'parent', 'platform_owner', 'board']) {
      expect((await seen({ event_id: eventId }, principal(`acct-${role}`, role, ORG_ID, role === 'athlete' ? KID_ID : null))).status).toBe(403);
    }
    expect((await seen({ event_id: eventId }, OTHER_COACH)).status).toBe(404);
    // Today every coach of the gym reaches every live member (access.ts, issue #1480): the
    // route's own standing check is proven by refusing it here.
    const standing = jest.spyOn(access, 'assertActorCanAccessAthlete').mockRejectedValue(new Error('Forbidden: no standing in this test'));
    try {
      expect((await seen({ event_id: eventId }, UNRELATED_COACH)).status).toBe(404);
      expect(standing).toHaveBeenLastCalledWith(expect.objectContaining({ accountId: UNRELATED_COACH_ID }), KID_ID);
    } finally {
      standing.mockRestore();
    }
    expect((await seen({ event_id: randomUUID() }, COACH)).status).toBe(404);
    expect((await seen({ event_id: 'not-a-uuid' }, COACH)).status).toBe(404);
    for (const bad of [{}, { event_id: '' }, { event_id: eventId, reason: 'x' }, [eventId], 'not json']) {
      expect((await seen(bad, COACH)).status).toBe(400);
    }
    const untouched = async () => (await activeClient!.query(
      `select seen_by_account_id, seen_at from pilot.app_note_events where event_id = $1`, [eventId],
    )).rows[0];
    expect(await untouched()).toEqual({ seen_by_account_id: null, seen_at: null });

    const tapped = await seen({ event_id: eventId }, COACH);
    expect(tapped.status).toBe(200);
    expect(tapped.headers.get('cache-control')).toBe('private, no-store');
    const { event } = (await tapped.json()) as { event: Record<string, unknown> };
    expect(event).toMatchObject({ event_id: eventId, athlete_id: KID_ID, seen_by_account_id: COACH_ID, seen_at: expect.any(String) });
    expect((await seen({ event_id: eventId }, ADMIN)).status).toBe(409);
    expect((await untouched()).seen_by_account_id).toBe(COACH_ID);

    // A gym admin taps another showing.
    const other = (await sparringSave()).app_notes!.notes[1].event_id!;
    expect((await seen({ event_id: other }, ADMIN)).status).toBe(200);
    // And the third staff role, admin.
    const third = (await sparringSave()).app_notes!.notes[2].event_id!;
    const byAdmin = await seen({ event_id: third }, principal('acct-notes-routes-admin-role', 'admin'));
    expect(byAdmin.status).toBe(200);
    expect(((await byAdmin.json()) as { event: Record<string, unknown> }).event.seen_by_account_id).toBe('acct-notes-routes-admin-role');
  });
});
