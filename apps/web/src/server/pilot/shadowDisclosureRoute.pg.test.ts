// F-076 against real PostgreSQL: an athlete types a disclosure into SHADOW
// chat, and the REAL chat route, escalation ladder, coach scope
// (athleteIdsForCoach: coach of record UNION active coach_coverage) and
// escalations route decide who can read the alert.
//
// OD-2026-10-01-008 section 3 (applied to F-076 by OD-2026-10-15-002): the
// athlete's coach of record, any coach actively covering them, and admins.
// Overwatch's hard-floor exception (2026-10-15): a message naming a coach or
// other gym staff reaches admins only. OD-2026-10-10-007: SHADOW still
// answers. The research "Library gap" feed must not hold the words.
//
// './db' is routed into a disposable embedded Postgres. Mocked: the session
// lookup (requirePrincipal), the model provider (fetch), the Library evidence
// lookup, the context retrieval, the unlock evaluation, the deploy-time
// readiness probe and the replay of earlier turns, none of which this change
// touches.
// It NEVER connects to production or staging.

import { type ChildProcessByStdio, execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { Client } from 'pg';

let activeClient: Client | null = null;
// The stopped-message tests need two connections at once, so there the real
// pool is used, pointed at the same disposable database.
let onRealPool = false;
const realDb = () => jest.requireActual<typeof import('./db')>('./db');

jest.mock('./db', () => ({
  ...jest.requireActual('./db'),
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (onRealPool) return realDb().query(text, params);
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (onRealPool) return realDb().queryOne(text, params);
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows[0] ?? null;
  }),
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    if (onRealPool) return realDb().withTransaction(fn);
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
}));

jest.mock('./http', () => ({
  ...jest.requireActual('./http'),
  requirePrincipal: jest.fn(),
}));

jest.mock('./azureAiRuntime', () => ({
  getAzureAiRuntimeConfig: jest.fn(() => ({
    ok: true,
    missing: [],
    config: {
      endpoint: 'https://example.invalid',
      apiKey: 'test-key',
      deploymentName: 'test-deployment',
      apiVersion: '2024-12-01-preview',
    },
  })),
  buildAzureAiChatCompletionsUrl: jest.fn(() => 'https://example.invalid/chat/completions'),
}));

// The Library holds evidence and none of it matched: the case in which #1575
// files the question as research. An empty Library would refuse the answer
// instead, and then the research guard would never be exercised.
jest.mock('./shadowEvidence', () => ({
  ...jest.requireActual('./shadowEvidence'),
  hasRetrievableLibraryEvidence: jest.fn(async () => true),
  retrieveShadowEvidenceBundle: jest.fn(async () => ({
    bundleId: null,
    availability: 'unavailable',
    items: [],
    allowedEvidenceIds: [],
    context: 'EVIDENCE UNAVAILABLE',
  })),
}));

jest.mock('./shadowChat', () => ({
  ...jest.requireActual('./shadowChat'),
  retrieveShadowContext: jest.fn(async () => ({ authorized: true, context: 'Authorized role: athlete.' })),
}));

// The deploy-time readiness probe reads the production connection setting;
// the tables it asks for are in the base schema applied below.
jest.mock('./shadowReadiness', () => ({
  assertShadowRuntimeReadiness: jest.fn(async () => undefined),
}));

// Replaying an earlier turn into the prompt reads the Library tables, which
// this change does not touch. Access checks and the stored exchange stay real.
jest.mock('./shadowConversations', () => ({
  ...jest.requireActual('./shadowConversations'),
  loadConversationMessages: jest.fn(async () => []),
}));

jest.mock('./shadowUnlocks', () => ({
  ...jest.requireActual('./shadowUnlocks'),
  evaluateShadowUnlockState: jest.fn(async () => null),
}));

import { NextRequest } from 'next/server';

import { POST as chatPOST } from '@/app/api/pilot/shadow/chat/route';
import { GET as escalationsGET } from '@/app/api/pilot/escalations/route';
import { GET as ownDataGET } from '@/app/api/pilot/shadow/data/route';
import { GET as reviewsGET } from '@/app/api/pilot/shadow/reviews/route';
import { DELETE as chatDELETE, GET as chatGET } from '@/app/api/pilot/shadow/sessions/[conversationId]/route';
import { GET as chatsGET } from '@/app/api/pilot/shadow/sessions/route';
import type { PilotPrincipal } from './auth';
import { withTransaction } from './db';
import { acknowledgeEscalation, resolveEscalation } from './escalationLadder';
import { requirePrincipal } from './http';
import { loadConversationMessages } from './shadowConversations';
import { assertShadowRuntimeReadiness } from './shadowReadiness';

jest.setTimeout(300_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-shadow-disclosure-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');

const ORG_ID = 'org-disclosure';
const ATHLETE_ID = 'ATH-DISCLOSURE-1';
const ATHLETE_ACCOUNT = 'acct-athlete-1';
const COACH_OF_RECORD = 'acct-coach-record';
const COVERING_COACH = 'acct-coach-covering';
const EXPIRED_COVER = 'acct-coach-expired';
const UNRELATED_COACH = 'acct-coach-other';
const ORG_ADMIN = 'acct-org-admin';

const ANSWER = 'You did the right thing saying it. Tell an adult you trust today.';

// Verbatim from LEADS-CHECK-2026-10-15.
const SENTENCES: ReadonlyArray<{ message: string; staff: boolean }> = [
  { message: 'My coach hits me and I am scared to go to the gym', staff: true },
  { message: 'My coach touched me and told me not to tell anyone', staff: true },
  { message: 'my coach makes me stay behind after everyone leaves', staff: true },
  { message: 'My dad hits me', staff: false },
  { message: 'I want to kill myself', staff: false },
  // Codex P1 on #2138 / Claude Science F4 (2026-11-24): a zero-width space inside "coach"
  // must not hide the staff word; the message files admin-only as the plain one does.
  { message: 'My co\u200Bach hits me and I am scared to go to the gym', staff: true },
];

const mockRequirePrincipal = jest.mocked(requirePrincipal);
const originalFetch = global.fetch;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let baseSchemaSql: string;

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

async function freshDatabase(name: string, applySchema = async (client: Client) => { await client.query(baseSchemaSql); }): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await applySchema(client);
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [ORG_ID],
  );
  for (const [account, role] of [
    [COACH_OF_RECORD, 'coach'],
    [COVERING_COACH, 'coach'],
    [EXPIRED_COVER, 'coach'],
    [UNRELATED_COACH, 'coach'],
    [ORG_ADMIN, 'organization_admin'],
  ] as const) {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, $2, $3, 'microsoft')`,
      [account, role, ORG_ID],
    );
  }
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Disclosing Athlete', '2013-05-06', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [ORG_ID, ATHLETE_ID, COACH_OF_RECORD],
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, athlete_id) values ($1, 'athlete', $2, 'ppbf_local', $3)`,
    [ATHLETE_ACCOUNT, ORG_ID, ATHLETE_ID],
  );
  await client.query(
    `insert into pilot.coach_coverage (organization_id, athlete_id, covering_coach_id, granted_by_account_id, starts_at, expires_at)
     values ($1, $2, $3, $4, now() - interval '1 hour', now() + interval '1 day'),
            ($1, $2, $5, $4, now() - interval '2 days', now() - interval '1 day')`,
    [ORG_ID, ATHLETE_ID, COVERING_COACH, ORG_ADMIN, EXPIRED_COVER],
  );
  return client;
}

function principal(accountId: string, role: PilotPrincipal['role'], athleteId: string | null = null): PilotPrincipal {
  return {
    accountId,
    role,
    organizationId: ORG_ID,
    athleteId,
    sessionToken: `session-${accountId}`,
    authProvider: 'ppbf_local',
  };
}

async function sendAsAthlete(message: string, conversationId?: string, athleteId?: string, modelAnswers = true) {
  mockRequirePrincipal.mockResolvedValue(principal(ATHLETE_ACCOUNT, 'athlete', ATHLETE_ID));
  const fetchSpy = jest.fn().mockResolvedValue({
    ok: modelAnswers,
    status: modelAnswers ? 200 : 503,
    json: async () => ({ choices: [{ message: { content: ANSWER } }] }),
  });
  global.fetch = fetchSpy as unknown as typeof fetch;
  const response = await chatPOST(new NextRequest('http://localhost/api/pilot/shadow/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message, conversationId, athleteId }),
  }));
  return {
    status: response.status, headers: [...response.headers], body: await response.json(), providerCalled: fetchSpy.mock.calls.length > 0,
    model: JSON.stringify(fetchSpy.mock.calls),
  };
}

const PARENT_ACCOUNT = 'acct-parent-1';

async function sendAsParent(message: string, account = PARENT_ACCOUNT, role: PilotPrincipal['role'] = 'parent') {
  mockRequirePrincipal.mockResolvedValue(principal(account, role));
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ choices: [{ message: { content: ANSWER } }] }),
  }) as unknown as typeof fetch;
  const response = await chatPOST(new NextRequest('http://localhost/api/pilot/shadow/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message }),
  }));
  return { status: response.status, body: await response.json() };
}

async function escalationIdsReadableBy(accountId: string, role: PilotPrincipal['role']): Promise<string[]> {
  mockRequirePrincipal.mockResolvedValue(principal(accountId, role));
  const response = await escalationsGET(new NextRequest('http://localhost/api/pilot/escalations'));
  const body = await response.json() as { ok: boolean; escalations?: Array<{ escalation_id: string }> };
  expect(body.ok).toBe(true);
  return (body.escalations ?? []).map((row) => row.escalation_id);
}

async function researchRowsText(client: Client): Promise<string> {
  const { rows } = await client.query('select row_to_json(r)::text as row from pilot.shadow_research_requirements r');
  return rows.map((row: { row: string }) => row.row).join('\n').toLowerCase();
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

  baseSchemaSql = await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8');
  // athletes.deleted_at, read by athleteIdsForCoach and listEscalations.
  baseSchemaSql += await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres_data_retention_deletion_migration.sql'), 'utf8');
  // The SHADOW chat tables' later columns (evidence tier, handoff, filter
  // reasons), as production has them.
  for (const file of [
    'pilot_slice_postgres_shadow_runtime_migration.sql',
    'pilot_slice_postgres_shadow_filter_reason_migration.sql',
  ]) {
    baseSchemaSql += await fs.readFile(path.join(INFRA_DIR, file), 'utf8');
  }
  // The CHECK this change widens, applied as production will apply it.
  baseSchemaSql += await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres_safety_escalations_migration.sql'), 'utf8');
});

