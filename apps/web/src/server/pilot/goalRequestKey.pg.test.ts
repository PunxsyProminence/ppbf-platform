// Real PostgreSQL test for the goal request key (WORK ITEM A-013c):
// pilot_slice_postgres_goal_request_key_migration.sql, its runner, and the real
// POST /api/pilot/goals over the real upsertGoal and audit write.
//
// What needs a real database to prove:
//   * a retry of one key makes no second goal, also when two sends meet. Every
//     withTransaction runs on a connection of its own with a real BEGIN/COMMIT,
//     and the held-open cases first see the second send WAITING in
//     pg_stat_activity, so the unique index decides, not the order of the test;
//   * the key is one athlete's, in one gym;
//   * the goal and its audit row commit together;
//   * what goals/list and goals/get send: exactly the keys they sent before.
//
// Only the principal is stood in. Disposable, local-only embedded Postgres; it
// NEVER connects to production or staging.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

/* ts-jest compiles a plain `await import()` down to require(), which cannot
   load an ES module here. Building it through Function keeps a real dynamic
   import in the emitted code, honored under --experimental-vm-modules. */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let activeClient: Client | null = null;
let activeConnectionString: string | null = null;

jest.mock('./db', () => ({
  ...jest.requireActual('./db'),
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    if (!activeConnectionString) throw new Error('test bug: no active embedded database');
    const own = new Client({ connectionString: activeConnectionString, application_name: 'goalkey-tx' });
    await own.connect();
    try {
      await own.query('BEGIN');
      try {
        const result = await fn(own);
        await own.query('COMMIT');
        return result;
      } catch (error) {
        await own.query('ROLLBACK').catch(() => {});
        throw error;
      }
    } finally {
      await own.end();
    }
  }),
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    return (await activeClient.query(text, params)).rows[0] ?? null;
  }),
}));

// The routes take their principal from here; the rest of http stays real.
jest.mock('./http', () => ({ ...jest.requireActual('./http'), requirePrincipal: jest.fn() }));

import { NextRequest } from 'next/server';

import { POST as getPOST } from '@/app/api/pilot/goals/get/route';
import { GET as listGET } from '@/app/api/pilot/goals/list/route';
import { POST as goalPOST } from '@/app/api/pilot/goals/route';
import { POST as updatePOST } from '@/app/api/pilot/goals/update/route';
import { upsertGoal } from './entities';
import { requirePrincipal } from './http';
import type { PilotGoal } from './contracts';

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-goal-request-key-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-goal-request-key-migration.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_goal_request_key_migration.sql';
const INDEX = 'pilot_goals_one_per_request_key';
const CHECK = 'pilot_goals_request_key_check';
const NOT_READY = 'GOAL_REQUEST_KEY_NOT_READY';
const REUSED = 'GOAL_REQUEST_KEY_REUSED';

const TEMPLATE_DB = 'goalkey_template';
const MODULE_DB = 'goalkey_module';

// The fixture: two gyms, each with a coach and an athlete of the SAME athlete id;
// the first gym has a second athlete.
const ORG = 'org-goalkey';
const OTHER_ORG = 'org-goalkey-other';
const COACH = 'acct-goalkey-coach';
const OTHER_COACH = 'acct-goalkey-other-coach';
const ATHLETE = 'ath-goalkey-1';
const TEAMMATE = 'ath-goalkey-2';

type Apply = (client: Client, sql: string) => Promise<void>;
type ApplyWithRetry = (
  client: Client, sql: string, options?: { attempts?: number; delayMs?: () => number; onRetry?: () => void | Promise<void> },
) => Promise<number>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let applyRunner: Apply;
let applyWithRetry: ApplyWithRetry;
let describeFailure: (error: unknown) => string;
let migrationSql: string;
let moduleClient: Client;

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

async function adminQuery(statements: string[]): Promise<void> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  try {
    for (const statement of statements) await admin.query(statement);
  } finally {
    await admin.end();
  }
}

