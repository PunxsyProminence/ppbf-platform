// Real PostgreSQL-backed contract test for the training-holds migration
// (pilot.training_holds, capability #82) and for the REAL module behavior on
// top of it: './db' is mocked to route into the embedded server, so
// placeTrainingHold, liftTrainingHold, findRegistrationBlockingHold, and
// registerForClassTransactionally below are the actual production functions
// executing their actual SQL against actual rows. The acceptance criteria
// (a hold blocks registration; lifting restores it; the escalation files in
// the same transaction; one active hold per athlete) are proven at the only
// altitude that can prove them.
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

import { Client } from 'pg';

let activeClient: Client | null = null;

jest.mock('./db', () => ({
  query: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows[0] ?? null;
  }),
  // A REAL BEGIN/COMMIT/ROLLBACK, not a passthrough: an earlier version of
  // this mock ran each client.query call as its own independent autocommit
  // statement, which cannot reproduce Postgres's aborted-transaction
  // semantics (SQLSTATE 25P02) -- the exact thing the SAVEPOINT fix in
  // findRegistrationBlockingHold exists to survive, and the exact thing a
  // mock without a real BEGIN cannot prove either broken or fixed. It also
  // could not prove "the hold and its escalation commit or roll back
  // together", since without one transaction there is nothing to roll back.
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const client = activeClient;
    await client.query('BEGIN');
    try {
      const result = await fn({ query: (text: string, values: unknown[]) => client.query(text, values) });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }
  }),
}));

jest.mock('./http', () => ({
  ...jest.requireActual('./http'),
  requirePrincipal: jest.fn(),
}));

import { NextRequest } from 'next/server';

import { GET as escalationsGET } from '@/app/api/pilot/escalations/route';
import { requirePrincipal } from './http';
import { registerForClassTransactionally } from './schedulerDb';
import {
  closeEndedHoldNotices,
  findRegistrationBlockingHold,
  flagContactDuringHold,
  getActiveTrainingHold,
  liftTrainingHold,
  placeTrainingHold,
} from './trainingHolds';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-training-holds-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_training_holds_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-training-holds-migration.mjs',
);

// Jest's CJS transform rewrites a bare `import()` into `require()`, which
// cannot load an ESM .mjs runner. Building the import through `new Function`
// keeps a real dynamic import in the emitted code, which Node honors under
// --experimental-vm-modules (the flag every test:migrations:* script already
// passes). Same pattern as activityLog.pg.test.ts.
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-holds';
const COACH_ID = 'acct-coach-1';
const ADMIN_ID = 'acct-admin-1';
const ATHLETE_ID = 'ATH-HOLD-1';
const CLASS_ID = 'class-1';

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

async function freshDatabase(
  name: string,
  { applyIncrement = false, dropHoldsTableFirst = false }: { applyIncrement?: boolean; dropHoldsTableFirst?: boolean } = {},
): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await client.query(baseSchemaSql);
  if (dropHoldsTableFirst) {
    await client.query('drop table if exists pilot.training_holds cascade');
  }
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, $1, 'active') on conflict do nothing`,
    [ORG_ID],
  );
  for (const [account, role] of [[COACH_ID, 'coach'], [ADMIN_ID, 'organization_admin']] as const) {
    await client.query(
      `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
       values ($1, $2, $3, 'microsoft') on conflict do nothing`,
      [account, role, ORG_ID],
    );
  }
  await client.query(
    `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Held Athlete', '2011-05-06', 'fly', 'active', 'contact', true, $3, now(), now())`,
    [ORG_ID, ATHLETE_ID, COACH_ID],
  );
  await client.query(
    `insert into pilot.scheduler_classes (organization_id, class_id, title, start_at, end_at, location, capacity, scheduled_by_account_id, coach_account_id, status)
     values ($1, $2, 'Youth Boxing', now() + interval '1 day', now() + interval '1 day 1 hour', 'Main Floor', 10, $3, $3, 'open')`,
    [ORG_ID, CLASS_ID, COACH_ID],
  );
  if (applyIncrement) {
    await client.query(migrationSql);
  }
  return client;
}

function placeInput(overrides: Partial<Parameters<typeof placeTrainingHold>[0]> = {}) {
  return {
    organizationId: ORG_ID,
    athleteId: ATHLETE_ID,
    scope: 'all_training' as const,
    reasonCategory: 'medical' as const,
    reasonText: 'Concussion protocol pending clearance.',
    athleteExplanation: 'We are giving your head time to heal before you train again.',
    liftConditionText: 'A doctor says you are ready.',
    placedByAccountId: COACH_ID,
    placedByRole: 'coach' as const,
    ...overrides,
  };
}

