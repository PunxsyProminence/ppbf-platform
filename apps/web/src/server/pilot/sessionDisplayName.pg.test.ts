// Real PostgreSQL contract test for sessionDisplayName.ts: whose name the
// session bar shows. Every case must come back with the signed-in person's own
// name or nothing: never another person's, another gym's, an email or an
// account id. Spins up the disposable local embedded Postgres the other suites
// use. It never connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { NextRequest } from 'next/server';
import { Client } from 'pg';

import type { PilotPrincipal } from './auth';
import type { PilotRole } from './contracts';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-session-display-name-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let client: Client;
let resolvePrincipal: (request: NextRequest, withOwnName?: boolean) => Promise<PilotPrincipal | null>;
let sessionDisplayName: (principal: PilotPrincipal) => string | null;
let closePool: () => Promise<void>;
let withPoolClient: <T>(fn: () => Promise<T>) => Promise<T>;
let sessions = 0;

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

const GYM_A = 'org-own-name-a';
const GYM_B = 'org-own-name-b';
const ATHLETE_ID = 'ath-shared-id';

async function newGym(org: string): Promise<string> {
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [org],
  );
  return org;
}

async function account(accountId: string, role: string, email: string | null, org = GYM_A): Promise<void> {
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider, login_email)
     values ($1, $2, $3, 'microsoft', $4)`,
    [accountId, role, org, email],
  );
}

async function membership(accountId: string, org: string, role: string, active = true): Promise<void> {
  await client.query(
    'insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, $4)',
    [accountId, org, role, active],
  );
}

async function typedName(accountId: string, org: string, name: string): Promise<void> {
  await client.query(
    'insert into pilot.account_profiles (organization_id, account_id, staff_display_name) values ($1, $2, $3)',
    [org, accountId, name],
  );
}

async function athlete(org: string, name: string, athleteId = ATHLETE_ID): Promise<void> {
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
       emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, $3, '2012-01-01', 'x', 'active', 'x', true, 'acct-coach', now(), now())`,
    [org, athleteId, name],
  );
}

async function guardianRecord(org: string, parentId: string, accountId: string | null, name: string): Promise<void> {
  await client.query(
    'insert into pilot.parents (organization_id, parent_id, account_id, full_name) values ($1, $2, $3, $4)',
    [org, parentId, accountId, name],
  );
  await client.query(
    `insert into pilot.guardian_links (organization_id, parent_id, athlete_id, relationship_to_athlete)
     values ($1, $2, $3, 'guardian')`,
    [org, parentId, ATHLETE_ID],
  );
}

