// Real PostgreSQL-backed test for the P14 notes on the staff saves that hand a
// member work (lane BB2-FU, FU-6; plan PR #2379, OVERWATCH Q2 A): a Coach Card
// (one member or a group), a progression assignment and a workout issue. The
// route handlers run as written; only the session (requirePrincipal) and the
// pool (db.ts, pointed at the embedded server) are stand-ins.
//
// What needs a real database to prove:
//   * at sparring level (P22's reading of the same save) each route returns
//     the member's notes, recorded under its own assignment or workout issue,
//     full and then a badge the same week;
//   * below sparring the answer carries no notes and nothing is recorded;
//   * a restricted member is still refused, unchanged, and no note rides on it;
//   * before the migrations these reads need are applied, the saves keep
//     working and the notes show unrecorded; a notes failure never fails a save;
//   * the athlete's own completion of a sparring-level card shows no notes.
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

import { POST as postCard } from '../../../app/api/pilot/coach/cards/route';
import { POST as postAssignment } from '../../../app/api/pilot/progression/assignments/route';
import { POST as postCompletion } from '../../../app/api/pilot/progression/completions/route';
import { POST as postIssue } from '../../../app/api/pilot/workout-templates/issue/route';
import * as appNotes from './appNotes';
import { requirePrincipal } from './http';

jest.setTimeout(180_000);

const mockPrincipal = requirePrincipal as jest.Mock;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-app-notes-assignments-pg-test-${process.pid}-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-notes-assign';
const COACH_ID = 'acct-notes-assign-coach';
const ATHLETE_ACCOUNT_ID = 'acct-notes-assign-athlete';
const KID_ID = 'ath-notes-assign-kid'; // 7 on the gym's today
const TEEN_ID = 'ath-notes-assign-teen';
const GAP_ID = 'gap-notes-assign';
const PROGRAM_ID = 'prog-notes-assign';

const principal = (accountId: string, role: string, athleteId: string | null = null) => ({
  accountId, role, organizationId: ORG_ID, athleteId, sessionToken: 'test-token', authProvider: 'microsoft',
});
const COACH = principal(COACH_ID, 'coach');
const KID_SELF = principal(ATHLETE_ACCOUNT_ID, 'athlete', KID_ID);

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

/** An operational drill on a reference drill at `contactLevel` (no reference when null), as P22's suite builds them. */
async function cardDrill(client: Client, drillId: string, contactLevel: string | null) {
  if (contactLevel) {
    await client.query(
      `insert into pilot.drill_library
         (organization_id, drill_id, lineage_id, name, category, target_behavior, purpose,
          standard_setup, execution, what_good_looks_like, what_bad_looks_like, contact_level)
       values ($1, $2, $2, $2, 'technical', 'b', 'p', 's', 'e', 'g', 'bad', $3)`,
      [ORG_ID, `ref-${drillId}`, contactLevel],
    );
  }
  await client.query(
    `insert into pilot.drills (organization_id, drill_id, name, category, focus, difficulty, active, cues, reference_drill_id)
     values ($1, $2, $2, 'technical', 'focus', 'intermediate', true, '{"Test cue"}', $3)`,
    [ORG_ID, drillId, contactLevel ? `ref-${drillId}` : null],
  );
}

/**
 * A one-step template on a reference drill ready for adoption (scale levels,
 * a stop rule, a cue), as workoutTemplateIssue.pg.test.ts builds them. The
 * step's stored contact level and the reference drill's are set apart, since
 * P22 gates a workout on either (recordWorkoutIssue; issueCoachCard).
 */