function registration() {
  const now = new Date().toISOString();
  return {
    registration_id: `reg-${Math.random().toString(36).slice(2, 10)}`,
    class_id: CLASS_ID,
    athlete_id: ATHLETE_ID,
    requested_by_role: 'athlete',
    requested_by_account_id: 'acct-athlete-1',
    parent_reviewed: false,
    created_at: now,
    updated_at: now,
  } as Parameters<typeof registerForClassTransactionally>[3];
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
  // athletes.deleted_at: deletion scope B makes the readers this suite drives leave a
  // deleted athlete's rows out; production has had the column since the data-retention
  // migration, and a database without it is one that never existed.
  baseSchemaSql += await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres_data_retention_deletion_migration.sql'), 'utf8');
  // pilot.shadow_near_misses is not in the base schema -- the REGRESS rung's
  // contact flag writes near misses, so its migration is part of the floor.
  baseSchemaSql += await fs.readFile(
    path.join(INFRA_DIR, 'pilot_slice_postgres_shadow_decision_loop_migration.sql'),
    'utf8',
  );
  // scheduler_classes.coaching_request_id: registration reads the private-session
  // mark under its row lock (SCHED-1 22B-F1), so the floor has the column.
  baseSchemaSql += await fs.readFile(
    path.join(INFRA_DIR, 'pilot_slice_postgres_scheduler_class_coaching_request_migration.sql'),
    'utf8',
  );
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
});

afterEach(() => {
  activeClient = null;
});

