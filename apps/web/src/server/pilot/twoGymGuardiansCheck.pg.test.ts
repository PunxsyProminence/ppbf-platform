// Real PostgreSQL proof of the two-gym-guardians counts
// (scripts/pilot-check-two-gym-guardians.mjs): made-up logins, each named for
// what it holds, with a known answer for every count. The five answers all
// differ, so one count printed in another's place fails too.
//
// Spins up the disposable local-only embedded Postgres the other suites use.
// It NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client, type PoolClient } from 'pg';

import { otherGymUsingLogin } from './loginLeavesGym';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-two-gym-guardians-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const CHECK_SCRIPT = path.resolve(__dirname, '../../../scripts/pilot-check-two-gym-guardians.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const TEST_DB_NAME = 'ppbf_test_two_gym_guardians';

/* ts-jest compiles a plain `await import()` down to require(), which cannot
   load an ES module here. Building it through Function keeps a real dynamic
   import in the emitted code, honored under --experimental-vm-modules. */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const HOME = 'gym-tg-home';
const OTHER = 'gym-tg-other';
const THIRD = 'gym-tg-third';

type Count = 'a' | 'b' | 'c' | 'd' | 'e';
interface Login {
  id: string;
  /** [gym, role, active] */
  memberships?: Array<[string, string, boolean]>;
  /** Gyms holding a guardian record that names this login. */
  records?: string[];
  deleted?: boolean;
  counts: Count[];
}

/** Every login's home gym is HOME. */
const LOGINS: Login[] = [
  // Count nowhere.
  { id: 'tg-one-gym', memberships: [[HOME, 'parent', true]], records: [HOME], counts: [] },
  { id: 'tg-ended-parent-there', memberships: [[HOME, 'parent', true], [OTHER, 'parent', false]], records: [HOME], counts: [] },
  { id: 'tg-coach-in-both', memberships: [[HOME, 'coach', true], [OTHER, 'coach', true]], counts: [] },
  { id: 'tg-ended-parent-coach-there', memberships: [[HOME, 'parent', false], [OTHER, 'coach', true]], counts: [] },
  {
    id: 'tg-deleted', deleted: true, records: [HOME, OTHER], counts: [],
    memberships: [[HOME, 'parent', true], [OTHER, 'parent', true], [THIRD, 'coach', false]],
  },
  // An active membership elsewhere.
  { id: 'tg-parent-in-both', memberships: [[HOME, 'parent', true], [OTHER, 'parent', true]], records: [HOME], counts: ['a', 'd', 'e'] },
  { id: 'tg-coach-there', memberships: [[OTHER, 'coach', true]], records: [HOME], counts: ['a', 'd', 'e'] },
  { id: 'tg-coach-here-parent-there', memberships: [[HOME, 'coach', true], [OTHER, 'parent', true]], counts: ['a', 'd', 'e'] },
  // Home holds only an ended parent membership, so one gym uses the login.
  { id: 'tg-parent-there-only', memberships: [[HOME, 'parent', false], [OTHER, 'parent', true]], counts: ['a', 'd'] },
  // A switched-off staff membership elsewhere.
  { id: 'tg-off-coach-there', memberships: [[OTHER, 'coach', false]], records: [HOME], counts: ['b', 'd', 'e'] },
  { id: 'tg-off-admin-there', memberships: [[HOME, 'parent', true], [THIRD, 'organization_admin', false]], counts: ['b', 'd', 'e'] },
  // A guardian record elsewhere.
  { id: 'tg-record-there', memberships: [[HOME, 'parent', true]], records: [OTHER], counts: ['c', 'd', 'e'] },
  { id: 'tg-off-coach-here-record-there', memberships: [[HOME, 'coach', false]], records: [OTHER], counts: ['c', 'd', 'e'] },
  { id: 'tg-coach-here-record-there', memberships: [[HOME, 'coach', true]], records: [OTHER], counts: ['c', 'd', 'e'] },
  { id: 'tg-record-there-only', records: [OTHER], counts: ['c', 'd'] },
  // More than one of them, and more than one gym: still one login.
  {
    id: 'tg-everything', records: [HOME, OTHER, THIRD], counts: ['a', 'c', 'd', 'e'],
    memberships: [[HOME, 'parent', true], [OTHER, 'parent', true], [THIRD, 'parent', true]],
  },
  { id: 'tg-two-records-there', memberships: [[HOME, 'parent', true]], records: [OTHER, THIRD], counts: ['c', 'd', 'e'] },
];
const EXPECTED = { a: 5, b: 2, c: 6, d: 12, e: 10 };

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let db: Client;
let countTwoGymGuardians: (client: Client) => Promise<Record<Count, number>>;

const connectionStringFor = (database: string): string => `postgres://${PG_USER}:${PG_PASSWORD}@localhost:${PG_PORT}/${database}`;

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
      } else {
        server.close(() => reject(new Error('Could not determine a free port')));
      }
    });
  });
}

/** The check as its own process, the way check-database.yml runs it. */
function runCheck(connectionString: string) {
  return spawnSync(process.execPath, [CHECK_SCRIPT], {
    encoding: 'utf8',
    env: { ...process.env, AZURE_POSTGRES_CONNECTION_STRING: connectionString, NODE_ENV: 'test', PPBF_POSTGRES_DISABLE_SSL: 'true' },
  });
}