async function oneStepTemplate(client: Client, templateId: string, stepLevel: string, drillLevel: string) {
  const referenceId = `ref-${templateId}`;
  await client.query(
    `insert into pilot.drill_library
       (organization_id, drill_id, lineage_id, version, name, discipline, category, difficulty,
        target_behavior, purpose, standard_setup, execution, what_good_looks_like, what_bad_looks_like,
        field_provenance, active, contact_level)
     values ($1, $2, $2, 1, $2, 'boxing', 'footwork', 'advanced', 'target.', 'purpose.', 'setup.', 'execution.',
             'good.', 'bad.', 'PPBF source manual v3', true, $3)`,
    [ORG_ID, referenceId, drillLevel],
  );
  await client.query(
    `insert into pilot.drill_scale_levels
       (organization_id, scale_id, drill_id, scale_level, is_starting_point, demand_description,
        constraint_applied, contact_level, coach_watch_point, authoring_state)
     values ($1, $2 || '-a', $2, 'A', false, 'easier',   '', 'none', 'watch', 'authored'),
            ($1, $2 || '-b', $2, 'B', true,  'standard', '', 'none', 'watch', 'authored'),
            ($1, $2 || '-c', $2, 'C', false, 'harder',   '', 'none', 'watch', 'authored')`,
    [ORG_ID, referenceId],
  );
  await client.query(
    `insert into pilot.drill_stop_rules (organization_id, stop_rule_id, drill_id, ordinal, condition_text, scope, rule_kind)
     values ($1, $2 || '-stop-1', $2, 1, 'Stop when the guard drops.', 'universal', 'safety')`,
    [ORG_ID, referenceId],
  );
  await client.query(
    `insert into pilot.drill_cues (organization_id, cue_id, drill_id, cue_text, cue_family, focus_type, evidence_note, source_ref)
     values ($1, $2 || '-cue-1', $2, 'Test cue', 'guard', 'external', 'note', 'test')`,
    [ORG_ID, referenceId],
  );
  await client.query(
    `insert into pilot.workout_templates
       (organization_id, template_id, lineage_id, name, session_type, difficulty, age_band, active, duration_minutes, intent)
     values ($1, $2, $2, $2, 'technical', 'intermediate', 'any', true, 45, 'Test intent')`,
    [ORG_ID, templateId],
  );
  await client.query(
    `insert into pilot.workout_template_items
       (organization_id, item_id, template_id, ordinal, block, drill_id, scale_level, duration_minutes, rep_count, contact_level, coach_note)
     values ($1, $2 || '-item-1', $2, 1, 'technical', $3, 'B', $5, null, $4, null)`,
    // A step at contact carries no minutes or reps (pilot_wti_no_contact_volume).
    [ORG_ID, templateId, referenceId, stepLevel, ['none', 'light_technical'].includes(stepLevel) ? 10 : null],
  );
}