describe('the real hold lifecycle against real rows (#82 acceptance)', () => {
  test('place -> escalation filed in the same transaction -> registration blocked -> lift -> registration open', async () => {
    const client = await freshDatabase('ppbf_test_holds_lifecycle', { dropHoldsTableFirst: true, applyIncrement: true });
    activeClient = client;
    try {
      const placed = await placeTrainingHold(placeInput());

      // The alarm exists, points at the hold, and names no staff detail.
      const escalations = await client.query(
        `select source_type, source_id, severity, reason from pilot.safety_escalations
         where organization_id = $1 and athlete_id = $2`,
        [ORG_ID, ATHLETE_ID],
      );
      expect(escalations.rows).toHaveLength(1);
      expect(escalations.rows[0]).toMatchObject({ source_type: 'training_hold', source_id: placed.hold_id, severity: 'high' });
      expect(escalations.rows[0].reason.toLowerCase()).not.toContain('concussion');

      // STOP: the real scheduler function refuses with the hold's words.
      const blocked = await registerForClassTransactionally(ORG_ID, CLASS_ID, ATHLETE_ID, registration());
      expect(blocked).toEqual({
        outcome: 'training_hold',
        holdId: placed.hold_id,
        athleteExplanation: 'We are giving your head time to heal before you train again.',
        liftConditionText: 'A doctor says you are ready.',
      });

      // Lift, attributed -- and the door reopens.
      const lifted = await liftTrainingHold(ORG_ID, placed.hold_id, ADMIN_ID, 'Doctor cleared.');
      expect(lifted).toMatchObject({ status: 'lifted', lifted_by_account_id: ADMIN_ID });
      await expect(getActiveTrainingHold(ORG_ID, ATHLETE_ID)).resolves.toBeNull();

      const open = await registerForClassTransactionally(ORG_ID, CLASS_ID, ATHLETE_ID, registration());
      expect(open).toMatchObject({ outcome: 'registered' });
    } finally {
      await client.end();
    }
  });

  // Property 1 is an ATOMICITY claim ("commit or roll back together"), and
  // the happy-path lifecycle test above only proves both rows exist after
  // a SUCCESSFUL placement -- it cannot distinguish "one transaction" from
  // "two statements that both happened to succeed". Dropping
  // safety_escalations mid-placement forces the escalation insert to fail
  // after the hold insert has already run on the same connection; if the
  // hold and its escalation are not truly one transaction, the hold row
  // would survive this failure and leave a paused athlete with no alarm.
  test('a failure filing the escalation rolls back the hold too -- they are one transaction, not two', async () => {
    const client = await freshDatabase('ppbf_test_holds_atomicity', { dropHoldsTableFirst: true, applyIncrement: true });
    activeClient = client;
    try {
      await client.query('drop table pilot.safety_escalations cascade');

      await expect(placeTrainingHold(placeInput())).rejects.toThrow(
        /relation "pilot.safety_escalations" does not exist/,
      );

      const { rows } = await client.query('select 1 from pilot.training_holds where organization_id = $1', [ORG_ID]);
      expect(rows).toHaveLength(0);
    } finally {
      await client.end();
    }
  });

  test('a scoped (REGRESS) hold does not block registration, and flags contact instead', async () => {
    const client = await freshDatabase('ppbf_test_holds_scoped', { dropHoldsTableFirst: true, applyIncrement: true });
    activeClient = client;
    try {
      await placeTrainingHold(placeInput({ scope: 'contact_only', reasonCategory: 'fatigue' }));

      const outcome = await registerForClassTransactionally(ORG_ID, CLASS_ID, ATHLETE_ID, registration());
      expect(outcome).toMatchObject({ outcome: 'registered' });

      // Contact logged during the hold raises a high near miss (the real
      // shadowNearMisses path) -- record kept, alarm raised.
      const flagged = await flagContactDuringHold({
        organizationId: ORG_ID,
        athleteId: ATHLETE_ID,
        kind: 'contact_level',
        value: 2,
        actorAccountId: COACH_ID,
        actorRole: 'coach',
        contextId: 'ctx-session-1',
        observedAt: new Date().toISOString(),
      });
      expect(flagged.flagged).toBe(true);

      const nearMisses = await client.query(
        `select severity, metadata->>'trigger' as trigger from pilot.shadow_near_misses
         where organization_id = $1 and athlete_id = $2`,
        [ORG_ID, ATHLETE_ID],
      );
      expect(nearMisses.rows).toContainEqual({ severity: 'high', trigger: 'contact_observation_during_training_hold' });
    } finally {
      await client.end();
    }
  });

  test('one active hold per athlete: the partial unique index refuses a second even under raw SQL', async () => {
    const client = await freshDatabase('ppbf_test_holds_unique', { dropHoldsTableFirst: true, applyIncrement: true });
    activeClient = client;
    try {
      const placed = await placeTrainingHold(placeInput());
      await expect(placeTrainingHold(placeInput({ scope: 'contact_only' }))).rejects.toThrow(/^Hold already exists/);

      // Even bypassing the module, the database itself refuses.
      await expect(
        client.query(
          `insert into pilot.training_holds (organization_id, hold_id, athlete_id, scope, reason_category, athlete_explanation, placed_by_account_id, placed_by_role)
           values ($1, 'hold-race', $2, 'all_training', 'other', 'x', $3, 'admin')`,
          [ORG_ID, ATHLETE_ID, ADMIN_ID],
        ),
      ).rejects.toThrow(/idx_training_holds_one_active|duplicate key/i);

      // A lifted hold does not block a new one.
      await liftTrainingHold(ORG_ID, placed.hold_id, ADMIN_ID, '');
      await expect(placeTrainingHold(placeInput())).resolves.toMatchObject({ status: 'active' });
    } finally {
      await client.end();
    }
  });

  test('re-lifting is an Unsupported transition', async () => {
    const client = await freshDatabase('ppbf_test_holds_relift', { dropHoldsTableFirst: true, applyIncrement: true });
    activeClient = client;
    try {
      const placed = await placeTrainingHold(placeInput());
      await liftTrainingHold(ORG_ID, placed.hold_id, ADMIN_ID, 'Cleared.');
      await expect(liftTrainingHold(ORG_ID, placed.hold_id, COACH_ID, 'again')).rejects.toThrow(
        "Unsupported transition: hold is 'lifted' and cannot be lifted",
      );
      // The first lift's attribution survives the failed second attempt.
      const { rows } = await client.query(
        `select lifted_by_account_id, lift_note from pilot.training_holds where hold_id = $1`,
        [placed.hold_id],
      );
      expect(rows[0]).toEqual({ lifted_by_account_id: ADMIN_ID, lift_note: 'Cleared.' });
    } finally {
      await client.end();
    }
  });

  // A hold whose clock ran out is stored exactly as if a lift had never
  // happened -- status='active', lifted_by_account_id null -- until
  // something sweeps it. These four assertions are the pg-level proof for
  // properties the module doc claims and a unit mock cannot verify against
  // real rows: (1) every read excludes it, (2) reading it ALSO writes
  // status='expired' into storage (not merely a read-time predicate), (3)
  // placing a new hold for the same athlete succeeds because the sweep
  // frees the partial unique index's slot, (4) attempting to lift the
  // lapsed hold throws Unsupported transition -- it can never be stamped
  // with a fresh lifted_by_account_id/lifted_at for an action nobody took.
  test('an expired hold is swept to status=expired in storage, frees the slot for a new hold, and cannot be lifted', async () => {
    const client = await freshDatabase('ppbf_test_holds_expiry', { dropHoldsTableFirst: true, applyIncrement: true });
    activeClient = client;
    try {
      await client.query(
        `insert into pilot.training_holds (organization_id, hold_id, athlete_id, scope, reason_category, athlete_explanation, placed_by_account_id, placed_by_role, placed_at, expires_at)
         values ($1, 'hold-expired', $2, 'all_training', 'other', 'x', $3, 'admin', now() - interval '2 days', now() - interval '1 day')`,
        [ORG_ID, ATHLETE_ID, ADMIN_ID],
      );

      // (1) + (2): reading the athlete's active hold excludes it AND
      // sweeps it to 'expired' in storage.
      await expect(getActiveTrainingHold(ORG_ID, ATHLETE_ID)).resolves.toBeNull();
      const swept = await client.query(
        `select status, lifted_by_account_id, lifted_at from pilot.training_holds where hold_id = 'hold-expired'`,
      );
      expect(swept.rows[0]).toEqual({ status: 'expired', lifted_by_account_id: null, lifted_at: null });

      await expect(findRegistrationBlockingHold(ORG_ID, ATHLETE_ID)).resolves.toBeNull();

      // (4): lifting the (already-swept) expired hold is refused, not a
      // silent re-attribution.
      await expect(liftTrainingHold(ORG_ID, 'hold-expired', ADMIN_ID, 'too late')).rejects.toThrow(
        "Unsupported transition: hold is 'expired' and cannot be lifted",
      );
      const stillUnlifted = await client.query(
        `select lifted_by_account_id from pilot.training_holds where hold_id = 'hold-expired'`,
      );
      expect(stillUnlifted.rows[0]).toEqual({ lifted_by_account_id: null });

      // (3): placing a new hold succeeds -- the sweep already freed the
      // partial unique index's slot.
      const placed = await placeTrainingHold(placeInput());
      expect(placed.status).toBe('active');
    } finally {
      await client.end();
    }
  });

  // The same lift-time sweep proof, but reached WITHOUT a prior read
  // having already swept the row -- liftTrainingHold's own guarded UPDATE
  // must carry the expiry predicate itself, not rely on some other call
  // having run first.
  test('lifting a hold that has never been read first still refuses instead of re-attributing an expiry', async () => {
    const client = await freshDatabase('ppbf_test_holds_lift_unswept', { dropHoldsTableFirst: true, applyIncrement: true });
    activeClient = client;
    try {
      await client.query(
        `insert into pilot.training_holds (organization_id, hold_id, athlete_id, scope, reason_category, athlete_explanation, placed_by_account_id, placed_by_role, placed_at, expires_at)
         values ($1, 'hold-unswept', $2, 'all_training', 'other', 'x', $3, 'admin', now() - interval '2 days', now() - interval '1 day')`,
        [ORG_ID, ATHLETE_ID, ADMIN_ID],
      );

      await expect(liftTrainingHold(ORG_ID, 'hold-unswept', ADMIN_ID, '')).rejects.toThrow(
        "Unsupported transition: hold is 'expired' and cannot be lifted",
      );
    } finally {
      await client.end();
    }
  });

  test('a database without the holds table degrades to pre-#82 behavior, never a 500', async () => {
    const client = await freshDatabase('ppbf_test_holds_missing', { dropHoldsTableFirst: true });
    activeClient = client;
    try {
      await expect(findRegistrationBlockingHold(ORG_ID, ATHLETE_ID)).resolves.toBeNull();
      const outcome = await registerForClassTransactionally(ORG_ID, CLASS_ID, ATHLETE_ID, registration());
      expect(outcome).toMatchObject({ outcome: 'registered' });
      await expect(
        flagContactDuringHold({
          organizationId: ORG_ID,
          athleteId: ATHLETE_ID,
          kind: 'contact_level',
          value: 2,
          actorAccountId: COACH_ID,
          actorRole: 'coach',
          contextId: 'ctx-1',
          observedAt: new Date().toISOString(),
        }),
      ).resolves.toEqual({ flagged: false });
      // The escalation list closes ended hold notices first; with no holds
      // table there is nothing to close, and the list still loads.
      await expect(closeEndedHoldNotices(ORG_ID)).resolves.toBeUndefined();
    } finally {
      await client.end();
    }
  });
});

