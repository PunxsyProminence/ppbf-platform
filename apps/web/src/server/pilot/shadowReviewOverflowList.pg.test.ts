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
    expect(resolved[0]?.reviewed_by).toBe(ADMIN_A);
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
