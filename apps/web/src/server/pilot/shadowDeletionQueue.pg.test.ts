/**
 * COMPREG-1 PR b, on real Postgres: the SHADOW deletion-request queue.
 *
 * 1. An open request is never dropped from the queue, however many decided
 *    ones there are; decided ones are the newest 200 by when they were
 *    decided, and the queue says when more are on file.
 * 2. Open and decided requests come from one statement, so a request decided
 *    while the queue is read appears once.
 * 3. A decision and its audit row are saved together or not at all: with the
 *    audit insert made to fail, a complete or a deny leaves the request open,
 *    its chats as they were, and no audit row.
 */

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
// Runs after each statement the queue read sends, to decide a request between
// two statements if there were two.
let afterQuery: (() => Promise<void>) | null = null;

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const rows = (await activeClient.query(text, params)).rows;
    if (afterQuery) await afterQuery();
    return rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows[0] ?? null;
  }),
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    await activeClient.query('BEGIN');
    try {
      const result = await fn(activeClient);
      await activeClient.query('COMMIT');
      return result;
    } catch (error) {
      await activeClient.query('ROLLBACK');
      throw error;
    }
  }),
}));

import type { ActorIdentity } from './access';
import {
  completeShadowDataDeletionRequest,
  denyShadowDataDeletionRequest,
  listShadowDataDeletionRequests,
} from './shadowConversations';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-shadow-deletion-queue-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const DB_NAME = 'ppbf_test_shadow_deletion_queue';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-queue';
const ADMIN = 'acct-queue-admin';
const adminActor: ActorIdentity = { accountId: ADMIN, role: 'organization_admin', organizationId: ORG, athleteId: null };

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let side: Client;

const connectionStringFor = (database: string) => `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;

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

async function account(accountId: string, role = 'parent'): Promise<void> {
  await db.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, $2, $3, 'microsoft') on conflict do nothing`,
    [accountId, role, ORG],
  );
}

/** A request, its age and (for a decided one) how long ago it was decided. */
async function request(accountId: string, status: string, askedDaysAgo: number, decidedMinutesAgo?: number): Promise<string> {
  await account(accountId);
  return (await db.query(
    `insert into pilot.shadow_data_deletion_requests (request_id, organization_id, account_id, status, requested_at, completed_at, processed_by)
     values (gen_random_uuid(), $1, $2, $3, now() - make_interval(days => $4),
             case when $5::int is null then null else now() - make_interval(mins => $5::int) end,
             case when $5::int is null then null else $6 end)
     returning request_id`,
    [ORG, accountId, status, askedDaysAgo, decidedMinutesAgo ?? null, ADMIN],
  )).rows[0].request_id as string;
}

async function chat(accountId: string): Promise<string> {
  return (await db.query(
    `insert into pilot.shadow_chat_sessions (conversation_id, organization_id, account_id, title)
     values (gen_random_uuid(), $1, $2, 'chat') returning conversation_id`,
    [ORG, accountId],
  )).rows[0].conversation_id as string;
}

const auditRows = async (requestId: string) => (await db.query(
  `select event_type, actor_account_id, actor_role, details from pilot.audit_events
    where entity_type = 'shadow_data_deletion_request' and entity_id = $1`,
  [requestId],
)).rows;

