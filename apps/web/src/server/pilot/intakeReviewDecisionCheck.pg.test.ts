// Real PostgreSQL proof for OFFICE-1 items 5 and 6: a stale screen cannot
// overwrite another person's decision on an intake case, and a decision never
// stands without its audit row.
//
// WHAT IT PROVES
//
//   1. A REJECT OVER A PROMOTED CASE from a screen that showed it pending is
//      refused 409: the case stays promoted and no audit row is written.
//      From a screen that showed it imported it goes through (Overwatch, Q1
//      B: the deliberate re-run of a promotion starts there).
//   2. AN APPROVE from a screen that showed the case pending, when it has
//      been rejected since, is refused 409; from a screen that shows the
//      Reject it goes through (the undo of a wrong Reject).
//   3. AT ONCE. An Approve and a Reject sent from the same pending screen:
//      one commits, the other waits on the row lock and is refused 409.
//   4. THE AUDIT ROW IS PART OF THE DECISION. A real Postgres error raised by
//      the audit insert leaves the case undecided, and its documents too.
//
// The route runs for real on the real db.ts against the embedded database.
// Only the signed-in principal, the shadow runtime readiness and authority
// gates, and the case access and document gates are stubbed. Spins up the
// same disposable, local-only embedded Postgres the other .pg suites use. It
// NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

jest.setTimeout(300_000);

const ORG = 'org-ird';
const ADMIN = 'ird-admin';

jest.mock('./http', () => ({
  ...jest.requireActual('./http'),
  requirePrincipal: jest.fn(async () => ({
    accountId: 'ird-admin',
    role: 'organization_admin',
    organizationId: 'org-ird',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
  })),
}));
jest.mock('./shadowReadiness', () => ({ assertShadowRuntimeReadiness: jest.fn() }));
jest.mock('./shadowAuthority', () => ({
  ...jest.requireActual('./shadowAuthority'),
  assertShadowAuthority: jest.fn(),
}));
// The case and its documents are real rows; the gates that read them are
// stood in for, since they are not what this suite is about.
jest.mock('./intake', () => ({
  ...jest.requireActual('./intake'),
  assertActorCanAccessIntakeCase: jest.fn(async () => ({ found: true, submittedByAccountId: 'ird-admin', subjectAthleteIds: [] })),
  listIntakeDocumentsByCase: jest.fn(async () => [{ intake_document_id: 'doc' }]),
  isIntakeDocumentReadyForReview: jest.fn(() => true),
}));

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-intake-review-decision-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_intake_review_decision';
const MIGRATIONS = [
  'pilot_slice_postgres.sql',
  'pilot_slice_postgres_data_retention_deletion_migration.sql',
  'pilot_slice_postgres_research_requirement_subject_migration.sql',
];

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let client: Client;
let POST: typeof import('../../../app/api/pilot/intake/review-action/route').POST;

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

async function seedCase(status: string): Promise<string> {
  const caseId = randomUUID();
  await client.query(
    `insert into pilot.intake_cases (organization_id, intake_case_id, status, summary, submitted_by_account_id)
     values ($1, $2, $3, 'ird case', $4)`,
    [ORG, caseId, status, ADMIN],
  );
  await client.query(
    `insert into pilot.intake_documents
       (organization_id, intake_document_id, intake_case_id, document_type, file_name, blob_path, classification, review_status)
     values ($1, $2, $3, 'athlete_registration', 'reg.pdf', 'intake/reg.pdf', 'restricted', $4)`,
    [ORG, randomUUID(), caseId, status],
  );
  return caseId;
}

function decide(caseId: string, action: 'approve' | 'reject', expectedStatus: string): NextRequest {
  return new NextRequest('http://localhost/api/pilot/intake/review-action', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ intake_case_id: caseId, action, notes: 'ird', expected_status: expectedStatus }),
  });
}

async function caseState(caseId: string) {
  const row = await client.query<{ status: string; review_status: string }>(
    `select c.status, d.review_status
       from pilot.intake_cases c
       join pilot.intake_documents d on d.organization_id = c.organization_id and d.intake_case_id = c.intake_case_id
      where c.organization_id = $1 and c.intake_case_id = $2`,
    [ORG, caseId],
  );
  return row.rows[0];
}

async function auditRows(caseId: string): Promise<number> {
  const row = await client.query<{ n: number }>(
    `select count(*)::int as n from pilot.audit_events
      where organization_id = $1 and entity_type = 'intake_case' and entity_id = $2`,
    [ORG, caseId],
  );
  return row.rows[0].n;
}

