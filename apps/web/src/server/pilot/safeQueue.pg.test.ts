// Real PostgreSQL-backed test for SAFEQUEUE-1: safety flags and safeguarding
// reports that could be missed.
//
// Each case drives the REAL route handler (or module) against real rows:
//
//   GET  /api/pilot/safety-flags   who a flag is about, in words, and the
//                                  same rows for a coach as before
//   POST /api/pilot/feedback/list  queue: true -- every open report, then the
//                                  newest closed ones and whether there are more
//   getBoardEscalationSummary      acknowledged escalations are counted
//
// The harness is coachWholeGymLists.pg.test.ts's: same embedded server, same
// full-schema fixture, same disposable local-only database. It NEVER connects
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

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

let activeClient: Client | null = null;

jest.mock('./db', () => ({
  ...jest.requireActual('./db'),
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
}));

// Only the session lookup is replaced: who is calling is the variable here.
jest.mock('./http', () => ({
  ...jest.requireActual('./http'),
  requirePrincipal: jest.fn(),
  requireMicrosoftAuthenticatedPrincipal: jest.fn(),
}));

import { POST as postFeedbackList } from '@/app/api/pilot/feedback/list/route';
import { GET as getSafetyFlags } from '@/app/api/pilot/safety-flags/route';
import { accessibleAthleteIds } from './access';
import type { PilotPrincipal } from './auth';
import { getBoardEscalationSummary } from './escalationLadder';
import { requireMicrosoftAuthenticatedPrincipal, requirePrincipal } from './http';
import { listOpenSafetyFlags } from './safetyFlags';

jest.setTimeout(300_000);

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockRequireMicrosoft = requireMicrosoftAuthenticatedPrincipal as jest.Mock;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-safe-queue-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');

const ORG_ID = 'org-sq';
const OTHER_ORG_ID = 'org-sq-other';
const COACH = 'acct-sq-coach';
const OTHER_COACH = 'acct-sq-coach-2';
const ADMIN = 'acct-sq-admin';
const UNNAMED_STAFF = 'acct-sq-staff-unnamed';
const PARENT = 'acct-sq-parent';
const ATHLETE_LOGIN = 'acct-sq-athlete-login';
const OTHER_GYM_COACH = 'acct-sq-coach-other-gym';
/** Homed in the other gym, a coach here by an active membership. */
const VISITING_COACH = 'acct-sq-coach-visiting';
/** An athlete login of the other gym, with no claim on this one. */
const OTHER_GYM_ATHLETE_LOGIN = 'acct-sq-athlete-login-other';

const GYM_ATHLETE = 'ATH-SQ-1';
const GYM_ATHLETE_2 = 'ATH-SQ-2';
const DELETED_ATHLETE = 'ATH-SQ-DELETED';
const OTHER_GYM_ATHLETE = 'ATH-SQ-OTHER';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;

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