/** The whole schema in the `all` order (this migration last), and the fixture. */
async function buildTemplate(): Promise<void> {
  await adminQuery([`drop database if exists ${TEMPLATE_DB} with (force)`, `create database ${TEMPLATE_DB}`]);
  const client = new Client({ connectionString: connectionStringFor(TEMPLATE_DB) });
  await client.connect();
  try {
    await applyFullSchema(client, { infraDir: INFRA_DIR });
    for (const [org, coach, athletes] of [[ORG, COACH, [ATHLETE, TEAMMATE]], [OTHER_ORG, OTHER_COACH, [ATHLETE]]] as const) {
      await client.query(
        `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
        [org],
      );
      await client.query(
        `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
        [coach, org],
      );
      for (const athlete of athletes) {
        await client.query(
          `insert into pilot.athletes
             (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag,
              coach_id, created_at, updated_at)
           values ($1, $2, 'Key Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
          [org, athlete, coach],
        );
      }
    }
  } finally {
    await client.end();
  }
}

/** A database copied from the template, or an empty one. */
async function freshDatabase(name: string, schema: 'full' | 'none' = 'full'): Promise<Client> {
  await adminQuery([
    `drop database if exists ${name} with (force)`,
    schema === 'full' ? `create database ${name} template ${TEMPLATE_DB}` : `create database ${name}`,
  ]);
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

/** Inserts one goal row directly, with the given key (or none). */
async function insertGoal(client: Client, org: string, athlete: string, requestKey: string | null): Promise<string> {
  const goalId = randomUUID();
  await client.query(
    `insert into pilot.goals (organization_id, goal_id, athlete_id, title, target_date, metric, status, created_at, updated_at, request_key)
     values ($1, $2, $3, 'Land the jab', '2026-12-31', 'reps', 'active', now(), now(), $4)`,
    [org, goalId, athlete, requestKey],
  );
  return goalId;
}

const principalOf = (athleteId: string | null, organizationId = ORG, role = 'athlete') => ({
  accountId: `acct-${role}-${athleteId ?? 'none'}`, role, organizationId, athleteId, sessionToken: 't', authProvider: 'ppbf_local',
});

function signIn(principal: ReturnType<typeof principalOf>) {
  (requirePrincipal as jest.Mock).mockResolvedValue(principal);
}

function entry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    athlete_id: ATHLETE,
    title: 'Land the jab',
    target_date: '2026-12-31',
    metric: 'reps',
    status: 'active',
    category: 'Boxing',
    progress_percent: 0,
    created_at: '2026-12-01T10:00:00.000Z',
    updated_at: '2026-12-01T10:00:00.000Z',
    ...overrides,
  };
}

const post = (pathname: string, body: unknown) => new NextRequest(`http://localhost${pathname}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

async function create(body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await goalPOST(post('/api/pilot/goals', body));
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** Every goal in the module database, whichever gym or athlete. */
async function goals(): Promise<Array<Record<string, unknown>>> {
  return (await moduleClient.query('select * from pilot.goals order by organization_id, athlete_id, goal_id')).rows;
}

async function auditedGoalIds(): Promise<string[]> {
  const rows = await moduleClient.query(`select entity_id from pilot.audit_events where entity_type = 'goal' and event_type = 'create'`);
  return rows.rows.map((row) => row.entity_id as string).sort();
}

/** Returns once a transaction of these tests is waiting on a lock; fails if none ever is. */
async function untilASendWaits(): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    const waiting = await moduleClient.query(
      `select 1 from pg_stat_activity
        where datname = $1 and application_name = 'goalkey-tx' and wait_event_type = 'Lock' and query like 'insert into pilot.goals%'`,
      [MODULE_DB],
    );
    if (waiting.rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('no second send ever waited on the index');
}

const goalPayload = (overrides: Partial<PilotGoal> = {}) => ({ ...entry(), goal_id: randomUUID(), ...overrides }) as PilotGoal;

async function dbRefusal(promise: Promise<unknown>): Promise<{ code?: string; constraint?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as { code?: string; constraint?: string };
  }
  throw new Error('expected the write to be refused');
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
      reject(new Error(`Embedded Postgres exited early (code ${code}). stderr:\n${stderrOutput}`));
    });
  });

  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = fullSchema.applyFullSchema as typeof applyFullSchema;
  const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
  applyRunner = runner.applyMigrationTransaction as Apply;
  applyWithRetry = runner.applyMigrationWithRetry as ApplyWithRetry;
  describeFailure = runner.describeFailure as typeof describeFailure;
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');

  await buildTemplate();
  moduleClient = await freshDatabase(MODULE_DB);
  activeClient = moduleClient;
  activeConnectionString = connectionStringFor(MODULE_DB);
});

