// Real PostgreSQL-backed contract test for the program-memberships migration,
// AND for the REAL module behavior on top of it: './db' is mocked to route
// into the embedded server (see trainingHolds.pg.test.ts for the same
// pattern), so createMembership, setMembershipStatus, setMembershipScholarship,
// and listMemberships below are the actual production functions executing
// their actual SQL against actual rows -- not the hand-written raw-SQL
// inserts the rest of this file uses to prove schema-level constraints.
//
// What needs proving that reading SQL cannot prove: the migration creates
// the table from nothing; re-applying it is a no-op; the vocabularies and
// the scholarship 0-100 bounds are enforced by the database; the
// one-active-membership-per-athlete-per-program rule is a partial unique
// index (a second ACTIVE row is refused, but history rows for the same
// athlete+program coexist); and the tenancy shape holds via the composite
// athlete FK. On top of that: setMembershipStatus's JS-level state machine
// (MEMBERSHIP_TRANSITIONS -- a DB constraint doesn't know "ended is
// terminal"), its ended_on clamp, createMembership's hidden-not-found for a
// cross-org athlete and its translation of the unique-index violation into
// a domain error, only exist in the TS module.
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

const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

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
}));

import {
  createMembership,
  isMembershipStatus,
  listMembershipFlagsForAthlete,
  listMemberships,
  setMembershipScholarship,
  setMembershipStatus,
} from './programMemberships';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-program-memberships-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_program_memberships_migration.sql';
const MIGRATION_RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-program-memberships-migration.mjs',
);

// Jest's CJS transform rewrites a bare `import()` into `require()`, which
// cannot load an ESM .mjs runner. Building the import through `new Function`
// keeps a real dynamic import in the emitted code, which Node honors under
// --experimental-vm-modules (the flag every test:migrations:* script already
// passes). Same pattern as activityLog.pg.test.ts.
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-memberships';
const OTHER_ORG_ID = 'org-elsewhere';
const ADMIN_ID = 'acct-memberships-admin';
const COACH_ID = 'acct-memberships-coach';
const ATHLETE_ID = 'ath-memberships-1';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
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
      if (address && typeof address === 'object') {
        const { port } = address;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error('Could not determine a free port')));
      }
    });
  });
}

/* `preMigration` reproduces a database where the program-memberships migration
   never ran. Reproduced by DROPPING, because the fixture now builds the whole
   schema: production has every migration, so omitting one does not model
   production -- it models a database nobody runs. The readiness assertion
   still needs that world, so it is built explicitly rather than inherited from
   a partial fixture. */