async function insertAthlete(client: Client, organizationId: string, athleteId: string, fullName: string): Promise<void> {
  // Assigned to OTHER_COACH (or the other gym's coach): COACH reaches them through the whole-gym rule alone.
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, $3, '2011-05-06', 'fly', 'active', 'contact', true, $4, now(), now())`,
    [organizationId, athleteId, fullName, organizationId === ORG_ID ? OTHER_COACH : OTHER_GYM_COACH],
  );
}

async function insertAccount(
  client: Client,
  accountId: string,
  role: string,
  organizationId: string,
  loginEmail: string,
  athleteId: string | null = null,
): Promise<void> {
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, login_email, athlete_id)
     values ($1, $2, $3, 'microsoft', $4, $5) on conflict do nothing`,
    [accountId, role, organizationId, loginEmail, athleteId],
  );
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

  for (const organizationId of [ORG_ID, OTHER_ORG_ID]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [organizationId],
    );
  }
  await insertAccount(client, COACH, 'coach', ORG_ID, 'jordan.lee@example.test');
  await insertAccount(client, OTHER_COACH, 'coach', ORG_ID, 'sam.ortiz@example.test');
  await insertAccount(client, ADMIN, 'organization_admin', ORG_ID, 'admin@example.test');
  await insertAccount(client, UNNAMED_STAFF, 'staff', ORG_ID, 'staff@example.test');
  await insertAccount(client, OTHER_GYM_COACH, 'coach', OTHER_ORG_ID, 'pat.other@example.test');

  await insertAthlete(client, ORG_ID, GYM_ATHLETE, 'Rosa Delgado');
  await insertAthlete(client, ORG_ID, GYM_ATHLETE_2, 'Marcus Webb');
  await insertAthlete(client, ORG_ID, DELETED_ATHLETE, 'Gone Athlete');
  await client.query(
    'update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2',
    [ORG_ID, DELETED_ATHLETE],
  );
  await insertAthlete(client, OTHER_ORG_ID, OTHER_GYM_ATHLETE, 'Other Gym Athlete');

  await insertAccount(client, PARENT, 'parent', ORG_ID, 'casey.parentname@example.test');
  await insertAccount(client, ATHLETE_LOGIN, 'athlete', ORG_ID, 'rosa.d@example.test', GYM_ATHLETE_2);
  await insertAccount(client, VISITING_COACH, 'coach', OTHER_ORG_ID, 'riley.visit@example.test');
  await client.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, 'coach', true)`,
    [VISITING_COACH, ORG_ID],
  );
  await insertAccount(client, OTHER_GYM_ATHLETE_LOGIN, 'athlete', OTHER_ORG_ID, 'kai.other@example.test', OTHER_GYM_ATHLETE);
  return client;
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
      reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });
  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = helper.applyFullSchema as typeof applyFullSchema;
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

afterEach(() => {
  activeClient = null;
  mockRequirePrincipal.mockReset();
  mockRequireMicrosoft.mockReset();
});

function principal(accountId: string, role: PilotPrincipal['role']): PilotPrincipal {
  return {
    accountId,
    role,
    organizationId: ORG_ID,
    sessionToken: 'token',
    authProvider: 'microsoft',
  } as PilotPrincipal;
}

// ---------------------------------------------------------------------------
// Safety flags
// ---------------------------------------------------------------------------

async function insertFlag(
  client: Client,
  flagId: string,
  subject: { athleteId?: string; personAccountId?: string },
  organizationId = ORG_ID,
): Promise<void> {
  await client.query(
    `insert into pilot.safety_flags (organization_id, flag_id, athlete_id, person_account_id, flag_class, flag_code, severity, triggered_by)
     values ($1, $2, $3, $4, 'system_guidance', 'overtraining_pattern', 'attention', 'human_entry')`,
    [organizationId, flagId, subject.athleteId ?? null, subject.personAccountId ?? null],
  );
}

async function seedFlags(client: Client): Promise<void> {
  await insertFlag(client, 'flag-athlete', { athleteId: GYM_ATHLETE });
  await insertFlag(client, 'flag-athlete-2', { athleteId: GYM_ATHLETE_2 });
  await insertFlag(client, 'flag-deleted', { athleteId: DELETED_ATHLETE });
  await insertFlag(client, 'flag-coach-self', { personAccountId: COACH });
  await insertFlag(client, 'flag-other-coach', { personAccountId: OTHER_COACH });
  await insertFlag(client, 'flag-unnamed-staff', { personAccountId: UNNAMED_STAFF });
  await insertFlag(client, 'flag-parent', { personAccountId: PARENT });
  await insertFlag(client, 'flag-athlete-login', { personAccountId: ATHLETE_LOGIN });
  await insertFlag(client, 'flag-other-gym', { athleteId: OTHER_GYM_ATHLETE }, OTHER_ORG_ID);
  await insertFlag(client, 'flag-visiting-coach', { personAccountId: VISITING_COACH });
  await insertFlag(client, 'flag-other-gym-login', { personAccountId: OTHER_GYM_ATHLETE_LOGIN });
}

function expectNoSubjectFacts(flags: Array<Record<string, unknown>>): void {
  for (const flag of flags) {
    expect(Object.keys(flag).filter((key) => key.startsWith('subject_') && key !== 'subject_label')).toEqual([]);
  }
}

async function flagsAs(who: PilotPrincipal, query = ''): Promise<{ status: number; flags: Array<Record<string, unknown>> }> {
  mockRequirePrincipal.mockResolvedValue(who);
  const response = await getSafetyFlags(new NextRequest(`http://localhost/api/pilot/safety-flags${query}`));
  const body = (await response.json()) as { flags?: Array<Record<string, unknown>> };
  return { status: response.status, flags: body.flags ?? [] };
}

