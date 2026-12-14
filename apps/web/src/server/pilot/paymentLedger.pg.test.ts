// Real PostgreSQL-backed contract test for the payment-ledger migration
// (the tables docs/PAYMENT_SERVICE_SLOT.md reserved by name; owner decision
// 2026-08-15: ledger tables land first).
//
// What needs proving that reading SQL cannot prove: the migration creates
// all three tables from nothing; re-applying it is a no-op that leaves rows
// untouched; the lane and status vocabularies are enforced by the database;
// one account per (organization, lane) is a primary-key fact so a gym can
// never have two giving accounts and an ambiguous destination; and the
// bookkeeping checks hold (a revocation timestamp only on a disconnected
// account, a cancellation timestamp only on a canceled subscription).
//
// Spins up the same disposable, local-only embedded Postgres the other
// migration suites use. It NEVER connects to production or staging, and
// nothing here touches a payment processor -- these are empty mirror tables.

import { type ChildProcessByStdio, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import { Client } from 'pg';

// The disconnect path's own queries (HALFSAVE-1, 14F-F8) run on the embedded
// database the test names, not the app pool.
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

import { isStripeAccountDisconnectedOnFile, markAccountDisconnected } from './paymentConnect';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-payments-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_payments_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-payments-migration.mjs',
);

// Jest's CJS transform rewrites a bare `import()` into `require()`, which
// cannot load an ESM .mjs runner. Building the import through `new Function`
// keeps a real dynamic import in the emitted code, which Node honors under
// --experimental-vm-modules (the flag every test:migrations:* script already
// passes). Same pattern as activityLog.pg.test.ts.
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-payments';
const ADMIN_ID = 'acct-payments-admin';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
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
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, $1, 'active') on conflict do nothing`,
    [ORG_ID],
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'organization_admin', $2, 'microsoft') on conflict do nothing`,
    [ADMIN_ID, ORG_ID],
  );
  return client;
}

