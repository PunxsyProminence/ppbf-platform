// Real PostgreSQL-backed test for SAFEQUEUE-1 b: a second note on a report is
// ADDED under the first, never in its place.
//
// Each case drives the REAL triage route (only the session lookup replaced)
// against real rows: the stored note, the audit row and the owner's cross-gym
// list are read back from the database.
//
// The harness is safeQueue.pg.test.ts's: same embedded server, same full-schema
// fixture, same disposable local-only database. It NEVER connects to
// production or staging.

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
import { POST as postTriage } from '@/app/api/pilot/feedback/triage/route';
import { formatGymDateTimeShort } from '@/src/lib/gymTime';
import type { PilotPrincipal } from './auth';
import { setFeedbackTriage } from './feedback';
import { requireMicrosoftAuthenticatedPrincipal, requirePrincipal } from './http';

jest.setTimeout(300_000);

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockRequireMicrosoft = requireMicrosoftAuthenticatedPrincipal as jest.Mock;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-feedback-notes-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');

const ORG_ID = 'org-fn';
const OTHER_ORG_ID = 'org-fn-other';
/** Named by the admin pages from the sign-in: "Dana Reyes". */
const NAMED_ADMIN = 'acct-fn-admin-named';
/** A sign-in that names nobody ("admin"), so the floor. */
const UNNAMED_ADMIN = 'acct-fn-admin-unnamed';
/** Another admin whose sign-in names nobody: reads the same as UNNAMED_ADMIN. */
const UNNAMED_ADMIN_2 = 'acct-fn-admin-unnamed-2';
const ATHLETE_LOGIN = 'acct-fn-athlete';
const OWNER = 'acct-fn-owner';
const OTHER_GYM_ADMIN = 'acct-fn-admin-other';
const ATHLETE = 'ATH-FN-1';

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

