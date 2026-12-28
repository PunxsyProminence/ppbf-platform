// Real PostgreSQL proof, through the route handlers, that the platform owner
// never sees or acts on a Library document filed against an athlete (audit F-02
// and F-03; OD-2026-09-28-005), while gym-wide documents stay reviewable by that
// role (OD-2026-10-02-013 answer 5A) and the organization admin keeps both.
// A fake database cannot show this: the queue rule is a SQL predicate.
//
// Only the session (requirePrincipal) and the pool ('./db', pointed at the
// embedded server) are stand-ins. Test data only. Disposable, local-only
// embedded Postgres; it NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

let activeClient: Client | null = null;

function requireClient(): Client {
  if (!activeClient) throw new Error('test bug: no active embedded client');
  return activeClient;
}

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    const result = await requireClient().query(text, params);
    return result.rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    const result = await requireClient().query(text, params);
    return result.rows[0] ?? null;
  }),
  withTransaction: jest.fn(async (fn: (client: Client) => Promise<unknown>) => fn(requireClient())),
}));
jest.mock('./http', () => {
  const actual = jest.requireActual('./http');
  return { ...actual, requirePrincipal: jest.fn() };
});

import { GET, PATCH } from '../../../app/api/pilot/shadow/evidence/review/route';
import type { PilotPrincipal } from './auth';
import { requirePrincipal } from './http';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-platform-owner-athlete-documents-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_platform_owner_athlete_documents';

/* ts-jest compiles a plain `await import()` down to require(), which cannot
   load an ES module here. Building it through Function keeps a real dynamic
   import in the emitted code, honored under --experimental-vm-modules. */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG = 'org-a';
const OTHER_ORG = 'org-b';
const PLATFORM = '__platform__';
const ADMIN = 'acct-admin-1';
const OWNER = 'acct-owner-1';
const ATHLETE = 'ath-1';

const ATHLETE_DOC = 'doc_athlete';
const GYM_DOC = 'doc_gym';
const OTHER_GYM_DOC = 'doc_other_gym';
const PLATFORM_DOC = 'doc_platform';
const ATHLETE_DOC_NAME = 'athlete-filed-document.pdf';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;

function connectionStringFor(database: string): string {
  return `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') {
        const { port } = address;
        server.close(() => resolve(port));
        return;
      }
      server.close(() => reject(new Error('Could not determine a free port')));
    });
  });
}

/** A document with one chunk, not yet indexed or approved. Later `age` is older. */
async function fileDocument(documentId: string, organizationId: string, subjectId: string | null, age: number) {
  const source = `source_${organizationId}`;
  await requireClient().query(
    `insert into pilot.shadow_library_documents
       (document_id, source_id, organization_id, subject_id, document_name, created_at)
     values ($1, $2, $3, $4, $5, now() - make_interval(days => $6))`,
    [documentId, source, organizationId, subjectId, subjectId ? ATHLETE_DOC_NAME : `${documentId}.pdf`, age],
  );
  await requireClient().query(
    `insert into pilot.shadow_library_chunks
       (chunk_id, document_id, source_id, organization_id, subject_id, ordinal, text_content, text_kind)
     values ($1 || '_c0', $1, $2, $3, $4, 0, 'some text', 'full_text')`,
    [documentId, source, organizationId, subjectId],
  );
}

async function documentRow(documentId: string) {
  return (await requireClient().query(
    'select * from pilot.shadow_library_documents where document_id = $1',
    [documentId],
  )).rows[0];
}

function as(role: 'platform_owner' | 'organization_admin' | 'admin'): void {
  jest.mocked(requirePrincipal).mockResolvedValue({
    accountId: role === 'platform_owner' ? OWNER : ADMIN,
    role,
    organizationId: ORG,
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
  } as PilotPrincipal);
}

const URL_BASE = 'http://localhost/api/pilot/shadow/evidence/review';

function getQueue(search = ''): Promise<Response> {
  return GET(new NextRequest(`${URL_BASE}${search}`, { method: 'GET' }));
}

async function queuedIds(search = ''): Promise<string[]> {
  const response = await getQueue(search);
  expect(response.status).toBe(200);
  return (await response.json()).documents.map((row: { document_id: string }) => row.document_id);
}

function patch(entityId: string, change: Record<string, unknown>): Promise<Response> {
  return PATCH(new NextRequest(URL_BASE, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ entityType: 'document', entityId, ...change }),
  }));
}

const index = { action: 'complete_indexing' };
const approve = { action: 'review', approvalState: 'approved' };
const reject = { action: 'review', approvalState: 'rejected' };
const reset = { action: 'review', approvalState: 'pending_review' };

beforeAll(async () => {
  PG_PORT = await freePort();
  serverProcess = spawn(
    process.execPath,
    [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  ) as ChildProcessByStdio<null, Readable, Readable>;
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => {
    stderrOutput += String(chunk);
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

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${TEST_DB_NAME}`);
  await admin.query(`create database ${TEST_DB_NAME}`);
  await admin.end();

  activeClient = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await activeClient.connect();
  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  await (helper.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>)(activeClient, {
    infraDir: INFRA_DIR,
  });

  const db = requireClient();
  await db.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, 'Gym A', 'active'), ($2, 'Gym B', 'active')`,
    [ORG, OTHER_ORG],
  );
  await db.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'organization_admin', $3, 'microsoft'), ($2, 'platform_owner', $3, 'microsoft')`,
    [ADMIN, OWNER, ORG],
  );
  await db.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
        emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Test Athlete', '2014-05-05', 'youth-50', 'active', 'Guardian', true, $3, now(), now())`,
    [ORG, ATHLETE, ADMIN],
  );
  for (const organizationId of [ORG, OTHER_ORG, PLATFORM]) {
    await db.query(
      `insert into pilot.shadow_library_sources
         (source_id, organization_id, title, source_type, authority_tier, status, rights_status)
       values ('source_' || $1, $1, 'Test source', 'article', 1, 'active', 'ppbf_owned')`,
      [organizationId],
    );
  }
});