function insertAccount(client: Client, lane: string, overrides: Record<string, string> = {}) {
  return client.query(
    `insert into pilot.payment_accounts
       (organization_id, lane, stripe_account_id, status, connected_by_account_id)
     values ($1, $2, $3, $4, $5)`,
    [
      ORG_ID,
      lane,
      overrides.stripe_account_id ?? 'acct_test_1',
      overrides.status ?? 'connected',
      ADMIN_ID,
    ],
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

  baseSchemaSql = await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres.sql'), 'utf8');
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

describe('payments migration', () => {
  test('creates all three tables from nothing and accepts a valid mirror chain', async () => {
    const client = await freshDatabase('payments_fresh');
    try {
      await client.query(migrationSql);
      await insertAccount(client, 'giving');
      await client.query(
        `insert into pilot.payment_transactions
           (organization_id, transaction_id, lane, stripe_account_id, amount_cents, status, occurred_at)
         values ($1, 'pi_test_1', 'giving', 'acct_test_1', 2500, 'succeeded', now())`,
        [ORG_ID],
      );
      await client.query(
        `insert into pilot.payment_subscriptions
           (organization_id, subscription_id, lane, stripe_account_id, amount_cents, billing_interval, status, started_at)
         values ($1, 'sub_test_1', 'giving', 'acct_test_1', 1000, 'month', 'active', now())`,
        [ORG_ID],
      );

      const transactions = await client.query(
        `select lane, amount_cents::int as amount_cents, status
         from pilot.payment_transactions where organization_id = $1`,
        [ORG_ID],
      );
      expect(transactions.rows).toEqual([{ lane: 'giving', amount_cents: 2500, status: 'succeeded' }]);
    } finally {
      await client.end();
    }
  });

  test('re-applying over an existing install is a no-op that leaves rows untouched', async () => {
    const client = await freshDatabase('payments_noop');
    try {
      await client.query(migrationSql);
      await insertAccount(client, 'giving');
      await client.query(migrationSql);

      const rows = await client.query(
        'select lane from pilot.payment_accounts where organization_id = $1',
        [ORG_ID],
      );
      expect(rows.rows.map((row) => row.lane)).toEqual(['giving']);
    } finally {
      await client.end();
    }
  });

  test('the lane and status vocabularies are enforced by the database', async () => {
    const client = await freshDatabase('payments_vocab');
    try {
      await client.query(migrationSql);

      // 'general' is not a lane: which book a payment belongs to must be one
      // of the two real books.
      await expect(insertAccount(client, 'general'))
        .rejects.toMatchObject({ code: '23514' });
      await expect(insertAccount(client, 'giving', { status: 'pending' }))
        .rejects.toMatchObject({ code: '23514' });
      await insertAccount(client, 'giving');
      await expect(client.query(
        `insert into pilot.payment_transactions
           (organization_id, transaction_id, lane, stripe_account_id, amount_cents, status, occurred_at)
         values ($1, 'pi_bad', 'giving', 'acct_test_1', -100, 'succeeded', now())`,
        [ORG_ID],
      )).rejects.toMatchObject({ code: '23514' });
    } finally {
      await client.end();
    }
  });

  test('one account per lane is a primary-key fact, and the bookkeeping checks hold', async () => {
    const client = await freshDatabase('payments_shape');
    try {
      await client.query(migrationSql);
      await insertAccount(client, 'giving');

      // A second giving account would make the settlement destination
      // ambiguous; the primary key refuses it.
      await expect(insertAccount(client, 'giving', { stripe_account_id: 'acct_test_2' }))
        .rejects.toMatchObject({ code: '23505' });
      // The other lane is its own row.
      await insertAccount(client, 'program', { stripe_account_id: 'acct_test_2' });

      // revoked_at on a connected account is a bookkeeping error.
      await expect(client.query(
        `update pilot.payment_accounts set revoked_at = now()
         where organization_id = $1 and lane = 'giving'`,
        [ORG_ID],
      )).rejects.toMatchObject({ code: '23514' });

      // canceled_at on an active subscription is the same error, one table over.
      await client.query(
        `insert into pilot.payment_subscriptions
           (organization_id, subscription_id, lane, stripe_account_id, amount_cents, billing_interval, status, started_at)
         values ($1, 'sub_test_1', 'giving', 'acct_test_1', 1000, 'month', 'active', now())`,
        [ORG_ID],
      );
      await expect(client.query(
        `update pilot.payment_subscriptions set canceled_at = now()
         where organization_id = $1 and subscription_id = 'sub_test_1'`,
        [ORG_ID],
      )).rejects.toMatchObject({ code: '23514' });
    } finally {
      await client.end();
    }
  });
});

// HALFSAVE-1, 14F-F8: a redelivered deauthorization. The webhook route
// answers 200 only when markAccountDisconnected changed nothing AND this read
// finds the account on file, disconnected; an unknown account stays a 400.
describe('payments disconnect redelivery', () => {
  test('an account already disconnected is on file; an unknown or connected one is not', async () => {
    const client = await freshDatabase('payments_redelivery');
    activeClient = client;
    try {
      await client.query(migrationSql);
      await insertAccount(client, 'giving', { stripe_account_id: 'acct_redelivered' });
      await insertAccount(client, 'program', { stripe_account_id: 'acct_redelivered' });

      expect(await isStripeAccountDisconnectedOnFile('acct_redelivered')).toBe(false);

      const first = await markAccountDisconnected('acct_redelivered');
      expect(first.map((row) => row.lane).sort()).toEqual(['giving', 'program']);

      // The redelivery: nothing left to change, and the account is on file.
      const before = await client.query(
        'select lane, status, revoked_at, updated_at from pilot.payment_accounts order by lane',
      );
      expect(await markAccountDisconnected('acct_redelivered')).toEqual([]);
      expect(await isStripeAccountDisconnectedOnFile('acct_redelivered')).toBe(true);
      const after = await client.query(
        'select lane, status, revoked_at, updated_at from pilot.payment_accounts order by lane',
      );
      expect(after.rows).toEqual(before.rows);

      expect(await markAccountDisconnected('acct_unknown')).toEqual([]);
      expect(await isStripeAccountDisconnectedOnFile('acct_unknown')).toBe(false);
    } finally {
      activeClient = null;
      await client.end();
    }
  });
});

// The runner's OWN readiness assertion, not just the SQL it applies.
//
// Every case above applies `migrationSql` with a plain `client.query`, which
// proves the schema and proves nothing about
// scripts/pilot-apply-payments-migration.mjs's READINESS_QUERY -- the
// assertion that gates the dispatch, and the code whose first real execution
// is against a live environment at the most expensive possible moment. #488
// is what that costs: an assertion that could not pass on ANY database,
// found only by a staging dispatch it then blocked.
//
// The query is never restated here. `applyMigrationTransaction` is imported
// out of the shipped runner and executes the shipped READINESS_QUERY, so
// this cannot stay green while the runner rots.
describe('payments runner readiness assertion', () => {
  test('the real runner REFUSES a database where the migration never ran', async () => {
    const client = await freshDatabase('payled_rdy_no');
    try {
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(
        /PAYMENTS_NOT_READY/,
      );
    } finally {
      await client.end();
    }
  });

  test('the real runner ACCEPTS a correctly migrated database, and a re-apply stays a no-op', async () => {
    const client = await freshDatabase('payled_rdy_ok');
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