/** The coach's rows as origin/main's GET chose them: the old read, then coachVisibleFlags' rule as written there. */
async function coachRowsBefore(
  who: PilotPrincipal,
  filter: Parameters<typeof listOpenSafetyFlags>[1] = {},
): Promise<string[]> {
  const rows = await listOpenSafetyFlags(ORG_ID, filter);
  const reach = await accessibleAthleteIds(who, rows.flatMap((row) => (row.athlete_id ? [row.athlete_id] : [])));
  return rows
    .filter((row) => (row.athlete_id !== null ? reach.has(row.athlete_id) : row.person_account_id === who.accountId))
    .map((row) => row.flag_id)
    .sort();
}

describe('safety flags name who they are about (real database)', () => {
  test("a coach's list is the same rows as before, now with names", async () => {
    const client = await freshDatabase('sq_flags_coach');
    activeClient = client;
    try {
      await seedFlags(client);
      const coach = principal(COACH, 'coach');
      const before = await coachRowsBefore(coach);
      const { status, flags } = await flagsAs(coach);
      expect(status).toBe(200);
      expect(flags.map((flag) => flag.flag_id).sort()).toEqual(before);
      expect(before).toEqual(['flag-athlete', 'flag-athlete-2', 'flag-coach-self'].sort());
      const labels = Object.fromEntries(flags.map((flag) => [flag.flag_id, flag.subject_label]));
      expect(labels['flag-athlete']).toBe('About Rosa Delgado');
      expect(labels['flag-athlete-2']).toBe('About Marcus Webb');
      expect(labels['flag-coach-self']).toBe('About Jordan Lee');
      // The facts behind the words never leave the server.
      expectNoSubjectFacts(flags);

      // The same with the filters, and for a coach of this gym homed in another one.
      const attention = await flagsAs(coach, '?severity=attention');
      expect(attention.flags.map((flag) => flag.flag_id).sort()).toEqual(await coachRowsBefore(coach, { severity: 'attention' }));
      const one = await flagsAs(coach, `?athlete_id=${GYM_ATHLETE}`);
      expect(one.flags.map((flag) => flag.flag_id)).toEqual(await coachRowsBefore(coach, { athleteId: GYM_ATHLETE }));
      const visiting = principal(VISITING_COACH, 'coach');
      const visitingRows = await flagsAs(visiting);
      expect(visitingRows.flags.map((flag) => flag.flag_id).sort()).toEqual(await coachRowsBefore(visiting));
      expect(visitingRows.flags.find((flag) => flag.flag_id === 'flag-visiting-coach')?.subject_label).toBe('About Riley Visit');
    } finally {
      await client.end();
    }
  });

  test('an admin sees every subject in words, never an id or any part of a sign-in address', async () => {
    const client = await freshDatabase('sq_flags_admin');
    activeClient = client;
    try {
      await seedFlags(client);
      const { status, flags } = await flagsAs(principal(ADMIN, 'organization_admin'));
      expect(status).toBe(200);
      const labels = Object.fromEntries(flags.map((flag) => [flag.flag_id, flag.subject_label]));
      expect(labels).toEqual({
        'flag-athlete': 'About Rosa Delgado',
        'flag-athlete-2': 'About Marcus Webb',
        'flag-deleted': 'About an athlete whose record was deleted',
        'flag-coach-self': 'About Jordan Lee',
        'flag-other-coach': 'About Sam Ortiz',
        'flag-unnamed-staff': 'About a person with no name on record',
        'flag-parent': 'About a parent with no name on record',
        'flag-athlete-login': 'About Marcus Webb',
        // Homed elsewhere, a coach here by membership: named as staff of this gym.
        'flag-visiting-coach': 'About Riley Visit',
        // Another gym's athlete login has no claim here: not even that it is an athlete.
        'flag-other-gym-login': 'About a person with no name on record',
      });
      expectNoSubjectFacts(flags);
      const words = JSON.stringify(Object.values(labels));
      expect(words).not.toMatch(/casey|parentname|kai|acct-|ATH-|@/i);
      expect(words).not.toContain('Gone Athlete');
    } finally {
      await client.end();
    }
  });
});

