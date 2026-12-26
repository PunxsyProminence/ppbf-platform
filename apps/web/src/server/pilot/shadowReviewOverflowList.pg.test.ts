// Real PostgreSQL test for Overflow B's server half (OD-2026-12-20-002, Jason: "b"): rows past
// the hourly human-review allowance are written to the queue with review_allowance = 'overflow'
// and read back as a separate staff list.
//
// What needs a real database to prove: that queueHumanReview stores the list it was given (and
// the normal list when it names none, through the column's default); that the reviews route's
// two lists never show each other's rows or another organization's; that paging walks every row
// exactly once in triage order even when rows share a severity and a created_at to the
// microsecond; that a cursor outside the caller's organization is refused; and that an overflow
// row opens the same one-exchange view and takes the same triage actions. Drives the real route
// handlers and the real shadowConversations module against a disposable embedded Postgres built
// from the full schema. It never connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

let activeClient: Client | null = null;
// Run after each statement the code under test sends inside withTransaction, so a test can land a
// second connection's write between two of its reads.
let mockAfterTransactionQuery: ((text: string) => Promise<void>) | null = null;

jest.mock('./db', () => ({
  ...jest.requireActual('./db'),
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
      const result = await fn({
        query: async (text: string, values: unknown[]) => {
          const answer = await client.query(text, values);
          if (mockAfterTransactionQuery) await mockAfterTransactionQuery(text);
          return answer;
        },
      });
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

import { NextRequest } from 'next/server';

import { GET, PATCH } from '@/app/api/pilot/shadow/reviews/route';
import { requirePrincipal } from './http';
import { queueHumanReview, SHADOW_REVIEW_PAGE_SIZE } from './shadowConversations';

jest.setTimeout(300_000);
const STARTUP_TIMEOUT_MS = 300_000;

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-shadow-review-overflow-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const ORG_A = 'org-overflow-a';
const ORG_B = 'org-overflow-b';
const MEMBER_A = 'acct-overflow-member-a';
const MEMBER_B = 'acct-overflow-member-b';
const ADMIN_A = 'acct-overflow-admin-a';
const ADMIN_B = 'acct-overflow-admin-b';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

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
      if (address === null || typeof address === 'string') {
        reject(new Error('Could not determine a free port'));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  for (const [org, member, admin] of [[ORG_A, MEMBER_A, ADMIN_A], [ORG_B, MEMBER_B, ADMIN_B]]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [org],
    );
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
       values ($1, 'parent', $3, 'microsoft'), ($2, 'organization_admin', $3, 'microsoft')`,
      [member, admin, org],
    );
  }
  activeClient = client;
  return client;
}

function signIn(accountId: string, organizationId: string, role = 'organization_admin') {
  jest.mocked(requirePrincipal).mockResolvedValue({
    accountId,
    role,
    organizationId,
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
  } as never);
}

async function list(query: string): Promise<{ status: number; body: { reviews?: Array<Record<string, unknown>>; nextCursor?: string | null; error?: string } }> {
  const response = await GET(new NextRequest(`https://example.test/api/pilot/shadow/reviews${query}`));
  return { status: response.status, body: await response.json() };
}

const ids = (rows: Array<Record<string, unknown>> | undefined) => (rows ?? []).map((row) => row.review_id as string);

function ticket(organizationId: string, accountId: string, summary: string, overrides: Record<string, unknown> = {}) {
  return {
    organizationId,
    accountId,
    category: 'safeguarding_disclosure',
    severity: 'high' as const,
    summary,
    metadata: {},
    ...overrides,
  };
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
    }, STARTUP_TIMEOUT_MS);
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
}, STARTUP_TIMEOUT_MS + 30_000);