beforeEach(async () => {
  signIn(principalOf(ATHLETE));
  await moduleClient.query('delete from pilot.goals');
  await moduleClient.query('delete from pilot.audit_events');
});

afterAll(async () => {
  activeClient = null;
  activeConnectionString = null;
  await moduleClient?.end().catch(() => {});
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

describe('POST /api/pilot/goals with a request key', () => {
  test('a retry of the same key is answered with the goal already stored: one goal, one audit row', async () => {
    const key = randomUUID();
    const first = await create(entry({ request_key: key }));
    expect(first).toEqual({ status: 200, body: { ok: true, goal_id: expect.any(String) } });

    // Another client id and other clock stamps are still the same entry; the first stamps stay.
    const retry = await create(entry({
      request_key: key, goal_id: 'client-picked', created_at: '2026-12-02T10:00:00.000Z', updated_at: '2026-12-02T10:00:00.000Z',
    }));
    expect(retry).toEqual({ status: 200, body: { ok: true, goal_id: first.body.goal_id, replayed: true } });

    const stored = await goals();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ goal_id: first.body.goal_id, request_key: key, created_at: new Date('2026-12-01T10:00:00.000Z') });
    expect(await auditedGoalIds()).toEqual([first.body.goal_id]);
  });

  test('a retry matches when category and progress were left out', async () => {
    const key = randomUUID();
    const body = entry({ request_key: key, category: undefined, progress_percent: undefined });
    const first = await create(body);
    expect((await create(body)).body).toEqual({ ok: true, goal_id: first.body.goal_id, replayed: true });
    expect(await goals()).toHaveLength(1);
  });

  test('five sends of one key at once make one goal, and every one is answered with it', async () => {
    const key = randomUUID();
    const answers = await Promise.all(Array.from({ length: 5 }, () => create(entry({ request_key: key }))));

    const stored = await goals();
    expect(stored).toHaveLength(1);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200, 200, 200]);
    expect(new Set(answers.map((answer) => answer.body.goal_id))).toEqual(new Set([stored[0].goal_id]));
    expect(answers.filter((answer) => answer.body.replayed === true)).toHaveLength(4);
    expect(await auditedGoalIds()).toEqual([stored[0].goal_id]);
  });

  test.each([
    ['commits: the waiting send is a replay of it', true],
    ['rolls back: the waiting send makes the goal', false],
  ])('a send that arrives while the first is still open waits; the first %s', async (_name, commits) => {
    const key = randomUUID();
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => { release = resolve; });
    let wrote: () => void = () => {};
    const written = new Promise<void>((resolve) => { wrote = resolve; });

    const first = upsertGoal(ORG, goalPayload(), { mode: 'create' }, {
      requestKey: key,
      afterWrite: async () => {
        wrote();
        await released;
        if (!commits) throw new Error('the first send fails');
      },
    }).then((value) => ({ value, error: null }), (error: Error) => ({ value: null, error }));
    await written;
    const second = create(entry({ request_key: key }));
    try {
      await untilASendWaits();
    } finally {
      release();
    }
    const [one, two] = await Promise.all([first, second]);

    const stored = await goals();
    expect(stored).toHaveLength(1);
    expect(two.status).toBe(200);
    expect(two.body.goal_id).toBe(stored[0].goal_id);
    if (commits) {
      expect(one.value).toEqual({ goalId: stored[0].goal_id, replayed: false });
      expect(two.body.replayed).toBe(true);
    } else {
      expect(one.error?.message).toBe('the first send fails');
      expect(two.body).not.toHaveProperty('replayed');
    }
  });

  // Both sends go through the route. The first is held after its goal is written,
  // by a lock on the audit table, until the second is seen waiting on the index.
  test('two sends that meet under a REPEATABLE READ database default: both 200, one goal, one audit row', async () => {
    const key = randomUUID();
    await moduleClient.query(`alter database ${MODULE_DB} set default_transaction_isolation = 'repeatable read'`);
    const holder = new Client({ connectionString: connectionStringFor(MODULE_DB) });
    await holder.connect();
    try {
      expect((await holder.query('show default_transaction_isolation')).rows[0].default_transaction_isolation).toBe('repeatable read');
      await holder.query('begin');
      await holder.query('lock table pilot.audit_events in share mode');
      const both = Promise.all([create(entry({ request_key: key })), create(entry({ request_key: key }))]);
      try {
        await untilASendWaits();
      } finally {
        await holder.query('rollback');
      }
      const answers = await both;

      const stored = await goals();
      expect(stored).toHaveLength(1);
      expect(answers.map((answer) => [answer.status, answer.body.goal_id])).toEqual([[200, stored[0].goal_id], [200, stored[0].goal_id]]);
      expect(answers.filter((answer) => answer.body.replayed === true)).toHaveLength(1);
      expect(await auditedGoalIds()).toEqual([stored[0].goal_id]);
    } finally {
      await holder.end();
      await moduleClient.query(`alter database ${MODULE_DB} reset default_transaction_isolation`);
    }
  });

  test('two different entries under one key at once: one is stored, the other is a 409', async () => {
    const key = randomUUID();
    const answers = await Promise.all([
      create(entry({ request_key: key })), create(entry({ request_key: key, title: 'Slip the cross' })),
    ]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    const stored = await goals();
    expect(stored).toHaveLength(1);
    expect(answers.find((answer) => answer.status === 200)?.body.goal_id).toBe(stored[0].goal_id);
  });

  test.each([
    ['title', { title: 'Slip the cross' }],
    ['target_date', { target_date: '2027-01-01' }],
    ['metric', { metric: 'rounds' }],
    ['status', { status: 'paused' }],
    ['category', { category: 'Fitness' }],
    ['category to none', { category: null }],
    ['progress_percent', { progress_percent: 10 }],
    ['progress_percent to none', { progress_percent: null }],
  ])('the same key with a different %s is a 409 and nothing is written', async (_field, change) => {
    const key = randomUUID();
    await create(entry({ request_key: key }));
    const before = await goals();

    const reused = await create(entry({ request_key: key, ...change }));

    expect(reused.status).toBe(409);
    expect(reused.body).toMatchObject({
      error: 'This save was already used for a goal that is different now. Nothing new was saved.', code: REUSED,
    });
    expect(await goals()).toEqual(before);
    expect(await auditedGoalIds()).toHaveLength(1);
  });

  test('a goal changed since keeps its key: a late retry of the first send is a 409, not a second goal', async () => {
    const key = randomUUID();
    const { body } = await create(entry({ request_key: key }));
    const updated = await updatePOST(post('/api/pilot/goals/update', entry({ goal_id: body.goal_id, progress_percent: 40 })));
    expect(updated.status).toBe(200);

    expect((await create(entry({ request_key: key }))).status).toBe(409);
    const stored = await goals();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ progress_percent: 40, request_key: key });
  });

  test('an update that names a request key is refused and changes nothing', async () => {
    const { body } = await create(entry({ request_key: 'key-1' }));
    const before = await goals();
    const refused = await updatePOST(post('/api/pilot/goals/update', entry({ goal_id: body.goal_id, title: 'Slip the cross', request_key: 'key-2' })));
    expect(refused.status).toBe(400);
    expect(await goals()).toEqual(before);
  });

  test("another athlete's same key is their own goal, and each retry finds only its own", async () => {
    const key = randomUUID();
    const mine = await create(entry({ request_key: key }));
    signIn(principalOf(TEAMMATE));
    const theirs = await create(entry({ request_key: key, athlete_id: TEAMMATE, title: 'Slip the cross' }));
    expect(theirs).toEqual({ status: 200, body: { ok: true, goal_id: expect.any(String) } });
    expect(theirs.body.goal_id).not.toBe(mine.body.goal_id);

    expect((await create(entry({ request_key: key, athlete_id: TEAMMATE, title: 'Slip the cross' }))).body)
      .toEqual({ ok: true, goal_id: theirs.body.goal_id, replayed: true });
    expect(await goals()).toHaveLength(2);
  });

  test('the same athlete id and key in another gym is that gym\'s own goal', async () => {
    const key = randomUUID();
    const here = await create(entry({ request_key: key }));
    signIn(principalOf(ATHLETE, OTHER_ORG));
    const there = await create(entry({ request_key: key }));
    expect(there).toEqual({ status: 200, body: { ok: true, goal_id: expect.any(String) } });
    expect(there.body.goal_id).not.toBe(here.body.goal_id);
    expect((await create(entry({ request_key: key }))).body).toEqual({ ok: true, goal_id: there.body.goal_id, replayed: true });

    expect((await goals()).map((goal) => [goal.organization_id, goal.goal_id])).toEqual([
      [ORG, here.body.goal_id], [OTHER_ORG, there.body.goal_id],
    ]);
  });

  test("a known key does not open another athlete's goal: the caller is refused first", async () => {
    const key = randomUUID();
    const mine = await create(entry({ request_key: key }));
    signIn(principalOf(TEAMMATE));
    const refused = await create(entry({ request_key: key }));
    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).not.toContain(String(mine.body.goal_id));
    expect(await goals()).toHaveLength(1);
  });

  test('without a key every send is a new goal, as before; a null key is no key', async () => {
    await create(entry());
    await create(entry());
    await create(entry({ request_key: null }));
    const stored = await goals();
    expect(stored).toHaveLength(3);
    expect(stored.map((goal) => goal.request_key)).toEqual([null, null, null]);
    expect(await auditedGoalIds()).toEqual(stored.map((goal) => goal.goal_id).sort());
  });

  test('a different key is a new goal', async () => {
    await create(entry({ request_key: randomUUID() }));
    await create(entry({ request_key: randomUUID() }));
    expect(await goals()).toHaveLength(2);
  });

  // The audit write inserts its own row first and the telemetry row last, so the
  // second case fails after the audit row is written.
  test.each([
    ['audit write', 'a key', 'pilot.audit_events', randomUUID()],
    ['write after the audit row', 'a key', 'pilot.shadow_telemetry_events', randomUUID()],
    ['audit write', 'no key', 'pilot.audit_events', undefined],
    ['write after the audit row', 'no key', 'pilot.shadow_telemetry_events', undefined],
  ])('a failed %s, with %s, leaves no goal and no audit row, and the retry saves both', async (_name, _keyed, table, key) => {
    await moduleClient.query(`alter table ${table} add constraint goalkey_refuse check (false) not valid`);
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect((await create(entry({ request_key: key }))).status).toBe(500);
      expect(await goals()).toHaveLength(0);
      expect(await auditedGoalIds()).toEqual([]);
    } finally {
      logged.mockRestore();
      await moduleClient.query(`alter table ${table} drop constraint goalkey_refuse`);
    }
    const retry = await create(entry({ request_key: key }));
    expect(retry.body).toEqual({ ok: true, goal_id: expect.any(String) });
    expect(await auditedGoalIds()).toEqual([retry.body.goal_id]);
  });
});