async function freshDatabase(
  name: string,
  { preMigration = false }: { preMigration?: boolean } = {},
): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  /* THE WHOLE SCHEMA, not the base file alone. This suite drives feature
     code, so it has no business deciding which migrations exist -- and the
     column it was missing (athletes.deleted_at) belongs to a migration it
     never picked. See scripts/lib/full-schema.mjs. */
  await applyFullSchema(client, { infraDir: INFRA_DIR });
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
     values ($1, $2, 'Membership Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())
     on conflict do nothing`,
    [ORG_ID, ATHLETE_ID, COACH_ID],
  );
  if (preMigration) {
    await client.query('drop table if exists pilot.program_memberships cascade');
  }

  return client;
}

function insertMembership(client: Client, membershipId: string, overrides: Record<string, string | number> = {}) {
  return client.query(
    `insert into pilot.program_memberships
       (organization_id, membership_id, athlete_id, program_name, status, started_on, scholarship_percent, created_by_account_id)
     values ($1, $2, $3, $4, $5, $6::date, $7, $8)`,
    [
      overrides.organization_id ?? ORG_ID,
      membershipId,
      ATHLETE_ID,
      overrides.program_name ?? 'Youth Boxing',
      overrides.status ?? 'active',
      overrides.started_on ?? '2026-06-01',
      overrides.scholarship_percent ?? 0,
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

  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  applyFullSchema = fullSchema.applyFullSchema as typeof applyFullSchema;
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

afterEach(() => {
  activeClient = null;
});

describe('program memberships migration', () => {
  test('creates the table from nothing and accepts a valid enrollment', async () => {
    const client = await freshDatabase('memberships_fresh');
    try {
      await client.query(migrationSql);
      await insertMembership(client, 'mem-1', { scholarship_percent: 100 });

      const rows = await client.query(
        `select m.program_name, m.scholarship_percent, a.full_name
         from pilot.program_memberships m
         join pilot.athletes a on a.organization_id = m.organization_id and a.athlete_id = m.athlete_id
         where m.organization_id = $1`,
        [ORG_ID],
      );
      expect(rows.rows).toEqual([{ program_name: 'Youth Boxing', scholarship_percent: 100, full_name: 'Membership Athlete' }]);
    } finally {
      await client.end();
    }
  });

  test('re-applying over an existing install is a no-op that leaves rows untouched', async () => {
    const client = await freshDatabase('memberships_noop');
    try {
      await client.query(migrationSql);
      await insertMembership(client, 'mem-keep');
      await client.query(migrationSql);

      const rows = await client.query(
        'select membership_id from pilot.program_memberships where organization_id = $1',
        [ORG_ID],
      );
      expect(rows.rows.map((row) => row.membership_id)).toEqual(['mem-keep']);
    } finally {
      await client.end();
    }
  });

  test('the vocabularies, scholarship bounds, and ended-only end date are database facts', async () => {
    const client = await freshDatabase('memberships_vocab');
    try {
      await client.query(migrationSql);

      await expect(insertMembership(client, 'mem-bad-status', { status: 'paused' }))
        .rejects.toMatchObject({ code: '23514' });
      await expect(insertMembership(client, 'mem-bad-pct', { scholarship_percent: 150 }))
        .rejects.toMatchObject({ code: '23514' });
      await expect(insertMembership(client, 'mem-blank', { program_name: '   ' }))
        .rejects.toMatchObject({ code: '23514' });
      // An end date on an active row is a bookkeeping error.
      await insertMembership(client, 'mem-1');
      await expect(client.query(
        `update pilot.program_memberships set ended_on = current_date
         where organization_id = $1 and membership_id = 'mem-1'`,
        [ORG_ID],
      )).rejects.toMatchObject({ code: '23514' });
    } finally {
      await client.end();
    }
  });

  test('one ACTIVE membership per athlete per program; history rows coexist; tenancy is composite', async () => {
    const client = await freshDatabase('memberships_shape');
    try {
      await client.query(migrationSql);
      await insertMembership(client, 'mem-1');

      // A second live enrollment in the same program is refused.
      await expect(insertMembership(client, 'mem-2'))
        .rejects.toMatchObject({ code: '23505' });
      // But an ENDED prior stint and a new active one coexist -- history kept.
      await client.query(
        `update pilot.program_memberships set status = 'ended', ended_on = current_date
         where organization_id = $1 and membership_id = 'mem-1'`,
        [ORG_ID],
      );
      await insertMembership(client, 'mem-3');

      // An enrollment claiming this athlete from ANOTHER organization: the
      // composite FK makes the athlete simply not exist there.
      await expect(insertMembership(client, 'mem-cross', { organization_id: OTHER_ORG_ID }))
        .rejects.toMatchObject({ code: '23503' });
    } finally {
      await client.end();
    }
  });
});

describe('isMembershipStatus', () => {
  test('accepts the three real statuses and refuses anything else', () => {
    expect(isMembershipStatus('active')).toBe(true);
    expect(isMembershipStatus('lapsed')).toBe(true);
    expect(isMembershipStatus('ended')).toBe(true);
    expect(isMembershipStatus('paused')).toBe(false);
    expect(isMembershipStatus(3)).toBe(false);
  });
});

// The tests above prove the migration's schema. These prove the module:
// createMembership's tenancy-via-hidden-not-found and its translation of the
// unique-index violation into a named domain error, setMembershipStatus's
// JS-level transition state machine and ended_on clamp, and
// setMembershipScholarship's not-found handling -- none of which a raw-SQL
// insert can exercise, because none of it is a database constraint.
// createMembership now names only live programs in the gym's list (26D-F8),
// so the lifecycle tests apply the programs migration and seed the names
// they use; 'Old Camp' is archived.
async function seedPrograms(client: Client) {
  await client.query(await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres_programs_migration.sql'), 'utf8'));
  for (const [id, name, status] of [
    ['pr-1', 'Youth Boxing', 'active'], ['pr-2', 'Wrestling', 'active'],
    ['pr-3', 'BJJ', 'active'], ['pr-4', 'Old Camp', 'archived'],
  ]) {
    await client.query(
      `insert into pilot.programs (organization_id, program_id, program_name, status, created_by_account_id)
       values ($1, $2, $3, $4, $5)`,
      [ORG_ID, id, name, status, ADMIN_ID],
    );
  }
}

describe('the real membership lifecycle against real rows', () => {
  test('an unknown or archived program is refused with nothing written; a case variant takes the catalog spelling', async () => {
    const client = await freshDatabase('memberships_names');
    activeClient = client;
    try {
      await client.query(migrationSql);
      await seedPrograms(client);
      const base = { organizationId: ORG_ID, athleteId: ATHLETE_ID, startedOn: '2026-06-01', createdByAccountId: ADMIN_ID };

      await expect(createMembership({ ...base, programName: 'Jr Boxing' })).rejects.toThrow(/not in this gym's program list/);
      await expect(createMembership({ ...base, programName: 'old camp' })).rejects.toThrow(/archived/);
      const none = await client.query('select count(*)::int as n from pilot.program_memberships');
      expect(none.rows[0].n).toBe(0);

      const made = await createMembership({ ...base, programName: 'youth BOXING' });
      expect(made).toMatchObject({ program_name: 'Youth Boxing' });
    } finally {
      await client.end();
    }
  });

  test('createMembership joins the athlete name, and hides a cross-org athlete as not-found', async () => {
    const client = await freshDatabase('memberships_create');
    activeClient = client;
    try {
      await client.query(migrationSql);
      await seedPrograms(client);

      const created = await createMembership({
        organizationId: ORG_ID,
        athleteId: ATHLETE_ID,
        programName: 'Youth Boxing',
        startedOn: '2026-06-01',
        scholarshipPercent: 50,
        createdByAccountId: ADMIN_ID,
      });
      expect(created).toMatchObject({
        athlete_name: 'Membership Athlete',
        program_name: 'Youth Boxing',
        status: 'active',
        scholarship_percent: 50,
      });

      await expect(createMembership({
        organizationId: ORG_ID,
        athleteId: 'no-such-athlete',
        programName: 'Youth Boxing',
        startedOn: '2026-06-01',
        createdByAccountId: ADMIN_ID,
      })).resolves.toBeNull();

      await expect(createMembership({
        organizationId: OTHER_ORG_ID,
        athleteId: ATHLETE_ID, // real athlete, but in the OTHER org's namespace
        programName: 'Youth Boxing',
        startedOn: '2026-06-01',
        createdByAccountId: ADMIN_ID,
      })).resolves.toBeNull();
    } finally {
      await client.end();
    }
  });

  test('createMembership refuses a second active enrollment with a named domain error, not a raw SQL error', async () => {
    const client = await freshDatabase('memberships_duplicate');
    activeClient = client;
    try {
      await client.query(migrationSql);
      await seedPrograms(client);
      await createMembership({
        organizationId: ORG_ID,
        athleteId: ATHLETE_ID,
        programName: 'Youth Boxing',
        startedOn: '2026-06-01',
        createdByAccountId: ADMIN_ID,
      });

      await expect(createMembership({
        organizationId: ORG_ID,
        athleteId: ATHLETE_ID,
        programName: 'Youth Boxing',
        startedOn: '2026-07-01',
        createdByAccountId: ADMIN_ID,
      })).rejects.toThrow('MEMBERSHIP_DUPLICATE_ACTIVE');
    } finally {
      await client.end();
    }
  });

  test('setMembershipStatus enforces the transition state machine: active<->lapsed freely, ended is terminal', async () => {
    const client = await freshDatabase('memberships_transitions');
    activeClient = client;
    try {
      await client.query(migrationSql);
      await seedPrograms(client);
      const created = await createMembership({
        organizationId: ORG_ID,
        athleteId: ATHLETE_ID,
        programName: 'Youth Boxing',
        startedOn: '2026-06-01',
        createdByAccountId: ADMIN_ID,
      });
      const membershipId = created!.membership_id;

      await expect(setMembershipStatus({ organizationId: ORG_ID, membershipId, status: 'lapsed' }))
        .resolves.toMatchObject({ status: 'lapsed' });
      await expect(setMembershipStatus({ organizationId: ORG_ID, membershipId, status: 'active' }))
        .resolves.toMatchObject({ status: 'active' });
      await expect(setMembershipStatus({ organizationId: ORG_ID, membershipId, status: 'ended' }))
        .resolves.toMatchObject({ status: 'ended' });

      // Ended is terminal: not even back to lapsed.
      await expect(setMembershipStatus({ organizationId: ORG_ID, membershipId, status: 'lapsed' }))
        .rejects.toThrow('Invalid status transition: ended -> lapsed');

      await expect(setMembershipStatus({ organizationId: ORG_ID, membershipId: 'no-such-membership', status: 'lapsed' }))
        .resolves.toBeNull();
    } finally {
      await client.end();
    }
  });

  test('setMembershipStatus clamps ended_on forward to started_on when the membership had not started yet', async () => {
    const client = await freshDatabase('memberships_ended_on_clamp');
    activeClient = client;
    try {
      await client.query(migrationSql);
      await seedPrograms(client);
      // A future started_on: greatest(today, started_on) must pick
      // started_on, never a date before it -- the module's own comment ("no
      // end before the beginning") and the check constraint (mem-blank
      // above) both say an ended_on earlier than started_on is refused.
      const created = await createMembership({
        organizationId: ORG_ID,
        athleteId: ATHLETE_ID,
        programName: 'Youth Boxing',
        startedOn: '2099-01-01',
        createdByAccountId: ADMIN_ID,
      });

      const ended = await setMembershipStatus({
        organizationId: ORG_ID,
        membershipId: created!.membership_id,
        status: 'ended',
      });
      expect(ended!.ended_on).toBe('2099-01-01');
    } finally {
      await client.end();
    }
  });

  test('setMembershipScholarship updates the percent and note, and reports not-found for an unknown id', async () => {
    const client = await freshDatabase('memberships_scholarship');
    activeClient = client;
    try {
      await client.query(migrationSql);
      await seedPrograms(client);
      const created = await createMembership({
        organizationId: ORG_ID,
        athleteId: ATHLETE_ID,
        programName: 'Youth Boxing',
        startedOn: '2026-06-01',
        createdByAccountId: ADMIN_ID,
      });

      const updated = await setMembershipScholarship({
        organizationId: ORG_ID,
        membershipId: created!.membership_id,
        scholarshipPercent: 75,
        scholarshipNote: 'sliding scale approved',
      });
      expect(updated).toMatchObject({ scholarship_percent: 75, scholarship_note: 'sliding scale approved' });

      await expect(setMembershipScholarship({
        organizationId: ORG_ID,
        membershipId: 'no-such-membership',
        scholarshipPercent: 10,
      })).resolves.toBeNull();
    } finally {
      await client.end();
    }
  });

  test('listMemberships surfaces live enrollments before ended ones', async () => {
    const client = await freshDatabase('memberships_listing');
    activeClient = client;
    try {
      await client.query(migrationSql);
      await seedPrograms(client);
      const active = await createMembership({
        organizationId: ORG_ID,
        athleteId: ATHLETE_ID,
        programName: 'Youth Boxing',
        startedOn: '2026-06-01',
        createdByAccountId: ADMIN_ID,
      });
      const toEnd = await createMembership({
        organizationId: ORG_ID,
        athleteId: ATHLETE_ID,
        programName: 'Wrestling',
        startedOn: '2025-01-01',
        createdByAccountId: ADMIN_ID,
      });
      await setMembershipStatus({ organizationId: ORG_ID, membershipId: toEnd!.membership_id, status: 'ended' });

      const rows = await listMemberships(ORG_ID);
      const ids = rows.map((row) => row.membership_id);
      expect(ids.indexOf(active!.membership_id)).toBeLessThan(ids.indexOf(toEnd!.membership_id));
    } finally {
      await client.end();
    }
  });
});

// The capability-network audit finding this migration/module pairs with:
// membership status was read only by this module and its own admin page,
// nowhere near class registration. These prove the read
// registerForClassTransactionally rides on -- non-blocking, real rows,
// real ordering, and the same SAVEPOINT-survives-a-missing-table guarantee
// findRegistrationBlockingHold already proves for training holds, since
// registerForClassTransactionally calls both probes on the same client in
// the same transaction.
describe('listMembershipFlagsForAthlete (the class-registration flag read)', () => {
  test('an active-only membership reads as no flags; lapsed/ended memberships across programs come back sorted', async () => {
    const client = await freshDatabase('memberships_flags');
    activeClient = client;
    try {
      await client.query(migrationSql);
      await seedPrograms(client);
      const active = await createMembership({
        organizationId: ORG_ID,
        athleteId: ATHLETE_ID,
        programName: 'Youth Boxing',
        startedOn: '2026-06-01',
        createdByAccountId: ADMIN_ID,
      });
      await expect(listMembershipFlagsForAthlete(ORG_ID, ATHLETE_ID)).resolves.toEqual([]);

      const wrestling = await createMembership({
        organizationId: ORG_ID,
        athleteId: ATHLETE_ID,
        programName: 'Wrestling',
        startedOn: '2025-01-01',
        createdByAccountId: ADMIN_ID,
      });
      await setMembershipStatus({ organizationId: ORG_ID, membershipId: wrestling!.membership_id, status: 'lapsed' });

      const bjj = await createMembership({
        organizationId: ORG_ID,
        athleteId: ATHLETE_ID,
        programName: 'BJJ',
        startedOn: '2024-01-01',
        createdByAccountId: ADMIN_ID,
      });
      await setMembershipStatus({ organizationId: ORG_ID, membershipId: bjj!.membership_id, status: 'ended' });

      const flags = await listMembershipFlagsForAthlete(ORG_ID, ATHLETE_ID);
      // program_name asc: BJJ before Wrestling. The still-active Youth
      // Boxing membership never appears.
      expect(flags).toEqual([
        { membership_id: bjj!.membership_id, program_name: 'BJJ', status: 'ended' },
        { membership_id: wrestling!.membership_id, program_name: 'Wrestling', status: 'lapsed' },
      ]);
      expect(flags.some((flag) => flag.membership_id === active!.membership_id)).toBe(false);
    } finally {
      await client.end();
    }
  });

  test('reads inside a real transaction via the provided client, and a missing table mid-transaction rolls back to its own savepoint instead of aborting the transaction', async () => {
    const client = await freshDatabase('memberships_flags_txn');
    try {
      await client.query(migrationSql);
      await seedPrograms(client);
      await client.query(
        `insert into pilot.program_memberships
           (organization_id, membership_id, athlete_id, program_name, status, started_on, ended_on, scholarship_percent, created_by_account_id)
         values ($1, 'mem-ended', $2, 'Youth Boxing', 'ended', '2025-01-01', '2026-01-01', 0, $3)`,
        [ORG_ID, ATHLETE_ID, ADMIN_ID],
      );

      await client.query('BEGIN');
      try {
        const flags = await listMembershipFlagsForAthlete(ORG_ID, ATHLETE_ID, client as never);
        expect(flags).toEqual([{ membership_id: 'mem-ended', program_name: 'Youth Boxing', status: 'ended' }]);

        // This is the exact failure mode findRegistrationBlockingHold's
        // SAVEPOINT guard exists to survive -- registerForClassTransactionally
        // calls this function right after that hold probe, on the same
        // client, in the same transaction. Without the guard here, a
        // pre-migration deploy (table not created yet) would leave every
        // registration attempt 500ing (Postgres 25P02), held athlete or not.
        await client.query('drop table pilot.program_memberships');
        await expect(listMembershipFlagsForAthlete(ORG_ID, ATHLETE_ID, client as never)).resolves.toEqual([]);

        // The transaction itself must still be alive for the caller's next
        // statement -- the registration insert that follows this probe in
        // registerForClassTransactionally.
        const stillAlive = await client.query('select 1 as one');
        expect(stillAlive.rows[0]).toEqual({ one: 1 });
      } finally {
        await client.query('ROLLBACK');
      }
    } finally {
      await client.end();
    }
  });
});

// The runner's OWN readiness assertion, not just the SQL it applies.
//
// Every case above applies `migrationSql` with a plain `client.query`, which
// proves the schema and proves nothing about
// scripts/pilot-apply-program-memberships-migration.mjs's READINESS_QUERY -- the
// assertion that gates the dispatch, and the code whose first real execution
// is against a live environment at the most expensive possible moment. #488
// is what that costs: an assertion that could not pass on ANY database,
// found only by a staging dispatch it then blocked.
//
// The query is never restated here. `applyMigrationTransaction` is imported
// out of the shipped runner and executes the shipped READINESS_QUERY, so
// this cannot stay green while the runner rots.
describe('program memberships runner readiness assertion', () => {
  test('the real runner REFUSES a database where the migration never ran', async () => {
    const client = await freshDatabase('progmem_rdy_no', { preMigration: true });
    try {
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(
        /PROGRAM_MEMBERSHIPS_NOT_READY/,
      );
    } finally {
      await client.end();
    }
  });

  test('the real runner ACCEPTS a correctly migrated database, and a re-apply stays a no-op', async () => {
    const client = await freshDatabase('progmem_rdy_ok');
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
