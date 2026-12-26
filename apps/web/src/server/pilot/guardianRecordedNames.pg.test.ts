// Real PostgreSQL contract test for guardianRecordedNames.ts and its one
// caller, GET /api/pilot/admin/staff: which guardians a gym's organization
// admin is given a recorded name for, and that the platform staff list, on the
// same rows, is given none. Spins up the disposable local embedded Postgres the
// other suites use. It never connects to production or staging.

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

import { staffListNameFor } from '@/src/shared/staffListNames';

// Only who is asking is faked; requireRole, jsonError and every read are real.
const mockPrincipal = jest.fn();
jest.mock('./http', () => ({
  ...jest.requireActual('./http'),
  requireMicrosoftAuthenticatedPrincipal: (request: unknown) => mockPrincipal(request),
  requireMicrosoftOrAttestedLocalPinPrincipal: (request: unknown) => mockPrincipal(request),
}));

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-guardian-recorded-names-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let client: Client;
let listGuardianRecordedNames: (organizationId: string) => Promise<Map<string, string>>;
let adminStaff: (request: NextRequest) => Promise<Response>;
let platformStaff: (request: NextRequest) => Promise<Response>;
let closePool: () => Promise<void>;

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

const GYM_A = 'org-guardian-names-a';
const GYM_B = 'org-guardian-names-b';

async function member(accountId: string, role: string, orgs: string[] = [GYM_A], active = true): Promise<void> {
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, login_email)
     values ($1, $2, $3, 'microsoft', $1 || '.login@example.test')`,
    [accountId, role, orgs[0]],
  );
  for (const org of orgs) {
    await client.query(
      'insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, $4)',
      [accountId, org, role, active],
    );
  }
}

/** A guardian record with a phone and an email of its own, which must never come back. */
async function record(parentId: string, accountId: string | null, name: string, org = GYM_A): Promise<void> {
  await client.query(
    `insert into pilot.parents (organization_id, parent_id, account_id, full_name, phone, email)
     values ($1, $2, $3, $4, '555-0100', 'record.email@example.test')`,
    [org, parentId, accountId, name],
  );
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


  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  const applyFullSchema = fullSchema.applyFullSchema as (client: Client, opts: { infraDir: string }) => Promise<unknown>;
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query('create database guardian_names');
  await admin.end();
  client = new Client({ connectionString: connectionStringFor('guardian_names') });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor('guardian_names');
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  ({ listGuardianRecordedNames } = await import('./guardianRecordedNames'));
  ({ closePool } = await import('./db'));
  ({ GET: adminStaff } = await import('@/app/api/pilot/admin/staff/route'));
  ({ GET: platformStaff } = await import('@/app/api/pilot/platform/staff/route'));

  for (const org of [GYM_A, GYM_B]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [org],
    );
  }

  await member('acct-linked', 'parent');
  await record('par-linked', 'acct-linked', 'Test Linked Guardian');
  await member('acct-coach', 'coach');
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
       emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, 'ath-1', 'Test Athlete', '2015-01-01', 'x', 'active', 'x', true, 'acct-coach', now(), now())`,
    [GYM_A],
  );
  await client.query(
    `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete)
     values ($1, 'par-linked', 'ath-1', 'guardian')`,
    [GYM_A],
  );
  await member('acct-unlinked', 'parent');
  await record('par-unlinked', 'acct-unlinked', '  Test Unlinked Guardian ');
  // Inserted out of order; alphabetical and record-id order disagree on purpose.
  await member('acct-two', 'parent');
  await record('par-two-b', 'acct-two', 'Amy Second Record');
  await record('par-two-a', 'acct-two', 'Zed First Record');
  await member('acct-none', 'parent');
  await record('par-paper', null, 'Test Paper Only');
  await member('acct-both', 'parent', [GYM_A, GYM_B]);
  await record('par-both', 'acct-both', 'Test Both At A');
  await record('par-both', 'acct-both', 'Test Both At B', GYM_B);
  // In gym A too, but only gym B holds a record.
  await member('acct-record-at-b', 'parent', [GYM_A, GYM_B]);
  await record('par-at-b', 'acct-record-at-b', 'Test Recorded At B', GYM_B);
  await member('acct-only-b', 'parent', [GYM_B]);
  await record('par-only-b', 'acct-only-b', 'Test Only At B', GYM_B);
  // A record of gym A on a login that is no member of gym A.
  await record('par-not-member', 'acct-only-b', 'Test Not A Member');
  await record('par-coach', 'acct-coach', 'Test Coach As Guardian');
  await member('acct-off', 'parent', [GYM_A], false);
  await record('par-off', 'acct-off', 'Test Switched Off');
  await member('acct-deleted', 'parent');
  await record('par-deleted', 'acct-deleted', 'Test Deleted Guardian');
  await client.query(`update pilot.accounts set deleted_at = now(), active_flag = false where account_id = 'acct-deleted'`);
  await member('acct-address', 'parent');
  await record('par-address', 'acct-address', 'typed.address@example.test');
  await member('acct-wide', 'parent');
  await record('par-wide', 'acct-wide', 'typed.wide\uFF20example.test');
  await member('acct-id', 'parent');
  await record('par-id', 'acct-id', 'ACCT-ID');
  await member('acct-inside', 'parent');
  await record('par-inside', 'acct-inside', 'Test Inside (acct-inside)');
  // The id inside a longer word is not the id: this name is kept.
  await member('ace', 'parent');
  await record('par-ace', 'ace', 'Grace Test');
  // Role words name nobody: the first is what intake stored for "no name given".
  await member('dana.filler', 'parent');
  await record('par-filler', 'dana.filler', 'Guardian');
  await member('acct-filler-folded', 'parent');
  await record('par-filler-folded', 'acct-filler-folded', '  PARENT ');
  await member('acct-filler-both', 'parent');
  await record('par-filler-both', 'acct-filler-both', 'parent  /  Guardian');
  // A role word inside a name is part of the name.
  await member('acct-surname', 'parent');
  await record('par-surname', 'acct-surname', 'Test Guardian');
  // The first record decides, even when the second holds a proper name.
  await member('acct-then-clean', 'parent');
  await record('par-then-a', 'acct-then-clean', 'typed.first@example.test');
  await record('par-then-b', 'acct-then-clean', 'Test Later Record');
  await member('acct-filler-then', 'parent');
  await record('par-filler-then-a', 'acct-filler-then', 'Guardian');
  await record('par-filler-then-b', 'acct-filler-then', 'Test Later Filler');
  await member('acct-blank', 'parent');
  await record('par-blank', 'acct-blank', '   ');
});