describe('training holds schema against real Postgres', () => {
  test.each([
    ['scope', 'weekends_only'],
    ['reason_category', 'vibes'],
    ['status', 'paused'],
    ['placed_by_role', 'athlete'],
  ])('the database refuses an invalid %s value', async (column, badValue) => {
    const client = await freshDatabase('ppbf_test_holds_vocab', { dropHoldsTableFirst: true, applyIncrement: true });
    activeClient = client;
    try {
      const defaults: Record<string, string> = {
        scope: 'all_training',
        reason_category: 'other',
        status: 'active',
        placed_by_role: 'coach',
      };
      const row = { ...defaults, [column]: badValue };
      await expect(
        client.query(
          `insert into pilot.training_holds (organization_id, hold_id, athlete_id, scope, reason_category, athlete_explanation, placed_by_account_id, placed_by_role, status)
           values ($1, 'hold-vocab', $2, $3, $4, 'x', $5, $6, $7)`,
          [ORG_ID, ATHLETE_ID, row.scope, row.reason_category, COACH_ID, row.placed_by_role, row.status],
        ),
      ).rejects.toThrow(/violates check constraint/i);
    } finally {
      await client.end();
    }
  });

  test('a blank athlete_explanation is refused by the database, not just the route', async () => {
    const client = await freshDatabase('ppbf_test_holds_explanation', { dropHoldsTableFirst: true, applyIncrement: true });
    activeClient = client;
    try {
      await expect(
        client.query(
          `insert into pilot.training_holds (organization_id, hold_id, athlete_id, scope, reason_category, athlete_explanation, placed_by_account_id, placed_by_role)
           values ($1, 'hold-blank', $2, 'all_training', 'other', '   ', $3, 'coach')`,
          [ORG_ID, ATHLETE_ID, COACH_ID],
        ),
      ).rejects.toThrow(/violates check constraint/i);
    } finally {
      await client.end();
    }
  });

  test('the widened audit vocabulary admits the hold events and still refuses inventions', async () => {
    const client = await freshDatabase('ppbf_test_holds_audit', { dropHoldsTableFirst: true, applyIncrement: true });
    activeClient = client;
    try {
      for (const eventType of ['safety_hold_placed', 'safety_hold_lifted']) {
        await client.query(
          `insert into pilot.audit_events (event_type, actor_account_id, actor_role, organization_id, entity_type, entity_id, details)
           values ($1, $2, 'coach', $3, 'training_hold', 'hold-1', '{}'::jsonb)`,
          [eventType, COACH_ID, ORG_ID],
        );
      }
      await expect(
        client.query(
          `insert into pilot.audit_events (event_type, actor_account_id, actor_role, organization_id, entity_type, entity_id, details)
           values ('safety_hold_extended', $1, 'coach', $2, 'training_hold', 'hold-1', '{}'::jsonb)`,
          [COACH_ID, ORG_ID],
        ),
      ).rejects.toThrow(/violates check constraint/i);
    } finally {
      await client.end();
    }
  });

  test('the pre-migration shape is reproducible: dropped table, increment not applied, table absent', async () => {
    const client = await freshDatabase('ppbf_test_holds_premigration', { dropHoldsTableFirst: true });
    activeClient = client;
    try {
      await expect(client.query('select 1 from pilot.training_holds')).rejects.toThrow(
        /relation "pilot.training_holds" does not exist/i,
      );
    } finally {
      await client.end();
    }
  });

  // The table is defined twice by hand (base schema for fresh environments,
  // increment for existing ones); this is the drift alarm.
  test('the base-schema table and the migration-built table are the same shape', async () => {
    const baseBuilt = await freshDatabase('ppbf_test_holds_shape_base');
    const migrationBuilt = await freshDatabase('ppbf_test_holds_shape_migrated', {
      dropHoldsTableFirst: true,
      applyIncrement: true,
    });
    try {
      async function shape(client: Client) {
        const columns = await client.query(
          `select column_name, data_type, is_nullable, coalesce(column_default, '') as column_default
           from information_schema.columns
           where table_schema = 'pilot' and table_name = 'training_holds'
           order by column_name`,
        );
        const checks = await client.query(
          `select pg_get_constraintdef(oid) as def
           from pg_constraint
           where conrelid = to_regclass('pilot.training_holds')
           order by pg_get_constraintdef(oid)`,
        );
        const indexes = await client.query(
          `select indexname, indexdef from pg_indexes
           where schemaname = 'pilot' and tablename = 'training_holds'
           order by indexname`,
        );
        return { columns: columns.rows, checks: checks.rows, indexes: indexes.rows };
      }
      const baseShape = await shape(baseBuilt);
      const migratedShape = await shape(migrationBuilt);
      expect(migratedShape.columns).toEqual(baseShape.columns);
      expect(migratedShape.checks).toEqual(baseShape.checks);
      expect(migratedShape.indexes).toEqual(baseShape.indexes);
    } finally {
      await baseBuilt.end();
      await migrationBuilt.end();
    }
  });
});

