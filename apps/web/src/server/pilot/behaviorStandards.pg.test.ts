// Real PostgreSQL-backed contract test for the behavior-standards
// migration (module 125).
//
// What needs proving that reading SQL cannot prove: the table creates from
// nothing and the recognitions link column/FK are added additively; the
// migration re-applies as a no-op; a recognition can carry a typed
// standard link (and survives the standard being retired); and -- the
// point of the module -- NO per-athlete conduct table is created here.
//
// Spins up the same disposable, local-only embedded Postgres the other
// migration suites use. It NEVER connects to production or staging.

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

// Only the session is faked. The route, the athlete gate, the module and the
// database pool are the real ones (RECOG-RETRY cases at the end).
jest.mock('./http', () => {
  const actual = jest.requireActual('./http');
  return { ...actual, requirePrincipal: jest.fn() };
});

import { POST } from '../../../app/api/pilot/coach/behavior-standards/route';
import { closePool } from './db';
import { requirePrincipal } from './http';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-behavior-standards-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_behavior_standards_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-behavior-standards-migration.mjs',
);

// Jest's CJS transform rewrites a bare `import()` into `require()`, which
// cannot load an ESM .mjs runner. Building the import through `new Function`
// keeps a real dynamic import in the emitted code, which Node honors under
// --experimental-vm-modules (the flag every test:migrations:* script already
// passes). Same pattern as activityLog.pg.test.ts.
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

const ORG_ID = 'org-standards';
const OTHER_ORG_ID = 'org-elsewhere';
const ADMIN_ID = 'acct-standards-admin';
const COACH_ID = 'acct-standards-coach';
const ATHLETE_ID = 'ath-standards-1';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
let achievementsSql: string;
let baseSchemaSql: string;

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

async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await client.query(baseSchemaSql);
  await client.query(achievementsSql);
  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [org],
    );
  }
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'organization_admin', $2, 'microsoft'), ($3, 'coach', $2, 'microsoft')
     on conflict do nothing`,
    [ADMIN_ID, ORG_ID, COACH_ID],
  );
  await client.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Standards Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())
     on conflict do nothing`,
    [ORG_ID, ATHLETE_ID, COACH_ID],
  );
  return client;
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

  baseSchemaSql = await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8');
  achievementsSql = await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres_achievements_migration.sql'), 'utf8');
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');

  const runnerModule = await nativeDynamicImport(pathToFileURL(MIGRATION_RUNNER_PATH).href);
  applyMigrationTransaction = runnerModule.applyMigrationTransaction as (
    client: Client,
    sql: string,
  ) => Promise<void>;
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







describe('behavior standards migration', () => {
  test('adds standards and the typed recognition link, re-applies cleanly, and creates no conduct log', async () => {
    const client = await freshDatabase('standards_fresh');
    try {
      await client.query(migrationSql);
      await client.query(migrationSql);

      await client.query(
        `insert into pilot.behavior_standards
           (organization_id, standard_id, standard_name, recognition_kind, created_by_account_id)
         values ($1, 'std-1', 'Reset after frustration', 'took_the_correction', $2)`,
        [ORG_ID, ADMIN_ID],
      );

      // Meeting a standard is an ordinary recognition carrying a typed link.
      await client.query(
        `insert into pilot.recognitions
           (organization_id, recognition_id, athlete_id, coach_account_id, coach_display_name, kind, note, standard_id)
         values ($1, 'rec-1', $2, $3, 'Coach A', 'took_the_correction', 'walked away and came back', 'std-1')`,
        [ORG_ID, ATHLETE_ID, ADMIN_ID],
      );

      // A link to a standard that does not exist is refused.
      await expect(client.query(
        `insert into pilot.recognitions
           (organization_id, recognition_id, athlete_id, coach_account_id, coach_display_name, kind, standard_id)
         values ($1, 'rec-bad', $2, $3, 'Coach A', 'took_the_correction', 'std-nope')`,
        [ORG_ID, ATHLETE_ID, ADMIN_ID],
      )).rejects.toMatchObject({ code: '23503' });

      // Recognitions without a standard stay legal -- most are not about one.
      await client.query(
        `insert into pilot.recognitions
           (organization_id, recognition_id, athlete_id, coach_account_id, coach_display_name, kind)
         values ($1, 'rec-2', $2, $3, 'Coach A', 'good_partner')`,
        [ORG_ID, ATHLETE_ID, ADMIN_ID],
      );

      // THE POINT: this migration creates no per-athlete conduct table.
      const conductTables = await client.query(
        `select table_name from information_schema.tables
         where table_schema = 'pilot'
           and (table_name like '%conduct%' or table_name like '%discipline%' or table_name like '%behavior_incident%')`,
      );
      expect(conductTables.rows).toEqual([]);

      const linked = await client.query(
        `select recognition_id, standard_id from pilot.recognitions where organization_id = $1 order by recognition_id`,
        [ORG_ID],
      );
      expect(linked.rows).toEqual([
        { recognition_id: 'rec-1', standard_id: 'std-1' },
        { recognition_id: 'rec-2', standard_id: null },
      ]);
    } finally {
      await client.end();
    }
  });
});