afterAll(async () => {
  await closePool?.();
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

const NAMES_AT_A = {
  'acct-linked': 'Test Linked Guardian',
  'acct-unlinked': 'Test Unlinked Guardian',
  'acct-two': 'Zed First Record',
  'acct-both': 'Test Both At A',
  'acct-off': 'Test Switched Off',
  ace: 'Grace Test',
  'acct-surname': 'Test Guardian',
};

test('names each guardian of the gym, linked or not, and the first record by id when there are two', async () => {
  // The whole answer: no coach, no paper-only record, no deleted login, no
  // record holding an address, an id or nothing, and nobody of gym B.
  expect(Object.fromEntries(await listGuardianRecordedNames(GYM_A))).toEqual(NAMES_AT_A);
});

test('another gym is answered with its own records only', async () => {
  expect(Object.fromEntries(await listGuardianRecordedNames(GYM_B))).toEqual({
    'acct-both': 'Test Both At B',
    'acct-record-at-b': 'Test Recorded At B',
    'acct-only-b': 'Test Only At B',
  });
  expect((await listGuardianRecordedNames('org-nobody')).size).toBe(0);
});

type Row = { account_id: string; login_email: string | null; role: string; guardian_recorded_name?: string | null };

test("the admin's staff read carries the name on every guardian's row and on no other, and no phone or email of the record", async () => {
  mockPrincipal.mockResolvedValue({ accountId: 'acct-admin', organizationId: GYM_A, role: 'organization_admin' });
  // A gym named in the address is not read: the session's gym is.
  const response = await adminStaff(new NextRequest(`https://ppbf.example/api/pilot/admin/staff?organization_id=${GYM_B}`));
  expect(response.status).toBe(200);
  const text = await response.text();
  const { members } = JSON.parse(text) as { members: Row[] };

  const guardians = members.filter((row) => row.role === 'parent');
  expect(guardians).toHaveLength(19);
  // A deleted guardian's login is not listed at all (PEOPLE-DELETED-GUARDIAN-1).
  expect(text).not.toContain('acct-deleted');
  for (const row of guardians) {
    expect(row.guardian_recorded_name).toBe(NAMES_AT_A[row.account_id as keyof typeof NAMES_AT_A] ?? null);
  }
  expect(members.find((row) => row.account_id === 'acct-coach')).not.toHaveProperty('guardian_recorded_name');
  expect(text).not.toMatch(/555-0100|record\.email|typed\.|Test (Paper|Only|Not|Coach As|Deleted|Recorded|Inside|Later|Both At B)/);
  // The one record id sent is the existing guardian link's.
  expect(text.match(/par-[a-z-]+/g)).toEqual(['par-linked']);
});

test('a guardian recorded only as "Guardian" is sent no name, so the row is named by the login', async () => {
  mockPrincipal.mockResolvedValue({ accountId: 'acct-admin', organizationId: GYM_A, role: 'organization_admin' });
  const response = await adminStaff(new NextRequest('https://ppbf.example/api/pilot/admin/staff'));
  const { members } = (await response.json()) as { members: Row[] };
  const row = members.find((candidate) => candidate.account_id === 'dana.filler') as Row;

  expect(row.guardian_recorded_name).toBeNull();
  // What the People page reads next (recordedNameFor).
  expect(staffListNameFor(row)).toBe('Dana Filler Login');
});

test("the platform staff read, on the same gym, lists the guardians and holds none of their recorded names", async () => {
  mockPrincipal.mockResolvedValue({ accountId: 'acct-owner', organizationId: '__platform__', role: 'platform_owner' });
  const response = await platformStaff(new NextRequest(`https://ppbf.example/api/pilot/platform/staff?organization_id=${GYM_A}`));
  expect(response.status).toBe(200);
  const text = await response.text();
  const { members } = JSON.parse(text) as { members: Row[] };

  expect(members.filter((row) => row.role === 'parent')).toHaveLength(19);
  expect(text).not.toContain('acct-deleted');
  expect(text).not.toContain('guardian_recorded_name');
  const recorded = await client.query<{ full_name: string }>('select trim(full_name) as full_name from pilot.parents');
  // The id typed as a name is that account's own id in another case; blank is nothing.
  for (const { full_name: name } of recorded.rows) if (name) expect(text).not.toContain(name);
});