// The runner's OWN readiness assertion, not just the SQL it applies.
//
// Every case above applies `migrationSql` with a plain `client.query`, which
// proves the schema and proves nothing about
// scripts/pilot-apply-training-holds-migration.mjs's READINESS_QUERY -- the
// assertion that gates the dispatch, and the code whose first real execution
// is against a live environment at the most expensive possible moment. #488
// is what that costs: an assertion that could not pass on ANY database,
// found only by a staging dispatch it then blocked.
//
// The query is never restated here. `applyMigrationTransaction` is imported
// out of the shipped runner and executes the shipped READINESS_QUERY, so
// this cannot stay green while the runner rots.
describe('training holds runner readiness assertion', () => {
  // The `dropHoldsTableFirst: true` is load-bearing, not tidiness.
  // pilot_slice_postgres.sql already ships pilot.training_holds, so against a
  // plain base-schema database this runner's readiness check returns all
  // true and reports ready whether or not the migration ever ran -- a gate
  // that cannot fail is a gate that gates nothing. Dropping the table first
  // is the only way to reach the state where the assertion has to do work.
  test('the real runner REFUSES a database where the migration never ran', async () => {
    const client = await freshDatabase('ppbf_test_holds_rdy_no', { dropHoldsTableFirst: true });
    try {
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(
        /TRAINING_HOLDS_NOT_READY/,
      );
    } finally {
      await client.end();
    }
  });

  test('the real runner ACCEPTS a correctly migrated database, and a re-apply stays a no-op', async () => {
    const client = await freshDatabase('ppbf_test_holds_rdy_ok', { dropHoldsTableFirst: true });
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

// F-069: the escalation a hold files is a notice that the hold was placed. When
// the hold ends it is resolved in the same statement as the lift or the expiry
// sweep, and ONLY the escalation that hold filed.
describe('a hold that ends closes the escalation it filed (F-069)', () => {
  const OTHER_ATHLETE_ID = 'ATH-HOLD-2';

  async function escalationFor(client: Client, sourceType: string, sourceId: string) {
    const { rows } = await client.query(
      `select status, resolved_by_account_id, resolved_at, resolution_note
       from pilot.safety_escalations
       where organization_id = $1 and source_type = $2 and source_id = $3`,
      [ORG_ID, sourceType, sourceId],
    );
    expect(rows).toHaveLength(1);
    return rows[0];
  }

  test('lifting resolves the hold\'s own escalation: lifter, time and note recorded', async () => {
    const client = await freshDatabase('ppbf_test_holds_esc_lift', { dropHoldsTableFirst: true, applyIncrement: true });
    activeClient = client;
    try {
      const placed = await placeTrainingHold(placeInput());
      expect(await escalationFor(client, 'training_hold', placed.hold_id)).toMatchObject({
        status: 'open', resolved_by_account_id: null, resolved_at: null,
      });

      await liftTrainingHold(ORG_ID, placed.hold_id, ADMIN_ID, 'Doctor cleared.');

      const closed = await escalationFor(client, 'training_hold', placed.hold_id);
      expect(closed).toMatchObject({
        status: 'resolved',
        resolved_by_account_id: ADMIN_ID,
        resolution_note: 'Hold lifted.',
      });
      expect(closed.resolved_at).not.toBeNull();
    } finally {
      await client.end();
    }
  });

  test('a hold that lapses has its escalation resolved by the sweep, with no resolver', async () => {
    const client = await freshDatabase('ppbf_test_holds_esc_expiry', { dropHoldsTableFirst: true, applyIncrement: true });
    activeClient = client;
    try {
      const placed = await placeTrainingHold(placeInput());
      await client.query(
        `update pilot.training_holds
         set placed_at = now() - interval '2 days', expires_at = now() - interval '1 day'
         where organization_id = $1 and hold_id = $2`,
        [ORG_ID, placed.hold_id],
      );

      // The reader sweeps the lapsed hold to 'expired' and closes its notice.
      await expect(getActiveTrainingHold(ORG_ID, ATHLETE_ID)).resolves.toBeNull();

      const closed = await escalationFor(client, 'training_hold', placed.hold_id);
      expect(closed).toMatchObject({
        status: 'resolved',
        resolved_by_account_id: null,
        resolution_note: 'Hold expired.',
      });
      expect(closed.resolved_at).not.toBeNull();
    } finally {
      await client.end();
    }
  });

  test('a lapsed hold seen only through GET /api/pilot/escalations?status=open leaves the Needs You list (#1596)', async () => {
    const client = await freshDatabase('ppbf_test_holds_esc_route', { dropHoldsTableFirst: true, applyIncrement: true });
    activeClient = client;
    const openHoldNotices = async (role: string, accountId: string) => {
      (requirePrincipal as jest.Mock).mockResolvedValueOnce({ accountId, role, organizationId: ORG_ID, athleteId: null });
      const response = await escalationsGET(new NextRequest('http://localhost/api/pilot/escalations?status=open'));
      expect(response.status).toBe(200);
      const body = (await response.json()) as { escalations: Array<{ source_type: string; source_id: string }> };
      return body.escalations.filter((row) => row.source_type === 'training_hold').map((row) => row.source_id);
    };
    try {
      const placed = await placeTrainingHold(placeInput());
      // Positive control: while the hold is live its notice is on the list.
      expect(await openHoldNotices('organization_admin', ADMIN_ID)).toEqual([placed.hold_id]);
      expect(await openHoldNotices('coach', COACH_ID)).toEqual([placed.hold_id]);

      await client.query(
        `update pilot.training_holds
         set placed_at = now() - interval '2 days', expires_at = now() - interval '1 day'
         where organization_id = $1 and hold_id = $2`,
        [ORG_ID, placed.hold_id],
      );

      // Nothing else reads the hold: the escalations read alone must close it.
      expect(await openHoldNotices('coach', COACH_ID)).toEqual([]);
      expect(await openHoldNotices('organization_admin', ADMIN_ID)).toEqual([]);
      expect(await escalationFor(client, 'training_hold', placed.hold_id)).toMatchObject({
        status: 'resolved', resolved_by_account_id: null, resolution_note: 'Hold expired.',
      });
    } finally {
      await client.end();
    }
  });

  test('ended holds\' notices left open are closed with the values a lift or lapse writes (#1596)', async () => {
    const client = await freshDatabase('ppbf_test_holds_esc_leftovers', { dropHoldsTableFirst: true, applyIncrement: true });
    activeClient = client;
    const THIRD_ATHLETE_ID = 'ATH-HOLD-3';
    try {
      for (const [athleteId, name] of [[OTHER_ATHLETE_ID, 'Other Athlete'], [THIRD_ATHLETE_ID, 'Third Athlete']]) {
        await client.query(
          `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
           values ($1, $2, $3, '2011-05-06', 'fly', 'active', 'contact', true, $4, now(), now())`,
          [ORG_ID, athleteId, name, COACH_ID],
        );
      }
      // Notices as they were left before F-069: the hold ended in storage,
      // its notice still open (or acknowledged) with nothing resolved.
      // An acknowledged one was acknowledged after its hold ended, as a coach
      // reading a stale list would have.
      const reopen = (holdId: string, status: string, note: string) => client.query(
        `update pilot.safety_escalations
         set status = $3, resolved_by_account_id = null, resolved_at = null, resolution_note = $4,
             acknowledged_at = case when $3 = 'acknowledged' then now() - interval '1 day' else null end
         where organization_id = $1 and source_type = 'training_hold' and source_id = $2`,
        [ORG_ID, holdId, status, note],
      );
      const lifted = await placeTrainingHold(placeInput());
      await liftTrainingHold(ORG_ID, lifted.hold_id, ADMIN_ID, 'Cleared.');
      await reopen(lifted.hold_id, 'open', '');

      const oldExpired = await placeTrainingHold(placeInput({ athleteId: OTHER_ATHLETE_ID }));
      await client.query(
        `update pilot.training_holds
         set status = 'expired', placed_at = now() - interval '10 days', expires_at = now() - interval '9 days',
             updated_at = now() - interval '9 days'
         where organization_id = $1 and hold_id = $2`,
        [ORG_ID, oldExpired.hold_id],
      );
      await reopen(oldExpired.hold_id, 'acknowledged', 'Coach saw it.');

      // Lapsed, never swept: still 'active' in storage.
      const lapsed = await placeTrainingHold(placeInput({ athleteId: OTHER_ATHLETE_ID }));
      await client.query(
        `update pilot.training_holds
         set placed_at = now() - interval '2 days', expires_at = now() - interval '1 day'
         where organization_id = $1 and hold_id = $2`,
        [ORG_ID, lapsed.hold_id],
      );

      const stillActive = await placeTrainingHold(placeInput({ athleteId: THIRD_ATHLETE_ID }));
      // A hold notice whose hold row is gone is not guessed at.
      await client.query(
        `insert into pilot.safety_escalations
           (organization_id, escalation_id, source_type, source_id, athlete_id, severity, reason, escalated_to_role, triggered_by)
         values ($1, 'esc-orphan', 'training_hold', 'hold-gone', $2, 'high', 'A hold notice.', 'coach', 'system')`,
        [ORG_ID, THIRD_ATHLETE_ID],
      );

      await closeEndedHoldNotices(ORG_ID);

      const liftedHold = (await client.query(
        'select lifted_at from pilot.training_holds where organization_id = $1 and hold_id = $2',
        [ORG_ID, lifted.hold_id],
      )).rows[0];
      const closedLift = await escalationFor(client, 'training_hold', lifted.hold_id);
      expect(closedLift).toMatchObject({ status: 'resolved', resolved_by_account_id: ADMIN_ID, resolution_note: 'Hold lifted.' });
      // Closed now, as a lift or sweep writes it, never backdated to the hold.
      expect(new Date(closedLift.resolved_at).getTime()).toBeGreaterThan(new Date(liftedHold.lifted_at).getTime());

      const closedOld = await escalationFor(client, 'training_hold', oldExpired.hold_id);
      expect(closedOld).toMatchObject({ status: 'resolved', resolved_by_account_id: null, resolution_note: 'Coach saw it.' });
      // Never resolved before it was acknowledged (Codex review on #1599).
      const { rows: [acked] } = await client.query(
        `select resolved_at >= acknowledged_at as in_order from pilot.safety_escalations
         where organization_id = $1 and source_type = 'training_hold' and source_id = $2`,
        [ORG_ID, oldExpired.hold_id],
      );
      expect(acked.in_order).toBe(true);

      expect(await escalationFor(client, 'training_hold', lapsed.hold_id)).toMatchObject({
        status: 'resolved', resolved_by_account_id: null, resolution_note: 'Hold expired.',
      });
      const lapsedHold = (await client.query(
        'select status from pilot.training_holds where organization_id = $1 and hold_id = $2',
        [ORG_ID, lapsed.hold_id],
      )).rows[0];
      expect(lapsedHold.status).toBe('expired');

      expect((await escalationFor(client, 'training_hold', stillActive.hold_id)).status).toBe('open');
      expect((await escalationFor(client, 'training_hold', 'hold-gone')).status).toBe('open');

      // A second run matches nothing and changes nothing.
      const before = (await client.query('select escalation_id, updated_at from pilot.safety_escalations order by 1')).rows;
      await closeEndedHoldNotices(ORG_ID);
      expect((await client.query('select escalation_id, updated_at from pilot.safety_escalations order by 1')).rows).toEqual(before);
    } finally {
      await client.end();
    }
  });

  test('a lift leaves other escalations alone: another source type, and another hold\'s', async () => {
    const client = await freshDatabase('ppbf_test_holds_esc_scope', { dropHoldsTableFirst: true, applyIncrement: true });
    activeClient = client;
    try {
      await client.query(
        `insert into pilot.athletes (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
         values ($1, $2, 'Other Athlete', '2011-05-06', 'fly', 'active', 'contact', true, $3, now(), now())`,
        [ORG_ID, OTHER_ATHLETE_ID, COACH_ID],
      );
      const lifted = await placeTrainingHold(placeInput());
      const stillActive = await placeTrainingHold(placeInput({ athleteId: OTHER_ATHLETE_ID }));
      // Another kind of escalation for the SAME athlete, sharing the hold's id
      // as its source_id on purpose: only source_type 'training_hold' may match.
      await client.query(
        `insert into pilot.safety_escalations
           (organization_id, escalation_id, source_type, source_id, athlete_id, severity, reason, escalated_to_role, triggered_by)
         values ($1, 'esc-near-miss', 'near_miss', $2, $3, 'high', 'A near miss.', 'coach', 'system')`,
        [ORG_ID, lifted.hold_id, ATHLETE_ID],
      );

      await liftTrainingHold(ORG_ID, lifted.hold_id, ADMIN_ID, 'Cleared.');

      expect((await escalationFor(client, 'training_hold', lifted.hold_id)).status).toBe('resolved');
      expect((await escalationFor(client, 'training_hold', stillActive.hold_id)).status).toBe('open');
      expect((await escalationFor(client, 'near_miss', lifted.hold_id)).status).toBe('open');
    } finally {
      await client.end();
    }
  });
});