/** One gym: a coach; a 7-year-old and a teenager of that coach, in one program; drills at each level; a gap. */
async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [ORG_ID]);
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id) values ($1, 'coach', $2, 'microsoft', null)`,
    [COACH_ID, ORG_ID],
  );
  await client.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`,
    [COACH_ID, ORG_ID],
  );
  await client.query(
    `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
     values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`,
    [ORG_ID],
  );
  today = (await client.query(`select ((clock_timestamp() at time zone 'America/New_York')::date)::text as d`)).rows[0].d;
  for (const [athleteId, dob] of [[KID_ID, `${Number(today.slice(0, 4)) - 7}-01-01`], [TEEN_ID, '2010-01-01']] as const) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Test Member', $3, '100', 'active', 'contact', true, $4, now(), now())`,
      [ORG_ID, athleteId, dob, COACH_ID],
    );
  }
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id) values ($1, 'athlete', $2, 'microsoft', $3)`,
    [ATHLETE_ACCOUNT_ID, ORG_ID, KID_ID],
  );
  await client.query(
    `insert into pilot.programs (organization_id, program_id, program_name, created_by_account_id) values ($1, $2, 'Test Program', $3)`,
    [ORG_ID, PROGRAM_ID, COACH_ID],
  );
  for (const [index, athleteId] of [KID_ID, TEEN_ID].entries()) {
    await client.query(
      `insert into pilot.program_memberships
         (organization_id, membership_id, athlete_id, program_name, status, started_on, created_by_account_id)
       values ($1, $2, $3, 'Test Program', 'active', '2026-06-01'::date, $4)`,
      [ORG_ID, `mem-notes-assign-${index}`, athleteId, COACH_ID],
    );
  }
  await client.query(
    `insert into pilot.progression_gaps (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
     values ($1, $2, $3, $4, 'technique', 'Test gap', 'coach_observation')`,
    [GAP_ID, ORG_ID, KID_ID, COACH_ID],
  );
  await cardDrill(client, 'drill-sparring', 'controlled_sparring');
  await cardDrill(client, 'drill-light', 'light_technical');
  await cardDrill(client, 'drill-plain', null);
  await oneStepTemplate(client, 'tpl-step-sparring', 'controlled_sparring', 'none');
  await oneStepTemplate(client, 'tpl-drill-sparring', 'light_technical', 'open_sparring');
  await oneStepTemplate(client, 'tpl-light', 'light_technical', 'light_technical');
  activeClient = client;
  return client;
}

/** What a migration not yet applied looks like to these reads (appNotesRoutes.pg.test.ts). */
async function unapplyMigrations() {
  await activeClient!.query(`drop table pilot.app_note_events; drop function pilot.app_note_events_guard()`);
  await activeClient!.query(`drop table pilot.athlete_physicals cascade`);
  await activeClient!.query(`drop trigger trg_club_members_usab_signed on pilot.club_members;
    alter table pilot.club_members drop column also_masters, drop column usab_member_id, drop column usab_status,
      drop column usab_expires_on, drop column passbook_status, drop column competed_as_professional,
      drop column usab_recorded_by_account_id, drop column usab_recorded_at`);
}

/** A USA Boxing medical restriction in force on the gym's today for `athleteId`. */
async function restrict(athleteId: string) {
  const day = (offset: number) => {
    const at = new Date(`${today}T12:00:00Z`);
    at.setUTCDate(at.getUTCDate() + offset);
    return at.toISOString().slice(0, 10);
  };
  await activeClient!.query(
    `insert into pilot.medical_restrictions
       (organization_id, restriction_id, athlete_id, source, loss_of_consciousness,
        start_date, minimum_end_date, note, recorded_by_account_id, recorded_by_role)
     values ($1, gen_random_uuid(), $2, 'ringside_affidavit', 'none', $3, $4, 'seeded', $5, 'coach')`,
    [ORG_ID, athleteId, day(-5), day(10), COACH_ID],
  );
}

function request(url: string, body: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

type Note = { key: string; athlete_id: string; display: string; event_id: string | null };
type Notes = { notes: Note[]; unchecked: Array<{ key: string; athlete_id: string; reason: string }> } | null;
type Answer = Record<string, unknown> & { app_notes?: Notes };

async function post(handler: (request: NextRequest) => Promise<Response>, url: string, body: unknown, as = COACH) {
  mockPrincipal.mockResolvedValue(as);
  const response = await handler(request(url, body));
  return { status: response.status, body: (await response.json()) as Answer };
}
const card = (body: Record<string, unknown>) => post(postCard, '/api/pilot/coach/cards', body);
const assignment = (drillId: string) =>
  post(postAssignment, '/api/pilot/progression/assignments', { gap_id: GAP_ID, athlete_id: KID_ID, drill_id: drillId });
const issue = (templateId: string, requestKey?: string) =>
  post(postIssue, '/api/pilot/workout-templates/issue', {
    template_id: templateId, athlete_id: KID_ID, ...(requestKey ? { request_key: requestKey } : {}),
  });

const showings = async () => (await activeClient!.query(
  `select event_id::text as event_id, note_key, athlete_id, source_kind, source_id, display, shown_to_account_id
     from pilot.app_note_events order by shown_at, athlete_id, note_key`,
)).rows;
const KID_NOTES = ['under_8_contact', 'no_current_physical', 'not_covered_usab'];
const TEEN_NOTES = ['no_current_physical', 'not_covered_usab'];
const keysOf = (notes: Notes, athleteId = KID_ID) => notes!.notes.filter((note) => note.athlete_id === athleteId).map((note) => note.key).sort();

/** The answer's notes and the rows recorded say the same, under this save. */
async function expectRecorded(notes: Notes, sourceKind: string, sourceIds: Record<string, string>) {
  const rows = await showings();
  const ids = new Set(notes!.notes.map((note) => note.event_id));
  const mine = rows.filter((row) => ids.has(row.event_id));
  expect(mine).toHaveLength(notes!.notes.length);
  for (const note of notes!.notes) {
    expect(mine.find((row) => row.event_id === note.event_id)).toEqual({
      event_id: note.event_id, note_key: note.key, athlete_id: note.athlete_id, source_kind: sourceKind,
      source_id: sourceIds[note.athlete_id], display: note.display, shown_to_account_id: COACH_ID,
    });
  }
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

describe('Coach Cards', () => {
  test("one member, a sparring-level drill: the member's notes in full, recorded under the assignment; badges the same week", async () => {
    await freshDatabase('notes_assign_card');
    const first = await card({ athlete_id: KID_ID, drill_id: 'drill-sparring' });
    expect(first.status).toBe(201);
    expect(first.body.athlete_id).toBe(KID_ID);
    expect(first.body.app_notes!.notes.map((note) => [note.key, note.display])).toEqual(KID_NOTES.map((key) => [key, 'full']));
    // No partner is named on a card (plan PR #2379 section 4).
    expect(first.body.app_notes!.unchecked.map(({ key, reason }) => `${key}:${reason}`)).toEqual(['usab_pairing:not_recorded']);
    await expectRecorded(first.body.app_notes!, 'drill_assignment', { [KID_ID]: first.body.assignment_id as string });
    const second = await card({ athlete_id: KID_ID, drill_id: 'drill-sparring' });
    expect(second.body.app_notes!.notes.map((note) => note.display)).toEqual(['badge', 'badge', 'badge']);
    await expectRecorded(second.body.app_notes!, 'drill_assignment', { [KID_ID]: second.body.assignment_id as string });
  });

  test('below sparring (light technical, or no contact level on file): no app_notes in the answer, nothing recorded', async () => {
    await freshDatabase('notes_assign_card_light');
    for (const drillId of ['drill-light', 'drill-plain']) {
      const saved = await card({ athlete_id: KID_ID, drill_id: drillId });
      expect(saved.status).toBe(201);
      expect(saved.body).not.toHaveProperty('app_notes');
      const group = await card({ program_id: PROGRAM_ID, drill_id: drillId });
      expect(group.status).toBe(201);
      expect(group.body).not.toHaveProperty('app_notes');
    }
    expect(await showings()).toEqual([]);
  });

  test('a group card: the notes of each member it reached, each under their own assignment; a restricted member is skipped and gets none', async () => {
    await freshDatabase('notes_assign_group');
    const group = await card({ program_id: PROGRAM_ID, drill_id: 'drill-sparring' });
    expect(group.status).toBe(201);
    const issued = group.body.issued as Array<{ athlete_id: string; assignment_id: string }>;
    expect(issued.map((entry) => entry.athlete_id).sort()).toEqual([KID_ID, TEEN_ID].sort());
    expect(keysOf(group.body.app_notes!, KID_ID)).toEqual([...KID_NOTES].sort());
    expect(keysOf(group.body.app_notes!, TEEN_ID)).toEqual([...TEEN_NOTES].sort());
    await expectRecorded(group.body.app_notes!, 'drill_assignment',
      Object.fromEntries(issued.map((entry) => [entry.athlete_id, entry.assignment_id])));

    await restrict(TEEN_ID);
    const skipping = await card({ program_id: PROGRAM_ID, drill_id: 'drill-sparring' });
    expect(skipping.status).toBe(201);
    expect(skipping.body.skipped_medical_restriction).toEqual([{ athlete_id: TEEN_ID, athlete_name: 'Test Member' }]);
    expect(skipping.body.app_notes!.notes.map((note) => note.athlete_id)).toEqual([KID_ID, KID_ID, KID_ID]);
    expect(skipping.body.app_notes!.unchecked.map((entry) => entry.athlete_id)).toEqual([KID_ID]);
  });
});

describe('progression assignments', () => {
  test('a sparring-level drill: notes recorded under the assignment; a light one: none', async () => {
    await freshDatabase('notes_assign_progression');
    const sparring = await assignment('drill-sparring');
    expect(sparring.status).toBe(201);
    expect(keysOf(sparring.body.app_notes!)).toEqual([...KID_NOTES].sort());
    await expectRecorded(sparring.body.app_notes!, 'drill_assignment', { [KID_ID]: sparring.body.assignment_id as string });
    const before = (await showings()).length;
    const light = await assignment('drill-light');
    expect(light.status).toBe(201);
    expect(light.body).not.toHaveProperty('app_notes');
    expect(await showings()).toHaveLength(before);
  });
});

describe('workout issues', () => {
  test('a sparring step, or a step whose drill is at sparring level: notes under the issue; a light workout none; a repeat says not checked, recording nothing again', async () => {
    await freshDatabase('notes_assign_workout');
    for (const templateId of ['tpl-step-sparring', 'tpl-drill-sparring']) {
      const issued = await issue(templateId, `key-${templateId}`);
      expect(issued.status).toBe(201);
      expect(keysOf(issued.body.app_notes!)).toEqual([...KID_NOTES].sort());
      await expectRecorded(issued.body.app_notes!, 'workout_issue', { [KID_ID]: issued.body.issue_id as string });
    }
    const before = (await showings()).length;
    // A repeat of a request that already issued: nothing written, so nothing recorded again. Its
    // first answer, which carried the notes, may never have arrived: not checked, never none.
    const repeat = await issue('tpl-step-sparring', 'key-tpl-step-sparring');
    expect(repeat.status).toBe(200);
    expect(repeat.body.already_issued).toBe(true);
    expect(repeat.body.app_notes).toBeNull();
    const light = await issue('tpl-light');
    expect(light.status).toBe(201);
    expect(light.body).not.toHaveProperty('app_notes');
    expect(await showings()).toHaveLength(before);
  });
});

describe('unchanged by the notes', () => {
  test('a restricted member is still refused with 403 on all three saves, and no showing is recorded', async () => {
    await freshDatabase('notes_assign_restricted');
    await restrict(KID_ID);
    for (const refused of [
      await card({ athlete_id: KID_ID, drill_id: 'drill-sparring' }),
      await assignment('drill-sparring'),
      await issue('tpl-step-sparring'),
      await issue('tpl-drill-sparring'),
    ]) {
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('MEDICAL_RESTRICTION');
      expect(refused.body).not.toHaveProperty('app_notes');
    }
    expect(await showings()).toEqual([]);
    expect((await activeClient!.query('select count(*)::int as n from pilot.drill_assignments')).rows[0].n).toBe(0);
  });

  test("the athlete's own completion of a sparring-level card shows no notes (athlete-made saves show none, Q2 A)", async () => {
    await freshDatabase('notes_assign_completion');
    const issued = await card({ athlete_id: KID_ID, drill_id: 'drill-sparring' });
    const before = await showings();
    const completed = await post(postCompletion, '/api/pilot/progression/completions', {
      assignment_id: issued.body.assignment_id, athlete_id: KID_ID, reps_completed: 1,
    }, KID_SELF);
    expect(completed.status).toBe(201);
    expect(completed.body).not.toHaveProperty('app_notes');
    expect(await showings()).toEqual(before);
  });

  test('before the migrations: the saves keep working; the notes show unrecorded, in full', async () => {
    await freshDatabase('notes_assign_unapplied');
    await unapplyMigrations();
    for (const saved of [
      await card({ athlete_id: KID_ID, drill_id: 'drill-sparring' }),
      await assignment('drill-sparring'),
      await issue('tpl-step-sparring'),
    ]) {
      expect(saved.status).toBe(201);
      expect(saved.body.app_notes!.notes.map((note) => [note.key, note.display, note.event_id])).toEqual([['under_8_contact', 'full', null]]);
      // No partner is named on these saves, so the pairing note says so, whatever can be read.
      expect(saved.body.app_notes!.unchecked.map(({ key, reason }) => `${key}:${reason}`)).toEqual([
        'no_current_physical:could_not_read', 'not_covered_usab:could_not_read', 'usab_pairing:not_recorded',
      ]);
    }
  });

  test('a notes failure never fails a save: each answer says null and the work is saved', async () => {
    await freshDatabase('notes_assign_failure');
    const spy = jest.spyOn(appNotes, 'notesForAssignedWork').mockRejectedValue(new Error('boom'));
    try {
      const saves = [
        await card({ athlete_id: KID_ID, drill_id: 'drill-sparring' }),
        await card({ program_id: PROGRAM_ID, drill_id: 'drill-sparring' }),
        await assignment('drill-sparring'),
        await issue('tpl-step-sparring'),
      ];
      for (const saved of saves) {
        expect(saved.status).toBe(201);
        expect(saved.body.app_notes).toBeNull();
      }
      expect(spy).toHaveBeenCalledTimes(4);
    } finally {
      spy.mockRestore();
    }
    // One card, two group cards, one assignment, one workout step.
    expect((await activeClient!.query('select count(*)::int as n from pilot.drill_assignments')).rows[0].n).toBe(5);
  });
});