// The runner's OWN readiness assertion, not just the SQL it applies.
//
// Every case above applies `migrationSql` with a plain `client.query`, which
// proves the schema and proves nothing about
// scripts/pilot-apply-behavior-standards-migration.mjs's READINESS_QUERY -- the
// assertion that gates the dispatch, and the code whose first real execution
// is against a live environment at the most expensive possible moment. #488
// is what that costs: an assertion that could not pass on ANY database,
// found only by a staging dispatch it then blocked.
//
// The query is never restated here. `applyMigrationTransaction` is imported
// out of the shipped runner and executes the shipped READINESS_QUERY, so
// this cannot stay green while the runner rots.
describe('behavior standards runner readiness assertion', () => {
  test('the real runner REFUSES a database where the migration never ran', async () => {
    const client = await freshDatabase('behstd_rdy_no');
    try {
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(
        /BEHAVIOR_STANDARDS_NOT_READY/,
      );
    } finally {
      await client.end();
    }
  });

  test('the real runner ACCEPTS a correctly migrated database, and a re-apply stays a no-op', async () => {
    const client = await freshDatabase('behstd_rdy_ok');
    try {
      await applyMigrationTransaction(client, migrationSql);
      // The `all` chain re-runs every migration on every dispatch (#489), so
      // the second pass has to survive its own first pass.
      await applyMigrationTransaction(client, migrationSql);
    } finally {
      await client.end();
    }
  });
});