const statusOf = async (requestId: string) => (await db.query(
  `select status, completed_at, processed_by from pilot.shadow_data_deletion_requests where request_id = $1`,
  [requestId],
)).rows[0];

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
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${DB_NAME}`);
  await admin.query(`create database ${DB_NAME}`);
  await admin.end();
  db = new Client({ connectionString: connectionStringFor(DB_NAME) });
  await db.connect();
  const { applyFullSchema } = (await nativeDynamicImport(
    pathToFileURL(FULL_SCHEMA_HELPER_PATH).href,
  )) as { applyFullSchema: (c: Client) => Promise<void> };
  await applyFullSchema(db);
  await db.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [ORG],
  );
  await account(ADMIN, 'organization_admin');
  side = new Client({ connectionString: connectionStringFor(DB_NAME) });
  await side.connect();
  activeClient = db;
});

afterAll(async () => {
  activeClient = null;
  await side?.end();
  await db?.end();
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

beforeEach(async () => {
  afterQuery = null;
  await db.query(`delete from pilot.audit_events where entity_type = 'shadow_data_deletion_request'`);
  await db.query(`delete from pilot.shadow_chat_sessions where organization_id = $1`, [ORG]);
  await db.query(`delete from pilot.shadow_data_deletion_requests where organization_id = $1`, [ORG]);
});

describe('an open request never drops off the queue', () => {
  test('one waiting request older than 201 decided ones is listed, first; the decided ones are the 200 most recently decided', async () => {
    const waiting = await request('acct-queue-old', 'pending', 400);
    const approved = await request('acct-queue-approved', 'approved', 300);
    const decided: string[] = [];
    // Decided i minutes ago: decided[0] is the most recent.
    for (let i = 0; i < 201; i += 1) {
      decided.push(await request(`acct-queue-d${i}`, i % 2 === 0 ? 'completed' : 'denied', 10 + (i % 7), i + 1));
    }

    const queue = await listShadowDataDeletionRequests(adminActor);

    // Oldest open first, then decided, most recently decided first.
    expect(queue.items.slice(0, 2).map((item) => item.requestId)).toEqual([waiting, approved]);
    expect(queue.items.slice(2).map((item) => item.requestId)).toEqual(decided.slice(0, 200));
    expect(queue.decidedLimit).toBe(200);
    expect(queue.moreDecided).toBe(true);
  });

  test('exactly 200 decided ones: all shown, and no "more"', async () => {
    for (let i = 0; i < 200; i += 1) await request(`acct-queue-e${i}`, 'denied', 5, i + 1);

    const queue = await listShadowDataDeletionRequests(adminActor);

    expect(queue.items).toHaveLength(200);
    expect(queue.moreDecided).toBe(false);
  });

  test('a status filter still reads every open request of that status', async () => {
    for (let i = 0; i < 205; i += 1) await request(`acct-queue-p${i}`, 'pending', i + 1);

    const queue = await listShadowDataDeletionRequests(adminActor, 'pending');

    expect(queue.items).toHaveLength(205);
    expect(queue.moreDecided).toBe(false);
  });
});

describe('decided requests (review)', () => {
  test('a decided status filter shows the 200 most recently decided and says more are on file', async () => {
    const completed: string[] = [];
    for (let i = 0; i < 201; i += 1) completed.push(await request(`acct-queue-c${i}`, 'completed', 5, i + 1));
    await request('acct-queue-waiting', 'pending', 9);

    const queue = await listShadowDataDeletionRequests(adminActor, 'completed');

    expect(queue.items.map((item) => item.requestId)).toEqual(completed.slice(0, 200));
    expect(queue.moreDecided).toBe(true);
  });

  test('a decided request with no decision time sorts after those that have one', async () => {
    const recent = await request('acct-queue-recent', 'denied', 3, 5);
    await account('acct-queue-undated');
    const undated = (await db.query(
      `insert into pilot.shadow_data_deletion_requests (request_id, organization_id, account_id, status, requested_at)
       values (gen_random_uuid(), $1, 'acct-queue-undated', 'completed', now() - interval '1 day') returning request_id`,
      [ORG],
    )).rows[0].request_id as string;

    const queue = await listShadowDataDeletionRequests(adminActor);

    expect(queue.items.map((item) => item.requestId)).toEqual([recent, undated]);
  });
});

describe('the queue is read in one statement', () => {
  test('a request decided while the queue is read appears once', async () => {
    const racing = await request('acct-queue-race', 'pending', 3);
    await request('acct-queue-other', 'completed', 4, 10);
    let decidedBetween = false;
    afterQuery = async () => {
      if (decidedBetween) return;
      decidedBetween = true;
      // Another admin denies it, committed, after the first statement.
      await side.query(
        `update pilot.shadow_data_deletion_requests set status = 'denied', completed_at = now(), processed_by = $2
          where request_id = $1`,
        [racing, 'acct-queue-colleague'],
      );
    };

    const queue = await listShadowDataDeletionRequests(adminActor);

    expect(queue.items.filter((item) => item.requestId === racing)).toHaveLength(1);
    expect(queue.items).toHaveLength(2);
  });
});

describe('a decision and its audit row are saved together or not at all', () => {
  async function failAuditInserts(): Promise<void> {
    await db.query(`
      create or replace function pilot.test_fail_deletion_audit() returns trigger language plpgsql as $$
      begin
        if new.entity_type = 'shadow_data_deletion_request' then
          raise exception 'test: audit insert refused';
        end if;
        return new;
      end $$`);
    await db.query(`
      create trigger test_fail_deletion_audit before insert on pilot.audit_events
      for each row execute function pilot.test_fail_deletion_audit()`);
  }
  afterEach(async () => {
    await db.query('drop trigger if exists test_fail_deletion_audit on pilot.audit_events');
    await db.query('drop function if exists pilot.test_fail_deletion_audit()');
  });

  test('complete: with the audit insert failing, the request stays open, its chats as they were, and no audit row', async () => {
    const requestId = await request('acct-queue-child', 'pending', 2);
    const conversationId = await chat('acct-queue-child');
    const before = (await db.query(`select row_to_json(s) as row from pilot.shadow_chat_sessions s where conversation_id = $1`, [conversationId])).rows[0].row;
    await failAuditInserts();

    await expect(completeShadowDataDeletionRequest(adminActor, requestId)).rejects.toThrow('test: audit insert refused');

    expect(await statusOf(requestId)).toEqual({ status: 'pending', completed_at: null, processed_by: null });
    const after = (await db.query(`select row_to_json(s) as row from pilot.shadow_chat_sessions s where conversation_id = $1`, [conversationId])).rows[0]?.row;
    expect(after).toEqual(before);
    expect(await auditRows(requestId)).toEqual([]);
  });

  test('deny: with the audit insert failing, the request stays open and no audit row', async () => {
    const requestId = await request('acct-queue-child2', 'approved', 2);
    await failAuditInserts();

    await expect(denyShadowDataDeletionRequest(adminActor, requestId)).rejects.toThrow('test: audit insert refused');

    expect(await statusOf(requestId)).toEqual({ status: 'approved', completed_at: null, processed_by: null });
    expect(await auditRows(requestId)).toEqual([]);
  });

  test('a complete and a deny that succeed each write exactly one audit row, with counts and no conversation id', async () => {
    const toClear = await request('acct-queue-child3', 'pending', 2);
    const conversationId = await chat('acct-queue-child3');
    const toDeny = await request('acct-queue-child4', 'pending', 2);

    const cleared = await completeShadowDataDeletionRequest(adminActor, toClear);
    await denyShadowDataDeletionRequest(adminActor, toDeny);

    const clearRows = await auditRows(toClear);
    expect(clearRows).toHaveLength(1);
    expect(clearRows[0]).toMatchObject({ event_type: 'update', actor_account_id: ADMIN, actor_role: 'organization_admin' });
    expect(clearRows[0].details).toEqual({
      action: 'complete',
      conversations_cleared: cleared.conversationsCleared,
      conversations_held: cleared.conversationsHeld,
      correction_texts_cleared: cleared.correctionTextsCleared,
    });
    expect(cleared.conversationsCleared).toBe(1);
    expect(JSON.stringify(clearRows[0])).not.toContain(conversationId);
    const denyRows = await auditRows(toDeny);
    expect(denyRows).toHaveLength(1);
    expect(denyRows[0].details).toEqual({
      action: 'deny', conversations_cleared: 0, conversations_held: 0, correction_texts_cleared: 0,
    });
    expect((await statusOf(toClear)).status).toBe('completed');
    expect((await statusOf(toDeny)).status).toBe('denied');
  });
});