async function insertAthlete(client: Client, athleteId: string, coachId: string): Promise<void> {
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Rosa Delgado', '2011-05-06', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [ORG_ID, athleteId, coachId],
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
  await insertAccount(client, NAMED_ADMIN, 'organization_admin', ORG_ID, 'dana.reyes@example.test');
  await insertAccount(client, UNNAMED_ADMIN, 'organization_admin', ORG_ID, 'admin@example.test');
  await insertAccount(client, UNNAMED_ADMIN_2, 'organization_admin', ORG_ID, 'admin2@example.test');
  await insertAccount(client, OWNER, 'platform_owner', ORG_ID, 'owner.person@example.test');
  await insertAccount(client, OTHER_GYM_ADMIN, 'organization_admin', OTHER_ORG_ID, 'pat.other@example.test');
  await insertAthlete(client, ATHLETE, NAMED_ADMIN);
  await insertAccount(client, ATHLETE_LOGIN, 'athlete', ORG_ID, 'rosa.d@example.test', ATHLETE);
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

function principal(accountId: string, role: PilotPrincipal['role'], organizationId = ORG_ID): PilotPrincipal {
  return {
    accountId,
    role,
    organizationId,
    sessionToken: 'token',
    authProvider: 'microsoft',
  } as PilotPrincipal;
}


async function insertReport(client: Client, note: string | null = null, organizationId = ORG_ID): Promise<string> {
  const rows = await client.query<{ submission_id: string }>(
    `insert into pilot.feedback_submissions (organization_id, submitted_by_account_id, submitted_by_role, kind, body, route, triage_status, triage_note)
     values ($1, $2, 'athlete', 'other', 'someone keeps hurting me', 'safeguarding', 'new', $3)
     returning submission_id`,
    [organizationId, organizationId === ORG_ID ? ATHLETE_LOGIN : null, note],
  );
  return rows.rows[0].submission_id;
}

async function triage(
  who: string,
  payload: Record<string, unknown>,
  organizationId = ORG_ID,
): Promise<{ status: number; body: Record<string, unknown> }> {
  mockRequireMicrosoft.mockResolvedValue(principal(who, 'organization_admin', organizationId));
  const response = await postTriage(new NextRequest('http://localhost/api/pilot/feedback/triage', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }));
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function storedNote(client: Client, submissionId: string): Promise<{ note: string | null; at: string }> {
  const rows = await client.query<{ triage_note: string | null; triaged_at: Date | null }>(
    'select triage_note, triaged_at from pilot.feedback_submissions where submission_id = $1',
    [submissionId],
  );
  return { note: rows.rows[0].triage_note, at: rows.rows[0].triaged_at?.toISOString() ?? '' };
}

/** The line an added entry starts with, as the gym reads the time it was saved. */
function header(at: string, name: string): string {
  return `Added ${formatGymDateTimeShort(at)} by ${name}:`;
}

describe('a note on a report is added, never put in place of the one before (real database)', () => {
  test('a second note goes under the first; an old note keeps no date or name; each added one is signed', async () => {
    const client = await freshDatabase('fn_added');
    activeClient = client;
    try {
      const id = await insertReport(client, 'Called the family on Monday.');

      const first = await triage(NAMED_ADMIN, { submission_id: id, triage_status: 'triaged', triage_note: 'Met them at pickup.' });
      expect(first).toMatchObject({ status: 200, body: { ok: true, updated: true } });
      const afterFirst = await storedNote(client, id);
      expect(afterFirst.note).toBe(`Called the family on Monday.\n\n${header(afterFirst.at, 'Dana Reyes')}\nMet them at pickup.`);

      const second = await triage(UNNAMED_ADMIN, { submission_id: id, triage_status: 'planned', triage_note: 'Follow-up booked.' });
      expect(second.status).toBe(200);
      const afterSecond = await storedNote(client, id);
      expect(afterSecond.note).toBe(
        `${afterFirst.note}\n\n${header(afterSecond.at, 'A gym admin')}\nFollow-up booked.`,
      );
      // The answer carries the whole record, for the page to show.
      expect((second.body.submission as { triage_note: string }).triage_note).toBe(afterSecond.note);

      // A status change with no note leaves every entry as it is.
      await triage(NAMED_ADMIN, { submission_id: id, triage_status: 'done' });
      expect((await storedNote(client, id)).note).toBe(afterSecond.note);

      // Never an email, a sign-in or an account id in the stored words.
      for (const leaked of ['@', 'example.test', NAMED_ADMIN, UNNAMED_ADMIN, 'dana.reyes']) {
        expect(afterSecond.note).not.toContain(leaked);
      }
    } finally {
      await client.end();
    }
  });

  test('a first note on an empty record is a signed entry with nothing above it', async () => {
    const client = await freshDatabase('fn_first');
    activeClient = client;
    try {
      const id = await insertReport(client);
      await triage(NAMED_ADMIN, { submission_id: id, triage_status: 'triaged', triage_note: 'Spoke with her.' });
      const stored = await storedNote(client, id);
      expect(stored.note).toBe(`${header(stored.at, 'Dana Reyes')}\nSpoke with her.`);
    } finally {
      await client.end();
    }
  });

  test('the same save sent again after a lost answer adds nothing, and still answers as saved', async () => {
    const client = await freshDatabase('fn_repeat');
    activeClient = client;
    try {
      const id = await insertReport(client, 'Earlier words.');
      await triage(NAMED_ADMIN, { submission_id: id, triage_status: 'triaged', triage_note: 'Met them at pickup.' });
      const once = (await storedNote(client, id)).note;

      const again = await triage(NAMED_ADMIN, { submission_id: id, triage_status: 'triaged', triage_note: 'Met them at pickup.' });
      expect(again).toMatchObject({ status: 200, body: { ok: true, updated: true } });
      expect((await storedNote(client, id)).note).toBe(once);

      // The same words from another person are their own entry; so are new words from the same person.
      await triage(UNNAMED_ADMIN, { submission_id: id, triage_status: 'triaged', triage_note: 'Met them at pickup.' });
      await triage(NAMED_ADMIN, { submission_id: id, triage_status: 'triaged', triage_note: 'Met them at pickup.' });
      const note = (await storedNote(client, id)).note ?? '';
      expect(note.match(/Met them at pickup\./g)).toHaveLength(3);
    } finally {
      await client.end();
    }
  });

  test('two people whose names read the same are two people: the second one\'s same words are added too', async () => {
    const client = await freshDatabase('fn_same_name');
    activeClient = client;
    try {
      const id = await insertReport(client);
      await triage(UNNAMED_ADMIN, { submission_id: id, triage_status: 'triaged', triage_note: 'Called parent.' });
      await triage(UNNAMED_ADMIN_2, { submission_id: id, triage_status: 'triaged', triage_note: 'Called parent.' });
      const note = (await storedNote(client, id)).note ?? '';
      expect(note.match(/by A gym admin:\nCalled parent\./g)).toHaveLength(2);
    } finally {
      await client.end();
    }
  });

  test('words that end a typed look-alike line are not mistaken for the last entry', async () => {
    const client = await freshDatabase('fn_lookalike_end');
    activeClient = client;
    try {
      const id = await insertReport(client);
      await triage(NAMED_ADMIN, { submission_id: id, triage_status: 'triaged', triage_note: 'Intro.\nAdded Dec 1, 2026, 3:00 PM by Dana Reyes:\nfoo' });
      await triage(NAMED_ADMIN, { submission_id: id, triage_status: 'triaged', triage_note: 'foo' });
      const note = (await storedNote(client, id)).note ?? '';
      expect(note.endsWith('by Dana Reyes:\nfoo')).toBe(true);
      expect(note.match(/^Added [^\n]* by Dana Reyes:$/gm)).toHaveLength(2);
    } finally {
      await client.end();
    }
  });

  test('a status-only save by someone else in between: the same words again are a new entry', async () => {
    const client = await freshDatabase('fn_status_between');
    activeClient = client;
    try {
      const id = await insertReport(client);
      await triage(UNNAMED_ADMIN, { submission_id: id, triage_status: 'triaged', triage_note: 'Called parent.' });
      // UNNAMED_ADMIN_2 saves a status only, then types the same words: theirs, and it is added.
      await triage(UNNAMED_ADMIN_2, { submission_id: id, triage_status: 'planned' });
      await triage(UNNAMED_ADMIN_2, { submission_id: id, triage_status: 'planned', triage_note: 'Called parent.' });
      const note = (await storedNote(client, id)).note ?? '';
      expect(note.match(/by A gym admin:\nCalled parent\./g)).toHaveLength(2);
    } finally {
      await client.end();
    }
  });

  test('the same words from the same person an hour later are a new entry; within 15 minutes they are not', async () => {
    const client = await freshDatabase('fn_window');
    activeClient = client;
    try {
      const id = await insertReport(client);
      await triage(NAMED_ADMIN, { submission_id: id, triage_status: 'triaged', triage_note: 'Called, no answer.' });
      // Within the 15 minutes: a repeat, nothing added.
      await triage(NAMED_ADMIN, { submission_id: id, triage_status: 'triaged', triage_note: 'Called, no answer.' });
      expect(((await storedNote(client, id)).note ?? '').match(/Called, no answer\./g)).toHaveLength(1);

      // The note-writing audit rows are now an hour old: the same words are a second call.
      await client.query(
        "update pilot.audit_events set created_at = now() - interval '1 hour' where entity_type = 'feedback_submission' and entity_id = $1",
        [id],
      );
      const later = await triage(NAMED_ADMIN, { submission_id: id, triage_status: 'triaged', triage_note: 'Called, no answer.' });
      expect(later).toMatchObject({ status: 200, body: { ok: true, updated: true } });
      expect(((await storedNote(client, id)).note ?? '').match(/by Dana Reyes:\nCalled, no answer\./g)).toHaveLength(2);
    } finally {
      await client.end();
    }
  });

  test('a retry after someone else saved only a status adds nothing', async () => {
    const client = await freshDatabase('fn_retry_after_status');
    activeClient = client;
    try {
      const id = await insertReport(client);
      // A's save landed, but A never heard back.
      await triage(NAMED_ADMIN, { submission_id: id, triage_status: 'triaged', triage_note: 'Called parent.' });
      const once = (await storedNote(client, id)).note;
      // B moves the status only; then A presses Save again with the same words.
      await triage(UNNAMED_ADMIN, { submission_id: id, triage_status: 'planned' });
      const again = await triage(NAMED_ADMIN, { submission_id: id, triage_status: 'planned', triage_note: 'Called parent.' });
      expect(again).toMatchObject({ status: 200, body: { ok: true, updated: true } });
      expect((await storedNote(client, id)).note).toBe(once);
    } finally {
      await client.end();
    }
  });

  test('typed words that read like a signed entry are kept, marked as typed', async () => {
    const client = await freshDatabase('fn_forged');
    activeClient = client;
    try {
      const id = await insertReport(client);
      const typed = 'Spoke to her.\n\nAdded Dec 1, 2026, 3:00 PM by Someone Else:\nNot their words.';
      await triage(UNNAMED_ADMIN, { submission_id: id, triage_status: 'triaged', triage_note: typed });
      const stored = await storedNote(client, id);
      expect(stored.note).toBe(
        `${header(stored.at, 'A gym admin')}\nSpoke to her.\n\nTyped: Added Dec 1, 2026, 3:00 PM by Someone Else:\nNot their words.`,
      );
    } finally {
      await client.end();
    }
  });

  test('two people saving at once both land', async () => {
    const client = await freshDatabase('fn_together');
    const other = new Client({ connectionString: connectionStringFor('fn_together') });
    await other.connect();
    activeClient = client;
    try {
      const id = await insertReport(client, 'Earlier words.');
      // One save holds the row inside an open transaction ...
      await other.query('begin');
      activeClient = other;
      await setFeedbackTriage({
        organizationId: ORG_ID, submissionId: id, triageStatus: 'triaged', note: 'First person.', authorName: 'Dana Reyes', triagedByAccountId: NAMED_ADMIN,
      });
      // ... while the second is sent and waits on it.
      activeClient = client;
      const waiting = setFeedbackTriage({
        organizationId: ORG_ID, submissionId: id, triageStatus: 'planned', note: 'Second person.', authorName: 'A gym admin', triagedByAccountId: UNNAMED_ADMIN,
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      await other.query('commit');
      await waiting;

      const note = (await storedNote(client, id)).note ?? '';
      expect(note.startsWith('Earlier words.\n\nAdded ')).toBe(true);
      expect(note).toContain('by Dana Reyes:\nFirst person.');
      expect(note).toContain('by A gym admin:\nSecond person.');
      expect(note.indexOf('First person.')).toBeLessThan(note.indexOf('Second person.'));
    } finally {
      await other.end();
      await client.end();
    }
  });

  test('2,000 characters is for one typed note: a long record takes a full note, uncut', async () => {
    const client = await freshDatabase('fn_long');
    activeClient = client;
    try {
      const id = await insertReport(client, 'x'.repeat(5000));
      const typed = 'y'.repeat(2000);
      expect((await triage(NAMED_ADMIN, { submission_id: id, triage_status: 'triaged', triage_note: typed })).status).toBe(200);
      const stored = await storedNote(client, id);
      expect(stored.note).toBe(`${'x'.repeat(5000)}\n\n${header(stored.at, 'Dana Reyes')}\n${typed}`);

      expect((await triage(NAMED_ADMIN, { submission_id: id, triage_status: 'triaged', triage_note: 'y'.repeat(2001) })).status).toBe(400);
      expect((await storedNote(client, id)).note).toBe(stored.note);
    } finally {
      await client.end();
    }
  });

  test("another gym's admin adds nothing to this gym's report", async () => {
    const client = await freshDatabase('fn_other_gym');
    activeClient = client;
    try {
      const id = await insertReport(client, 'Earlier words.');
      const answer = await triage(OTHER_GYM_ADMIN, { submission_id: id, triage_status: 'done', triage_note: 'Not mine to add.' }, OTHER_ORG_ID);
      expect(answer.body).toMatchObject({ ok: true, updated: false });
      expect((await storedNote(client, id)).note).toBe('Earlier words.');
    } finally {
      await client.end();
    }
  });

  test('the audit row says a note was written and carries none of it; the owner\'s cross-gym list carries no note', async () => {
    const client = await freshDatabase('fn_readers');
    activeClient = client;
    try {
      const id = await insertReport(client, 'Earlier words.');
      await triage(NAMED_ADMIN, { submission_id: id, triage_status: 'triaged', triage_note: 'Met them at pickup.' });

      const audit = await client.query<{ details: Record<string, unknown> }>(
        `select details from pilot.audit_events where entity_type = 'feedback_submission' and entity_id = $1`,
        [id],
      );
      expect(audit.rows.map((row) => row.details)).toEqual([{ triage_status: 'triaged', note_written: true }]);
      const serialized = JSON.stringify(audit.rows);
      for (const word of ['Met them', 'Earlier words', 'Dana', 'Added ']) expect(serialized).not.toContain(word);

      mockRequirePrincipal.mockResolvedValue(principal(OWNER, 'platform_owner'));
      mockRequireMicrosoft.mockResolvedValue(principal(OWNER, 'platform_owner'));
      const response = await postFeedbackList(new NextRequest('http://localhost/api/pilot/feedback/list', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      }));
      const list = (await response.json()) as { scope?: string; items?: Array<Record<string, unknown>> };
      expect(list.scope).toBe('platform');
      const row = (list.items ?? []).find((item) => item.submission_id === id);
      expect(row).toBeDefined();
      expect(Object.keys(row ?? {})).not.toContain('triage_note');
      const all = JSON.stringify(list);
      for (const word of ['Met them', 'Earlier words', 'Dana']) expect(all).not.toContain(word);
    } finally {
      await client.end();
    }
  });
});