beforeEach(async () => {
  await requireClient().query('delete from pilot.shadow_library_chunks');
  await requireClient().query('delete from pilot.shadow_library_documents');
  // The athlete's document is the newer one, so it sorts first in the queue.
  await fileDocument(ATHLETE_DOC, ORG, ATHLETE, 1);
  await fileDocument(GYM_DOC, ORG, null, 2);
  await fileDocument(OTHER_GYM_DOC, OTHER_ORG, null, 1);
  await fileDocument(PLATFORM_DOC, PLATFORM, null, 1);
});

afterAll(async () => {
  await activeClient?.end().catch(() => {});
  activeClient = null;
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

describe('the queue (F-02)', () => {
  test('the platform owner is sent the gym-wide document and nothing about the athlete', async () => {
    as('platform_owner');
    expect(await queuedIds()).toEqual([GYM_DOC]);
    const text = await (await getQueue()).text();
    expect(text).not.toContain(ATHLETE);
    expect(text).not.toContain(ATHLETE_DOC_NAME);
  });

  test('an athlete-filed document does not use up the platform owner\'s limit', async () => {
    as('platform_owner');
    expect(await queuedIds('?limit=1')).toEqual([GYM_DOC]);
  });

  test.each(['approved', 'rejected'])('an athlete-filed document already %s is left out too', async (state) => {
    as('organization_admin');
    expect((await patch(ATHLETE_DOC, index)).status).toBe(200);
    expect((await patch(ATHLETE_DOC, { action: 'review', approvalState: state })).status).toBe(200);
    as('platform_owner');
    expect(await queuedIds()).toEqual([GYM_DOC]);
  });

  test('a document with a blank athlete id is not taken for a gym-wide one', async () => {
    await requireClient().query(
      `update pilot.shadow_library_documents set subject_id = '' where document_id = $1`,
      [ATHLETE_DOC],
    );
    as('platform_owner');
    expect(await queuedIds()).toEqual([GYM_DOC]);
    expect((await patch(ATHLETE_DOC, index)).status).toBe(404);
  });

  test.each(['organization_admin', 'admin'] as const)('%s is still sent both', async (role) => {
    as(role);
    expect(await queuedIds()).toEqual([ATHLETE_DOC, GYM_DOC]);
  });

  test('the platform owner is still sent, and may still approve, the gym\'s sources', async () => {
    as('platform_owner');
    const { sources } = await (await getQueue()).json();
    expect(sources.map((row: { source_id: string }) => row.source_id)).toEqual([`source_${ORG}`]);
    expect((await patch(`source_${ORG}`, { ...approve, entityType: 'source' })).status).toBe(200);
  });

  test('the platform owner\'s platform shelf is unchanged', async () => {
    as('platform_owner');
    expect(await queuedIds('?shelf=platform')).toEqual([PLATFORM_DOC]);
  });
});

describe('indexing and review (F-03)', () => {
  test.each([['complete_indexing', index], ['approve', approve], ['reject', reject], ['reset', reset]])(
    '%s: the platform owner gets one 404 for an athlete\'s, another gym\'s and a missing document, and no row changes',
    async (_label, change) => {
      as('platform_owner');
      // Indexed already, so the approve would otherwise go through.
      await requireClient().query(
        `update pilot.shadow_library_documents set ingest_state = 'indexed', index_completed_at = now()`,
      );
      // Approved already, so a reset that got through would take the approval away.
      if (change === reset) {
        await requireClient().query(
          `update pilot.shadow_library_documents
              set approval_state = 'approved', verification_state = 'verified',
                  approved_by_account_id = $1, approved_at = now(),
                  verified_by_account_id = $1, verified_at = now()`,
          [ADMIN],
        );
      }
      const before = [await documentRow(ATHLETE_DOC), await documentRow(OTHER_GYM_DOC)];
      for (const documentId of [ATHLETE_DOC, OTHER_GYM_DOC, 'doc_missing']) {
        const response = await patch(documentId, change);
        expect({ documentId, status: response.status, body: await response.json() })
          .toEqual({ documentId, status: 404, body: { error: 'Not found' } });
      }
      expect([await documentRow(ATHLETE_DOC), await documentRow(OTHER_GYM_DOC)]).toEqual(before);
    },
  );

  test.each([
    ['the platform owner, on a gym-wide document', 'platform_owner', GYM_DOC, OWNER, {}],
    ['the platform owner, on the platform shelf', 'platform_owner', PLATFORM_DOC, OWNER, { shelf: 'platform' }],
    ['the organization admin, on the athlete\'s document', 'organization_admin', ATHLETE_DOC, ADMIN, {}],
  ] as const)('%s indexes and approves as before', async (_label, role, documentId, account, shelf) => {
    as(role);
    expect((await patch(documentId, { ...index, ...shelf })).status).toBe(200);
    expect((await patch(documentId, { ...approve, ...shelf })).status).toBe(200);
    expect(await documentRow(documentId)).toMatchObject({
      ingest_state: 'indexed',
      approval_state: 'approved',
      verification_state: 'verified',
      approved_by_account_id: account,
    });
  });
});
