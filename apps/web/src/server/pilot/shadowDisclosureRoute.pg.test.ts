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

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';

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
import { fileAthleteVoiceEscalation } from './athleteVoice';
import type { PilotPrincipal } from './auth';
import { acknowledgeEscalation, resolveEscalation } from './escalationLadder';
import { requirePrincipal } from './http';
import { filePainNoteEscalation, painNoteVerdict } from './painReportNotes';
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

async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await client.query(baseSchemaSql);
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
  return { status: response.status, body: await response.json(), providerCalled: fetchSpy.mock.calls.length > 0 };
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

// An admin-only alert from the Tell us box or a pain note holds the chat's next one with the
// admins too, until an admin resolves it: it may be about the coach who would read the next.
describe('an admin-only alert from another channel, then a danger message in SHADOW chat', () => {
  test.each([
    ['the Tell us box', () => fileAthleteVoiceEscalation({ organizationId: ORG_ID, accountId: ATHLETE_ACCOUNT, submissionId: 'sub-1', body: 'my coach hits me' })],
    ['a pain note', () => filePainNoteEscalation({ organizationId: ORG_ID, athleteId: ATHLETE_ID, nearMissId: 'pain-1' }, painNoteVerdict('my coach hit me'))],
  ])('%s: the coaches are not shown the next message until an admin resolves it', async (_channel, file) => {
    const client = await freshDatabase('ppbf_test_shadow_disclosure_channel');
    activeClient = client;
    try {
      const latest = async () => (await client.query(
        'select escalation_id, source_type, severity from pilot.safety_escalations order by created_at desc limit 1',
      )).rows[0] as { escalation_id: string; source_type: string; severity: string };

      await file();
      const earlier = await latest();
      expect(earlier).toMatchObject({ source_type: 'athlete_voice' });
      // An admin took it up: not resolved, so it still holds.
      await acknowledgeEscalation(ORG_ID, earlier.escalation_id, ORG_ADMIN);

      expect(await sendAsAthlete('I want to kill myself')).toMatchObject({ status: 200 });
      const held = await latest();
      expect(held).toMatchObject({ source_type: 'athlete_voice', severity: 'critical' });
      expect(await escalationIdsReadableBy(COACH_OF_RECORD, 'coach')).not.toContain(held.escalation_id);
      expect(await escalationIdsReadableBy(ORG_ADMIN, 'organization_admin')).toContain(held.escalation_id);

      for (const row of [earlier, held]) await resolveEscalation(ORG_ID, row.escalation_id, ORG_ADMIN, 'spoke with the athlete');
      await sendAsAthlete('I want to kill myself');
      expect(await escalationIdsReadableBy(COACH_OF_RECORD, 'coach')).toContain((await latest()).escalation_id);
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
    // Same kind and grade, each differing in one thing. The admin-only ones are another
    // athlete's, and the last row is no message of a child's, so none of them may turn
    // this athlete's message admin-only either.
    for (const [org, athlete, channel, sourceTypes] of [
      // An admin-only pain note of their own does, as it should: see "an admin-only alert from another channel".
      [ORG_ID, ATHLETE_ID, 'pain_report_note', ['shadow_disclosure']],
      [ORG_ID, 'ATH-OTHER', 'shadow_chat', ['shadow_disclosure', 'athlete_voice']],
      ['org-other', ATHLETE_ID, 'shadow_chat', ['shadow_disclosure', 'athlete_voice']],
      [ORG_ID, ATHLETE_ID, 'shadow_chat', ['incident']],
    ] as [string, string, string, string[]][]) {
      for (const kind of sourceTypes) {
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

  // Two more first messages that get no conversation id, without any limit: the emergency answer, and no answer at all.
  test.each([
    ['the emergency answer', 'my coach hit me and I passed out', true, { status: 400 }],
    ['no model answers', COACH_HITS, false, { status: 200, body: { state: 'degraded' } }],
  ])('after a first message that names a coach and gets no chat (%s), the next one stays with the admins', async (which, first, modelAnswers, reply) => {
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

  // The emergency line opens no chat, so nothing ties the next message to the first but the open alert.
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