describe('goal readers do not carry the key', () => {
  const FULL_ROW = [
    'athlete_id', 'category', 'created_at', 'goal_id', 'goal_kind', 'metric', 'organization_id', 'own_words', 'progress_percent',
    'reached_at', 'set_by_role', 'status', 'target_date', 'title', 'updated_at', 'why_it_matters',
  ];

  test.each([
    ['athlete', FULL_ROW],
    ['coach', FULL_ROW],
    ['organization_admin', ['category', 'created_at', 'goal_id', 'metric', 'progress_percent', 'status', 'target_date', 'title']],
  ])('goals/list and goals/get send the %s the keys they always sent', async (role, keys) => {
    const { body } = await create(entry({ request_key: randomUUID() }));
    signIn(role === 'athlete' ? principalOf(ATHLETE) : principalOf(null, ORG, role));

    for (const extra of ['', '&smart_only=1']) {
      const list = await listGET(new NextRequest(`http://localhost/api/pilot/goals/list?athlete_id=${ATHLETE}${extra}`));
      expect(list.status).toBe(200);
      const { items } = (await list.json()) as { items: Array<Record<string, unknown>> };
      expect(items.map((item) => Object.keys(item).sort())).toEqual([keys]);
    }
    const got = (await (await getPOST(post('/api/pilot/goals/get', { goal_id: body.goal_id }))).json()) as { goal: Record<string, unknown> };
    expect(Object.keys(got.goal).sort()).toEqual(keys);
  });

  // The named list must be the whole table but the key: a column added later is
  // put on one side or the other here, not dropped from the athlete's row unseen.
  test('the full row is every column of pilot.goals but request_key', async () => {
    const columns = await moduleClient.query(
      `select column_name from information_schema.columns where table_schema = 'pilot' and table_name = 'goals'`,
    );
    expect(columns.rows.map((row) => row.column_name as string).sort()).toEqual([...FULL_ROW, 'request_key'].sort());
  });
});