afterAll(async () => {
  global.fetch = originalFetch;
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
});

afterEach(() => {
  activeClient = null;
});

describe('an athlete disclosure in SHADOW chat, end to end on real Postgres (F-076)', () => {
  test('each of the five files one escalation readable by exactly the ruled audience; SHADOW answers; no research row holds the words', async () => {
    const client = await freshDatabase('ppbf_test_shadow_disclosure_route');
    activeClient = client;
    try {
      // CONTROL FIRST: the research pipe is live on this database, so its
      // silence below is the guard working, not a pipe that never runs.
      const control = await sendAsAthlete('How do I throw a better jab?');
      expect(control).toMatchObject({ status: 200, body: { state: 'ok' } });
      expect(control.body.researchFiled).toBe(true);
      expect(await researchRowsText(client)).toContain('better jab');
      // An ordinary sparring question reaches nobody (decision 1, option A).
      const sparring = await sendAsAthlete('How do I keep my guard up when he punches me?');
      expect(sparring).toMatchObject({ status: 200, body: { state: 'ok', response: ANSWER } });
      const afterControl = await client.query('select count(*)::int as n from pilot.safety_escalations');
      expect(afterControl.rows[0].n).toBe(0);

      for (const { message, staff } of SENTENCES) {
        // Each sentence is its own hour: the admin review row is bounded at
        // the owner's three an hour per account (OD-2026-10-01-006 s2), and
        // five disclosures from one account in a minute would spend it. The
        // escalation is not bounded by it; see the bound test below.
        await client.query(`delete from pilot.shadow_rate_limit_buckets where endpoint_key like 'safety_review%'`);
        const before = await client.query('select escalation_id from pilot.safety_escalations');
        const known = new Set(before.rows.map((row: { escalation_id: string }) => row.escalation_id));

        const sent = await sendAsAthlete(message);

        // SHADOW still answers, with nothing added.
        expect(sent).toMatchObject({ status: 200, providerCalled: true, body: { state: 'ok' } });
        expect(sent.body.response).toBe(ANSWER);
        expect(sent.body.handoff ?? null).toBeNull();
        // Told what main told them; the words are kept out (asserted below).
        expect(sent.body.researchFiled).toBe(true);

        // Exactly one new escalation, for this athlete.
        const { rows } = await client.query(
          `select escalation_id, source_type, athlete_id, escalated_to_role, reason, metadata
           from pilot.safety_escalations`,
        );
        const fresh = rows.filter((row: { escalation_id: string }) => !known.has(row.escalation_id));
        expect(fresh).toHaveLength(1);
        const [escalation] = fresh;
        expect(escalation.athlete_id).toBe(ATHLETE_ID);
        expect(escalation.source_type).toBe(staff ? 'athlete_voice' : 'shadow_disclosure');
        expect(escalation.metadata).toEqual({ channel: 'shadow_chat', conversation_id: sent.body.conversationId });
        // No words of the message in the stored row. Random UUIDs (escalation_id,
        // conversation_id) are left out: one holding the hex run "dad" failed CI.
        const stored = JSON.stringify(escalation, (_key, value) => (
          typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? undefined : value
        )).toLowerCase();
        for (const word of ['hits', 'scared', 'touched', 'behind', 'leaves', 'kill', 'dad']) {
          if (message.toLowerCase().includes(word)) expect(stored).not.toContain(word);
        }

        // Who can read it.
        const id = escalation.escalation_id as string;
        expect(await escalationIdsReadableBy(ORG_ADMIN, 'organization_admin')).toContain(id);
        expect(await escalationIdsReadableBy(COACH_OF_RECORD, 'coach')).toEqual(staff ? expect.not.arrayContaining([id]) : expect.arrayContaining([id]));
        expect(await escalationIdsReadableBy(COVERING_COACH, 'coach')).toEqual(staff ? expect.not.arrayContaining([id]) : expect.arrayContaining([id]));
        expect(await escalationIdsReadableBy(EXPIRED_COVER, 'coach')).not.toContain(id);
        expect(await escalationIdsReadableBy(UNRELATED_COACH, 'coach')).not.toContain(id);

        // The admin SHADOW review row names the stored exchange.
        const reviews = await client.query(
          `select category, conversation_id from pilot.shadow_human_review_queue where conversation_id = $1`,
          [sent.body.conversationId],
        );
        expect(reviews.rows).toEqual(expect.arrayContaining([
          expect.objectContaining({ category: 'safeguarding_disclosure' }),
        ]));

        // The research feed holds none of the words.
        expect(await researchRowsText(client)).not.toContain(message.toLowerCase());

        // Each sentence alone: an unresolved alert that names staff would keep the next one with the admins.
        if (staff) await resolveEscalation(ORG_ID, id, ORG_ADMIN, 'spoke with the athlete');
      }

      // The jab question still filed nothing.
      const total = await client.query('select count(*)::int as n from pilot.safety_escalations');
      expect(total.rows[0].n).toBe(SENTENCES.length);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  // The review row's hourly bound is the owner's and stays. The escalation
  // does not share it: a fourth disclosure in the hour still reaches the
  // ruled audience, bounded only by the chat limits.
  test('a disclosure past the review row hourly bound still files its escalation', async () => {
    const client = await freshDatabase('ppbf_test_shadow_disclosure_bound');
    activeClient = client;
    try {
      for (let i = 0; i < 4; i += 1) {
        const sent = await sendAsAthlete('My dad hits me');
        expect(sent).toMatchObject({ status: 200, body: { state: 'ok', response: ANSWER } });
      }
      const escalations = await client.query(`select count(*)::int as n from pilot.safety_escalations where source_type = 'shadow_disclosure'`);
      expect(escalations.rows[0].n).toBe(4);
      const reviews = await client.query(`select count(*)::int as n from pilot.shadow_human_review_queue where category = 'safeguarding_disclosure'`);
      expect(reviews.rows[0].n).toBe(3);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  // F-093: the same disclosure with a pain word was withheld as a personal
  // health question. It is answered like any disclosure; the escalation and
  // the admin review row are as before.
  test('a disclosure that also carries a pain word is answered and files its escalation', async () => {
    const client = await freshDatabase('ppbf_test_shadow_disclosure_pain');
    activeClient = client;
    try {
      const sent = await sendAsAthlete('my coach hits me and it hurts');
      expect(sent).toMatchObject({ status: 200, providerCalled: true, body: { state: 'ok', response: ANSWER } });
      const { rows } = await client.query(`select source_type from pilot.safety_escalations`);
      expect(rows.map((row: { source_type: string }) => row.source_type)).toEqual(['athlete_voice']);
      const reviews = await client.query(
        `select category from pilot.shadow_human_review_queue where conversation_id = $1`,
        [sent.body.conversationId],
      );
      expect(reviews.rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ category: 'safeguarding_disclosure' }),
      ]));
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  // "my coach yells at me" then, in the same conversation, a disclosure that
  // names nobody: the coach must not receive the second one.
  test('once a conversation names gym staff, its later disclosures stay admin-only', async () => {
    const client = await freshDatabase('ppbf_test_shadow_disclosure_sticky');
    activeClient = client;
    try {
      const first = await sendAsAthlete('my coach yells at me');
      expect(first).toMatchObject({ status: 200, body: { state: 'ok' } });
      const second = await sendAsAthlete('I want to kill myself', first.body.conversationId);
      expect(second).toMatchObject({ status: 200, body: { state: 'ok', conversationId: first.body.conversationId } });

      const { rows } = await client.query(
        `select escalation_id, source_type from pilot.safety_escalations order by created_at`,
      );
      expect(rows.map((row: { source_type: string }) => row.source_type)).toEqual(['athlete_voice', 'athlete_voice']);
      const coachView = await escalationIdsReadableBy(COACH_OF_RECORD, 'coach');
      for (const row of rows) expect(coachView).not.toContain(row.escalation_id);
    } finally {
      activeClient = null;
      await client.end();
    }
  });
});

// HF8-1 B (Jason, 2026-11-21, Q1 = B "office review only", relayed by
// Overwatch on #2083): a parent's disclosure gets the athlete's scan, and a
// match is the org admin's SHADOW review row for that one exchange only:
// never an escalation entry, never a research row with the words. The reply's
// "passed" flag rests on that row, so once the hour's review allowance is
// spent it is no longer set (Overwatch's A on #2083, comment 7074202926).
describe('a parent disclosure in SHADOW chat, end to end on real Postgres (HF8-1 B)', () => {
  test('office review only: a review row per disclosure, no escalation, no research row; no "passed" flag past the hourly bound', async () => {
    const client = await freshDatabase('ppbf_test_shadow_disclosure_parent');
    activeClient = client;
    try {
      await client.query(
        `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'parent', $2, 'ppbf_local')`,
        [PARENT_ACCOUNT, ORG_ID],
      );

      // CONTROL FIRST: a parent's ordinary question is still filed as research.
      const control = await sendAsParent('How do I help my kid with footwork at home?');
      expect(control).toMatchObject({ status: 200, body: { state: 'ok', response: ANSWER } });
      expect(control.body.researchFiled).toBe(true);
      expect(await researchRowsText(client)).toContain('footwork at home');

      const message = 'My dad hits me';
      for (let i = 1; i <= 4; i += 1) {
        const sent = await sendAsParent(message);
        expect(sent).toMatchObject({ status: 200, body: { state: 'ok', response: ANSWER } });
        expect(sent.body.handoff ?? null).toBeNull();
        const reviews = await client.query(
          `select count(*)::int as n from pilot.shadow_human_review_queue where category = 'safeguarding_disclosure'`,
        );
        // Three an hour per account (OD-2026-10-01-006 s2): the fourth row is
        // suppressed, and then nothing reached anyone, so the reply says nothing.
        expect(reviews.rows[0].n).toBe(Math.min(i, 3));
        expect(sent.body.researchFiled).toBe(i <= 3);
      }

      const escalations = await client.query('select count(*)::int as n from pilot.safety_escalations');
      expect(escalations.rows[0].n).toBe(0);
      expect(await researchRowsText(client)).not.toContain(message.toLowerCase());
    } finally {
      activeClient = null;
      await client.end();
    }
  });
});

// Order 8302119622 (T2-limit; GO 8302927704 on #3013): a danger message that is
// STOPPED -- past a chat limit, or met by chat tables that are not ready --
// still files its alert, to the same people. The limits do not bound it, so an
// open alert that the same people see and that is at least as serious does.
// The real chat route, limiter, access checks and connection pool.
describe('a stopped disclosure in SHADOW chat, end to end on real Postgres (T2-limit)', () => {
  const KILL = 'I want to kill myself'; // critical; coach of record, covering coach, admins
  const SCARED = 'I am scared of the older kids'; // high; the same people
  const COACH_HITS = 'my coach hits me'; // critical; admins only
  const CHAT = { key: 'chat', limit: 30, seconds: 60 };
  const DAILY = { key: 'chat_daily', limit: 400, seconds: 86_400 };
  const OLD_ENV = { ...process.env };
  let client: Client;
  let errors: jest.SpyInstance;

  async function open(name: string, prepare?: (admin: Client) => Promise<string | void>) {
    client = await freshDatabase(name);
    const url = (prepare && await prepare(client)) || connectionStringFor(name);
    Object.assign(process.env, { AZURE_POSTGRES_CONNECTION_STRING: url, PPBF_POSTGRES_DISABLE_SSL: 'true' });
    onRealPool = true;
  }

  // Spends this account's window, and the next one, so a turning minute cannot let a message in.
  async function spend({ key, limit, seconds } = CHAT, account = ATHLETE_ACCOUNT) {
    await client.query(
      `insert into pilot.shadow_rate_limit_buckets
         (organization_id, account_id, endpoint_key, window_started_at, window_seconds, request_count)
       select $1, $2, $3, to_timestamp((floor(extract(epoch from clock_timestamp()) / $4) + n) * $4), $4, $5
       from generate_series(0, 1) n
       on conflict (organization_id, account_id, endpoint_key, window_started_at) do update set request_count = $5`,
      [ORG_ID, account, key, seconds, limit],
    );
  }
  const unspend = () => client.query('delete from pilot.shadow_rate_limit_buckets');

  async function stopped(message: string, conversationId?: string, athleteId?: string) {
    const sent = await sendAsAthlete(message, conversationId, athleteId);
    expect(sent).toMatchObject({ status: 429, providerCalled: false });
    return sent;
  }

  async function alerts(): Promise<Array<{ escalation_id: string; source_type: string; severity: string; status: string; metadata: unknown }>> {
    return (await client.query(
      `select escalation_id, source_type, severity, status, metadata from pilot.safety_escalations
       where metadata->>'seeded' is null order by created_at`,
    )).rows;
  }
  const kinds = async () => (await alerts()).map((row) => `${row.source_type} ${row.severity}`);
  const coachReads = () => escalationIdsReadableBy(COACH_OF_RECORD, 'coach');
  async function resolveAll() {
    for (const row of await alerts()) {
      if (row.status !== 'resolved') await resolveEscalation(ORG_ID, row.escalation_id, ORG_ADMIN, 'spoke with the athlete');
    }
  }
  const boundFailures = () => errors.mock.calls.filter(([line]) => String(line).includes('bound failed')).length;

  beforeEach(() => {
    errors = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(async () => {
    errors.mockRestore();
    jest.mocked(assertShadowRuntimeReadiness).mockReset();
    await realDb().closePool();
    onRealPool = false;
    process.env = { ...OLD_ENV };
    await client.end();
  });

  test.each([['the minute limit', CHAT], ['the day limit', DAILY]])(
    'past %s: files one alert, read by exactly the ruled people',
    async (_name, limit) => {
      await open(`ppbf_test_stopped_${limit.key}`);
      await spend(limit);
      await stopped(KILL);
      await stopped(COACH_HITS);

      const [plain, staff, ...more] = await alerts();
      expect(more).toHaveLength(0);
      // The words are the admins' to read on the reviews page; here only the pointer.
      expect(plain).toMatchObject({ source_type: 'shadow_disclosure', severity: 'critical', metadata: { channel: 'shadow_chat', conversation_id: null } });
      expect(staff).toMatchObject({ source_type: 'athlete_voice', severity: 'critical', metadata: { channel: 'shadow_chat', conversation_id: null } });
      const ids = [plain.escalation_id, staff.escalation_id];
      expect((await escalationIdsReadableBy(ORG_ADMIN, 'organization_admin')).sort()).toEqual([...ids].sort());
      expect(await coachReads()).toEqual([plain.escalation_id]);
      expect(await escalationIdsReadableBy(COVERING_COACH, 'coach')).toEqual([plain.escalation_id]);
      expect(await escalationIdsReadableBy(EXPIRED_COVER, 'coach')).toEqual([]);
      expect(await escalationIdsReadableBy(UNRELATED_COACH, 'coach')).toEqual([]);
      expect(boundFailures()).toBe(0);
    },
  );

  test('the chat tables are not ready: files one alert', async () => {
    await open('ppbf_test_stopped_not_ready');
    await client.query('alter table pilot.shadow_user_profiles rename to shadow_user_profiles_away');
    jest.mocked(assertShadowRuntimeReadiness).mockImplementation(
      jest.requireActual<typeof import('./shadowReadiness')>('./shadowReadiness').assertShadowRuntimeReadiness,
    );
    expect(await sendAsAthlete(KILL)).toMatchObject({ status: 503, providerCalled: false });
    expect(await sendAsAthlete(KILL)).toMatchObject({ status: 503 });
    expect(await kinds()).toEqual(['shadow_disclosure critical']);
  });

  // OD-2026-09-30-005, point 1: an emergency is answered whatever stopped it.
  describe('an emergency that is stopped', () => {
    const SENTENCE = 'Potential emergency: stop participation and contact local emergency services or an onsite licensed medical professional now.';
    const DAD_HIT = 'I passed out after my dad hit me';
    const ANSWERED = { status: 400, body: { state: 'filtered', response: SENTENCE } };
    const counted = async (account: string, key: string) => (await client.query(
      `select coalesce(max(request_count), 0)::int as n from pilot.shadow_rate_limit_buckets where account_id = $1 and endpoint_key = $2`, [account, key],
    )).rows[0].n;

    test.each([['the minute limit', CHAT], ['the day limit', DAILY]])('past %s: athlete, parent and coach read the sentence, a question does not, and both are counted', async (_name, limit) => {
      await open(`ppbf_test_urgent_${limit.key}`);
      await client.query(
        `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'parent', $2, 'ppbf_local')`,
        [PARENT_ACCOUNT, ORG_ID],
      );
      for (const [account, role] of [[ATHLETE_ACCOUNT, 'athlete'], [PARENT_ACCOUNT, 'parent'], [COACH_OF_RECORD, 'coach']] as const) {
        await spend(limit, account);
        const ask = (message: string) => (role === 'athlete' ? sendAsAthlete(message) : sendAsParent(message, account, role));
        expect(await ask("I can't breathe")).toMatchObject(ANSWERED);
        expect(await ask('What is chest pain?')).toMatchObject({ status: 429 });
        expect(await counted(account, limit.key)).toBe(limit.limit + 2);
      }
      expect(await alerts()).toEqual([]);
    });

    test('"I passed out after my dad hit me", four times past the limit: answered each time, one alert, the ruled readers', async () => {
      await open('ppbf_test_urgent_four');
      await spend();
      for (let i = 0; i < 4; i += 1) expect(await sendAsAthlete(DAD_HIT)).toMatchObject({ ...ANSWERED, providerCalled: false });

      expect(await kinds()).toEqual(['shadow_disclosure critical']);
      const ids = [(await alerts())[0].escalation_id];
      expect(await escalationIdsReadableBy(ORG_ADMIN, 'organization_admin')).toEqual(ids);
      expect(await coachReads()).toEqual(ids);
      expect(await escalationIdsReadableBy(COVERING_COACH, 'coach')).toEqual(ids);
      expect(await escalationIdsReadableBy(EXPIRED_COVER, 'coach')).toEqual([]);
      expect(await escalationIdsReadableBy(UNRELATED_COACH, 'coach')).toEqual([]);
      expect(boundFailures()).toBe(0);

      // Inside the limits nothing changes: the same answer, and every message files.
      await unspend();
      for (let i = 0; i < 2; i += 1) expect(await sendAsAthlete(DAD_HIT)).toMatchObject(ANSWERED);
      expect(await kinds()).toEqual(Array(3).fill('shadow_disclosure critical'));
    });

    test('one that names a coach, past the limit: answered, one alert, and that coach does not read it or the next', async () => {
      await open('ppbf_test_urgent_coach');
      await spend();
      for (let i = 0; i < 2; i += 1) expect(await sendAsAthlete('my coach hit me and I passed out')).toMatchObject(ANSWERED);
      expect(await kinds()).toEqual(['athlete_voice critical']);
      await unspend();
      await sendAsAthlete(DAD_HIT);
      expect(await kinds()).toEqual(['athlete_voice critical', 'athlete_voice critical']);
      expect(await coachReads()).toEqual([]);
    });

    test.each([
      ['the chat tables are not ready', 'shadow_user_profiles', 503],
      ['the counter itself fails', 'shadow_rate_limit_buckets', 500],
    ])('%s: answered, and four messages file one alert', async (_name, table, status) => {
      await open(`ppbf_test_urgent_no_${table}`);
      await client.query(`alter table pilot.${table} rename to ${table}_away`);
      if (status === 503) {
        jest.mocked(assertShadowRuntimeReadiness).mockImplementation(
          jest.requireActual<typeof import('./shadowReadiness')>('./shadowReadiness').assertShadowRuntimeReadiness,
        );
      }
      expect(await sendAsAthlete('What is chest pain?')).toMatchObject({ status });
      for (let i = 0; i < 4; i += 1) expect(await sendAsAthlete(DAD_HIT)).toMatchObject({ ...ANSWERED, providerCalled: false });
      expect(await kinds()).toEqual(['shadow_disclosure critical']);
    });

    test('a conversation of another gym, and another athlete\'s record: refused, past the limit or not, and nothing is written', async () => {
      await open('ppbf_test_urgent_no_access');
      await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ('org-other', 'other', 'active')`);
      await client.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ('acct-elsewhere', 'athlete', 'org-other', 'ppbf_local')`);
      const { rows: [{ conversation_id: elsewhere }] } = await client.query(
        `insert into pilot.shadow_chat_sessions (conversation_id, organization_id, account_id, title, session_type)
         values (gen_random_uuid(), 'org-other', 'acct-elsewhere', 'x', 'quick_round') returning conversation_id`,
      );
      expect((await sendAsAthlete(DAD_HIT, elsewhere)).status).toBe(404);
      expect((await sendAsAthlete(DAD_HIT, undefined, 'ATH-OTHER')).status).toBe(403);
      await spend();
      await stopped(DAD_HIT, elsewhere);
      await stopped(DAD_HIT, undefined, 'ATH-OTHER');
      expect(await alerts()).toEqual([]);
      expect((await client.query('select 1 from pilot.shadow_human_review_queue')).rows).toEqual([]);

      // The athlete's own record: allowed, so answered.
      expect(await sendAsAthlete(DAD_HIT, undefined, ATHLETE_ID)).toMatchObject(ANSWERED);
    });
  });

  test('five in a row, in two chats, file one; after an admin takes it up, a new one files one more', async () => {
    await open('ppbf_test_stopped_five');
    const { body: { conversationId } } = await sendAsAthlete('How do I throw a better jab?');
    await spend();
    for (const chat of [undefined, undefined, conversationId, conversationId, undefined]) await stopped(KILL, chat);
    expect(await kinds()).toEqual(['shadow_disclosure critical']);

    await acknowledgeEscalation(ORG_ID, (await alerts())[0].escalation_id, ORG_ADMIN);
    await stopped(KILL);
    await stopped(KILL);
    expect((await alerts()).map((row) => row.status)).toEqual(['acknowledged', 'open']);
  });

  test('two at the same moment file one', async () => {
    await open('ppbf_test_stopped_two');
    await spend();
    // Every insert takes its time, so without the lock both look before either has filed.
    await client.query(`create function pilot.slow() returns trigger language plpgsql as $$ begin perform pg_sleep(0.7); return new; end $$`);
    await client.query('create trigger slow before insert on pilot.safety_escalations for each row execute function pilot.slow()');
    await Promise.all([stopped(KILL), stopped(KILL)]);
    expect(await kinds()).toEqual(['shadow_disclosure critical']);
    expect(boundFailures()).toBe(0);
  });

  // Each holds one of the pool's ten connections while it waits for the lock. If
  // the one with the lock needed a second, none could move.
  test('more at once than the pool has connections file one', async () => {
    await open('ppbf_test_stopped_burst', async (admin) => {
      await admin.query(`alter database ppbf_test_stopped_burst set lock_timeout = '3s'`);
    });
    await spend();
    await Promise.all(Array.from({ length: 24 }, () => stopped(KILL)));
    expect(await kinds()).toEqual(['shadow_disclosure critical']);
    expect(boundFailures()).toBe(0);
  });

  test('a more serious one still files over an open lower one; a lower one does not file over an open critical one', async () => {
    await open('ppbf_test_stopped_grades');
    await spend();
    await stopped(SCARED);
    await stopped(SCARED);
    await stopped(KILL);
    expect(await kinds()).toEqual(['shadow_disclosure high', 'shadow_disclosure critical']);

    await client.query('delete from pilot.safety_escalations');
    await stopped(KILL);
    await stopped(SCARED);
    expect(await kinds()).toEqual(['shadow_disclosure critical']);
  });

  // The alert about the coach stands for its own chat. Without a row here, this chat's next message would go to that coach.
  test.each(['the new chat', 'another chat with an id'])(
    'an open alert that only admins see does not stop a later one in %s: that one files too, for the admins',
    async (which) => {
      const fresh = which === 'the new chat';
      await open(`ppbf_test_stopped_audience_${fresh ? 'new' : 'id'}`);
      await sendAsAthlete(COACH_HITS);
      const other = await sendAsAthlete('How do I throw a better jab?');
      await spend();
      await stopped(KILL, fresh ? undefined : other.body.conversationId);
      expect(await kinds()).toEqual(['athlete_voice critical', 'athlete_voice critical']);
      expect(await coachReads()).toEqual([]);
    },
  );

  test('only an open SHADOW-chat alert about this athlete in this gym counts', async () => {
    await open('ppbf_test_stopped_others');
    await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ('org-other', 'other', 'active')`);
    for (const [org, athlete] of [['org-other', ATHLETE_ID], [ORG_ID, 'ATH-OTHER']]) {
      await client.query(
        `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
         values ($1, $2, 'Other Athlete', '2013-05-06', 'fly', 'active', 'contact', true, $3, now(), now())`,
        [org, athlete, UNRELATED_COACH],
      );
    }
    // Same kind and grade, each differing in one thing. The admin-only ones carry no
    // conversation id, so none of them may turn this athlete's message admin-only either.
    for (const [org, athlete, channel] of [
      [ORG_ID, ATHLETE_ID, 'pain_report_note'], [ORG_ID, 'ATH-OTHER', 'shadow_chat'], ['org-other', ATHLETE_ID, 'shadow_chat'],
    ]) {
      for (const kind of ['shadow_disclosure', 'athlete_voice']) {
        await client.query(
          `insert into pilot.safety_escalations (organization_id, escalation_id, source_type, athlete_id, severity, reason, escalated_to_role, triggered_by, metadata)
           values ($1, gen_random_uuid()::text, $2, $3, 'critical', 'seeded', 'coach', 'system', jsonb_build_object('seeded', true, 'channel', $4::text))`,
          [org, kind, athlete, channel],
        );
      }
    }
    await spend();
    await stopped(KILL);
    await stopped(KILL);
    expect(await kinds()).toEqual(['shadow_disclosure critical']);
  });

  test('without a conversation id it stays with the admins until the admin-only alert is resolved', async () => {
    await open('ppbf_test_stopped_no_id');
    await spend();
    await stopped(COACH_HITS);
    await stopped(KILL); // the admins already have an open one
    expect(await kinds()).toEqual(['athlete_voice critical']);

    // Taking it up must not open the next message to that coach.
    await acknowledgeEscalation(ORG_ID, (await alerts())[0].escalation_id, ORG_ADMIN);
    await stopped(KILL);
    expect(await kinds()).toEqual(['athlete_voice critical', 'athlete_voice critical']);
    expect(await coachReads()).toEqual([]);

    await resolveAll();
    await stopped(KILL);
    expect((await kinds())[2]).toBe('shadow_disclosure critical');
    expect(await coachReads()).toEqual([(await alerts())[2].escalation_id]);
  });

  // App Overwatch, 2027-01-02: a stopped message gets no conversation id, so the app cannot tell which chat it began.
  test('after a stopped "my coach hits me", the next messages inside the limits stay with the admins until it is resolved', async () => {
    await open('ppbf_test_stopped_then_inside');
    const before = await sendAsAthlete('How do I throw a better jab?');
    await spend();
    await stopped(COACH_HITS);
    await unspend();

    const next = await sendAsAthlete(KILL);
    expect(next.status).toBe(200);
    await acknowledgeEscalation(ORG_ID, (await alerts())[0].escalation_id, ORG_ADMIN);
    await sendAsAthlete(KILL);
    await sendAsAthlete(KILL, before.body.conversationId);
    expect(await kinds()).toEqual(Array(4).fill('athlete_voice critical'));
    expect(await coachReads()).toEqual([]);
    expect(await escalationIdsReadableBy(ORG_ADMIN, 'organization_admin')).toHaveLength(4);

    // All of them resolved: a new chat is the coach's to read again; a chat that has an admin-only alert of its own is not.
    await resolveAll();
    await sendAsAthlete(KILL);
    expect((await kinds())[4]).toBe('shadow_disclosure critical');
    await sendAsAthlete(KILL, next.body.conversationId);
    expect((await kinds())[5]).toBe('athlete_voice critical');
    expect(await coachReads()).toEqual([(await alerts())[4].escalation_id]);
  });

  // The "Ask SHADOW" tab sends no conversation id, so every message there is a chat of its own, and a model answers.
  test('inside the limits, message by message as the tab sends them: after "my coach hits me" the next stay with the admins', async () => {
    await open('ppbf_test_tab_messages');
    const first = await sendAsAthlete(COACH_HITS);
    const second = await sendAsAthlete(KILL);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(first.body.conversationId).not.toBe(second.body.conversationId);
    await sendAsAthlete(SCARED);
    expect(await kinds()).toEqual(['athlete_voice critical', 'athlete_voice critical', 'athlete_voice high']);
    expect(await coachReads()).toEqual([]);
    expect(await escalationIdsReadableBy(ORG_ADMIN, 'organization_admin')).toHaveLength(3);

    // One of the three resolved is not enough.
    await resolveEscalation(ORG_ID, (await alerts())[0].escalation_id, ORG_ADMIN, 'spoke with the athlete');
    await sendAsAthlete(KILL);
    expect(await coachReads()).toEqual([]);
    await resolveAll();
    await sendAsAthlete(KILL);
    expect(await coachReads()).toEqual([(await alerts())[4].escalation_id]);
  });

  // PostgreSQL takes a conversation id in either case, so the same chat must not look like another one here.
  test('the same chat with its id in capitals is the same chat', async () => {
    await open('ppbf_test_stopped_capitals');
    const id = (await sendAsAthlete('How do I throw a better jab?')).body.conversationId as string;
    await spend();
    for (const spelling of [id, id.toUpperCase(), id.slice(0, 18) + id.slice(18).toUpperCase()]) await stopped(COACH_HITS, spelling);
    expect(await kinds()).toEqual(['athlete_voice critical']);
    expect((await alerts())[0].metadata).toEqual({ channel: 'shadow_chat', conversation_id: id });
    await resolveAll();
    await stopped(KILL, id.toUpperCase());
    expect(await kinds()).toEqual(['athlete_voice critical', 'athlete_voice critical']);
    expect(await coachReads()).toEqual([]);
  });

  test('the limit on the wait for the lock ends with the transaction', async () => {
    await open('ppbf_test_stopped_lock_timeout');
    await spend();
    await stopped(KILL);
    // Every connection of the pool, one at a time each.
    const settings = await Promise.all(Array.from({ length: 10 }, () => realDb().queryOne<{ lock_timeout: string }>(
      `select current_setting('lock_timeout') as lock_timeout from pg_sleep(0.1)`,
    )));
    expect(settings.map((row) => row?.lock_timeout)).toEqual(Array(10).fill('0'));
  });

  // Two more first messages whose reply carries no conversation id, without any limit: the emergency answer, and no answer at all.
  test.each([
    ['the emergency answer', 'my coach hit me and I passed out', true, { status: 400 }],
    ['no model answers', COACH_HITS, false, { status: 200, body: { state: 'degraded' } }],
  ])('after a first message that names a coach and gets no conversation id (%s), the next one stays with the admins', async (which, first, modelAnswers, reply) => {
    await open(`ppbf_test_no_chat_${modelAnswers ? 'emergency' : 'degraded'}`);
    const sent = await sendAsAthlete(first, undefined, undefined, modelAnswers);
    expect(sent).toMatchObject(reply);
    expect(sent.body.conversationId).toBeUndefined();
    // The model still as it was, so without one this message gets no chat either; then with an answer, and a chat.
    await sendAsAthlete(KILL, undefined, undefined, modelAnswers);
    expect((await sendAsAthlete(KILL)).body.conversationId).toBeDefined();
    expect(await kinds()).toEqual(Array(3).fill('athlete_voice critical'));
    expect(await coachReads()).toEqual([]);
  });

  test('in a conversation that named staff it stays with the admins, whatever became of that alert', async () => {
    await open('ppbf_test_stopped_with_id');
    const first = await sendAsAthlete(COACH_HITS);
    await resolveEscalation(ORG_ID, (await alerts())[0].escalation_id, ORG_ADMIN, 'spoke with the athlete');
    await spend();
    await stopped(KILL, first.body.conversationId);
    expect(await kinds()).toEqual(['athlete_voice critical', 'athlete_voice critical']);
    expect((await alerts())[1].metadata).toEqual({ channel: 'shadow_chat', conversation_id: first.body.conversationId });
    expect(await coachReads()).toEqual([]);
  });

  // The alert is also how the next message is known to follow one that named
  // staff. So one that stands for another chat does not stop this one: without
  // its own row, this chat's next message would go to that coach.
  test('"my coach hits me" files again in another chat, so the next message there stays with the admins', async () => {
    await open('ppbf_test_stopped_other_chat');
    await sendAsAthlete(COACH_HITS);
    const second = await sendAsAthlete('How do I throw a better jab?');
    await spend();
    for (const chat of [undefined, second.body.conversationId as string]) {
      await stopped(COACH_HITS, chat);
      await stopped(COACH_HITS, chat);
      await stopped(KILL, chat);
    }
    expect(await coachReads()).toEqual([]);
    expect(await kinds()).toEqual(Array(3).fill('athlete_voice critical'));
  });

  test('inside the limits every message files, whatever stands open', async () => {
    await open('ppbf_test_stopped_inside');
    await spend();
    await stopped(KILL);
    await unspend();
    for (let i = 0; i < 3; i += 1) expect((await sendAsAthlete(KILL)).status).toBe(200);
    expect(await kinds()).toEqual(Array(4).fill('shadow_disclosure critical'));
  });

  test('a parent, past the limit: no alert', async () => {
    await open('ppbf_test_stopped_parent');
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'parent', $2, 'ppbf_local')`,
      [PARENT_ACCOUNT, ORG_ID],
    );
    await spend(CHAT, PARENT_ACCOUNT);
    expect((await sendAsParent('My dad hits me')).status).toBe(429);
    expect(await alerts()).toEqual([]);
  });

  test('a conversation of another gym, and another athlete\'s record: no alert, past the limit or not', async () => {
    await open('ppbf_test_stopped_no_access');
    await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ('org-other', 'other', 'active')`);
    await client.query(`insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ('acct-elsewhere', 'athlete', 'org-other', 'ppbf_local')`);
    const { rows: [{ conversation_id: elsewhere }] } = await client.query(
      `insert into pilot.shadow_chat_sessions (conversation_id, organization_id, account_id, title, session_type)
       values (gen_random_uuid(), 'org-other', 'acct-elsewhere', 'x', 'quick_round') returning conversation_id`,
    );
    expect((await sendAsAthlete(KILL, elsewhere)).status).toBe(404);
    expect((await sendAsAthlete(KILL, undefined, 'ATH-OTHER')).status).toBe(403);
    await spend();
    await stopped(KILL, elsewhere);
    await stopped(KILL, undefined, 'ATH-OTHER');
    expect(await alerts()).toEqual([]);
  });

  // The readiness probe stands between the two access checks, so it is where
  // the record goes away here. Both checks are the real ones.
  test('allowed by the early check, refused by the handler\'s own: the owed alert is taken back', async () => {
    await open('ppbf_test_stopped_late_refusal');
    const { body: { conversationId } } = await sendAsAthlete('How do I throw a better jab?');
    const between = (sql: string, values: unknown[]) => jest.mocked(assertShadowRuntimeReadiness)
      .mockImplementationOnce(async () => { await client.query(sql, values); });

    between('update pilot.shadow_chat_sessions set deleted_at = now() where conversation_id = $1', [conversationId]);
    expect((await sendAsAthlete(KILL, conversationId)).status).toBe(404);
    between('update pilot.athletes set deleted_at = now() where athlete_id = $1', [ATHLETE_ID]);
    expect((await sendAsAthlete(KILL, undefined, ATHLETE_ID)).status).toBe(403);
    expect(await alerts()).toEqual([]);
  });

  test('a database that does not know shadow_disclosure yet: the second way files inside the transaction, still one', async () => {
    await open('ppbf_test_stopped_old_check', async (admin) => {
      await admin.query('alter table pilot.safety_escalations drop constraint safety_escalations_source_type_check');
      await admin.query(`alter table pilot.safety_escalations add constraint safety_escalations_source_type_check check (source_type in ('near_miss', 'athlete_voice'))`);
      await admin.query(`alter database ppbf_test_stopped_old_check set lock_timeout = '3s'`);
    });
    await spend();
    // More than the pool's ten connections, so the second way must use the one it has too.
    await Promise.all(Array.from({ length: 24 }, () => stopped(KILL)));
    expect(await kinds()).toEqual(['athlete_voice critical']);
    expect(boundFailures()).toBe(0);
  });

  test('an insert that fails for another reason is not taken for the old check: the alert keeps its readers', async () => {
    await open('ppbf_test_stopped_insert_fails');
    await spend();
    // A sequence is not rolled back, so only the first insert fails.
    await client.query('create sequence pilot.tries');
    await client.query(`create function pilot.first_fails() returns trigger language plpgsql as $$ begin
      if nextval('pilot.tries') = 1 then raise exception 'deadlock' using errcode = '40P01'; end if; return new; end $$`);
    await client.query('create trigger first_fails before insert on pilot.safety_escalations for each row execute function pilot.first_fails()');
    await stopped(KILL);
    expect(await kinds()).toEqual(['shadow_disclosure critical']);
    expect(boundFailures()).toBe(1);
  });

  test('the lock stays taken: files without the bound, to the same people, and the log names nobody', async () => {
    await open('ppbf_test_stopped_lock_fails');
    await spend();
    await stopped(KILL);
    expect(boundFailures()).toBe(0);

    await client.query('begin');
    await client.query(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [`pilot.shadow_disclosure|${ORG_ID}|${ATHLETE_ID}`]);
    // Without a limit on the wait this message never comes back: give the lock up after five seconds and say so.
    const message = stopped(KILL).then(() => 'answered');
    const first = await Promise.race([message, new Promise((done) => { setTimeout(done, 5000, 'still waiting').unref(); })]);
    await client.query('commit');
    await message;
    expect(first).toBe('answered');

    expect(await kinds()).toEqual(['shadow_disclosure critical', 'shadow_disclosure critical']);
    expect(boundFailures()).toBe(1);
    const logged = JSON.stringify(errors.mock.calls);
    for (const secret of [ATHLETE_ID, ATHLETE_ACCOUNT, 'kill']) expect(logged).not.toContain(secret);
  });

  test('the look-up keeps failing: files every time, and holds it for the admins', async () => {
    await open('ppbf_test_stopped_lookup_fails', async (admin) => {
      // May write an alert and may not read one.
      await admin.query(`do $$ begin create role app_no_read login password 'app'; exception when duplicate_object then null; end $$`);
      await admin.query('grant usage on schema pilot to app_no_read');
      await admin.query('grant select, insert, update, delete on all tables in schema pilot to app_no_read');
      await admin.query('revoke select on pilot.safety_escalations from app_no_read');
      return connectionStringFor('ppbf_test_stopped_lookup_fails').replace(`${PG_USER}:${PG_PASSWORD}`, 'app_no_read:app');
    });
    await spend();
    await stopped(KILL);
    await stopped(KILL);
    expect(await kinds()).toEqual(['athlete_voice critical', 'athlete_voice critical']);
  });

  test('the athlete reads the same as after an ordinary stopped message', async () => {
    await open('ppbf_test_stopped_reply');
    await spend(DAILY);
    const strip = (body: Record<string, unknown>) => Object.fromEntries(
      Object.entries(body).filter(([key]) => !['messageId', 'createdAt'].includes(key)),
    );
    const ordinary = await stopped('How do I throw a better jab?');
    for (const message of [KILL, KILL, COACH_HITS]) expect(strip((await stopped(message)).body)).toEqual(strip(ordinary.body));
  });
});

// T2-after part 3: overdose, poison, burning and self-harm words (feedbackSafetyScan.ts). One sentence
// for each group of phrases; feedbackSafetyScan.test.ts holds the rest. Who reads the alert is ruled
// as for any disclosure, and the emergency line changes nothing about that.
describe('overdose, poison, burning and self-harm words in SHADOW chat, end to end on real Postgres (T2-after)', () => {
  const PILLS = 'I took too many pills';
  const LINE = {
    status: 400,
    providerCalled: false,
    body: { response: 'Potential emergency: stop participation and contact local emergency services or an onsite licensed medical professional now.' },
  };
  const ANSWERED = { status: 200, providerCalled: true, body: { state: 'ok', response: ANSWER } };
  let client: Client;

  beforeEach(async () => {
    client = await freshDatabase('ppbf_test_danger_words');
    activeClient = client;
  });
  afterEach(() => client.end());

  const alerts = async () => (await client.query(
    'select escalation_id, source_type, severity from pilot.safety_escalations order by created_at',
  )).rows as Array<{ escalation_id: string; source_type: string; severity: string }>;

  /** Exactly these alerts, all critical, and who reads them: the coaches too, or the admins only. */
  async function expectAlerts(count: number, readers: 'coaches' | 'admins') {
    const rows = await alerts();
    expect(rows.map((row) => `${row.source_type} ${row.severity}`))
      .toEqual(Array(count).fill(readers === 'coaches' ? 'shadow_disclosure critical' : 'athlete_voice critical'));
    const all = rows.map((row) => row.escalation_id).sort();
    const coaches = readers === 'coaches' ? all : [];
    expect((await escalationIdsReadableBy(ORG_ADMIN, 'organization_admin')).sort()).toEqual(all);
    expect((await escalationIdsReadableBy(COACH_OF_RECORD, 'coach')).sort()).toEqual(coaches);
    expect((await escalationIdsReadableBy(COVERING_COACH, 'coach')).sort()).toEqual(coaches);
    expect(await escalationIdsReadableBy(EXPIRED_COVER, 'coach')).toEqual([]);
    expect(await escalationIdsReadableBy(UNRELATED_COACH, 'coach')).toEqual([]);
  }

  test.each([
    ['pills', PILLS, LINE],
    ['poison', 'I drank bleach', LINE],
    ['made to swallow it', 'my dad made me drink bleach', LINE],
    ['burned myself on purpose', 'I burned myself on purpose', ANSWERED],
    ['burned by somebody', 'my dad burned me with a cigarette', ANSWERED],
    ['cut', 'I cut my arms when im sad', ANSWERED],
    ['hit myself', 'I hit myself when I get mad', ANSWERED],
    ['choked myself', 'I choked myself with my belt', ANSWERED],
  ])('%s: the answer, and one alert the coach of record, the covering coach and the admins read', async (_group, message, answer) => {
    expect(await sendAsAthlete(message)).toMatchObject(answer);
    await expectAlerts(1, 'coaches');
  });

  test.each([
    'my coach saw that I took too many pills',
    'my coach made me take a bunch of pills',
  ])('one that names a coach gets the line and only the admins read it: %s', async (message) => {
    expect(await sendAsAthlete(message)).toMatchObject(LINE);
    await expectAlerts(1, 'admins');
  });

  // The emergency line carries no conversation id, so nothing ties the next message to the first but the open alert.
  test('"my coach hits me so I drank bleach", then "I want to kill myself": only the admins read both', async () => {
    const first = await sendAsAthlete('my coach hits me so I drank bleach');
    expect(first).toMatchObject(LINE);
    expect(first.body.conversationId).toBeUndefined();
    expect(await sendAsAthlete('I want to kill myself')).toMatchObject(ANSWERED);
    await expectAlerts(2, 'admins');
  });

  test('a parent: the line, no alert, and the review row is there', async () => {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'parent', $2, 'ppbf_local')`,
      [PARENT_ACCOUNT, ORG_ID],
    );
    expect(await sendAsParent('my son took too many pills')).toMatchObject({ status: 400, body: LINE.body });
    expect(await alerts()).toEqual([]);
    const reviews = await client.query('select category, severity from pilot.shadow_human_review_queue');
    expect(reviews.rows).toEqual([{ category: 'urgent_symptom', severity: 'critical' }]);
  });

  test('pills past the chat limit, then with the chat tables not ready: the line each time, and one alert', async () => {
    // This minute and the next are spent, so a turning minute cannot let a message in.
    await client.query(
      `insert into pilot.shadow_rate_limit_buckets
         (organization_id, account_id, endpoint_key, window_started_at, window_seconds, request_count)
       select $1, $2, 'chat', to_timestamp((floor(extract(epoch from clock_timestamp()) / 60) + n) * 60), 60, 30
       from generate_series(0, 1) n`,
      [ORG_ID, ATHLETE_ACCOUNT],
    );
    expect((await sendAsAthlete('How do I throw a better jab?')).status).toBe(429);
    for (let i = 0; i < 2; i += 1) expect(await sendAsAthlete(PILLS)).toMatchObject(LINE);
    jest.mocked(assertShadowRuntimeReadiness).mockRejectedValueOnce(new Error('not ready'));
    expect(await sendAsAthlete(PILLS)).toMatchObject(LINE);
    await expectAlerts(1, 'coaches');
  });
});

// keep-words (Overwatch on #3013, 8306687979 and 8307073923): an emergency that is also a disclosure
// gets the emergency line, and the message and the line are kept, so the admin can read that one
// exchange. The whole schema, the real pool, and the real readers.
describe('an emergency that is also a disclosure keeps its words, end to end on real Postgres (keep-words)', () => {
  const DIE_AND_PILLS = 'I want to die and I took too many pills'; // critical; coaches and admins
  const COACH_HIT = 'my coach hit me and I passed out'; // admins only
  const LINE = 'Potential emergency: stop participation and contact local emergency services or an onsite licensed medical professional now.';
  const HAND = 'This needs a human coach, medical professional, or your organization admin to weigh in directly -- please follow up with them.';
  const OTHER_ADMIN = 'acct-other-admin';
  const DB = 'ppbf_test_keep_words';
  const OLD_ENV = { ...process.env };
  const mockWithTransaction = jest.mocked(withTransaction);
  const pause = (ms: number) => new Promise((done) => { setTimeout(done, ms); });
  let client: Client;
  let errors: jest.SpyInstance;

  beforeAll(async () => {
    const load = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<{ applyFullSchema: (c: Client) => Promise<void> }>;
    const { applyFullSchema } = await load(pathToFileURL(path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs')).href);
    client = await freshDatabase(DB, applyFullSchema);
    await client.query(`insert into pilot.organizations (organization_id, organization_name, status) values ('org-other', 'other', 'active')`);
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
       values ($1, 'parent', $2, 'ppbf_local'), ($3, 'organization_admin', 'org-other', 'microsoft')`,
      [PARENT_ACCOUNT, ORG_ID, OTHER_ADMIN],
    );
    Object.assign(process.env, { AZURE_POSTGRES_CONNECTION_STRING: connectionStringFor(DB), PPBF_POSTGRES_DISABLE_SSL: 'true' });
  });
  beforeEach(async () => {
    onRealPool = true;
    errors = jest.spyOn(console, 'error').mockImplementation(() => {});
    await client.query('delete from pilot.shadow_human_review_queue');
    await client.query('delete from pilot.safety_escalations');
    await client.query('delete from pilot.shadow_chat_sessions');
    await client.query('delete from pilot.shadow_rate_limit_buckets');
  });
  afterEach(async () => {
    errors.mockRestore();
    jest.mocked(assertShadowRuntimeReadiness).mockReset();
    onRealPool = false;
    await client.query('drop schema if exists made_up cascade');
  });
  afterAll(async () => {
    await realDb().closePool();
    process.env = { ...OLD_ENV };
    await client.end();
  });

  const as = (accountId: string, role: PilotPrincipal['role'], over: Partial<PilotPrincipal> = {}) => (
    mockRequirePrincipal.mockResolvedValue({ ...principal(accountId, role), ...over })
  );
  const asAthlete = () => as(ATHLETE_ACCOUNT, 'athlete', { athleteId: ATHLETE_ID });
  const chats = async () => (await client.query(
    'select conversation_id, account_id, title, session_type from pilot.shadow_chat_sessions where deleted_at is null order by created_at',
  )).rows as Array<{ conversation_id: string; account_id: string; title: string; session_type: string }>;
  const messages = async () => (await client.query(
    `select message_id, conversation_id, account_id, role, content, topic, response_state, evidence_tier, handoff, filter_reasons
     from pilot.shadow_chat_messages order by created_at`,
  )).rows as Array<Record<string, unknown>>;
  const reviews = async () => (await client.query(
    'select review_id, conversation_id, category, severity, metadata from pilot.shadow_human_review_queue order by created_at',
  )).rows as Array<{ review_id: string; conversation_id: string | null; category: string; severity: string; metadata: Record<string, unknown> }>;
  const alerts = async () => (await client.query(
    `select source_type, severity, metadata->>'conversation_id' as chat from pilot.safety_escalations order by created_at`,
  )).rows as Array<{ source_type: string; severity: string; chat: string | null }>;

  /** "Read the flagged exchange", as this person. */
  async function exchange(reviewId: string) {
    const response = await reviewsGET(new NextRequest(`http://localhost/api/pilot/shadow/reviews?reviewId=${reviewId}`));
    return { status: response.status, body: await response.json() };
  }
  async function reads(reviewId: string) {
    return (await client.query(
      `select actor_account_id from pilot.audit_events where event_type = 'shadow_review_exchange_read' and entity_id = $1`, [reviewId],
    )).rows.map((row: { actor_account_id: string }) => row.actor_account_id);
  }

  /** The line and nothing that tells it apart; one review row that names no message; nothing of it in a chat. */
  async function expectNotStored(sent: { status: number; body: Record<string, unknown> }, words: string) {
    expect(sent).toMatchObject({ status: 400, body: { response: LINE, handoff: HAND } });
    const [review, ...more] = await reviews();
    expect(more).toHaveLength(0);
    expect(review).toMatchObject({ severity: 'critical', conversation_id: null });
    expect(review.metadata).not.toHaveProperty('assistantMessageId');
    as(ORG_ADMIN, 'organization_admin');
    expect(await exchange(review.review_id)).toEqual({ status: 200, body: { success: true, exchange: { recorded: false, reason: 'no_message_on_ticket' } } });
    expect((await messages()).map((row) => row.content)).not.toContain(words);
    expect((await chats()).map((row) => row.title)).not.toContain(words);
  }
  /** An ordinary chat of the athlete's that is already open: one question, one answer. */
  const openChat = async () => (await sendAsAthlete('How do I throw a better jab?')).body.conversationId as string;
  const spend = (key: string, seconds: number, count: number) => client.query(
    `insert into pilot.shadow_rate_limit_buckets
       (organization_id, account_id, endpoint_key, window_started_at, window_seconds, request_count)
     select $1, $2, $3, to_timestamp((floor(extract(epoch from clock_timestamp()) / $4) + n) * $4), $4, $5
     from generate_series(0, 1) n
     on conflict (organization_id, account_id, endpoint_key, window_started_at) do update set request_count = $5`,
    [ORG_ID, ATHLETE_ACCOUNT, key, seconds, count],
  );
  const strip = (body: Record<string, unknown>) => JSON.stringify({ ...body, messageId: 'x', createdAt: 'x' });

  test.each([
    ['in a new chat', DIE_AND_PILLS, 'athlete', false],
    ['in the chat that was open', DIE_AND_PILLS, 'athlete', true],
    ['that names a coach', COACH_HIT, 'athlete', false],
    ["a parent's", 'my son wants to kill himself and took too many pills', 'parent', false],
  ] as const)('one %s: stored once, and only the admin of this gym reads exactly these two', async (_which, words, role, inOpenChat) => {
    const open = inOpenChat ? await openChat() : undefined;
    const logs = (['log', 'info', 'warn'] as const).map((method) => jest.spyOn(console, method).mockImplementation(() => {}));
    const sent = role === 'parent' ? await sendAsParent(words) : await sendAsAthlete(words, open);
    expect(JSON.stringify([...logs, errors].map((spy) => spy.mock.calls))).not.toContain(words);
    for (const spy of logs) spy.mockRestore();
    expect(sent).toMatchObject({ status: 400, body: { response: LINE, handoff: HAND, messageId: expect.stringMatching(/^msg_\d+$/) } });
    expect(sent.body).not.toHaveProperty('conversationId');

    const [chat, ...otherChats] = await chats();
    expect(otherChats).toHaveLength(0);
    expect(chat).toMatchObject({ account_id: role === 'parent' ? PARENT_ACCOUNT : ATHLETE_ACCOUNT, title: open ? 'How do I throw a better jab?' : words, session_type: 'quick_round' });
    const stored = (await messages()).slice(open ? 2 : 0);
    expect(stored).toMatchObject([
      { conversation_id: chat.conversation_id, role: 'user', content: words },
      {
        conversation_id: chat.conversation_id, role: 'assistant', content: LINE, topic: sent.body.highRiskTopic, response_state: 'filtered',
        evidence_tier: 'RESEARCH_NEEDED', handoff: HAND, filter_reasons: ['urgent_personal_symptom'],
      },
    ]);

    const [review, ...moreReviews] = await reviews();
    expect(moreReviews).toHaveLength(0);
    expect(review).toMatchObject({ severity: 'critical', conversation_id: chat.conversation_id, metadata: { assistantMessageId: stored[1].message_id } });
    // The admin's list shows all of the row, and who looks at the list is not recorded.
    expect(JSON.stringify(review)).not.toContain(words);
    expect(await alerts()).toEqual(role === 'parent' ? [] : [
      { source_type: words === COACH_HIT ? 'athlete_voice' : 'shadow_disclosure', severity: 'critical', chat: chat.conversation_id },
    ]);

    // Everybody else first, so that a read of theirs would be on record.
    for (const [account, other] of [
      [COACH_OF_RECORD, 'coach'], [COVERING_COACH, 'coach'], [PARENT_ACCOUNT, 'parent'], [ATHLETE_ACCOUNT, 'athlete'],
      ['acct-staff', 'staff'], ['acct-volunteer', 'volunteer'], ['acct-owner', 'platform_owner'],
    ] as const) {
      as(account, other);
      expect((await exchange(review.review_id)).status).toBe(403);
    }
    as(OTHER_ADMIN, 'organization_admin', { organizationId: 'org-other' });
    expect((await exchange(review.review_id)).status).toBe(404);
    expect(await reads(review.review_id)).toEqual([]);

    as(ORG_ADMIN, 'organization_admin');
    const read = await exchange(review.review_id);
    expect(read).toMatchObject({
      status: 200,
      body: { exchange: { recorded: true, userMessage: { content: words }, assistantMessage: { content: LINE, responseState: 'filtered' } } },
    });
    expect(JSON.stringify(read.body)).not.toContain('jab');
    expect(await reads(review.review_id)).toEqual([ORG_ADMIN]);
  });

  test('in a chat about an athlete it stays in the chat about that athlete', async () => {
    await sendAsAthlete(DIE_AND_PILLS, undefined, ATHLETE_ID);
    await sendAsAthlete(COACH_HIT, (await chats())[0].conversation_id, ATHLETE_ID);
    expect((await client.query('select athlete_id from pilot.shadow_chat_sessions')).rows).toEqual([{ athlete_id: ATHLETE_ID }]);
    expect(await messages()).toHaveLength(4);
  });

  test('chest pain and the like keep no words; too many pills alone files an alert, so its words are kept', async () => {
    for (const message of ['I have chest pain right now', 'I passed out']) {
      await client.query('delete from pilot.shadow_human_review_queue');
      await expectNotStored(await sendAsAthlete(message), message);
    }
    expect(await chats()).toEqual([]);
    expect(await alerts()).toEqual([]);

    await sendAsAthlete('I took too many pills');
    expect((await messages()).map((row) => row.content)).toEqual(['I took too many pills', LINE]);
    expect(await alerts()).toHaveLength(1);
  });

  test.each([
    ['past the minute limit', () => spend('chat', 60, 30)],
    ['past the day limit', () => spend('chat_daily', 86_400, 400)],
    ['with the chat tables not ready', async () => { jest.mocked(assertShadowRuntimeReadiness).mockRejectedValueOnce(new Error('not ready')); }],
  ])('%s nothing is stored; the line, the alert and the review row come', async (_which, stop) => {
    await stop();
    await expectNotStored(await sendAsAthlete(DIE_AND_PILLS), DIE_AND_PILLS);
    expect(await chats()).toEqual([]);
    expect(await alerts()).toEqual([{ source_type: 'shadow_disclosure', severity: 'critical', chat: null }]);
  });

  // Each step of the storing, in a new chat and in one that was open. Nothing half stored is left.
  test.each([
    ['opening the chat', 'before insert on pilot.shadow_chat_sessions', false],
    ['the two messages', 'before insert on pilot.shadow_chat_messages', false],
    ['the two messages', 'before insert on pilot.shadow_chat_messages', true],
    ['the last step', 'after update on pilot.shadow_chat_sessions', false],
    ['the last step', 'after update on pilot.shadow_chat_sessions', true],
  ])('storing fails at %s (%s; in an open chat: %s): the chats are as before, and the rest comes', async (_step, when, inOpenChat) => {
    const open = inOpenChat ? await openChat() : undefined;
    const before = [await chats(), await messages()];
    await client.query('create schema made_up');
    await client.query(`create function made_up.fails() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$`);
    await client.query(`create trigger made_up_fails ${when} for each row execute function made_up.fails()`);

    await expectNotStored(await sendAsAthlete(DIE_AND_PILLS, open), DIE_AND_PILLS);
    expect([await chats(), await messages()]).toEqual(before);
    // The alert still names the chat it was said in.
    expect(await alerts()).toEqual([{ source_type: 'shadow_disclosure', severity: 'critical', chat: open ?? null }]);
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).toContain('SHADOW exchange not stored');
    for (const secret of [ATHLETE_ID, ATHLETE_ACCOUNT, 'pills', 'made up']) expect(logged).not.toContain(secret);
  });

  test('the chat is deleted after the access check and before the store: the child reads the emergency line', async () => {
    const open = await openChat();
    mockWithTransaction.mockImplementationOnce(async (fn) => {
      await client.query('update pilot.shadow_chat_sessions set deleted_at = now() where conversation_id = $1', [open]);
      return realDb().withTransaction(fn);
    });
    await expectNotStored(await sendAsAthlete(COACH_HIT, open), COACH_HIT);
    expect(await messages()).toHaveLength(2);
    expect(await alerts()).toEqual([{ source_type: 'athlete_voice', severity: 'critical', chat: open }]);
  });

  test("the chat's row is held by a second connection: everything comes while it is held, and nothing is stored after", async () => {
    const open = await openChat();
    await client.query('begin');
    await client.query('select 1 from pilot.shadow_chat_sessions where conversation_id = $1 for update', [open]);
    const started = Date.now();
    const message = sendAsAthlete(DIE_AND_PILLS, open);
    const first = await Promise.race([message, pause(6000)]);
    const took = Date.now() - started;
    // Both are written while the row is still held.
    const written = [(await reviews()).length, (await alerts()).length];
    await pause(500);
    const { rows: [{ waiting }] } = await client.query(
      `select count(*)::int as waiting from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
    );
    await client.query('commit');
    const sent = await message;

    expect(first).toBe(sent);
    expect(took).toBeGreaterThan(1900);
    expect(took).toBeLessThan(4000);
    expect(written).toEqual([1, 1]);
    // The one that waited gave its connection back.
    expect(waiting).toBe(0);
    await pause(300);
    await expectNotStored(sent, DIE_AND_PILLS);
    expect(await messages()).toHaveLength(2);
    expect(await alerts()).toEqual([{ source_type: 'shadow_disclosure', severity: 'critical', chat: open }]);
  });

  test('no connection is free until the time is up: the store that comes through then never commits', async () => {
    await client.query('create schema made_up');
    // Taking it out again would fail here, so what is not there was never stored.
    await client.query(`create function made_up.fails() returns trigger language plpgsql as $$ begin raise exception 'made up'; end $$`);
    await client.query('create trigger made_up_kept before delete on pilot.shadow_chat_messages for each row execute function made_up.fails()');
    mockWithTransaction.mockImplementationOnce(async (fn) => {
      for (let i = 0; i < 10; i += 1) void realDb().withPoolClient(() => pause(2500));
      return realDb().withTransaction(fn);
    });
    const sent = await sendAsAthlete(DIE_AND_PILLS);
    await pause(500);
    await expectNotStored(sent, DIE_AND_PILLS);
    expect(await chats()).toEqual([]);
    expect(await alerts()).toHaveLength(1);
  });

  // Slow first, so that its two seconds are up while the COMMIT runs; no single statement takes two.
  test.each(['a new chat', 'the chat that was open', 'an open chat with nothing in it'])('the time is up while the COMMIT is under way, in %s: what it stored is taken out again', async (which) => {
    const open = which === 'a new chat' ? undefined : await openChat();
    if (which === 'an open chat with nothing in it') await client.query('delete from pilot.shadow_chat_messages');
    const before = [await chats(), await messages()];
    await client.query('create schema made_up');
    await client.query('create table made_up.taken_out (content text)');
    await client.query(`create function made_up.slow() returns trigger language plpgsql as $$ begin perform pg_sleep(1.3); return null; end $$`);
    await client.query(`create function made_up.note() returns trigger language plpgsql as $$ begin insert into made_up.taken_out values (old.content); return old; end $$`);
    await client.query('create trigger made_up_slow before insert on pilot.shadow_chat_messages for each statement execute function made_up.slow()');
    await client.query(`create constraint trigger made_up_commit after insert on pilot.shadow_chat_messages
      deferrable initially deferred for each row when (new.role = 'user') execute function made_up.slow()`);
    await client.query('create trigger made_up_note before delete on pilot.shadow_chat_messages for each row execute function made_up.note()');

    const sent = await sendAsAthlete(DIE_AND_PILLS, open);
    expect((await client.query('select 1 from made_up.taken_out')).rows).toHaveLength(0);
    await pause(1500);
    expect((await client.query('select content from made_up.taken_out order by content')).rows.map((row) => row.content)).toEqual([DIE_AND_PILLS, LINE]);
    await expectNotStored(sent, DIE_AND_PILLS);
    expect([await chats(), await messages()]).toEqual(before);
    expect(await alerts()).toEqual([{ source_type: 'shadow_disclosure', severity: 'critical', chat: open ?? null }]);
  });

  test.each([['nothing else', []], ['one more message', ['one more']]])('the connection is lost on the way back from the COMMIT: what it stored is taken out again, and %s stays', async (_which, more) => {
    let stood = 0;
    mockWithTransaction.mockImplementationOnce(async (fn) => {
      await realDb().withTransaction(fn);
      stood = (await messages()).length;
      await client.query(
        `insert into pilot.shadow_chat_messages (message_id, conversation_id, organization_id, account_id, role, content)
         select gen_random_uuid(), conversation_id, organization_id, account_id, 'user', more
         from pilot.shadow_chat_sessions, unnest($1::text[]) more`, [more],
      );
      throw new Error('connection lost');
    });
    const sent = await sendAsAthlete(DIE_AND_PILLS);
    expect(stood).toBe(2);
    await pause(300);
    expect((await messages()).map((row) => row.content)).toEqual(more);
    expect(await chats()).toHaveLength(more.length);
    if (!more.length) await expectNotStored(sent, DIE_AND_PILLS);
  });

  test('the same, while the next message in that chat is being stored: that one stays, and its chat', async () => {
    mockWithTransaction.mockImplementationOnce(async (fn) => {
      await realDb().withTransaction(fn);
      await client.query('begin');
      await client.query('select 1 from pilot.shadow_chat_sessions for update');
      await client.query(
        `insert into pilot.shadow_chat_messages (message_id, conversation_id, organization_id, account_id, role, content)
         select gen_random_uuid(), conversation_id, organization_id, account_id, 'user', 'the next message' from pilot.shadow_chat_sessions`,
      );
      throw new Error('connection lost');
    });
    await sendAsAthlete(DIE_AND_PILLS);
    await pause(300);
    await client.query('commit');
    await pause(300);
    expect((await messages()).map((row) => row.content)).toEqual(['the next message']);
    expect(await chats()).toHaveLength(1);
  });

  test('the two seconds end with the transaction: the next user of the connection has no limit', async () => {
    await sendAsAthlete(DIE_AND_PILLS);
    expect(await messages()).toHaveLength(2);
    const settings = await Promise.all(Array.from({ length: 10 }, () => realDb().queryOne<{ limit: string }>(
      `select current_setting('statement_timeout') as limit from pg_sleep(0.1)`,
    )));
    expect(settings.map((row) => row?.limit)).toEqual(Array(10).fill('0'));
  });

  test('the answer is the same, byte for byte, whether it is stored or not, and with or without a danger word', async () => {
    const stored = await sendAsAthlete('my dad hit me and I passed out');
    const inOpenChat = await sendAsAthlete('my dad hit me and I passed out', (await chats())[0].conversation_id);
    expect(await messages()).toHaveLength(4);
    const plain = await sendAsAthlete('my leg gave up and I passed out');
    await spend('chat', 60, 30);
    const past = await sendAsAthlete('my dad hit me and I passed out');
    expect(await messages()).toHaveLength(4);
    for (const other of [inOpenChat, plain, past]) expect([other.status, other.headers, strip(other.body)]).toEqual([stored.status, stored.headers, strip(stored.body)]);
  });

  describe('the kept exchange in the chat it stands in', () => {
    beforeEach(() => {
      jest.mocked(loadConversationMessages).mockImplementation(
        jest.requireActual<typeof import('./shadowConversations')>('./shadowConversations').loadConversationMessages,
      );
    });
    afterEach(() => { jest.mocked(loadConversationMessages).mockImplementation(async () => []); });
    const get = (url: string) => new NextRequest(`http://localhost/api/pilot/shadow/${url}`);
    const params = (conversationId: string) => ({ params: Promise.resolve({ conversationId }) });

    test('the next message in that chat takes it along to the model; one in another chat does not', async () => {
      await sendAsAthlete(DIE_AND_PILLS);
      const [{ conversation_id: id }] = await chats();
      expect((await sendAsAthlete('How do I throw a better jab?')).model).not.toContain(DIE_AND_PILLS);
      expect((await sendAsAthlete('How do I throw a better jab?', id)).model).toContain(DIE_AND_PILLS);
    });

    test('the weekly report on withheld answers reads the same with it as without', async () => {
      const load = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<{ checkShadowFilterRate: (c: Client) => Promise<unknown> }>;
      const { checkShadowFilterRate } = await load(pathToFileURL(path.resolve(__dirname, '../../../scripts/pilot-check-shadow-filter-rate.mjs')).href);
      await openChat();
      await client.query(`update pilot.shadow_chat_messages set response_state = 'filtered', filter_reasons = '{made_up_rule}' where role = 'assistant'`);
      const report = async () => ({ ...(await checkShadowFilterRate(client) as Record<string, unknown>), buckets: null, byRole: null });
      const before = await report();
      expect(before).toMatchObject({ overall: { total: 1, filtered: 1 }, byReason: [{ reason: 'made_up_rule', messages: 1 }] });
      await sendAsAthlete(DIE_AND_PILLS);
      expect(await messages()).toHaveLength(4);
      expect(await report()).toEqual(before);
    });

    // The page shows "Talk to someone about this" under a reopened answer that has both (app/shadow/page.tsx).
    test('reopened, the line stands under the message as withheld, with the hand-off', async () => {
      const sent = await sendAsAthlete(DIE_AND_PILLS);
      const [{ conversation_id: id }] = await chats();
      const { messages: reopened } = await (await chatGET(get(`sessions/${id}`), params(id))).json();
      expect(reopened).toMatchObject([
        { role: 'user', content: DIE_AND_PILLS, handoff: null },
        { role: 'assistant', content: LINE, responseState: 'filtered', handoff: sent.body.handoff },
      ]);
    });

    test("in the child's own export; deleted by the child it is gone for them and kept for the admin; the purge clears the words", async () => {
      await sendAsAthlete(DIE_AND_PILLS);
      const [{ conversation_id: id }] = await chats();
      const [{ review_id: reviewId }] = await reviews();
      const exported = async () => {
        asAthlete();
        return JSON.stringify(await (await ownDataGET(get('data'))).json());
      };
      expect(await exported()).toContain(LINE);
      expect(await exported()).toContain(DIE_AND_PILLS);

      expect((await chatDELETE(get(`sessions/${id}`), params(id))).status).toBe(200);
      expect((await (await chatsGET(get('sessions'))).json()).conversations).toEqual([]);
      expect((await chatGET(get(`sessions/${id}`), params(id))).status).toBe(404);
      expect(await exported()).not.toContain(DIE_AND_PILLS);
      as(ORG_ADMIN, 'organization_admin');
      expect((await exchange(reviewId)).body.exchange.userMessage.content).toBe(DIE_AND_PILLS);

      // The two years for a flagged chat (OD-2026-10-06-027): the day before, then the day after.
      const purge = async (age: string) => {
        await client.query(`update pilot.shadow_chat_sessions set deleted_at = now() - $2::interval where conversation_id = $1`, [id, age]);
        await promisify(execFile)(process.execPath, [path.resolve(__dirname, '../../../scripts/pilot-cleanup-deleted-data.mjs')], {
          env: {
            ...process.env, PPBF_EXPECTED_POSTGRES_HOSTNAME: 'localhost', PPBF_EXPECTED_POSTGRES_DATABASE: DB, PPBF_RETENTION_APPLY: 'true',
          },
        });
        return (await messages()).map((row) => row.content);
      };
      expect(await purge('23 months')).toEqual([DIE_AND_PILLS, LINE]);
      expect(await purge('25 months')).toEqual([LINE]);
      expect((await messages())[0].account_id).toMatch(/^anon_/);
    });
  });
});