/** A real session for the account in that gym, resolved as the session route resolves it. */
async function sessionFor(accountId: string, role: PilotRole, org: string): Promise<NextRequest> {
  await client.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
     values ($1, $2, $3, true) on conflict (account_id, organization_id) do update set role = excluded.role`,
    [accountId, org, role],
  );
  const token = `token-${(sessions += 1)}`;
  await client.query(
    `insert into pilot.session_tokens (token_hash, account_id, organization_id, expires_at, sign_in_method)
     values ($1, $2, $3, now() + interval '1 hour', 'microsoft')`,
    [createHash('sha256').update(token).digest('hex'), accountId, org],
  );
  return new NextRequest('https://ppbf.example/', { headers: { cookie: `ppbf_pilot_session=${token}` } });
}

async function nameFor(accountId: string, role: PilotRole, org = GYM_A): Promise<string | null> {
  const principal = await resolvePrincipal(await sessionFor(accountId, role, org), true);
  expect(principal).not.toBeNull();
  const name = sessionDisplayName(principal!);
  expect(name ?? '').not.toContain('@');
  expect(name ?? '').not.toContain('acct-');
  return name;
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
  applyFullSchema = fullSchema.applyFullSchema as typeof applyFullSchema;
});

beforeAll(async () => {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query('create database own_name');
  await admin.end();
  client = new Client({ connectionString: connectionStringFor('own_name') });
  await client.connect();
  await applyFullSchema(client, { infraDir: INFRA_DIR });

  process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor('own_name');
  process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';
  ({ sessionDisplayName } = await import('./sessionDisplayName'));
  ({ resolvePrincipal } = await import('./auth'));
  ({ closePool, withPoolClient } = await import('./db'));

  for (const org of [GYM_A, GYM_B]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
      [org],
    );
  }

  await account('acct-coach', 'coach', 'pat.login@example.com');
  await membership('acct-coach', GYM_A, 'coach');
  await membership('acct-coach', GYM_B, 'coach');
  await typedName('acct-coach', GYM_A, 'Coach Test Alpha');
  await typedName('acct-coach', GYM_B, 'Test Bravo');

  await athlete(GYM_A, 'Test Athlete A');
  await athlete(GYM_B, 'Test Athlete B');

  await account('acct-kid-a', 'athlete', null, GYM_A);
  await account('acct-kid-b', 'athlete', null, GYM_B);
  await client.query('update pilot.accounts set athlete_id = $1 where account_id in ($2, $3)', [ATHLETE_ID, 'acct-kid-a', 'acct-kid-b']);

  await account('acct-guardian', 'parent', 'sam.guardian@example.com');
  // Alphabetical order and record-id order disagree on purpose.
  await guardianRecord(GYM_A, 'par-1', 'acct-guardian', 'Zed First Record');
  await guardianRecord(GYM_A, 'par-2', 'acct-guardian', 'Amy Second Record');
  await guardianRecord(GYM_B, 'par-1', 'acct-guardian', 'Test Guardian At B');
  await account('acct-other-guardian', 'parent', null);
  await guardianRecord(GYM_A, 'par-0', 'acct-other-guardian', 'Test Other Guardian');
  await guardianRecord(GYM_A, 'par-00', null, 'Test Unclaimed Record');

  // A coach who is also a guardian, with a record of their own.
  await guardianRecord(GYM_A, 'par-coach', 'acct-coach', 'Test Coach As Guardian');

  await account('acct-lapsed', 'coach', 'lee.lapsed@example.com');
  await membership('acct-lapsed', GYM_A, 'coach', false);
  await typedName('acct-lapsed', GYM_A, 'Typed While Active');

  await account('acct-was-coach', 'parent', null);
  await membership('acct-was-coach', GYM_A, 'parent');
  await typedName('acct-was-coach', GYM_A, 'Typed As Coach');

  await account('acct-board', 'staff', 'blair.board@example.com');
  await account('acct-owner', 'platform_owner', 'admin@example.com');
  await account('acct-no-email', 'coach', null);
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

test('two accounts whose athletes share an id in two gyms are each named their own', async () => {
  await expect(nameFor('acct-kid-a', 'athlete', GYM_A)).resolves.toBe('Test Athlete A');
  await expect(nameFor('acct-kid-b', 'athlete', GYM_B)).resolves.toBe('Test Athlete B');
});

test('a session in a gym that is not the account\'s athlete gym names no athlete', async () => {
  await expect(nameFor('acct-kid-a', 'athlete', GYM_B)).resolves.toBeNull();
});

test('a coach session on an account that also has an athlete id gets the staff name', async () => {
  await athlete(GYM_A, 'Test Coach As Athlete', 'ath-coach');
  await client.query(`update pilot.accounts set athlete_id = 'ath-coach' where account_id = 'acct-coach'`);
  await expect(nameFor('acct-coach', 'coach', GYM_A)).resolves.toBe('Test Alpha');
});

test('a guardian with several records gets the first by record id, never another person on the same child', async () => {
  await expect(nameFor('acct-guardian', 'parent')).resolves.toBe('Zed First Record');
  await expect(nameFor('acct-other-guardian', 'parent')).resolves.toBe('Test Other Guardian');
});

test('an unclaimed record names nobody', async () => {
  await account('acct-no-record', 'parent', null);
  await expect(nameFor('acct-no-record', 'parent')).resolves.toBeNull();
});

test('the same guardian at the other gym gets that gym\'s record', async () => {
  await expect(nameFor('acct-guardian', 'parent', GYM_B)).resolves.toBe('Test Guardian At B');
});

test('a coach who is also a guardian is named as a coach, by the gym they are signed in to', async () => {
  await expect(nameFor('acct-coach', 'coach')).resolves.toBe('Test Alpha');
  await expect(nameFor('acct-coach', 'coach', GYM_B)).resolves.toBe('Test Bravo');
});

test('an account whose membership is switched off has no session, so no name', async () => {
  const request = await sessionFor('acct-coach', 'coach', GYM_B);
  await client.query(
    `update pilot.organization_memberships set active_flag = false where account_id = 'acct-coach' and organization_id = $1`,
    [GYM_B],
  );
  const principal = await resolvePrincipal(request, true);
  await client.query(
    `update pilot.organization_memberships set active_flag = true where account_id = 'acct-coach' and organization_id = $1`,
    [GYM_B],
  );

  expect(principal).toBeNull();
});

test('a parent who used to be a coach is not named by the typed name', async () => {
  await expect(nameFor('acct-was-coach', 'parent')).resolves.toBeNull();
});

test('office staff and an account with no email: a name from their own login, or nothing', async () => {
  await expect(nameFor('acct-board', 'staff')).resolves.toBe('Blair Board');
  await expect(nameFor('acct-no-email', 'coach')).resolves.toBeNull();
});

test('a starting PIN reads no name at all, the login email included', async () => {
  await client.query(
    `update pilot.accounts set must_change_pin = true, login_email = 'kid.login@example.com' where account_id = 'acct-kid-a'`,
  );
  const principal = await resolvePrincipal(await sessionFor('acct-kid-a', 'athlete', GYM_A), true);
  await client.query(`update pilot.accounts set must_change_pin = false, login_email = null where account_id = 'acct-kid-a'`);

  expect(principal?.ownName).toEqual({
    own_athlete_name: null, own_parent_name: null, own_staff_name: null, own_login_email: null,
  });
});

test('the name needs no second connection: with nine of ten held it still comes back', async () => {
  const request = await sessionFor('acct-guardian', 'parent', GYM_A);
  let free!: () => void;
  const held = new Promise<void>((resolve) => { free = resolve; });
  let taken = 0;
  const holders = Array.from({ length: 9 }, () => withPoolClient(async () => {
    taken += 1;
    await held;
  }));
  try {
    while (taken < 9) await new Promise((resolve) => setTimeout(resolve, 10));
    const principal = await resolvePrincipal(request, true);
    expect(sessionDisplayName(principal!)).toBe('Zed First Record');
  } finally {
    free();
    await Promise.all(holders);
  }
});

test('without being asked, the session lookup reads no name', async () => {
  const request = await sessionFor('acct-guardian', 'parent', GYM_A);
  // Every statement the pool sends, by its text.
  const sent = jest.spyOn(Client.prototype, 'query');
  const lookup = () => sent.mock.calls.map(([text]) => String(text)).filter((text) => text.includes('pilot.session_tokens st'));
  try {
    const principal = await resolvePrincipal(request);
    expect(principal).not.toHaveProperty('ownName');
    expect(lookup()).toHaveLength(1);
    expect(lookup()[0]).not.toMatch(/own_(athlete|parent|staff)_name|own_login_email/);

    await resolvePrincipal(request, true);
    expect(lookup()[1]).toContain('own_athlete_name');
  } finally {
    sent.mockRestore();
  }
});

test('two athletes in one gym are each named their own', async () => {
  const gym = await newGym('org-own-name-pair');
  await athlete(gym, 'Test Pair One', 'ath-one');
  await athlete(gym, 'Test Pair Two', 'ath-two');
  for (const [accountId, athleteId] of [['acct-pair-one', 'ath-one'], ['acct-pair-two', 'ath-two']]) {
    await account(accountId, 'athlete', null, gym);
    await client.query('update pilot.accounts set athlete_id = $1 where account_id = $2', [athleteId, accountId]);
  }

  await expect(nameFor('acct-pair-one', 'athlete', gym)).resolves.toBe('Test Pair One');
  await expect(nameFor('acct-pair-two', 'athlete', gym)).resolves.toBe('Test Pair Two');
});

test('an athlete account bound to no record is never given the gym\'s only athlete', async () => {
  const gym = await newGym('org-own-name-only');
  await athlete(gym, 'Test Only Athlete', 'ath-only');
  await account('acct-unbound', 'athlete', null, gym);

  await expect(nameFor('acct-unbound', 'athlete', gym)).resolves.toBeNull();
});