afterEach(async () => {
  if (activeClient) await activeClient.end();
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

describe('Overflow B: the overflow write and the two staff lists (OD-2026-12-20-002)', () => {
  test('queueHumanReview stores the list it was given, and the normal list when it names none', async () => {
    const client = await freshDatabase('overflow_write');
    const normal = await queueHumanReview(ticket(ORG_A, MEMBER_A, 'normal'));
    const overflow = await queueHumanReview({ ...ticket(ORG_A, MEMBER_A, 'overflow'), reviewAllowance: 'overflow' });

    const rows = await client.query(
      'select review_id, review_allowance, status from pilot.shadow_human_review_queue order by summary',
    );
    expect(rows.rows).toEqual([
      { review_id: normal, review_allowance: 'within', status: 'open' },
      { review_id: overflow, review_allowance: 'overflow', status: 'open' },
    ]);
  });

  test('an overflow row whose chat was cleared in between is kept without the chat, still on the Overflow list', async () => {
    const client = await freshDatabase('overflow_cleared_chat');
    const reviewId = await queueHumanReview({
      ...ticket(ORG_A, MEMBER_A, 'cleared'),
      conversationId: '00000000-0000-4000-8000-00000000c1ea',
      reviewAllowance: 'overflow',
    });

    const row = await client.query(
      'select conversation_id, review_allowance from pilot.shadow_human_review_queue where review_id = $1',
      [reviewId],
    );
    expect(row.rows).toEqual([{ conversation_id: null, review_allowance: 'overflow' }]);
  });

  test('each list shows only its own rows, of the caller\'s own organization, with the same status filter', async () => {
    await freshDatabase('overflow_lists');
    const normalA = await queueHumanReview(ticket(ORG_A, MEMBER_A, 'normal A'));
    const overflowA = await queueHumanReview({ ...ticket(ORG_A, MEMBER_A, 'overflow A'), reviewAllowance: 'overflow' });
    const overflowB = await queueHumanReview({ ...ticket(ORG_B, MEMBER_B, 'overflow B'), reviewAllowance: 'overflow' });
    await queueHumanReview(ticket(ORG_B, MEMBER_B, 'normal B'));

    signIn(ADMIN_A, ORG_A);
    expect(ids((await list('?status=open')).body.reviews)).toEqual([normalA]);
    expect(ids((await list('?status=open&list=review')).body.reviews)).toEqual([normalA]);
    expect(ids((await list('?list=overflow')).body.reviews)).toEqual([overflowA]);
    // A caller-supplied organization is ignored: still org A's rows.
    expect(ids((await list(`?list=overflow&organization_id=${ORG_B}`)).body.reviews)).toEqual([overflowA]);
    expect(ids((await list('?list=overflow&status=resolved')).body.reviews)).toEqual([]);

    signIn(ADMIN_B, ORG_B);
    expect(ids((await list('?list=overflow')).body.reviews)).toEqual([overflowB]);
  });

  test('an overflow row stays open until a person handles it, with the same triage actions', async () => {
    await freshDatabase('overflow_triage');
    const reviewId = await queueHumanReview({ ...ticket(ORG_A, MEMBER_A, 'to handle'), reviewAllowance: 'overflow' });
    signIn(ADMIN_A, ORG_A);

    const patch = (status: string) => PATCH(new NextRequest('https://example.test/api/pilot/shadow/reviews', {
      method: 'PATCH',
      body: JSON.stringify({ reviewId, status }),
    }));

    expect((await patch('in_review')).status).toBe(200);
    expect(ids((await list('?list=overflow&status=in_review')).body.reviews)).toEqual([reviewId]);
    expect(ids((await list('?list=overflow')).body.reviews)).toEqual([]);

    expect((await patch('resolved')).status).toBe(200);
    const resolved = (await list('?list=overflow&status=resolved')).body.reviews ?? [];
    expect(ids(resolved)).toEqual([reviewId]);
    // Touched, and by whom in role only: the response carries no account id (in this app, the login).
    expect(resolved[0]).toEqual(expect.objectContaining({ reviewed: true, reviewer_role: 'organization_admin' }));
    expect(resolved[0]).not.toHaveProperty('reviewed_by');
    expect(resolved[0]).not.toHaveProperty('account_id');
    expect(JSON.stringify(resolved)).not.toContain(ADMIN_A);
    expect(JSON.stringify(resolved)).not.toContain(MEMBER_A);
    // Handling it does not move it onto the normal list.
    expect(ids((await list('?status=resolved')).body.reviews)).toEqual([]);

    // Another organization's admin cannot touch it.
    signIn(ADMIN_B, ORG_B);
    expect((await patch('dismissed')).status).toBe(404);
  });

  test('an overflow row opens the same one-exchange view, and the read is recorded', async () => {
    const client = await freshDatabase('overflow_exchange');
    const conversationId = '00000000-0000-4000-8000-00000000c0de';
    const userMessageId = '00000000-0000-4000-8000-0000000000a5';
    const assistantMessageId = '00000000-0000-4000-8000-0000000000a6';
    await client.query(
      `insert into pilot.shadow_chat_sessions (conversation_id, organization_id, account_id, title)
       values ($1, $2, $3, 'chat')`,
      [conversationId, ORG_A, MEMBER_A],
    );
    await client.query(
      `insert into pilot.shadow_chat_messages (message_id, conversation_id, organization_id, account_id, role, content, response_state, created_at)
       values ($1, $3, $4, $5, 'user', 'the question', null, '2026-12-20 10:00:00.000001+00'),
              ($2, $3, $4, $5, 'assistant', 'the answer', 'ok', '2026-12-20 10:00:00.000002+00')`,
      [userMessageId, assistantMessageId, conversationId, ORG_A, MEMBER_A],
    );
    const reviewId = await queueHumanReview({
      ...ticket(ORG_A, MEMBER_A, 'with exchange', { metadata: { assistantMessageId } }),
      conversationId,
      reviewAllowance: 'overflow',
    });

    signIn(ADMIN_A, ORG_A);
    const response = await GET(new NextRequest(`https://example.test/api/pilot/shadow/reviews?reviewId=${reviewId}`));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.exchange).toEqual(expect.objectContaining({
      recorded: true,
      userMessage: expect.objectContaining({ content: 'the question' }),
      assistantMessage: expect.objectContaining({ content: 'the answer' }),
    }));
    const audit = await client.query(
      `select actor_account_id, entity_id from pilot.audit_events where event_type = 'shadow_review_exchange_read'`,
    );
    expect(audit.rows).toEqual([{ actor_account_id: ADMIN_A, entity_id: reviewId }]);
  });

  test('paging walks every row exactly once, in triage order, through ties to the microsecond', async () => {
    const client = await freshDatabase('overflow_paging');
    // 450 overflow rows: three severities, and only three distinct created_at values, so most rows
    // tie on both and only review_id orders them. Plus normal rows that must never appear.
    const severities = ['moderate', 'critical', 'high'] as const;
    const stamps = ['2026-12-20 10:00:00.000001+00', '2026-12-20 10:00:00.000002+00', '2026-12-20 09:59:59.999999+00'];
    for (let i = 0; i < 450; i += 1) {
      await client.query(
        `insert into pilot.shadow_human_review_queue
           (review_id, organization_id, account_id, category, severity, summary, review_allowance, created_at)
         values (gen_random_uuid(), $1, $2, 'c', $3, 's', 'overflow', $4)`,
        [ORG_A, MEMBER_A, severities[i % 3], stamps[(i * 7) % 3]],
      );
    }
    for (let i = 0; i < 5; i += 1) await queueHumanReview(ticket(ORG_A, MEMBER_A, `normal ${i}`));
    const expected = (await client.query(
      `select review_id from pilot.shadow_human_review_queue
        where organization_id = $1 and review_allowance = 'overflow'
        order by case severity when 'critical' then 0 when 'high' then 1 else 2 end, created_at, review_id`,
      [ORG_A],
    )).rows.map((row) => row.review_id as string);
    expect(expected).toHaveLength(450);

    signIn(ADMIN_A, ORG_A);
    const pages: string[][] = [];
    let cursor: string | null | undefined = null;
    do {
      const page = await list(`?list=overflow${cursor ? `&after=${cursor}` : ''}`);
      expect(page.status).toBe(200);
      pages.push(ids(page.body.reviews));
      cursor = page.body.nextCursor;
    } while (cursor && pages.length < 10);

    expect(pages.map((page) => page.length)).toEqual([SHADOW_REVIEW_PAGE_SIZE, SHADOW_REVIEW_PAGE_SIZE, 50]);
    expect(pages.flat()).toEqual(expected);

    // The normal list's first page is its own five rows, untouched by the overflow rows.
    expect((await list('')).body.reviews).toHaveLength(5);
  });

  test('a cursor that is not one of the caller\'s organization\'s rows is refused, not read as the end', async () => {
    await freshDatabase('overflow_cursor');
    await queueHumanReview({ ...ticket(ORG_A, MEMBER_A, 'a'), reviewAllowance: 'overflow' });
    const otherOrgRow = await queueHumanReview({ ...ticket(ORG_B, MEMBER_B, 'b'), reviewAllowance: 'overflow' });

    signIn(ADMIN_A, ORG_A);
    for (const after of [otherOrgRow, '00000000-0000-4000-8000-000000000000']) {
      const page = await list(`?list=overflow&after=${after}`);
      expect({ after, status: page.status, body: page.body })
        .toEqual({ after, status: 400, body: { error: 'Unsupported review cursor' } });
    }
  });
});

/**
 * U-14 (UI walk 2026-12-23): the list names each ticket's person, and whoever last touched it, by
 * the name the gym recorded and the role, resolved in the caller's own gym. Every name and login
 * here is synthetic.
 */
describe('U-14: who a ticket is about, by recorded name and role', () => {
  const ATHLETE = 'acct-names-athlete';
  const ATHLETE_ID = 'ath-names-1';
  const DELETED_ATHLETE = 'acct-names-deleted-athlete';
  const DELETED_ATHLETE_ID = 'ath-names-2';
  const COACH = 'acct-names-coach';
  const OTHER_GYM_TYPED = 'acct-names-other-gym-typed';
  const OTHER_GYM_GUARDIAN = 'acct-names-other-gym-guardian';
  const LOGIN_ONLY = 'acct-names-login-only';
  const REROLED = 'acct-names-reroled-guardian';
  const REROLED_CHILD_ID = 'ath-names-3';
  const DEPARTED = 'acct-names-departed-coach';
  const DELETED_GUARDIAN = 'acct-names-deleted-guardian';
  const DELETED_ADMIN = 'acct-names-deleted-admin';
  const LOGIN_SHAPED_COACH = 'acct-names-login-shaped-coach';
  const OWN_ID_COACH = 'acct-names-own-id-coach';
  const SEEDED_ACCOUNTS = [
    MEMBER_A, MEMBER_B, ADMIN_A, ADMIN_B, ATHLETE, DELETED_ATHLETE, COACH, OTHER_GYM_TYPED, OTHER_GYM_GUARDIAN,
    LOGIN_ONLY, REROLED, DEPARTED, DELETED_GUARDIAN, DELETED_ADMIN, LOGIN_SHAPED_COACH, OWN_ID_COACH,
  ];

  /** In this app an account id is the login address: no response text carries either. */
  function expectNoLoginOrAccountId(body: unknown): void {
    const text = JSON.stringify(body);
    expect(text).not.toContain('@example.test');
    for (const account of SEEDED_ACCOUNTS) expect(text).not.toContain(account);
  }

  async function seedPeople(client: Client): Promise<void> {
    await client.query(
      `insert into pilot.accounts (account_id, login_email, role, organization_id, auth_provider, athlete_id) values
         ($1, 'athlete.login@example.test', 'athlete', $7, 'microsoft', $8),
         ($2, 'gone.login@example.test', 'athlete', $7, 'microsoft', $9),
         ($3, 'coach.login@example.test', 'coach', $7, 'microsoft', null),
         ($4, 'typed.elsewhere@example.test', 'coach', $7, 'microsoft', null),
         ($5, 'guardian.elsewhere@example.test', 'parent', $7, 'microsoft', null),
         ($6, 'named.person@example.test', 'parent', $7, 'microsoft', null)`,
      [ATHLETE, DELETED_ATHLETE, COACH, OTHER_GYM_TYPED, OTHER_GYM_GUARDIAN, LOGIN_ONLY, ORG_A, ATHLETE_ID, DELETED_ATHLETE_ID],
    );
    // A guardian login that still holds the child's athlete_id (a login re-roled before the
    // re-invite cleared it); a coach who has left; a deleted guardian; a deleted admin.
    await client.query(
      `insert into pilot.accounts (account_id, login_email, role, organization_id, auth_provider, athlete_id, deleted_at) values
         ($1, 'reroled.login@example.test', 'parent', $5, 'microsoft', $6, null),
         ($2, 'departed.login@example.test', 'coach', $5, 'microsoft', null, null),
         ($3, 'deleted.guardian@example.test', 'parent', $5, 'microsoft', null, now()),
         ($4, 'deleted.admin@example.test', 'organization_admin', $5, 'microsoft', null, now())`,
      [REROLED, DEPARTED, DELETED_GUARDIAN, DELETED_ADMIN, ORG_A, REROLED_CHILD_ID],
    );
    await client.query(
      `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
         emergency_contact, active_flag, coach_id, created_at, updated_at, deleted_at) values
         ($1, $3, 'Sample Athlete', '2012-03-04', 'fly', 'active', 'contact', true, $5, now(), now(), null),
         ($1, $4, 'Withdrawn Athlete', '2011-03-04', 'fly', 'active', 'contact', true, $5, now(), now(), now()),
         ($2, $3, 'Other Gym Athlete', '2010-03-04', 'fly', 'active', 'contact', true, $6, now(), now(), null),
         ($1, $7, 'Child Of Reroled Login', '2013-03-04', 'fly', 'active', 'contact', true, $5, now(), now(), null)`,
      [ORG_A, ORG_B, ATHLETE_ID, DELETED_ATHLETE_ID, ADMIN_A, ADMIN_B, REROLED_CHILD_ID],
    );
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values
         ($1, $4, 'coach', true), ($2, $4, 'coach', true), ($3, $4, 'organization_admin', true),
         -- The same coach is also active in org B, where the name was typed: only org B's
         -- organization filter keeps that name off org A's ticket.
         ($2, $5, 'coach', true),
         ($6, $4, 'coach', false), ($7, $4, 'organization_admin', true)`,
      [COACH, OTHER_GYM_TYPED, ADMIN_A, ORG_A, ORG_B, DEPARTED, DELETED_ADMIN],
    );
    await client.query(
      `insert into pilot.account_profiles (organization_id, account_id, staff_display_name) values
         ($1, $3, 'Coach Sample Coach'), ($1, $4, 'Sample Office'), ($2, $5, 'Typed In The Other Gym'),
         ($1, $6, 'Typed Departed Coach'), ($1, $7, 'Typed Deleted Admin')`,
      [ORG_A, ORG_B, COACH, ADMIN_A, OTHER_GYM_TYPED, DEPARTED, DELETED_ADMIN],
    );
    await client.query(
      `insert into pilot.parents (organization_id, parent_id, account_id, full_name) values
         ($1, 'par-names-1', $3, 'Sample Guardian'), ($2, 'par-names-2', $4, 'Guardian In The Other Gym'),
         ($1, 'par-names-3', $5, 'Sample Second Guardian'), ($1, 'par-names-4', $6, 'Deleted Guardian Name')`,
      [ORG_A, ORG_B, MEMBER_A, OTHER_GYM_GUARDIAN, REROLED, DELETED_GUARDIAN],
    );
    // A coach whose typed name is shaped like a login address, and one whose typed name is their
    // own account id.
    await client.query(
      `insert into pilot.accounts (account_id, login_email, role, organization_id, auth_provider)
       values ($1, 'login.shaped.coach@example.test', 'coach', $3, 'microsoft'),
              ($2, 'own.id.coach@example.test', 'coach', $3, 'microsoft')`,
      [LOGIN_SHAPED_COACH, OWN_ID_COACH, ORG_A],
    );
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
       values ($1, $3, 'coach', true), ($2, $3, 'coach', true)`,
      [LOGIN_SHAPED_COACH, OWN_ID_COACH, ORG_A],
    );
    await client.query(
      `insert into pilot.account_profiles (organization_id, account_id, staff_display_name)
       values ($1, $2, 'Coach typed.name@example.test'), ($1, $3, $3)`,
      [ORG_A, LOGIN_SHAPED_COACH, OWN_ID_COACH],
    );
  }

  test("each ticket carries the person's recorded name and role from the caller's gym, and never a login", async () => {
    const client = await freshDatabase('review_names');
    await seedPeople(client);
    for (const [account, summary] of [
      [ATHLETE, 'athlete'], [MEMBER_A, 'guardian'], [COACH, 'coach'], [DELETED_ATHLETE, 'deleted athlete'],
      [OTHER_GYM_TYPED, 'typed elsewhere'], [OTHER_GYM_GUARDIAN, 'guardian elsewhere'], [LOGIN_ONLY, 'login only'],
      [REROLED, 'reroled'], [DEPARTED, 'departed'], [DELETED_GUARDIAN, 'deleted guardian'],
      [LOGIN_SHAPED_COACH, 'login-shaped name'], [OWN_ID_COACH, 'typed own id'],
    ] as const) {
      await queueHumanReview(ticket(ORG_A, account, summary));
    }

    signIn(ADMIN_A, ORG_A);
    // A caller-supplied organization is ignored here too: the names are org A's.
    const page = await list(`?status=open&organization_id=${ORG_B}`);
    expect(page.status).toBe(200);
    const bySummary = Object.fromEntries((page.body.reviews ?? []).map((row) => [
      row.summary as string,
      { name: row.account_name, role: row.account_role, band: row.account_age_band },
    ]));
    expect(bySummary).toEqual({
      athlete: { name: 'Sample Athlete', role: 'athlete', band: 'under_18' },
      guardian: { name: 'Sample Guardian', role: 'parent', band: null },
      // Read through bareTypedStaffName, as every staff list reads a typed name: the title comes off.
      coach: { name: 'Sample Coach', role: 'coach', band: null },
      // Deletion Scope B: a deleted person is named by nothing. An athlete login still reads as a minor's.
      'deleted athlete': { name: null, role: 'athlete', band: 'age_not_on_record' },
      'deleted guardian': { name: null, role: 'parent', band: null },
      // Another gym's records are never read for this gym's ticket.
      'typed elsewhere': { name: null, role: 'coach', band: null },
      'guardian elsewhere': { name: null, role: 'parent', band: null },
      // No fallback to the login's local part.
      'login only': { name: null, role: 'parent', band: null },
      // A guardian login still holding the child's athlete_id is named by its own record, never the child's.
      reroled: { name: 'Sample Second Guardian', role: 'parent', band: null },
      // A coach who has left is not named by the name the gym once typed (storedStaffNameSql's gate).
      departed: { name: null, role: 'coach', band: null },
      // A typed name shaped like a login address is not printed: the role and "name not recorded".
      'login-shaped name': { name: null, role: 'coach', band: null },
      // A typed name that is the person's own account id names nobody either.
      'typed own id': { name: null, role: 'coach', band: null },
    });
    for (const row of page.body.reviews ?? []) {
      expect({ reviewer: row.reviewer_name, role: row.reviewer_role }).toEqual({ reviewer: null, role: null });
    }
    const text = JSON.stringify(page.body.reviews);
    expect(text).not.toContain('Other Gym');
    expect(text).not.toContain('Other Gym Athlete');
    expect(text).not.toContain('Withdrawn Athlete');
    expect(text).not.toContain('Typed In The Other Gym');
    expect(text).not.toContain('Named Person');
    expect(text).not.toContain('Typed Departed Coach');
    expect(text).not.toContain('Deleted Guardian Name');
    expect(text).not.toContain('Child Of Reroled Login');
    expect(text).not.toContain('typed.name');
    // No login and no account id anywhere in the response, for any ticket.
    expectNoLoginOrAccountId(page.body);
    for (const row of page.body.reviews ?? []) {
      expect(row).not.toHaveProperty('account_id');
      expect(row).not.toHaveProperty('reviewed_by');
      expect(row.reviewed).toBe(false);
    }
    // The raw name columns are not sent alongside the resolved one.
    expect(Object.keys(page.body.reviews?.[0] ?? {}).filter((key) => /^person_|_(athlete|staff|parent)_name$|_dob$/.test(key))).toEqual([]);
  });

  test("the list and the exchange panel read the same age band at the night before an 18th birthday", async () => {
    // 18 on 2026-06-01 in the gym's zone (EDT, UTC-4). The answer is at 23:59 on 31 May; the
    // ticket is written after midnight. Both screens must read the answer's time.
    const client = await freshDatabase('review_names_birthday');
    await seedPeople(client);
    await client.query(
      `update pilot.athletes set dob = '2008-06-01' where organization_id = $1 and athlete_id = $2`,
      [ORG_A, ATHLETE_ID],
    );
    const conversationId = '00000000-0000-4000-8000-00000000b1d7';
    const userMessageId = '00000000-0000-4000-8000-0000000000b1';
    const assistantMessageId = '00000000-0000-4000-8000-0000000000b2';
    await client.query(
      `insert into pilot.shadow_chat_sessions (conversation_id, organization_id, account_id, title)
       values ($1, $2, $3, 'chat')`,
      [conversationId, ORG_A, ATHLETE],
    );
    await client.query(
      `insert into pilot.shadow_chat_messages (message_id, conversation_id, organization_id, account_id, role, content, response_state, created_at)
       values ($1, $3, $4, $5, 'user', 'the question', null, '2026-06-01 03:58:59.999999+00'),
              ($2, $3, $4, $5, 'assistant', 'the answer', 'ok', '2026-06-01 03:59:00+00')`,
      [userMessageId, assistantMessageId, conversationId, ORG_A, ATHLETE],
    );
    const reviewId = await queueHumanReview({
      ...ticket(ORG_A, ATHLETE, 'birthday edge', { metadata: { assistantMessageId } }),
      conversationId,
    });
    await client.query(
      `update pilot.shadow_human_review_queue set created_at = '2026-06-01 04:01:00+00' where review_id = $1`,
      [reviewId],
    );

    signIn(ADMIN_A, ORG_A);
    const [row] = (await list('?status=open')).body.reviews ?? [];
    expect(row).toEqual(expect.objectContaining({ review_id: reviewId, account_age_band: 'under_18' }));
    expect(Object.keys(row ?? {})).not.toContain('answer_created_at');

    const exchange = await (await GET(new NextRequest(`https://example.test/api/pilot/shadow/reviews?reviewId=${reviewId}`))).json();
    expect(exchange.exchange.subject).toEqual({ role: 'athlete', ageBand: 'under_18' });
    expectNoLoginOrAccountId(exchange);
    // The audit row still records whose words were read.
    const audit = await client.query(
      `select details->>'subjectAccountId' as subject from pilot.audit_events where event_type = 'shadow_review_exchange_read'`,
    );
    expect(audit.rows).toEqual([{ subject: ATHLETE }]);
  });

  test("a background answer stored after an 18th birthday is read at its question's time, or its job's start (else, its row gone, the conversation's start) when earlier, a minute earlier still, on the list and in the panel", async () => {
    // 18 at 04:00Z on 2026-06-01. Background Heavy Bag: the question stored at 23:59 on 31 May,
    // the job's answer at 00:01 on the birthday, the ticket a minute later.
    const client = await freshDatabase('review_names_birthday_delayed');
    await seedPeople(client);
    await client.query(
      `update pilot.athletes set dob = '2008-06-01' where organization_id = $1 and athlete_id = $2`,
      [ORG_A, ATHLETE_ID],
    );
    const conversationId = '00000000-0000-4000-8000-00000000d1a7';
    const assistantMessageId = '00000000-0000-4000-8000-0000000000e2';
    await client.query(
      `insert into pilot.shadow_chat_sessions (conversation_id, organization_id, account_id, title, created_at)
       values ($1, $2, $3, 'chat', '2026-05-31 20:00:00+00')`,
      [conversationId, ORG_A, ATHLETE],
    );
    await client.query(
      `insert into pilot.shadow_chat_messages (message_id, conversation_id, organization_id, account_id, role, content, response_state, created_at)
       values ('00000000-0000-4000-8000-0000000000e1', $2, $3, $4, 'user', 'the question', null, '2026-06-01 03:59:00+00'),
              ($1, $2, $3, $4, 'assistant', 'the answer', 'ok', '2026-06-01 04:01:00+00')`,
      [assistantMessageId, conversationId, ORG_A, ATHLETE],
    );
    const reviewId = await queueHumanReview({
      ...ticket(ORG_A, ATHLETE, 'delayed answer', { metadata: { assistantMessageId } }),
      conversationId,
    });
    // An answer stored with no question row, in a conversation begun before the birthday: read
    // at the conversation's start, not at the answer's time.
    const loneConversationId = '00000000-0000-4000-8000-00000000d1a8';
    const loneAnswerId = '00000000-0000-4000-8000-0000000000e3';
    await client.query(
      `insert into pilot.shadow_chat_sessions (conversation_id, organization_id, account_id, title, created_at)
       values ($1, $2, $3, 'chat', '2026-05-31 20:00:00+00')`,
      [loneConversationId, ORG_A, ATHLETE],
    );
    await client.query(
      `insert into pilot.shadow_chat_messages (message_id, conversation_id, organization_id, account_id, role, content, response_state, created_at)
       values ($1, $2, $3, $4, 'assistant', 'the lone answer', 'ok', '2026-06-01 04:01:00+00')`,
      [loneAnswerId, loneConversationId, ORG_A, ATHLETE],
    );
    const loneId = await queueHumanReview({
      ...ticket(ORG_A, ATHLETE, 'answer without its question', { metadata: { assistantMessageId: loneAnswerId } }),
      conversationId: loneConversationId,
    });
    // Two questions around a pending job: the first queued the job just before the birthday, the
    // second was stored after it while the job was pending, and the job's answer came after both.
    // The paired question is the second; the job's start is earlier, so the band is read there.
    const pendingConversationId = '00000000-0000-4000-8000-00000000d1a9';
    const pendingAnswerId = '00000000-0000-4000-8000-0000000000e6';
    const pendingJobId = '00000000-0000-4000-8000-0000000000f1';
    await client.query(
      `insert into pilot.shadow_chat_sessions (conversation_id, organization_id, account_id, title, created_at)
       values ($1, $2, $3, 'chat', '2026-05-31 20:00:00+00')`,
      [pendingConversationId, ORG_A, ATHLETE],
    );
    await client.query(
      `insert into pilot.shadow_jobs (job_id, job_type, organization_id, account_id, role, status, created_at, updated_at)
       values ($1, 'heavy_bag_session', $2, $3, 'athlete', 'completed', '2026-06-01 03:59:00.5+00', '2026-06-01 04:01:00+00')`,
      [pendingJobId, ORG_A, ATHLETE],
    );
    await client.query(
      `insert into pilot.shadow_chat_messages (message_id, conversation_id, organization_id, account_id, role, content, response_state, created_at)
       values ('00000000-0000-4000-8000-0000000000e4', $2, $3, $4, 'user', 'the first question', null, '2026-06-01 03:59:00+00'),
              ('00000000-0000-4000-8000-0000000000e5', $2, $3, $4, 'user', 'the second question', null, '2026-06-01 04:01:30+00'),
              ($1, $2, $3, $4, 'assistant', 'the job answer', 'ok', '2026-06-01 04:02:00+00')`,
      [pendingAnswerId, pendingConversationId, ORG_A, ATHLETE],
    );
    const pendingId = await queueHumanReview({
      ...ticket(ORG_A, ATHLETE, 'two questions around a job', { metadata: { assistantMessageId: pendingAnswerId, jobId: pendingJobId } }),
      conversationId: pendingConversationId,
    });
    // One question and its answer, in a conversation begun before the birthday.
    const exchangeAt = async (suffix: string, summary: string, askedAt: string, answeredAt: string, extra: Record<string, unknown>) => {
      const convId = `00000000-0000-4000-8000-00000000${suffix}c`;
      const answerId = `00000000-0000-4000-8000-00000000${suffix}a`;
      await client.query(
        `insert into pilot.shadow_chat_sessions (conversation_id, organization_id, account_id, title, created_at)
         values ($1, $2, $3, 'chat', '2026-05-31 20:00:00+00')`,
        [convId, ORG_A, ATHLETE],
      );
      await client.query(
        `insert into pilot.shadow_chat_messages (message_id, conversation_id, organization_id, account_id, role, content, response_state, created_at)
         values ($5, $2, $3, $4, 'user', 'a question', null, $6),
                ($1, $2, $3, $4, 'assistant', 'an answer', 'ok', $7)`,
        [answerId, convId, ORG_A, ATHLETE, `00000000-0000-4000-8000-00000000${suffix}b`, askedAt, answeredAt],
      );
      return queueHumanReview({
        ...ticket(ORG_A, ATHLETE, summary, { metadata: { assistantMessageId: answerId, ...extra } }),
        conversationId: convId,
      });
    };
    // The ticket names a job whose row is gone (purged): read at the conversation's start.
    const goneJobId = await exchangeAt('0f1', 'job row gone', '2026-06-01 04:01:30+00', '2026-06-01 04:02:00+00', {
      jobId: '00000000-0000-4000-8000-0000000000f9',
    });
    // A stored job queued past the minute after the birthday is used, not the conversation's
    // start: it reads adult.
    const laterJobId = '00000000-0000-4000-8000-0000000000fa';
    await client.query(
      `insert into pilot.shadow_jobs (job_id, job_type, organization_id, account_id, role, status, created_at, updated_at)
       values ($1, 'heavy_bag_session', $2, $3, 'athlete', 'completed', '2026-06-01 04:01:30.5+00', '2026-06-01 04:02:00+00')`,
      [laterJobId, ORG_A, ATHLETE],
    );
    const laterJobTicket = await exchangeAt('0f4', 'job after the birthday', '2026-06-01 04:01:30+00', '2026-06-01 04:02:00+00', {
      jobId: laterJobId,
    });
    // Every reading is a minute earlier: within the minute after the birthday stays a minor's.
    const withinId = await exchangeAt('0f2', 'within the minute', '2026-06-01 04:00:59.999+00', '2026-06-01 04:01:30+00', {});
    const pastId = await exchangeAt('0f3', 'past the minute', '2026-06-01 04:01:00.001+00', '2026-06-01 04:01:30+00', {});
    await client.query(
      `update pilot.shadow_human_review_queue set created_at = '2026-06-01 04:02:00+00' where review_id = any($1::uuid[])`,
      [[reviewId, loneId, pendingId, withinId, pastId]],
    );
    await client.query(
      `update pilot.shadow_human_review_queue set created_at = '2026-06-01 04:03:00+00' where review_id = any($1::uuid[])`,
      [[goneJobId, laterJobTicket]],
    );

    signIn(ADMIN_A, ORG_A);
    const reviews = (await list('?status=open')).body.reviews ?? [];
    const expected: Record<string, string> = {
      'delayed answer': 'under_18',
      'answer without its question': 'under_18',
      'two questions around a job': 'under_18',
      'job row gone': 'under_18',
      'job after the birthday': 'adult',
      'within the minute': 'under_18',
      'past the minute': 'adult',
    };
    expect(Object.fromEntries(reviews.map((row) => [row.summary, row.account_age_band]))).toEqual(expected);
    expect(Object.keys(reviews[0] ?? {})).not.toContain('question_created_at');
    expect(Object.keys(reviews[0] ?? {})).not.toContain('job_created_at');
    for (const review of reviews) {
      const exchange = await (await GET(new NextRequest(`https://example.test/api/pilot/shadow/reviews?reviewId=${review.review_id}`))).json();
      expect({ summary: review.summary, subject: exchange.exchange.subject })
        .toEqual({ summary: review.summary, subject: { role: 'athlete', ageBand: expected[review.summary as string] } });
      expectNoLoginOrAccountId(exchange);
    }
  });

  test('with the answer cleared or purged, the band is read at the earliest instant the words can be', async () => {
    // 18 at 04:00Z on 2026-06-01 (midnight in the gym's zone, EDT). The tickets are written at 04:01Z.
    const client = await freshDatabase('review_names_birthday_gone');
    await seedPeople(client);
    await client.query(
      `update pilot.athletes set dob = '2008-06-01' where organization_id = $1 and athlete_id = $2`,
      [ORG_A, ATHLETE_ID],
    );
    const conversation = (conversationId: string, startedAt: string) => client.query(
      `insert into pilot.shadow_chat_sessions (conversation_id, organization_id, account_id, title, created_at)
       values ($1, $2, $3, 'chat', $4)`,
      [conversationId, ORG_A, ATHLETE, startedAt],
    );
    const stamp = (reviewId: string, at: string) => client.query(
      'update pilot.shadow_human_review_queue set created_at = $2 where review_id = $1',
      [reviewId, at],
    );

    // Purged: the conversation and its answer are deleted after the ticket; the ticket keeps no conversation.
    const purgedConversation = '00000000-0000-4000-8000-00000000d001';
    const purgedAnswer = '00000000-0000-4000-8000-0000000000d1';
    await conversation(purgedConversation, '2026-05-31 20:00:00+00');
    await client.query(
      `insert into pilot.shadow_chat_messages (message_id, conversation_id, organization_id, account_id, role, content, response_state, created_at)
       values ($1, $2, $3, $4, 'assistant', 'the answer', 'ok', '2026-06-01 03:59:00+00')`,
      [purgedAnswer, purgedConversation, ORG_A, ATHLETE],
    );
    const purged = await queueHumanReview({
      ...ticket(ORG_A, ATHLETE, 'purged', { metadata: { assistantMessageId: purgedAnswer } }),
      conversationId: purgedConversation,
    });
    await client.query('delete from pilot.shadow_chat_sessions where conversation_id = $1', [purgedConversation]);

    // Cleared before the ticket was written: the ticket is kept without the chat.
    const cleared = await queueHumanReview({
      ...ticket(ORG_A, ATHLETE, 'cleared', { metadata: { assistantMessageId: '00000000-0000-4000-8000-0000000000d2' } }),
      conversationId: '00000000-0000-4000-8000-00000000d002',
    });

    // The conversation is kept and the ticket names no answer: read at the conversation's start.
    await conversation('00000000-0000-4000-8000-00000000d003', '2026-05-31 20:00:00+00');
    const begunBefore = await queueHumanReview({
      ...ticket(ORG_A, ATHLETE, 'conversation begun before'), conversationId: '00000000-0000-4000-8000-00000000d003',
    });
    // Every reading is a minute earlier: begun just past the minute after the birthday reads adult.
    await conversation('00000000-0000-4000-8000-00000000d004', '2026-06-01 04:01:00.001+00');
    const begunAfter = await queueHumanReview({
      ...ticket(ORG_A, ATHLETE, 'conversation begun after'), conversationId: '00000000-0000-4000-8000-00000000d004',
    });
    for (const reviewId of [purged, cleared, begunBefore]) await stamp(reviewId, '2026-06-01 04:01:00+00');
    await stamp(begunAfter, '2026-06-01 04:02:00+00');

    // Nothing stored: read 169 hours (the longest job life, 168, plus an hour) and a minute before
    // the ticket.
    const dayLater = await queueHumanReview(ticket(ORG_A, ATHLETE, 'gone, a day later'));
    await stamp(dayLater, '2026-06-02 04:00:01+00');
    const pastWindow = await queueHumanReview(ticket(ORG_A, ATHLETE, 'gone, past the window'));
    await stamp(pastWindow, '2026-06-08 05:01:00.001+00');

    const stored = await client.query(
      'select summary, conversation_id from pilot.shadow_human_review_queue where review_id = any($1::uuid[]) order by summary',
      [[purged, cleared]],
    );
    expect(stored.rows).toEqual([
      { summary: 'cleared', conversation_id: null },
      { summary: 'purged', conversation_id: null },
    ]);

    signIn(ADMIN_A, ORG_A);
    const page = await list('?status=open');
    expect(page.status).toBe(200);
    expect(Object.fromEntries((page.body.reviews ?? []).map((row) => [row.summary, row.account_age_band]))).toEqual({
      purged: 'under_18',
      cleared: 'under_18',
      'conversation begun before': 'under_18',
      'conversation begun after': 'adult',
      'gone, a day later': 'under_18',
      'gone, past the window': 'adult',
    });
    expect(Object.keys(page.body.reviews?.[0] ?? {})).not.toContain('conversation_created_at');
    expectNoLoginOrAccountId(page.body);
  });

  test("a purge on a second connection, landing between the panel's reads, still reads under 18 at the birthday edge", async () => {
    // 18 at 04:00Z on 2026-06-01. The question is at 23:59 on 31 May, the answer at 04:02Z: read
    // at the answer's time (less the minute, 04:01Z) this would be adult. Connection B deletes the
    // conversation (its messages cascade) just after connection A, the panel, reads the answer.
    const name = 'review_names_vanish';
    const client = await freshDatabase(name);
    await seedPeople(client);
    await client.query(
      `update pilot.athletes set dob = '2008-06-01' where organization_id = $1 and athlete_id = $2`,
      [ORG_A, ATHLETE_ID],
    );
    const conversationId = '00000000-0000-4000-8000-00000000d1b0';
    const assistantMessageId = '00000000-0000-4000-8000-0000000000b4';
    await client.query(
      `insert into pilot.shadow_chat_sessions (conversation_id, organization_id, account_id, title, created_at)
       values ($1, $2, $3, 'chat', '2026-05-31 20:00:00+00')`,
      [conversationId, ORG_A, ATHLETE],
    );
    await client.query(
      `insert into pilot.shadow_chat_messages (message_id, conversation_id, organization_id, account_id, role, content, response_state, created_at)
       values ('00000000-0000-4000-8000-0000000000b3', $2, $3, $4, 'user', 'the question', null, '2026-06-01 03:59:00+00'),
              ($1, $2, $3, $4, 'assistant', 'the answer', 'ok', '2026-06-01 04:02:00+00')`,
      [assistantMessageId, conversationId, ORG_A, ATHLETE],
    );
    const reviewId = await queueHumanReview({
      ...ticket(ORG_A, ATHLETE, 'purged between reads', { metadata: { assistantMessageId } }),
      conversationId,
    });

    const purger = new Client({ connectionString: connectionStringFor(name) });
    await purger.connect();
    let purged = false;
    mockAfterTransactionQuery = async (text) => {
      if (purged || !text.includes("role = 'assistant'")) return;
      purged = true;
      await purger.query('delete from pilot.shadow_chat_sessions where conversation_id = $1', [conversationId]);
    };
    try {
      signIn(ADMIN_A, ORG_A);
      const exchange = await (await GET(new NextRequest(`https://example.test/api/pilot/shadow/reviews?reviewId=${reviewId}`))).json();
      expect(purged).toBe(true);
      expect(exchange.exchange.subject).toEqual({ role: 'athlete', ageBand: 'under_18' });
      expectNoLoginOrAccountId(exchange);
      // The purge really landed and committed: B sees no conversation and no messages.
      const left = await purger.query(
        `select (select count(*)::int from pilot.shadow_chat_sessions where conversation_id = $1) as sessions,
                (select count(*)::int from pilot.shadow_chat_messages where conversation_id = $1) as messages`,
        [conversationId],
      );
      expect(left.rows).toEqual([{ sessions: 0, messages: 0 }]);
    } finally {
      mockAfterTransactionQuery = null;
      await purger.end();
    }
  });

  test('whoever last touched a ticket is named the same way', async () => {
    const client = await freshDatabase('review_names_reviewer');
    await seedPeople(client);
    const reviewId = await queueHumanReview(ticket(ORG_A, ATHLETE, 'touched'));
    signIn(ADMIN_A, ORG_A);
    const patched = await PATCH(new NextRequest('https://example.test/api/pilot/shadow/reviews', {
      method: 'PATCH',
      body: JSON.stringify({ reviewId, status: 'in_review' }),
    }));
    expect(patched.status).toBe(200);

    const [row] = (await list('?status=in_review')).body.reviews ?? [];
    expect(row).toEqual(expect.objectContaining({
      review_id: reviewId,
      account_name: 'Sample Athlete',
      account_role: 'athlete',
      reviewer_name: 'Sample Office',
      reviewer_role: 'organization_admin',
      reviewed: true,
    }));
    expectNoLoginOrAccountId(row);

    // A reviewer who has since been deleted is named by nothing; the role stays.
    await client.query('update pilot.shadow_human_review_queue set reviewed_by = $1 where review_id = $2', [DELETED_ADMIN, reviewId]);
    const [after] = (await list('?status=in_review')).body.reviews ?? [];
    expect(after).toEqual(expect.objectContaining({ reviewer_name: null, reviewer_role: 'organization_admin' }));
    expect(JSON.stringify(after)).not.toContain('Typed Deleted Admin');
    expectNoLoginOrAccountId(after);
  });
});