// RECOG-RETRY: a retry after a lost reply must save one recognition. Driven
// through the route on the schema production runs (every migration, in order).
describe('a retried recognize', () => {
  const DB_NAME = 'standards_retry';
  const REQUEST_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const ROW_ID = `recog_${REQUEST_ID}`;
  const mockPrincipal = requirePrincipal as jest.Mock;
  const savedEnv = {
    AZURE_POSTGRES_CONNECTION_STRING: process.env.AZURE_POSTGRES_CONNECTION_STRING,
    PPBF_POSTGRES_DISABLE_SSL: process.env.PPBF_POSTGRES_DISABLE_SSL,
  };
  let db: Client;

  const base = { action: 'recognize', standard_id: 'std-a', athlete_id: 'ath-a', note: 'came back' };

  const signIn = (accountId: string, organizationId = ORG_ID, role = 'coach') =>
    mockPrincipal.mockResolvedValue({ accountId, role, organizationId, athleteId: null });

  const send = async (body: Record<string, unknown>) => {
    const response = await POST(new NextRequest('http://localhost/api/pilot/coach/behavior-standards', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }));
    return { status: response.status, body: await response.json() };
  };

  const rows = async () => (await db.query(
    `select organization_id, recognition_id, athlete_id, coach_account_id, kind, note, standard_id, created_at
     from pilot.recognitions order by organization_id, recognition_id`,
  )).rows;

  beforeAll(async () => {
    const admin = new Client({ connectionString: connectionStringFor('postgres') });
    await admin.connect();
    await admin.query(`create database ${DB_NAME}`);
    await admin.end();
    db = new Client({ connectionString: connectionStringFor(DB_NAME) });
    await db.connect();
    const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
    await (helper.applyFullSchema as (client: Client) => Promise<unknown>)(db);
    process.env.AZURE_POSTGRES_CONNECTION_STRING = connectionStringFor(DB_NAME);
    process.env.PPBF_POSTGRES_DISABLE_SSL = 'true';

    for (const org of [ORG_ID, OTHER_ORG_ID]) {
      await db.query(
        `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
        [org],
      );
    }
    for (const [account, org] of [['coach-a', ORG_ID], ['coach-b', ORG_ID], ['coach-else', OTHER_ORG_ID]]) {
      await db.query(
        `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
        [account, org],
      );
    }
    for (const [athlete, org, coach] of [['ath-a', ORG_ID, 'coach-a'], ['ath-b', ORG_ID, 'coach-a'], ['ath-else', OTHER_ORG_ID, 'coach-else']]) {
      await db.query(
        `insert into pilot.athletes
           (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
         values ($1, $2, 'Test Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())`,
        [org, athlete, coach],
      );
    }
  });

  beforeEach(async () => {
    await db.query('delete from pilot.recognitions');
    await db.query('delete from pilot.behavior_standards');
    for (const [org, standard, kind] of [
      [ORG_ID, 'std-a', 'took_the_correction'],
      [ORG_ID, 'std-same-kind', 'took_the_correction'],
      [OTHER_ORG_ID, 'std-a', 'took_the_correction'],
    ]) {
      await db.query(
        `insert into pilot.behavior_standards
           (organization_id, standard_id, standard_name, recognition_kind, created_by_account_id)
         values ($1, $2, $2, $3, 'coach-a')`,
        [org, standard, kind],
      );
    }
    signIn('coach-a');
  });

  afterAll(async () => {
    await closePool().catch(() => {});
    await db?.end();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test('the same id saves one recognition and answers as the first send did', async () => {
    const first = await send({ ...base, recognition_id: REQUEST_ID });
    const saved = await rows();
    const retry = await send({ ...base, recognition_id: REQUEST_ID.toUpperCase() });

    expect(first).toEqual({ status: 200, body: { item: { recognition_id: ROW_ID } } });
    expect(retry).toEqual(first);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      recognition_id: ROW_ID, athlete_id: 'ath-a', coach_account_id: 'coach-a',
      kind: 'took_the_correction', note: 'came back', standard_id: 'std-a',
    });
    expect(await rows()).toEqual(saved);
  });

  test('sends of the same id at the same time save one recognition', async () => {
    const answers = await Promise.all(Array.from({ length: 5 }, () => send({ ...base, recognition_id: REQUEST_ID })));
    for (const answer of answers) {
      expect(answer).toEqual({ status: 200, body: { item: { recognition_id: ROW_ID } } });
    }
    expect(await rows()).toHaveLength(1);
  });

  // The first send still being saved when the retry arrives, held open here so
  // the overlap always happens.
  test.each([['commit'], ['rollback']])('a retry waits for a first send still being saved (%s)', async (end) => {
    await db.query('begin');
    let retry: ReturnType<typeof send>;
    try {
      await db.query(
        `insert into pilot.recognitions
           (organization_id, recognition_id, athlete_id, coach_account_id, coach_display_name, kind, note, standard_id)
         values ($1, $2, 'ath-a', 'coach-a', 'Coach', 'took_the_correction', 'came back', 'std-a')`,
        [ORG_ID, ROW_ID],
      );
      let answered = false;
      retry = send({ ...base, recognition_id: REQUEST_ID });
      void retry.then(() => { answered = true; }, () => { answered = true; });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(answered).toBe(false);
    } finally {
      await db.query(end);
    }
    expect(await retry).toEqual({ status: 200, body: { item: { recognition_id: ROW_ID } } });
    expect(await rows()).toHaveLength(1);
  });

  test('a send is never answered from another gym\'s row', async () => {
    signIn('coach-else', OTHER_ORG_ID);
    expect((await send({ ...base, athlete_id: 'ath-else', recognition_id: REQUEST_ID })).status).toBe(200);

    signIn('coach-a');
    await db.query(`update pilot.behavior_standards set active = false where organization_id = $1`, [ORG_ID]);
    expect((await send({ ...base, recognition_id: REQUEST_ID })).status).toBe(404);
    expect(await rows()).toHaveLength(1);
  });

  test('a retry still answers after the standard was retired, but a new recognition of it is refused', async () => {
    const first = await send({ ...base, recognition_id: REQUEST_ID });
    await db.query(`update pilot.behavior_standards set active = false where organization_id = $1 and standard_id = 'std-a'`, [ORG_ID]);

    expect(await send({ ...base, recognition_id: REQUEST_ID })).toEqual(first);
    expect((await send({ ...base, recognition_id: '11111111-1111-4111-8111-111111111111' })).status).toBe(404);
    expect((await send(base)).status).toBe(404);
    expect(await rows()).toHaveLength(1);
  });

  test.each([
    ['athlete', { athlete_id: 'ath-b' }],
    ['standard of the same kind', { standard_id: 'std-same-kind' }],
    ['note', { note: 'something else' }],
    ['note left out', { note: undefined }],
  ])('the same id with a different %s is a conflict and overwrites nothing', async (_name, change) => {
    await send({ ...base, recognition_id: REQUEST_ID });
    const saved = await rows();

    const answer = await send({ ...base, ...change, recognition_id: REQUEST_ID });
    expect(answer.status).toBe(409);
    expect(answer.body.item).toBeUndefined();
    expect(await rows()).toEqual(saved);
  });

  test('the same id with a different kind, or from a different coach, is a conflict', async () => {
    await send({ ...base, recognition_id: REQUEST_ID });
    const saved = await rows();

    signIn('coach-b');
    expect((await send({ ...base, recognition_id: REQUEST_ID })).status).toBe(409);

    // The kind comes from the standard, and no route changes it; set by hand.
    signIn('coach-a');
    await db.query(`update pilot.behavior_standards set recognition_kind = 'good_partner' where organization_id = $1 and standard_id = 'std-a'`, [ORG_ID]);
    expect((await send({ ...base, recognition_id: REQUEST_ID })).status).toBe(409);
    expect(await rows()).toEqual(saved);
  });

  test('an id already used by an ordinary recognition is a conflict', async () => {
    await db.query(
      `insert into pilot.recognitions
         (organization_id, recognition_id, athlete_id, coach_account_id, coach_display_name, kind, note)
       values ($1, $2, 'ath-a', 'coach-a', 'Coach', 'took_the_correction', 'came back')`,
      [ORG_ID, ROW_ID],
    );
    const saved = await rows();
    expect((await send({ ...base, recognition_id: REQUEST_ID })).status).toBe(409);
    expect(await rows()).toEqual(saved);
  });

  test('a caller outside the athlete\'s reach is refused, with a fresh id or a used one', async () => {
    await send({ ...base, recognition_id: REQUEST_ID });
    const saved = await rows();

    signIn('coach-else', OTHER_ORG_ID);
    for (const recognitionId of [REQUEST_ID, '11111111-1111-4111-8111-111111111111']) {
      expect((await send({ ...base, recognition_id: recognitionId })).status).toBe(403);
    }
    expect(await rows()).toEqual(saved);

    // The same id in another gym is that gym's own row, not this one's.
    expect((await send({ ...base, athlete_id: 'ath-else', recognition_id: REQUEST_ID })).status).toBe(200);
    const after = await rows();
    expect(after).toHaveLength(2);
    expect(after).toEqual(expect.arrayContaining(saved));
  });

  test('without an id every send is its own recognition, as on the ordinary route', async () => {
    const first = await send(base);
    const second = await send(base);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.body.item.recognition_id).not.toBe(first.body.item.recognition_id);
    expect(await rows()).toHaveLength(2);
  });
});