// ---------------------------------------------------------------------------
// Feedback
// ---------------------------------------------------------------------------

async function insertSubmission(
  client: Client,
  route: 'product' | 'safeguarding',
  status: string,
  createdAt: string,
  body: string,
): Promise<void> {
  await client.query(
    `insert into pilot.feedback_submissions (organization_id, submitted_by_account_id, submitted_by_role, kind, body, route, triage_status, created_at)
     values ($1, $2, 'athlete', 'other', $3, $4, $5, $6::timestamptz)`,
    [ORG_ID, ATHLETE_LOGIN, body, route, status, createdAt],
  );
}

async function feedbackList(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  mockRequireMicrosoft.mockResolvedValue(principal(ADMIN, 'organization_admin'));
  const response = await postFeedbackList(new NextRequest('http://localhost/api/pilot/feedback/list', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }));
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

describe("the gym's feedback queue (real database)", () => {
  test('an open safeguarding report older than 200 closed ones shows, and the page is told there are more closed', async () => {
    const client = await freshDatabase('sq_feedback_queue');
    activeClient = client;
    try {
      await insertSubmission(client, 'safeguarding', 'triaged', '2026-01-01T09:00:00Z', 'OLD OPEN DISCLOSURE');
      for (let index = 0; index < 201; index += 1) {
        const day = new Date(Date.UTC(2026, 1, 1) + index * 3_600_000).toISOString();
        await insertSubmission(client, 'safeguarding', index % 2 ? 'done' : 'declined', day, `closed ${index}`);
      }
      await insertSubmission(client, 'product', 'new', '2026-03-01T09:00:00Z', 'open product');

      const queue = await feedbackList({ queue: true });
      const open = queue.items as Array<{ body: string; triage_status: string; route: string }>;
      const closed = queue.closed as Array<{ triage_status: string }>;
      expect(open.map((item) => item.body)).toEqual(['OLD OPEN DISCLOSURE', 'open product']);
      expect(closed).toHaveLength(100);
      expect(closed.every((item) => item.triage_status === 'done' || item.triage_status === 'declined')).toBe(true);
      expect(queue.closed_more).toBe(true);

      // queue: true is a whole view of its own: route, triage_status and limit are ignored.
      const filtered = await feedbackList({ queue: true, route: 'product', triage_status: 'done', limit: 1 });
      expect((filtered.items as Array<{ body: string }>).map((item) => item.body)).toEqual(['OLD OPEN DISCLOSURE', 'open product']);
      expect(filtered.closed as unknown[]).toHaveLength(100);

      // Without queue the answer is today's: the old cut of every status, which loses the open report.
      const old = await feedbackList({ limit: 100 });
      expect(old.closed).toBeUndefined();
      expect((old.items as Array<{ body: string }>).map((item) => item.body)).not.toContain('OLD OPEN DISCLOSURE');
      // ...and the office queues' count of new reports is unchanged.
      const fresh = await feedbackList({ triage_status: 'new', limit: 200 });
      expect((fresh.items as Array<{ body: string }>).map((item) => item.body)).toEqual(['open product']);
    } finally {
      await client.end();
    }
  });
});