describe('goal request key migration', () => {
  test('a key names at most one goal of an athlete; re-applying through the runner keeps it so', async () => {
    const client = await freshDatabase('goalkey_one_per_athlete');
    try {
      const key = randomUUID();
      const first = await insertGoal(client, ORG, ATHLETE, key);
      await applyRunner(client, migrationSql);
      await applyRunner(client, migrationSql);

      const second = await dbRefusal(insertGoal(client, ORG, ATHLETE, key));
      expect(second.code).toBe('23505');
      expect(second.constraint).toBe(INDEX);

      const rows = await client.query(
        'select goal_id from pilot.goals where organization_id = $1 and athlete_id = $3 and request_key = $2',
        [ORG, key, ATHLETE],
      );
      expect(rows.rows).toEqual([{ goal_id: first }]);
    } finally {
      await client.end();
    }
  });

  test('the same key for another athlete or in another gym is a different key; goals without a key are unlimited', async () => {
    const client = await freshDatabase('goalkey_other_gym');
    try {
      const key = randomUUID();
      await insertGoal(client, ORG, ATHLETE, key);
      await insertGoal(client, ORG, TEAMMATE, key);
      await insertGoal(client, OTHER_ORG, ATHLETE, key);
      await insertGoal(client, ORG, ATHLETE, null);
      await insertGoal(client, ORG, ATHLETE, null);
      const keyed = await client.query('select count(*)::int as n from pilot.goals where request_key = $1', [key]);
      expect(keyed.rows[0].n).toBe(3);
      const unkeyed = await client.query(
        'select count(*)::int as n from pilot.goals where organization_id = $1 and request_key is null',
        [ORG],
      );
      expect(unkeyed.rows[0].n).toBe(2);
    } finally {
      await client.end();
    }
  });

  test('a key is refused blank, all spaces, or over 200 characters; 200 is kept as sent', async () => {
    const client = await freshDatabase('goalkey_limits');
    try {
      for (const bad of ['', '   ', 'k'.repeat(201)]) {
        const refused = await dbRefusal(insertGoal(client, ORG, ATHLETE, bad));
        expect(refused.code).toBe('23514');
        expect(refused.constraint).toBe(CHECK);
      }
      const longest = ` ${'k'.repeat(198)} `;
      const goalId = await insertGoal(client, ORG, ATHLETE, longest);
      const row = await client.query(
        'select request_key from pilot.goals where organization_id = $1 and goal_id = $2',
        [ORG, goalId],
      );
      expect(row.rows[0].request_key).toBe(longest);
    } finally {
      await client.end();
    }
  });

  test('a goal made before the migration keeps a NULL key', async () => {
    const client = await freshDatabase('goalkey_before');
    try {
      // The table as it stood before this file: the column (and with it the check and the index)
      // is not there.
      await client.query('alter table pilot.goals drop column request_key');
      const goalId = randomUUID();
      await client.query(
        `insert into pilot.goals (organization_id, goal_id, athlete_id, title, target_date, metric, status, created_at, updated_at)
         values ($1, $2, $3, 'Land the jab', '2026-12-31', 'reps', 'active', now(), now())`,
        [ORG, goalId, ATHLETE],
      );

      await applyRunner(client, migrationSql);

      const row = await client.query(
        'select request_key from pilot.goals where organization_id = $1 and goal_id = $2',
        [ORG, goalId],
      );
      expect(row.rows).toEqual([{ request_key: null }]);
    } finally {
      await client.end();
    }
  });

  test('the file holds nothing destructive and adds its check only when this table has none of that name', () => {
    const sql = migrationSql.toLowerCase().replace(/--.*$/gm, '');
    expect(sql).not.toMatch(/\bdrop\b/);
    expect(sql).not.toMatch(/\btruncate\b/);
    expect(sql).not.toMatch(/\bdelete\s+from\b/);
    expect(sql).not.toMatch(/\bupdate\s+pilot\./);
    // A re-run (the `all` chain) must not re-validate the check under an exclusive lock.
    expect(sql).toMatch(new RegExp(
      `if not exists \\(\\s*select 1 from pg_constraint\\s+where conname = '${CHECK}'\\s+`
      + `and conrelid = to_regclass\\('pilot\\.goals'\\)`,
    ));
  });

  test('a re-run leaves the check as it is; the runner refuses a same-named check with a wider rule', async () => {
    const client = await freshDatabase('goalkey_check_wide');
    try {
      const checkOid = () => client.query(
        `select oid from pg_constraint where conname = $1 and conrelid = to_regclass('pilot.goals')`,
        [CHECK],
      );
      const before = await checkOid();
      expect(before.rows).toHaveLength(1);
      await applyRunner(client, migrationSql);
      expect((await checkOid()).rows).toEqual(before.rows);

      await client.query(`alter table pilot.goals drop constraint ${CHECK}`);
      await client.query(
        `alter table pilot.goals add constraint ${CHECK} check (request_key is null or length(request_key) <= 2000)`,
      );
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: check_ready`);
    } finally {
      await client.end();
    }
  });

  test('the runner refuses a same-named index that is not unique, not valid, over the gym and the key alone, or without the partial predicate', async () => {
    const client = await freshDatabase('goalkey_index');
    try {
      await client.query(`drop index pilot.${INDEX}`);
      await client.query(`create index ${INDEX} on pilot.goals(organization_id, athlete_id, request_key) where request_key is not null`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: index_ready`);

      await client.query(`drop index pilot.${INDEX}`);
      await client.query(`create unique index ${INDEX} on pilot.goals(organization_id, request_key) where request_key is not null`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: index_ready`);

      await client.query(`drop index pilot.${INDEX}`);
      await client.query(`create unique index ${INDEX} on pilot.goals(organization_id, athlete_id, request_key)`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: index_ready`);

      // What a failed concurrent build leaves behind: the right name and definition, enforcing nothing.
      await client.query(`drop index pilot.${INDEX}`);
      await applyRunner(client, migrationSql);
      await client.query(`update pg_index set indisvalid = false where indexrelid = to_regclass('pilot.${INDEX}')`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: index_ready`);
    } finally {
      await client.end();
    }
  });

  test('the runner refuses a result without the check, and a pre-existing column that is NOT NULL or has a default', async () => {
    const client = await freshDatabase('goalkey_column');
    try {
      await expect(
        applyRunner(client, `alter table pilot.goals drop constraint ${CHECK}`),
      ).rejects.toThrow(`${NOT_READY}: check_ready`);

      await client.query('alter table pilot.goals drop column request_key');
      await client.query(`alter table pilot.goals add column request_key text not null default 'k'`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: column_ready`);

      await client.query('alter table pilot.goals drop column request_key');
      await client.query(`alter table pilot.goals add column request_key text default 'k'`);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: column_ready`);
    } finally {
      await client.end();
    }
  });

  test('the runner refuses a result it did not produce', async () => {
    const client = await freshDatabase('goalkey_not_ready', 'none');
    try {
      await expect(applyRunner(client, 'select 1')).rejects.toThrow(NOT_READY);
    } finally {
      await client.end();
    }
  });

  test('a busy lock is tried again, and gives up with nothing applied', async () => {
    const client = await freshDatabase('goalkey_busy');
    const holder = new Client({ connectionString: connectionStringFor('goalkey_busy') });
    await holder.connect();
    try {
      await client.query('alter table pilot.goals drop column request_key');
      await holder.query('begin');
      await holder.query('lock table pilot.goals in access share mode');
      const quick = migrationSql.replace(/^alter table/m, "set local lock_timeout = '200ms';\nalter table");
      expect(quick).not.toBe(migrationSql);
      await expect(applyWithRetry(client, quick, { attempts: 2, delayMs: () => 1 })).rejects.toThrow(
        'GOAL_REQUEST_KEY_LOCK_BUSY: a lock was still held after 2 attempts (SQLSTATE 55P03); nothing was applied, re-run in a quiet window',
      );
      const column = await client.query(`select 1 from pg_attribute where attrelid = 'pilot.goals'::regclass and attname = 'request_key'`);
      expect(column.rows).toEqual([]);

      const attempts = await applyWithRetry(client, quick, {
        attempts: 5, delayMs: () => 1, onRetry: async () => { await holder.query('rollback'); },
      });
      expect(attempts).toBe(2);
    } finally {
      await holder.end();
      await client.end();
    }
  });

  /** The runner as the workflow starts it: its own process, given only the environment. */
  async function runCli(connectionString: string, expectedDatabase: string): Promise<{ code: number | null; output: string }> {
    const child = spawn(process.execPath, [RUNNER_PATH], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NODE_ENV: 'test',
        PPBF_POSTGRES_DISABLE_SSL: 'true',
        AZURE_POSTGRES_CONNECTION_STRING: connectionString,
        PPBF_EXPECTED_POSTGRES_HOSTNAME: 'localhost',
        PPBF_EXPECTED_POSTGRES_DATABASE: expectedDatabase,
      },
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    const code = await new Promise<number | null>((resolve) => { child.once('close', resolve); });
    return { code, output };
  }

  test('the runner applies it from the command line, and prints a driver error as a fixed message and its SQLSTATE', async () => {
    const client = await freshDatabase('goalkey_cli');
    await client.end();
    const applied = await runCli(connectionStringFor('goalkey_cli'), 'goalkey_cli');
    expect(applied.output).toContain('PILOT GOAL REQUEST KEY MIGRATION PASS');
    expect(applied.code).toBe(0);

    // PostgreSQL's own words here would be: database "goalkey_absent" does not exist.
    const absent = await runCli(connectionStringFor('goalkey_absent'), 'goalkey_absent');
    expect(absent).toEqual({ code: 1, output: 'PILOT GOAL REQUEST KEY MIGRATION FAIL\nGOAL_REQUEST_KEY_CONNECT_FAILED (SQLSTATE 3D000)\n' });

    const elsewhere = await runCli(connectionStringFor('goalkey_cli'), 'another_database');
    expect(elsewhere).toEqual({ code: 1, output: 'PILOT GOAL REQUEST KEY MIGRATION FAIL\nPOSTGRES_TARGET_MISMATCH\n' });
  });

  test('a connection cut while the runner waits is reported the same way, with no driver text or stack', async () => {
    const holder = await freshDatabase('goalkey_cut');
    try {
      await holder.query('begin');
      await holder.query('lock table pilot.goals in access share mode');
      const run = runCli(connectionStringFor('goalkey_cut'), 'goalkey_cut');
      let cut = 0;
      for (let i = 0; i < 300 && cut === 0; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        cut = (await moduleClient.query(
          `select pg_terminate_backend(pid) from pg_stat_activity
            where datname = 'goalkey_cut' and wait_event_type = 'Lock' and pid <> pg_backend_pid()`,
        )).rows.length;
      }
      expect(cut).toBe(1);
      expect(await run).toEqual({ code: 1, output: 'PILOT GOAL REQUEST KEY MIGRATION FAIL\nGOAL_REQUEST_KEY_APPLY_FAILED (SQLSTATE 57P01)\n' });
    } finally {
      await holder.end();
    }
  });

  test('a failure this runner did not word is never printed in its own words', () => {
    const withCode = (code: unknown) => Object.assign(new Error('postgres://user:secret@host/db refused'), { code });
    expect(describeFailure(withCode('42501'))).toBe('GOAL_REQUEST_KEY_APPLY_FAILED (SQLSTATE 42501)');
    for (const code of ['EPIPE', 'ECONNREFUSED', '42501 secret', 42501, undefined]) {
      expect(describeFailure(withCode(code))).toBe('GOAL_REQUEST_KEY_APPLY_FAILED (no SQLSTATE)');
    }
    expect(describeFailure('postgres://user:secret@host/db')).toBe('GOAL_REQUEST_KEY_APPLY_FAILED (no SQLSTATE)');
  });
});