beforeAll(async () => {
  PG_PORT = await freePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  }) as ChildProcessByStdio<null, Readable, Readable>;
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => {
    stderrOutput += String(chunk);
  });
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      rl.close();
      reject(new Error(`Embedded Postgres did not become ready in time. stderr:\n${stderrOutput}`));
    }, 150_000);
    const rl = readline.createInterface({ input: serverProcess.stdout });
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
  await admin.query(`create database ${TEST_DB_NAME}`);
  await admin.end();

  db = new Client({ connectionString: connectionStringFor(TEST_DB_NAME) });
  await db.connect();
  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  await (helper.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>)(db, {
    infraDir: INFRA_DIR,
  });

  for (const gym of [HOME, OTHER, THIRD]) {
    await db.query(
      `insert into pilot.organizations (organization_id, organization_name, status) values ($1, 'Name of ' || $1, 'active')`,
      [gym],
    );
  }
  for (const { id, memberships = [], records = [], deleted = false } of LOGINS) {
    await db.query(
      `insert into pilot.accounts (account_id, login_email, role, organization_id, auth_provider, deleted_at)
       values ($1, $1 || '@example.test', 'parent', $2, 'magic_link', case when $3 then now() end)`,
      [id, HOME, deleted],
    );
    for (const [gym, role, active] of memberships) {
      await db.query(
        `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag) values ($1, $2, $3, $4)`,
        [id, gym, role, active],
      );
    }
    for (const gym of records) {
      await db.query(
        `insert into pilot.parents (organization_id, parent_id, account_id, full_name, email)
         values ($1, 'record-' || $2, $2, 'Person ' || $2, $2 || '@example.test')`,
        [gym, id],
      );
    }
  }
  // A guardian record nobody has a login for.
  await db.query(
    `insert into pilot.parents (organization_id, parent_id, full_name, email) values ($1, 'record-tg-no-login', 'No Login', 'tg-no-login@example.test')`,
    [OTHER],
  );

  const check = await nativeDynamicImport(pathToFileURL(CHECK_SCRIPT).href);
  countTwoGymGuardians = check.countTwoGymGuardians as typeof countTwoGymGuardians;
});

afterAll(async () => {
  await db?.end().catch(() => {});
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

test('each count is the number of logins made for it', async () => {
  for (const count of ['a', 'b', 'c', 'd', 'e'] as const) {
    expect([count, LOGINS.filter(({ counts }) => counts.includes(count)).length]).toEqual([count, EXPECTED[count]]);
  }
  expect(await countTwoGymGuardians(db)).toEqual(EXPECTED);
});

test('each login alone gives its own answer, so no two mistakes cancel out', async () => {
  for (const { id, counts } of LOGINS) {
    await db.query('begin');
    try {
      await db.query(`update pilot.accounts set deleted_at = now() where account_id <> $1`, [id]);
      // The check's own BEGIN would end up inside this transaction and its
      // ROLLBACK would end it, so only its SELECT is passed on.
      const selectOnly = {
        query: async (text: string) => (/^(BEGIN|ROLLBACK)/.test(text) ? { rows: [] } : db.query(text)),
      } as unknown as Client;
      const counted = await countTwoGymGuardians(selectOnly);
      const hit = (Object.keys(counted) as Count[]).filter((count) => counted[count] > 0);
      expect([id, hit]).toEqual([id, counts]);
    } finally {
      await db.query('rollback');
    }
  }
});

test("e is the code's own rule: otherGymUsingLogin, asked of each gym the login is a guardian in", async () => {
  const found: string[] = [];
  for (const { id, memberships = [], records = [], deleted } of LOGINS) {
    if (deleted) continue;
    const guardianIn = [...records, ...memberships.filter(([, role, active]) => role === 'parent' && active).map(([gym]) => gym)];
    for (const gym of guardianIn) {
      if (await otherGymUsingLogin(db as unknown as PoolClient, id, gym)) {
        found.push(id);
        break;
      }
    }
  }
  expect(found).toEqual(LOGINS.filter(({ counts }) => counts.includes('e')).map(({ id }) => id));
  expect((await countTwoGymGuardians(db)).e).toBe(found.length);
});

test('it prints the counts and nothing about anybody, and passes', () => {
  const { status, stdout, stderr } = runCheck(connectionStringFor(TEST_DB_NAME));
  expect(stdout).toBe([
    "PILOT TWO-GYM GUARDIANS CHECK: guardians' logins, deleted ones left out (read-only; nothing changed)",
    'a. active membership in a gym other than their home gym: 5',
    'b. switched-off staff membership in a gym other than their home gym: 2',
    'c. guardian record in a gym other than their home gym: 6',
    'd. any of a, b or c, each login once: 12',
    'e. guardian in one gym and used by another gym, each login once: 10',
    'Anything above 0 goes to the owner before #3162 ships.',
    '',
  ].join('\n'));
  expect(status).toBe(0);
  for (const seeded of [...LOGINS.map(({ id }) => id), HOME, OTHER, THIRD, 'example.test', 'record-', 'Person ', 'Name of ']) {
    expect(stdout + stderr).not.toContain(seeded);
  }
});

test('it fails when it cannot count: no connection string, or a database without the tables', () => {
  for (const connectionString of ['', connectionStringFor('postgres')]) {
    const { status, stdout, stderr } = runCheck(connectionString);
    expect(status).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toContain('PILOT TWO-GYM GUARDIANS CHECK FAIL');
  }
});

test('one SELECT, inside a read-only transaction that is rolled back', async () => {
  const sent: string[] = [];
  await countTwoGymGuardians({
    query: (text: string) => {
      sent.push(text.trim());
      return db.query(text);
    },
  } as unknown as Client);
  expect(sent).toEqual(['BEGIN TRANSACTION READ ONLY', expect.stringMatching(/^with /), 'ROLLBACK']);
});