describe('staff who share a name are numbered once over open and closed (real database)', () => {
  test("one person's open and closed reports carry the same number; the other person another", async () => {
    const client = await freshDatabase('sq_feedback_numbers');
    activeClient = client;
    try {
      await insertAccount(client, 'acct-sq-alex-1', 'coach', ORG_ID, 'alex.kim@example.test');
      await insertAccount(client, 'acct-sq-alex-2', 'coach', ORG_ID, 'alex.kim@example.org');
      const write = async (account: string, status: string, body: string, at: string) => {
        await client.query(
          `insert into pilot.feedback_submissions (organization_id, submitted_by_account_id, submitted_by_role, kind, body, route, triage_status, created_at)
           values ($1, $2, 'coach', 'bug', $3, 'product', $4, $5::timestamptz)`,
          [ORG_ID, account, body, status, at],
        );
      };
      await write('acct-sq-alex-1', 'new', 'ONE OPEN', '2026-03-01T09:00:00Z');
      await write('acct-sq-alex-1', 'done', 'ONE CLOSED', '2026-03-02T09:00:00Z');
      await write('acct-sq-alex-2', 'done', 'TWO CLOSED', '2026-03-03T09:00:00Z');

      const queue = await feedbackList({ queue: true });
      const rows = [...(queue.items as Array<{ body: string; submitter_name: string }>), ...(queue.closed as Array<{ body: string; submitter_name: string }>)];
      const label = (body: string) => rows.find((row) => row.body === body)?.submitter_name;
      expect(label('ONE OPEN')).toBe(label('ONE CLOSED'));
      expect(label('TWO CLOSED')).not.toBe(label('ONE OPEN'));
      expect(JSON.stringify(rows.map((row) => row.submitter_name))).not.toContain('@');
    } finally {
      await client.end();
    }
  });
});

// ---------------------------------------------------------------------------
// Board escalation count
// ---------------------------------------------------------------------------

describe("the board's escalation count (real database)", () => {
  test('an acknowledged critical escalation is counted; under five athletes it stays suppressed', async () => {
    const client = await freshDatabase('sq_board_count');
    activeClient = client;
    try {
      const insert = async (escalationId: string, athleteId: string, status: string) => {
        await client.query(
          `insert into pilot.safety_escalations (
             organization_id, escalation_id, source_type, athlete_id, severity, reason,
             escalated_to_role, triggered_by, status
           ) values ($1, $2, 'pain_report', $3, 'critical', 'test escalation', 'organization_admin', 'system', $4)`,
          [ORG_ID, escalationId, athleteId, status],
        );
      };
      for (let index = 0; index < 5; index += 1) {
        await insertAthlete(client, ORG_ID, `ATH-SQ-B${index}`, `Board Athlete ${index}`);
      }
      // Four open and one acknowledged: five distinct athletes only when acknowledged counts.
      for (let index = 0; index < 4; index += 1) await insert(`esc-open-${index}`, `ATH-SQ-B${index}`, 'open');
      const fourOnly = await getBoardEscalationSummary(ORG_ID);
      expect(fourOnly.openBySeverity.critical.status).toBe('insufficient_data');

      await insert('esc-ack', 'ATH-SQ-B4', 'acknowledged');
      const five = await getBoardEscalationSummary(ORG_ID);
      expect(five.openBySeverity.critical).toMatchObject({ count: 5 });

      // A resolved one is still not counted.
      await insertAthlete(client, ORG_ID, 'ATH-SQ-B5', 'Board Athlete 5');
      await insert('esc-resolved', 'ATH-SQ-B5', 'resolved');
      expect((await getBoardEscalationSummary(ORG_ID)).openBySeverity.critical).toMatchObject({ count: 5 });
    } finally {
      await client.end();
    }
  });
});
