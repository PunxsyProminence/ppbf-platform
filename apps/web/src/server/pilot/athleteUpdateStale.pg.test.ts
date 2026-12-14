// Real PostgreSQL proof for OFFICE-1 item 1: a save from a tab opened earlier
// cannot put back an old emergency contact, coach or weight class over a save
// made since.
//
// WHAT IT PROVES
//
//   1. TWO TABS. Both open the same athlete. The first saves a new emergency
//      contact. The second, still showing the old one, saves a weight class:
//      it is refused 409, and nothing of the first save is lost -- the new
//      contact stands in both columns, the weight class is unchanged, and
//      only the first save's audit row exists.
//   2. "LEFT THE GYM" FROM A STALE TAB is refused the same way.
//   3. AT ONCE. Two saves made from the same opened values, run together:
//      one commits, the other waits on the row lock and is refused 409.
//   4. THE AUDIT ROW IS PART OF THE SAVE. A real Postgres error raised by the
//      audit insert leaves the athlete row as it was.
//
// The route runs for real on the real db.ts against the embedded database.
// Only the signed-in principal is stubbed. Spins up the same disposable,
// local-only embedded Postgres the other .pg suites use. It NEVER connects
// to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

jest.setTimeout(300_000);

const ORG = 'org-aus';
const ADMIN = 'aus-admin';
const COACH = 'aus-coach';
const ATHLETE = 'AUS-ATH';

jest.mock('./http', () => ({
  ...jest.requireActual('./http'),
  requirePrincipal: jest.fn(async () => ({
    accountId: 'aus-admin',
    role: 'organization_admin',
    organizationId: 'org-aus',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
  })),
}));

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-update-stale-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_athlete_update_stale';
const MIGRATIONS = [
  'pilot_slice_postgres.sql',
  'pilot_slice_postgres_data_retention_deletion_migration.sql',
  'pilot_slice_postgres_emergency_contact_note_migration.sql',
];

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let client: Client;
let POST: typeof import('../../../app/api/pilot/athletes/update/route').POST;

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

// What both tabs opened with.
const OPENED = {
  full_name: 'Aus Athlete',
  dob: '2012-04-07',
  weight_class: '106',
  gym_status: 'training',
  emergency_contact: 'First contact 555-0100',
  active_flag: true,
  coach_id: COACH,
};

function saveRequest(changes: Partial<typeof OPENED>, opened: typeof OPENED = OPENED): NextRequest {
  return new NextRequest('http://localhost/api/pilot/athletes/update', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ athlete_id: ATHLETE, ...opened, ...changes, opened }),
  });
}

async function athleteRow() {
  const row = await client.query<{
    weight_class: string;
    emergency_contact: string;
    emergency_contact_note: string;
    active_flag: boolean;
    coach_id: string;
  }>(
    `select weight_class, emergency_contact, emergency_contact_note, active_flag, coach_id
       from pilot.athletes where organization_id = $1 and athlete_id = $2`,
    [ORG, ATHLETE],
  );
  return row.rows[0];
}

async function auditRows(): Promise<number> {
  const row = await client.query<{ n: number }>(
    `select count(*)::int as n from pilot.audit_events where organization_id = $1 and entity_type = 'athlete'`,
    [ORG],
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
  await client.query('create table aus_fault (on_flag boolean not null)');
  await client.query(`
    create function aus_raise_fault() returns trigger language plpgsql as $$
    begin
      if exists (select 1 from aus_fault) then
        raise exception 'aus injected fault at audit_events';
      end if;
      return new;
    end $$`);
  await client.query(
    `create trigger aus_fault_audit before insert on pilot.audit_events
     for each row execute function aus_raise_fault()`,
  );

  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [ORG],
  );
  for (const [accountId, role] of [[ADMIN, 'organization_admin'], [COACH, 'coach']] as const) {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider, login_email, active_flag)
       values ($1, $2, $3, 'microsoft', $4, true)`,
      [accountId, role, ORG, `${accountId}@aus.example`],
    );
    await client.query(
      `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
       values ($1, $2, $3, true)`,
      [accountId, ORG, role],
    );
  }

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(TEST_DB_NAME);
  // db.ts only honors this when NODE_ENV is exactly 'test' (Jest sets it).
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';

  ({ POST } = await import('../../../app/api/pilot/athletes/update/route'));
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
  await client.query('delete from aus_fault');
  await client.query('delete from pilot.audit_events where organization_id = $1', [ORG]);
  await client.query('delete from pilot.athletes where organization_id = $1', [ORG]);
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
       emergency_contact, emergency_contact_note, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $7, true, $8, now(), now())`,
    [ORG, ATHLETE, OPENED.full_name, OPENED.dob, OPENED.weight_class, OPENED.gym_status, OPENED.emergency_contact, COACH],
  );
});

test('two tabs: the second save is refused, and nothing of the first is lost', async () => {
  const first = await POST(saveRequest({ emergency_contact: 'Second contact 555-0199' }));
  expect(first.status).toBe(200);

  const second = await POST(saveRequest({ weight_class: '112' }));
  expect(second.status).toBe(409);
  expect(((await second.json()) as { code: string }).code).toBe('ATHLETE_RECORD_CHANGED');

  expect(await athleteRow()).toEqual({
    weight_class: '106',
    emergency_contact: 'Second contact 555-0199',
    emergency_contact_note: 'Second contact 555-0199',
    active_flag: true,
    coach_id: COACH,
  });
  expect(await auditRows()).toBe(1);
});

test('"left the gym" from a tab that still shows the old record is refused the same way', async () => {
  expect((await POST(saveRequest({ weight_class: '112' }))).status).toBe(200);

  const stale = await POST(saveRequest({ active_flag: false }));

  expect(stale.status).toBe(409);
  expect((await athleteRow()).active_flag).toBe(true);
  expect((await athleteRow()).weight_class).toBe('112');
});

test('a save from the record as it now stands goes through', async () => {
  expect((await POST(saveRequest({ emergency_contact: 'Second contact 555-0199' }))).status).toBe(200);

  const reopened = { ...OPENED, emergency_contact: 'Second contact 555-0199' };
  const again = await POST(saveRequest({ weight_class: '112' }, reopened));

  expect(again.status).toBe(200);
  expect(await athleteRow()).toEqual(expect.objectContaining({
    weight_class: '112',
    emergency_contact: 'Second contact 555-0199',
  }));
});

test('two saves from the same opened values at once: one commits, the other is refused 409', async () => {
  const [a, b] = await Promise.all([
    POST(saveRequest({ emergency_contact: 'Second contact 555-0199' })),
    POST(saveRequest({ coach_id: ADMIN })),
  ]);

  expect([a.status, b.status].sort()).toEqual([200, 409]);
  expect(await auditRows()).toBe(1);
});

test('an audit write that fails leaves the athlete record as it was', async () => {
  await client.query('insert into aus_fault (on_flag) values (true)');

  const response = await POST(saveRequest({ emergency_contact: 'Second contact 555-0199' }));

  expect(response.status).toBe(500);
  expect((await athleteRow()).emergency_contact).toBe('First contact 555-0100');
  expect((await athleteRow()).emergency_contact_note).toBe('First contact 555-0100');
});
