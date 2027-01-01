// Real PostgreSQL test for the ring-name takedown lock (WORK ITEM A-015): a
// member's own write must not end an active moderation lock on their ring name.
//
// What needs a real database to prove: that the lock check is part of the
// write. So the member's PATCH route runs here against profileDb's own SQL,
// including against a takedown that commits after the route has read "not
// locked". Spins up the disposable local embedded Postgres the other suites
// use. It never connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let activeClient: Client | null = null;

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows[0] ?? null;
  }),
}));

jest.mock('./http', () => ({ ...jest.requireActual('./http'), requirePrincipal: jest.fn() }));
jest.mock('./audit', () => ({ writePilotAuditEvent: jest.fn(async () => undefined) }));

import { NextRequest } from 'next/server';

import { PATCH } from '@/app/api/pilot/profile/me/route';
import { requirePrincipal } from './http';
import { clearNickname } from './profileDb';
import { NICKNAME_LOCK_HOURS } from './profileIdentity';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-ring-name-lock-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');

const ORG = 'org-rnl';
const ATHLETE = 'acct-rnl-athlete';
const COACH = 'acct-rnl-coach';
const SECOND_COACH = 'acct-rnl-coach-2';

/** Two connections, so a takedown can be held open while the member writes. */
let member: Client;
let staff: Client;
let memberPid: number;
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

async function addAccount(client: Client, accountId: string, role: string, org: string): Promise<void> {
  await client.query(
    `insert into pilot.accounts (account_id, login_email, role, organization_id, auth_provider)
     values ($1, $2, $3, $4, 'microsoft')`,
    [accountId, `${accountId}@example.com`, role, org],
  );
}

interface RingNameRow {
  display_nickname: string | null;
  cleared_at: string | null;
  cleared_by: string | null;
}

async function stored(): Promise<RingNameRow> {
  const { rows } = await member.query<RingNameRow>(
    `select display_nickname, nickname_cleared_at::text as cleared_at,
            nickname_cleared_by_account_id as cleared_by
       from pilot.account_profiles where organization_id = $1 and account_id = $2`,
    [ORG, ATHLETE],
  );
  return rows[0];
}

/** The row as a takedown `age` ago left it, or with no takedown at all. */
async function seed(name: string | null, age: string | null): Promise<void> {
  await member.query(
    `insert into pilot.account_profiles
       (organization_id, account_id, display_nickname, nickname_cleared_at, nickname_cleared_by_account_id)
     values ($1, $2, $3, now() - $4::interval, case when $4::text is null then null else $5 end)
     on conflict (organization_id, account_id) do update set
       display_nickname = excluded.display_nickname,
       nickname_cleared_at = excluded.nickname_cleared_at,
       nickname_cleared_by_account_id = excluded.nickname_cleared_by_account_id`,
    [ORG, ATHLETE, name, age, COACH],
  );
}

async function patchNickname(nickname: string | null): Promise<{ status: number; reason?: string }> {
  const response = await PATCH(new NextRequest('https://ppbf.example/api/pilot/profile/me', {
    method: 'PATCH',
    body: JSON.stringify({ nickname }),
  }));
  return { status: response.status, reason: (await response.json()).reason };
}

/**
 * The member's write starts while a coach's takedown is uncommitted, waits on
 * the row, and finishes after the takedown commits.
 */
async function patchDuringTakedown(nickname: string | null) {
  await staff.query('begin');
  activeClient = staff;
  await clearNickname(ORG, ATHLETE, COACH);
  activeClient = member;

  const write = patchNickname(nickname);
  for (let tries = 0; ; tries += 1) {
    const { rows } = await staff.query('select pg_blocking_pids($1) as blockers', [memberPid]);
    if (rows[0].blockers.length > 0) break;
    if (tries > 200) throw new Error("test bug: the member's write never waited on the takedown");
    await new Promise((resolve) => { setTimeout(resolve, 25); });
  }
  await staff.query('commit');
  return write;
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

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query('create database ring_name_lock');
  await admin.end();
  member = new Client({ connectionString: connectionStringFor('ring_name_lock') });
  staff = new Client({ connectionString: connectionStringFor('ring_name_lock') });
  await member.connect();
  await staff.connect();
  memberPid = (await member.query('select pg_backend_pid() as pid')).rows[0].pid;
  await applyFullSchema(member, { infraDir: INFRA_DIR });
  await member.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [ORG],
  );
  await addAccount(member, ATHLETE, 'athlete', ORG);
  await addAccount(member, COACH, 'coach', ORG);
  await addAccount(member, SECOND_COACH, 'coach', ORG);
});