async function shadowEvents(caseId: string): Promise<number> {
  const row = await client.query<{ n: number }>(
    `select count(*)::int as n from pilot.shadow_events where organization_id = $1 and entity_id = $2`,
    [ORG, caseId],
  );
  return row.rows[0].n;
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
    }, 240_000);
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

  client = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await client.connect();
  for (const file of MIGRATIONS) {
    await client.query(await fs.readFile(path.join(INFRA_DIR, file), 'utf8'));
  }

  // The fault: a real Postgres error raised by the audit insert.
  await client.query('create table ird_fault (on_flag boolean not null)');
  await client.query(`
    create function ird_raise_fault() returns trigger language plpgsql as $$
    begin
      if exists (select 1 from ird_fault) then
        raise exception 'ird injected fault at audit_events';
      end if;
      return new;
    end $$`);
  await client.query(
    `create trigger ird_fault_audit before insert on pilot.audit_events
     for each row execute function ird_raise_fault()`,
  );

  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [ORG],
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, login_email, active_flag)
     values ($1, 'organization_admin', $2, 'microsoft', 'admin@ird.example', true)`,
    [ADMIN, ORG],
  );

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  // db.ts only honors this when NODE_ENV is exactly 'test' (Jest sets it).
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';

  ({ POST } = await import('../../../app/api/pilot/intake/review-action/route'));
});

afterAll(async () => {
  const { closePool } = await import('./db');
  await closePool();
  await client?.end();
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
  await client.query('delete from ird_fault');
});

test('a Reject over a promoted case, from a screen that showed it pending, is refused and changes nothing', async () => {
  const caseId = await seedCase('promoted');

  const response = await POST(decide(caseId, 'reject', 'pending_review'));

  expect(response.status).toBe(409);
  expect(((await response.json()) as { code: string }).code).toBe('INTAKE_CASE_CHANGED');
  expect(await caseState(caseId)).toEqual({ status: 'promoted', review_status: 'promoted' });
  expect(await auditRows(caseId)).toBe(0);
  expect(await shadowEvents(caseId)).toBe(0);
});

test('a Reject of a promoted case from a screen that showed it imported goes through', async () => {
  const caseId = await seedCase('promoted');

  const response = await POST(decide(caseId, 'reject', 'promoted'));

  expect(response.status).toBe(200);
  expect(await caseState(caseId)).toEqual({ status: 'rejected', review_status: 'rejected' });
  expect(await auditRows(caseId)).toBe(1);
});

test('an Approve over a promoted case stays refused, whatever the screen showed', async () => {
  const caseId = await seedCase('promoted');

  const response = await POST(decide(caseId, 'approve', 'promoted'));

  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(response.status).toBeLessThan(500);
  expect((await caseState(caseId)).status).toBe('promoted');
  expect(await auditRows(caseId)).toBe(0);
});

test('an Approve from a pending screen over a Reject made since is refused; from a screen that shows the Reject it goes through', async () => {
  const caseId = await seedCase('rejected');

  const stale = await POST(decide(caseId, 'approve', 'pending_review'));
  expect(stale.status).toBe(409);
  expect((await caseState(caseId)).status).toBe('rejected');

  const undo = await POST(decide(caseId, 'approve', 'rejected'));
  expect(undo.status).toBe(200);
  expect(await caseState(caseId)).toEqual({ status: 'approved', review_status: 'approved' });
  expect(await auditRows(caseId)).toBe(1);
});

test('an Approve and a Reject from the same pending screen at once: one commits, the other is refused 409', async () => {
  const caseId = await seedCase('pending_review');

  const [approve, reject] = await Promise.all([
    POST(decide(caseId, 'approve', 'pending_review')),
    POST(decide(caseId, 'reject', 'pending_review')),
  ]);

  expect([approve.status, reject.status].sort()).toEqual([200, 409]);
  expect(await caseState(caseId)).toEqual(approve.status === 200
    ? { status: 'approved', review_status: 'approved' }
    : { status: 'rejected', review_status: 'rejected' });
  expect(await auditRows(caseId)).toBe(1);
});

test.each(['approve', 'reject'] as const)('an audit write that fails leaves the case undecided (%s)', async (action) => {
  const caseId = await seedCase('pending_review');
  await client.query('insert into ird_fault (on_flag) values (true)');

  const response = await POST(decide(caseId, action, 'pending_review'));

  expect(response.status).toBe(500);
  expect(await caseState(caseId)).toEqual({ status: 'pending_review', review_status: 'pending_review' });
  // The shadow record follows the commit, so it is not written either.
  expect(await shadowEvents(caseId)).toBe(0);
});