beforeEach(() => {
  activeClient = member;
  jest.mocked(requirePrincipal).mockResolvedValue({
    accountId: ATHLETE, role: 'athlete', organizationId: ORG, athleteId: null,
  } as never);
});

afterAll(async () => {
  await staff?.end();
  await member?.end();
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

describe('a takedown lock outlasts the member\'s own writes', () => {
  test('locked, then the member clears, then re-sets: still locked, same time, same person', async () => {
    await seed('Thunder', null);
    await clearNickname(ORG, ATHLETE, COACH);
    const taken = await stored();
    expect(taken).toEqual({ display_nickname: null, cleared_at: expect.any(String), cleared_by: COACH });

    expect(await patchNickname(null)).toEqual({ status: 200 });
    expect(await stored()).toEqual(taken);

    expect(await patchNickname('Thunder')).toEqual({ status: 409, reason: 'locked_by_staff' });
    expect(await patchNickname('')).toEqual({ status: 200 });
    expect(await patchNickname('Lightning')).toEqual({ status: 409, reason: 'locked_by_staff' });
    expect(await stored()).toEqual(taken);
  });

  test('a clear that waited on a takedown does not lift it', async () => {
    await seed('Thunder', null);
    expect(await patchDuringTakedown(null)).toEqual({ status: 200 });
    expect(await stored()).toEqual({ display_nickname: null, cleared_at: expect.any(String), cleared_by: COACH });
  });

  test('a set that read "not locked" before the takedown landed is refused by the write', async () => {
    await seed('Thunder', null);
    expect(await patchDuringTakedown('Lightning')).toEqual({ status: 409, reason: 'locked_by_staff' });
    expect(await stored()).toEqual({ display_nickname: null, cleared_at: expect.any(String), cleared_by: COACH });
  });
});

// The coach screen states this length (CoachWorkspace.tsx), so it is what the
// server has to hold: no shorter, and not for ever.
describe('the lock lasts NICKNAME_LOCK_HOURS', () => {
  const lock = `${NICKNAME_LOCK_HOURS} hours`;

  test('a minute before the end, a clear and a set both leave it standing', async () => {
    await seed(null, `${lock} -1 minute`);
    const taken = await stored();
    expect(await patchNickname(null)).toEqual({ status: 200 });
    expect(await patchNickname('Lightning')).toEqual({ status: 409, reason: 'locked_by_staff' });
    expect(await stored()).toEqual(taken);
  });

  test('a second takedown starts the full length again, under the person who made it', async () => {
    await seed(null, `${lock} -60 minutes`);
    await clearNickname(ORG, ATHLETE, SECOND_COACH);
    const { rows } = await member.query(
      `select nickname_cleared_at > now() - interval '1 minute' as fresh, nickname_cleared_by_account_id as cleared_by
         from pilot.account_profiles where organization_id = $1 and account_id = $2`,
      [ORG, ATHLETE],
    );
    expect(rows).toEqual([{ fresh: true, cleared_by: SECOND_COACH }]);
  });

  test('once it has run out, the member can set a name again', async () => {
    await seed(null, `${lock} 1 second`);
    expect(await patchNickname('Lightning')).toEqual({ status: 200 });
    expect(await stored()).toEqual({ display_nickname: 'Lightning', cleared_at: null, cleared_by: null });
  });

  test('once it has run out, the member\'s own clear leaves no takedown record', async () => {
    await seed(null, `${lock} 1 second`);
    expect(await patchNickname(null)).toEqual({ status: 200 });
    expect(await stored()).toEqual({ display_nickname: null, cleared_at: null, cleared_by: null });
  });
});

test('with no takedown, a member\'s own clear sets no lock', async () => {
  await seed('Thunder', null);
  expect(await patchNickname(null)).toEqual({ status: 200 });
  expect(await stored()).toEqual({ display_nickname: null, cleared_at: null, cleared_by: null });
  expect(await patchNickname('Lightning')).toEqual({ status: 200 });
});
