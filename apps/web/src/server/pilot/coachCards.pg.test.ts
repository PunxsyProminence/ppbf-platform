// Real PostgreSQL-backed contract test for the Coach Cards migration, AND
// for the REAL module behavior on top of it: './db' is mocked to route into
// the embedded server (the programs.pg.test.ts pattern), so issueCoachCard,
// issueCoachCardToProgram, and listCoachCards below are the actual
// production functions executing their actual SQL against actual rows --
// including the real accessibleAthleteIds authorization filter and the real
// assignDrill/recordCompletion spine the cards share their table with.
//
// What needs proving that reading SQL cannot prove:
//   * the migration relaxes gap_id and adds issuance_id on a database built
//     by the progression migration (where gap_id is NOT NULL), and is a
//     no-op when re-applied;
//   * the runner's readiness assertion REFUSES a database the migration
//     never reached and accepts a migrated one, twice over;
//   * a gap-free card survives gap deletion while a gap-linked assignment
//     on the same table cascades away -- the exact guarantee the relaxation
//     was written for;
//   * a group issuance writes one row per AUTHORIZED ACTIVE member, all
//     sharing one issuance_id, skipping members off the coach's roster and
//     excluding lapsed/ended memberships entirely;
//   * listCoachCards returns only gap-free rows, scoped to the issuer,
//     with completion state aggregated per card;
//   * (W-D3, OD-2026-09-18-001) every writer builds its row FROM an active
//     drill in the issuing gym and refuses any other drill_id with nothing
//     written, while a legacy row with no anchor keeps reading unchanged.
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
  // A real BEGIN/COMMIT/ROLLBACK (the trainingHolds.pg.test.ts pattern), so
  // assignDrill and recordCompletion run their production transaction shape.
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

import { assertActorCanAccessAthlete, type ActorIdentity } from './access';
import { issueCoachCard, issueCoachCardToProgram, listCoachCards } from './coachCards';
import {
  assignDrill,
  getAssignmentCompletions,
  getAthleteAssignments,
  getDrillAssignmentById,
  recordCompletion,
  verifyCompletion,
} from './progression';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-coach-cards-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_coach_cards_migration.sql';
const PROGRESSION_MIGRATION_FILE = 'pilot_slice_postgres_progression_migration.sql';
/* Applied because PRODUCTION HAS IT: it adds pilot.athletes.deleted_at, which
   the authorization queries in access.ts now require. deploy-production's
   schema check parses `add column` out of every migration and asserts it
   exists, and it passed against the live production database on the
   2026-08-27 release. A fixture without it is not a smaller production; it is
   a schema nobody runs. */
const RETENTION_MIGRATION_FILE = 'pilot_slice_postgres_data_retention_deletion_migration.sql';
const DRILLS_MIGRATION_FILE = 'pilot_slice_postgres_drills_migration.sql';
const MEMBERSHIPS_MIGRATION_FILE = 'pilot_slice_postgres_program_memberships_migration.sql';
const PROGRAMS_MIGRATION_FILE = 'pilot_slice_postgres_programs_migration.sql';
// Completing a card recomputes its progress, which asks whether a workout issue made the card
// (17B-F1), so the workout issue tables, and what they stand on, must exist. In deploy order.
const WORKOUT_ISSUE_MIGRATION_FILES = [
  'pilot_slice_postgres_drill_versioning_migration.sql',
  'pilot_slice_postgres_drill_library_v3_migration.sql',
  'pilot_slice_postgres_workout_templates_v2_migration.sql',
  'pilot_slice_postgres_workout_issues_migration.sql',
];
const MIGRATION_RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-coach-cards-migration.mjs',
);

// Jest's CJS transform rewrites a bare `import()` into `require()`, which
// cannot load an ESM .mjs runner. Building the import through `new Function`
// keeps a real dynamic import in the emitted code, which Node honors under
// --experimental-vm-modules. Same pattern as programs.pg.test.ts.
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-cards';
const OTHER_ORG_ID = 'org-cards-elsewhere';
const ADMIN_ID = 'acct-cards-admin';
const COACH_ID = 'acct-cards-coach';
const OTHER_COACH_ID = 'acct-cards-other-coach';
// Athletes: A1/A3/A4/A5 belong to COACH, A2 to OTHER_COACH. Names sort
// Anna < Bela < Cora < Dana < Ede so ordering assertions are deterministic.
const ATHLETES: Array<{ id: string; name: string; coach: string }> = [
  { id: 'ath-cards-1', name: 'Anna Cards', coach: COACH_ID },
  { id: 'ath-cards-2', name: 'Bela Cards', coach: OTHER_COACH_ID },
  { id: 'ath-cards-3', name: 'Cora Cards', coach: COACH_ID },
  { id: 'ath-cards-4', name: 'Dana Cards', coach: COACH_ID },
  { id: 'ath-cards-5', name: 'Ede Cards', coach: COACH_ID },
];
const PROGRAM_ID = 'prog-cards-1';
const PROGRAM_NAME = 'Junior Boxing';

const coachActor: ActorIdentity = {
  accountId: COACH_ID,
  role: 'coach',
  organizationId: ORG_ID,
  athleteId: null,
};

const adminActor: ActorIdentity = {
  accountId: ADMIN_ID,
  role: 'organization_admin',
  organizationId: ORG_ID,
  athleteId: null,
};

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let baseSchemaSql: string;
let migrationSql: string;
let retentionMigrationSql: string;
let progressionMigrationSql: string;
let drillsMigrationSql: string;
let membershipsMigrationSql: string;
let programsMigrationSql: string;
let workoutIssueMigrationSql: string[];
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;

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

/**
 * Base schema plus the progression migration ONLY -- the state every
 * pre-coach-cards environment is in, where drill_assignments.gap_id is
 * still NOT NULL. The migration tests start here.
 */
async function progressionOnlyDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await client.query(baseSchemaSql);
  await client.query(retentionMigrationSql);
  await client.query(progressionMigrationSql);
  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [org],
    );
  }
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'organization_admin', $4, 'microsoft'),
            ($2, 'coach', $4, 'microsoft'),
            ($3, 'coach', $4, 'microsoft')
     on conflict do nothing`,
    [ADMIN_ID, COACH_ID, OTHER_COACH_ID, ORG_ID],
  );
  for (const athlete of ATHLETES) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, $3, '2012-01-01', '100', 'active', 'contact', true, $4, now(), now())
       on conflict do nothing`,
      [ORG_ID, athlete.id, athlete.name, athlete.coach],
    );
  }
  return client;
}

// The gym's operational drills. Since W-D3 (OD-2026-09-18-001) every new card
// and assignment is built FROM one of these -- its drill_name and
// drill_description are the drill's name and focus -- so the fixture carries
// the gym's library the way a real gym does. 'drill-retired' exists and is
// inactive; 'drill-elsewhere' belongs to the other gym.
const DRILLS: Array<{ org: string; id: string; name: string; focus: string; difficulty: string; active: boolean }> = [
  { org: ORG_ID, id: 'drill-guard', name: 'Guard discipline', focus: 'Three rounds mirror work', difficulty: 'intermediate', active: true },
  { org: ORG_ID, id: 'drill-shadowbox', name: 'Shadowbox', focus: 'Three rounds before Friday', difficulty: 'intermediate', active: true },
  { org: ORG_ID, id: 'drill-rope', name: 'Jump rope', focus: 'Ten minutes, no misses', difficulty: 'beginner', active: true },
  { org: ORG_ID, id: 'drill-roadwork', name: 'Roadwork', focus: 'Two miles', difficulty: 'intermediate', active: true },
  { org: ORG_ID, id: 'drill-pivot', name: 'Pivot drill', focus: 'Rounds on the line', difficulty: 'intermediate', active: true },
  { org: ORG_ID, id: 'drill-bag', name: 'Bag work', focus: 'Four rounds', difficulty: 'advanced', active: true },
  { org: ORG_ID, id: 'drill-retired', name: 'Old rope routine', focus: 'Retired from the library', difficulty: 'beginner', active: false },
  { org: OTHER_ORG_ID, id: 'drill-elsewhere', name: 'Their drill', focus: 'Another gym', difficulty: 'beginner', active: true },
];

async function seedDrills(client: Client): Promise<void> {
  for (const drill of DRILLS) {
    await client.query(
      // One cue each: the cue rule (OD-2026-10-06-026) would otherwise refuse
      // every card below. The rule's own cases are in 'the cue rule on a card'.
      `insert into pilot.drills (organization_id, drill_id, name, category, focus, difficulty, active, cues)
       values ($1, $2, $3, 'Fixture', $4, $5, $6, '{"Fixture cue"}')`,
      [drill.org, drill.id, drill.name, drill.focus, drill.difficulty, drill.active],
    );
  }
}

/** The fully migrated state the module functions run against. */
async function freshDatabase(name: string): Promise<Client> {
  const client = await progressionOnlyDatabase(name);
  await client.query(drillsMigrationSql);
  await client.query(membershipsMigrationSql);
  await client.query(programsMigrationSql);
  for (const sql of workoutIssueMigrationSql) await client.query(sql);
  await client.query(migrationSql);
  await seedDrills(client);
  return client;
}

async function insertProgramWithMembers(
  client: Client,
  memberships: Array<{ athleteId: string; status: string }>,
  organizationId: string = ORG_ID,
): Promise<void> {
  await client.query(
    `insert into pilot.programs (organization_id, program_id, program_name, created_by_account_id)
     values ($1, $2, $3, $4)`,
    [organizationId, PROGRAM_ID, PROGRAM_NAME, ADMIN_ID],
  );
  for (const [index, membership] of memberships.entries()) {
    await client.query(
      `insert into pilot.program_memberships
         (organization_id, membership_id, athlete_id, program_name, status, started_on, created_by_account_id)
       values ($1, $2, $3, $4, $5, '2026-06-01'::date, $6)`,
      [ORG_ID, `mem-cards-${index}`, membership.athleteId, PROGRAM_NAME, membership.status, ADMIN_ID],
    );
  }
}

async function gapIdIsNullable(client: Client): Promise<boolean> {
  const result = await client.query<{ nullable: boolean }>(
    `select (attnotnull = false) as nullable
     from pg_attribute
     where attrelid = to_regclass('pilot.drill_assignments')
       and attname = 'gap_id' and not attisdropped`,
  );
  return result.rows[0]?.nullable ?? false;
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
  progressionMigrationSql = await fs.readFile(path.join(INFRA_DIR, PROGRESSION_MIGRATION_FILE), 'utf8');
  retentionMigrationSql = await fs.readFile(path.join(INFRA_DIR, RETENTION_MIGRATION_FILE), 'utf8');
  drillsMigrationSql = await fs.readFile(path.join(INFRA_DIR, DRILLS_MIGRATION_FILE), 'utf8');
  membershipsMigrationSql = await fs.readFile(path.join(INFRA_DIR, MEMBERSHIPS_MIGRATION_FILE), 'utf8');
  programsMigrationSql = await fs.readFile(path.join(INFRA_DIR, PROGRAMS_MIGRATION_FILE), 'utf8');
  workoutIssueMigrationSql = await Promise.all(
    WORKOUT_ISSUE_MIGRATION_FILES.map((file) => fs.readFile(path.join(INFRA_DIR, file), 'utf8')),
  );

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

describe('coach-cards migration', () => {
  test('relaxes gap_id and adds issuance_id on a progression-built database, idempotently', async () => {
    const client = await progressionOnlyDatabase('cards_fresh');
    try {
      // The starting state IS the constraint being relaxed: the progression
      // migration declares gap_id NOT NULL, and a gap-free insert must fail
      // there. If this ever passes pre-migration, the relaxation would be
      // asserting nothing.
      expect(await gapIdIsNullable(client)).toBe(false);
      await expect(
        client.query(
          `insert into pilot.drill_assignments
             (assignment_id, organization_id, gap_id, athlete_id, assigned_by_account_id, drill_name, drill_description)
           values ('asg-pre', $1, null, $2, $3, 'Card', 'Work')`,
          [ORG_ID, ATHLETES[0].id, COACH_ID],
        ),
      ).rejects.toThrow(/null value|not-null/i);

      await applyMigrationTransaction(client, migrationSql);
      // Re-run: the `all` chain re-applies every migration on every dispatch.
      await applyMigrationTransaction(client, migrationSql);

      expect(await gapIdIsNullable(client)).toBe(true);
      const index = await client.query(
        `select indexdef from pg_indexes
         where schemaname = 'pilot' and tablename = 'drill_assignments'
           and indexname = 'idx_pilot_drill_assignments_issuance'`,
      );
      expect(index.rows).toHaveLength(1);
      expect(index.rows[0].indexdef).toContain('issuance_id IS NOT NULL');

      await client.query(
        `insert into pilot.drill_assignments
           (assignment_id, organization_id, gap_id, athlete_id, assigned_by_account_id, drill_name, drill_description, issuance_id)
         values ('asg-post', $1, null, $2, $3, 'Card', 'Work', 'iss-1')`,
        [ORG_ID, ATHLETES[0].id, COACH_ID],
      );
      const row = await client.query(
        `select gap_id, issuance_id from pilot.drill_assignments where assignment_id = 'asg-post'`,
      );
      expect(row.rows[0]).toEqual({ gap_id: null, issuance_id: 'iss-1' });
    } finally {
      await client.end();
    }
  });

  test('the runner readiness pair: refuses a database the migration never reached, accepts a migrated one twice', async () => {
    const client = await progressionOnlyDatabase('cards_readiness');
    try {
      // 'select 1' stands in for the migration SQL: the transaction opens,
      // no migration runs, and the readiness query must refuse -- this is
      // the #488-class guard being watched to fail.
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow('COACH_CARDS_NOT_READY');
      // The refusal rolled back, leaving the database exactly un-migrated.
      expect(await gapIdIsNullable(client)).toBe(false);

      await applyMigrationTransaction(client, migrationSql);
      await applyMigrationTransaction(client, migrationSql);
      expect(await gapIdIsNullable(client)).toBe(true);
    } finally {
      await client.end();
    }
  });

  test('a card survives gap deletion; the gap-linked assignment beside it cascades away', async () => {
    const client = await freshDatabase('cards_cascade');
    activeClient = client;
    try {
      await client.query(
        `insert into pilot.progression_gaps
           (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
         values ('gap-cards-1', $1, $2, $3, 'technique', 'Drops the right hand', 'coach_observation')`,
        [ORG_ID, ATHLETES[0].id, COACH_ID],
      );
      const gapLinked = await assignDrill({
        organizationId: ORG_ID,
        gapId: 'gap-cards-1',
        athleteId: ATHLETES[0].id,
        assignedByAccountId: COACH_ID,
        drillId: 'drill-guard',
        drillDifficulty: 'intermediate',
      });
      const card = await issueCoachCard({
        organizationId: ORG_ID,
        athleteId: ATHLETES[0].id,
        assignedByAccountId: COACH_ID,
        drillId: 'drill-shadowbox',
        drillDifficulty: 'intermediate',
      });
      expect(card.gap_id).toBeNull();

      await client.query(`delete from pilot.progression_gaps where gap_id = 'gap-cards-1'`);

      const remaining = await client.query<{ assignment_id: string }>(
        `select assignment_id from pilot.drill_assignments where organization_id = $1 order by assignment_id`,
        [ORG_ID],
      );
      const ids = remaining.rows.map((row) => row.assignment_id);
      expect(ids).toContain(card.assignment_id);
      expect(ids).not.toContain(gapLinked.assignment_id);
    } finally {
      activeClient = null;
      await client.end();
    }
  });
});

describe('group issuance against real memberships and real authorization', () => {
  // Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym.
  test('issues to every ACTIVE member of the gym under one issuance_id, another coach\'s athlete included, excludes lapsed/ended', async () => {
    const client = await freshDatabase('cards_group');
    activeClient = client;
    try {
      await insertProgramWithMembers(client, [
        { athleteId: ATHLETES[0].id, status: 'active' }, // Anna -- coach's
        { athleteId: ATHLETES[1].id, status: 'active' }, // Bela -- other coach's
        { athleteId: ATHLETES[2].id, status: 'active' }, // Cora -- coach's
        { athleteId: ATHLETES[3].id, status: 'lapsed' }, // Dana -- coach's, lapsed
        { athleteId: ATHLETES[4].id, status: 'ended' }, // Ede -- coach's, ended
      ]);

      const result = await issueCoachCardToProgram({
        actor: coachActor,
        programId: PROGRAM_ID,
        drillId: 'drill-rope',
        drillDifficulty: 'beginner',
        frequencyPerWeek: 3,
      });

      expect(result).not.toBeNull();
      expect(result!.program_name).toBe(PROGRAM_NAME);
      // Bela is another coach's athlete of this gym: reached, so issued.
      expect(result!.issued.map((entry) => entry.athlete_id)).toEqual([ATHLETES[0].id, ATHLETES[1].id, ATHLETES[2].id]);
      expect(result!.skipped).toEqual([]);

      const rows = await client.query<{
        athlete_id: string;
        issuance_id: string;
        gap_id: string | null;
        assigned_by_account_id: string;
        frequency_per_week: number;
      }>(
        `select athlete_id, issuance_id, gap_id, assigned_by_account_id, frequency_per_week
         from pilot.drill_assignments where organization_id = $1 order by athlete_id`,
        [ORG_ID],
      );
      // Exactly the three active members -- Dana (lapsed) and Ede (ended)
      // never appear, in the report or on the table.
      expect(rows.rows.map((row) => row.athlete_id)).toEqual([ATHLETES[0].id, ATHLETES[1].id, ATHLETES[2].id]);
      expect(new Set(rows.rows.map((row) => row.issuance_id)).size).toBe(1);
      expect(rows.rows[0].issuance_id).toBe(result!.issuance_id);
      for (const row of rows.rows) {
        expect(row.gap_id).toBeNull();
        expect(row.assigned_by_account_id).toBe(COACH_ID);
        expect(row.frequency_per_week).toBe(3);
      }
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('an organization admin reaches every active member: nothing skipped', async () => {
    const client = await freshDatabase('cards_group_admin');
    activeClient = client;
    try {
      await insertProgramWithMembers(client, [
        { athleteId: ATHLETES[0].id, status: 'active' },
        { athleteId: ATHLETES[1].id, status: 'active' },
      ]);

      const result = await issueCoachCardToProgram({
        actor: adminActor,
        programId: PROGRAM_ID,
        drillId: 'drill-roadwork',
        drillDifficulty: 'intermediate',
      });

      expect(result!.issued.map((entry) => entry.athlete_id)).toEqual([ATHLETES[0].id, ATHLETES[1].id]);
      expect(result!.skipped).toEqual([]);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('another organization\'s program_id resolves to null, exactly like one that does not exist', async () => {
    const client = await freshDatabase('cards_group_cross_org');
    activeClient = client;
    try {
      await insertProgramWithMembers(client, [], OTHER_ORG_ID);

      const crossOrg = await issueCoachCardToProgram({
        actor: coachActor,
        programId: PROGRAM_ID,
        drillId: 'drill-rope',
        drillDifficulty: 'beginner',
      });
      const unknown = await issueCoachCardToProgram({
        actor: coachActor,
        programId: 'prog-cards-never-existed',
        drillId: 'drill-rope',
        drillDifficulty: 'beginner',
      });

      expect(crossOrg).toBeNull();
      expect(unknown).toBeNull();
      const rows = await client.query(`select 1 from pilot.drill_assignments`);
      expect(rows.rows).toHaveLength(0);
    } finally {
      activeClient = null;
      await client.end();
    }
  });
});

describe('the coach card list', () => {
  test('returns only gap-free cards, scoped to the issuer, with completions aggregated', async () => {
    const client = await freshDatabase('cards_list');
    activeClient = client;
    try {
      // A gap-driven assignment on the same table, which must NOT appear.
      await client.query(
        `insert into pilot.progression_gaps
           (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
         values ('gap-cards-list', $1, $2, $3, 'technique', 'Flat rear foot', 'coach_observation')`,
        [ORG_ID, ATHLETES[0].id, COACH_ID],
      );
      await assignDrill({
        organizationId: ORG_ID,
        gapId: 'gap-cards-list',
        athleteId: ATHLETES[0].id,
        assignedByAccountId: COACH_ID,
        drillId: 'drill-pivot',
        drillDifficulty: 'intermediate',
      });

      const mine = await issueCoachCard({
        organizationId: ORG_ID,
        athleteId: ATHLETES[0].id,
        assignedByAccountId: COACH_ID,
        drillId: 'drill-shadowbox',
        drillDifficulty: 'intermediate',
      });
      const theirs = await issueCoachCard({
        organizationId: ORG_ID,
        athleteId: ATHLETES[1].id,
        assignedByAccountId: OTHER_COACH_ID,
        drillId: 'drill-bag',
        drillDifficulty: 'intermediate',
      });

      await recordCompletion({
        organizationId: ORG_ID,
        assignmentId: mine.assignment_id,
        athleteId: ATHLETES[0].id,
        notes: 'Done before school',
      });

      const coachView = await listCoachCards(coachActor);
      expect(coachView.map((row) => row.assignment_id)).toEqual([mine.assignment_id]);
      expect(coachView[0].athlete_name).toBe('Anna Cards');
      expect(coachView[0].completions).toHaveLength(1);
      expect(coachView[0].completions[0].verification_status).toBe('pending');
      expect(coachView[0].completions[0].notes).toBe('Done before school');
      // One log with no frequency set is 25%, per touchAssignmentProgress.
      expect(coachView[0].completion_percentage).toBe(25);

      const adminView = await listCoachCards(adminActor);
      expect(adminView.map((row) => row.assignment_id).sort()).toEqual(
        [mine.assignment_id, theirs.assignment_id].sort(),
      );
      // The gap-driven assignment never surfaces as a card in either view.
      expect(adminView.map((row) => row.drill_name)).not.toContain('Pivot drill');
    } finally {
      activeClient = null;
      await client.end();
    }
  });
});

// P1 (#553 Codex finding). The card list is a READ of an athlete's name,
// their completion notes, and their verification state. Scoping it by
// assigned_by_account_id alone derives authorization from an identity that
// never changes: the coach who issued a card keeps reading that athlete
// forever, past whatever ended their reach -- while assertActorCanAccessAthlete
// refuses them. The list is bounded by the gate's CURRENT answer instead.
//
// Since issue #1480 (OD-2026-10-11-007, "lets make it coaches to whole gym")
// the gate admits a coach to every live athlete of their own gym, so a
// reassignment or a lapsed coverage grant no longer ends a coach's reach;
// the athlete's deletion still does.
describe('a card read is bounded by CURRENT access, not by who issued it', () => {
  async function seedIssuedCard(athleteId: string) {
    return issueCoachCard({
      organizationId: ORG_ID,
      athleteId,
      assignedByAccountId: COACH_ID,
      drillId: 'drill-shadowbox',
      drillDifficulty: 'intermediate',
    });
  }

  test('a reassigned athlete stays on the issuing coach list: the whole gym is in reach', async () => {
    const client = await freshDatabase('cards_scope_reassign');
    activeClient = client;
    try {
      const card = await seedIssuedCard(ATHLETES[0].id);
      await recordCompletion({
        organizationId: ORG_ID,
        assignmentId: card.assignment_id,
        athleteId: ATHLETES[0].id,
        notes: 'Notes from before the athlete moved coach',
      });

      expect((await listCoachCards(coachActor)).map((row) => row.assignment_id)).toEqual([card.assignment_id]);

      // The gym moves the athlete to another coach of the same gym.
      await client.query(
        `update pilot.athletes set coach_id = $1 where organization_id = $2 and athlete_id = $3`,
        [OTHER_COACH_ID, ORG_ID, ATHLETES[0].id],
      );

      const coachView = await listCoachCards(coachActor);
      expect(coachView.map((row) => row.assignment_id)).toEqual([card.assignment_id]);
      expect(coachView[0].completions[0].notes).toBe('Notes from before the athlete moved coach');
      expect((await listCoachCards(adminActor)).map((row) => row.assignment_id)).toEqual([card.assignment_id]);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('a coach with no assignment and no coverage reads the card they issued to another coach\'s athlete', async () => {
    const client = await freshDatabase('cards_scope_unassigned');
    activeClient = client;
    try {
      // ATHLETES[1] is the OTHER coach's athlete, and this coach holds no
      // coverage grant for them. Before #1480 this card vanished from the
      // list of the coach who issued it.
      const card = await seedIssuedCard(ATHLETES[1].id);

      expect((await listCoachCards(coachActor)).map((row) => row.assignment_id)).toEqual([card.assignment_id]);
      expect((await listCoachCards(adminActor)).map((row) => row.assignment_id)).toEqual([card.assignment_id]);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('a deleted athlete drops out of the list, as the gate refuses them', async () => {
    const client = await freshDatabase('cards_scope_deleted');
    activeClient = client;
    try {
      const card = await seedIssuedCard(ATHLETES[0].id);
      expect((await listCoachCards(coachActor)).map((row) => row.assignment_id)).toEqual([card.assignment_id]);

      await client.query(
        `update pilot.athletes set deleted_at = now() where organization_id = $1 and athlete_id = $2`,
        [ORG_ID, ATHLETES[0].id],
      );

      expect(await listCoachCards(coachActor)).toEqual([]);
      await expect(assertActorCanAccessAthlete(coachActor, ATHLETES[0].id)).rejects.toThrow();
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test.each(['staff', 'volunteer', 'parent', 'athlete'] as const)(
    'a %s reads no cards at all, even ones issued in their own gym',
    async (role) => {
      const client = await freshDatabase(`cards_scope_role_${role}`);
      activeClient = client;
      try {
        await seedIssuedCard(ATHLETES[0].id);
        expect(await listCoachCards({
          accountId: COACH_ID, role, organizationId: ORG_ID, athleteId: null,
        } as ActorIdentity)).toEqual([]);
      } finally {
        activeClient = null;
        await client.end();
      }
    },
  );

  test('issuer scoping survives as a convenience: one coach does not read another coach card for a shared athlete', async () => {
    const client = await freshDatabase('cards_scope_issuer');
    activeClient = client;
    try {
      // Both cards are for an athlete THIS coach may currently reach, so
      // only the issuer filter can separate them -- proving the athlete
      // bound was added alongside it rather than in place of it.
      const mine = await seedIssuedCard(ATHLETES[0].id);
      await issueCoachCard({
        organizationId: ORG_ID,
        athleteId: ATHLETES[0].id,
        assignedByAccountId: OTHER_COACH_ID,
        drillId: 'drill-bag',
        drillDifficulty: 'intermediate',
      });

      expect((await listCoachCards(coachActor)).map((row) => row.assignment_id)).toEqual([mine.assignment_id]);
      expect(await listCoachCards(adminActor)).toHaveLength(2);
    } finally {
      activeClient = null;
      await client.end();
    }
  });
});

// P2 (#553 Codex finding). Archiving a program deliberately leaves its
// membership rows intact -- enrollment history outlives the group. That is
// exactly why the issuance lookup has to check status: without it, active
// memberships are still found under an archived program and real work is
// issued to a group the gym has closed and the UI no longer offers.
// OD-2026-10-06-026 ruling 2 against a real pilot.drills: a technique drill with
// no cue cannot be newly assigned; a conditioning one can. This database has no
// reference_drill_id column, which is exactly the fixture-firewall case the
// to_jsonb read exists for.
describe('the cue rule on a card', () => {
  async function seedCueless(client: Client): Promise<void> {
    await client.query(
      `insert into pilot.drills (organization_id, drill_id, name, category, focus, difficulty, active)
       values ($1, 'drill-nocue', 'Double jab entry', 'technical', 'Close distance.', 'intermediate', true),
              ($1, 'drill-cond-nocue', 'Rope rounds', 'Conditioning', 'Three rounds.', 'beginner', true)`,
      [ORG_ID],
    );
  }

  test('an individual card on a cue-less technique drill is refused by name, and writes nothing', async () => {
    const client = await freshDatabase('cards_cue_rule_card');
    activeClient = client;
    try {
      await seedCueless(client);
      await expect(
        issueCoachCard({
          organizationId: ORG_ID,
          athleteId: ATHLETES[0].id,
          assignedByAccountId: COACH_ID,
          drillId: 'drill-nocue',
        }),
      ).rejects.toMatchObject({ code: 'DRILL_CUE_REQUIRED', message: expect.stringContaining('"Double jab entry"') });

      const written = await client.query(`select 1 from pilot.drill_assignments`);
      expect(written.rows).toHaveLength(0);

      // The drill itself is untouched: refused, not edited or retired.
      const drill = await client.query<{ active: boolean; cues: string[] }>(
        `select active, cues from pilot.drills where drill_id = 'drill-nocue'`,
      );
      expect(drill.rows[0]).toEqual({ active: true, cues: [] });
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('a conditioning drill with no cue is issued, to one athlete and to a program', async () => {
    const client = await freshDatabase('cards_cue_rule_conditioning');
    activeClient = client;
    try {
      await seedCueless(client);
      await insertProgramWithMembers(client, [{ athleteId: ATHLETES[0].id, status: 'active' }]);

      const card = await issueCoachCard({
        organizationId: ORG_ID,
        athleteId: ATHLETES[0].id,
        assignedByAccountId: COACH_ID,
        drillId: 'drill-cond-nocue',
      });
      expect(card.drill_name).toBe('Rope rounds');

      const group = await issueCoachCardToProgram({
        actor: coachActor,
        programId: PROGRAM_ID,
        drillId: 'drill-cond-nocue',
      });
      expect(group?.issued).toHaveLength(1);

      await expect(
        issueCoachCardToProgram({ actor: coachActor, programId: PROGRAM_ID, drillId: 'drill-nocue' }),
      ).rejects.toMatchObject({ code: 'DRILL_CUE_REQUIRED' });
    } finally {
      activeClient = null;
      await client.end();
    }
  });
});

describe('an archived program cannot receive new work', () => {
  test('a same-org archived program_id is refused by name, and writes nothing', async () => {
    const client = await freshDatabase('cards_archived_program');
    activeClient = client;
    try {
      await insertProgramWithMembers(client, [
        { athleteId: ATHLETES[0].id, status: 'active' },
        { athleteId: ATHLETES[2].id, status: 'active' },
      ]);
      await client.query(
        `update pilot.programs set status = 'archived' where organization_id = $1 and program_id = $2`,
        [ORG_ID, PROGRAM_ID],
      );
      // The memberships really do survive archiving -- otherwise this test
      // would pass for the wrong reason (nobody to issue to).
      const stillMembers = await client.query(
        `select 1 from pilot.program_memberships where organization_id = $1 and status = 'active'`,
        [ORG_ID],
      );
      expect(stillMembers.rows).toHaveLength(2);

      await expect(
        issueCoachCardToProgram({
          actor: coachActor,
          programId: PROGRAM_ID,
          drillId: 'drill-rope',
          drillDifficulty: 'beginner',
        }),
      ).rejects.toThrow(/archived/i);

      const written = await client.query(`select 1 from pilot.drill_assignments`);
      expect(written.rows).toHaveLength(0);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('reactivating the program makes it issuable again', async () => {
    const client = await freshDatabase('cards_reactivated_program');
    activeClient = client;
    try {
      await insertProgramWithMembers(client, [{ athleteId: ATHLETES[0].id, status: 'active' }]);
      await client.query(
        `update pilot.programs set status = 'archived' where organization_id = $1 and program_id = $2`,
        [ORG_ID, PROGRAM_ID],
      );
      await client.query(
        `update pilot.programs set status = 'active' where organization_id = $1 and program_id = $2`,
        [ORG_ID, PROGRAM_ID],
      );

      const result = await issueCoachCardToProgram({
        actor: coachActor,
        programId: PROGRAM_ID,
        drillId: 'drill-rope',
        drillDifficulty: 'beginner',
      });
      expect(result!.issued.map((entry) => entry.athlete_id)).toEqual([ATHLETES[0].id]);
    } finally {
      activeClient = null;
      await client.end();
    }
  });
});

// THE DEPLOY-ORDERING GUARANTEE, as a test rather than a comment.
//
// Coach Cards added a column to pilot.drill_assignments, and the first cut
// of this branch put it straight into progression.ts's SHARED
// ASSIGNMENT_FIELDS projection -- the one every assignment surface that
// predates Coach Cards reads through. On any database that had not yet
// taken the coach-cards migration, every one of those reads failed with
// `column "issuance_id" does not exist`. drillsPersistence.pg.test.ts is
// what caught it, because it builds exactly that database; in production
// the same mistake is a deploy that 500s the athlete's own drill list until
// the migration lands.
//
// This pins the rule directly rather than relying on another suite noticing
// again: the pre-existing assignment reads must work on a pre-cards
// database. Adding a new column to a shared projection breaks this test at
// the moment it is written.
describe('assignment reads that predate Coach Cards do not require its migration', () => {
  test('a pre-cards database still serves assignDrill and the assignment reads', async () => {
    // Base schema + progression + drills, and deliberately NOT coach-cards.
    const client = await progressionOnlyDatabase('cards_predeploy');
    await client.query(drillsMigrationSql);
    await seedDrills(client);
    activeClient = client;
    try {
      const columns = await client.query(
        `select 1 from pg_attribute
         where attrelid = to_regclass('pilot.drill_assignments')
           and attname = 'issuance_id' and not attisdropped`,
      );
      // Guards the guard: if the column were already here the assertions
      // below would prove nothing about a pre-cards database.
      expect(columns.rows).toHaveLength(0);

      await client.query(
        `insert into pilot.progression_gaps
           (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
         values ('gap-predeploy', $1, $2, $3, 'technique', 'Flat rear foot', 'coach_observation')`,
        [ORG_ID, ATHLETES[0].id, COACH_ID],
      );

      const assignment = await assignDrill({
        organizationId: ORG_ID,
        gapId: 'gap-predeploy',
        athleteId: ATHLETES[0].id,
        assignedByAccountId: COACH_ID,
        drillId: 'drill-pivot',
        drillDifficulty: 'intermediate',
      });
      expect(assignment.assignment_id).toBeTruthy();

      const listed = await getAthleteAssignments(ORG_ID, ATHLETES[0].id);
      expect(listed.map((row) => row.assignment_id)).toEqual([assignment.assignment_id]);

      const single = await getDrillAssignmentById(ORG_ID, assignment.assignment_id);
      expect(single?.assignment_id).toBe(assignment.assignment_id);
    } finally {
      activeClient = null;
      await client.end();
    }
  });
});

// THE TWO ENDPOINTS MUST NOT DISAGREE ABOUT WHO A COACH MAY REACH.
//
// The verify branch of /api/pilot/progression/completions has always
// rechecked with assertActorCanAccessAthlete before it flips anything. The
// listing did not, so the pair had drifted apart: one refused the write
// while the other kept handing over the athlete's name, notes and
// verification state. A divergence like that is the bug -- whichever side
// is looser is the one that decides what actually leaks -- so this pins
// them together in both directions rather than testing the list alone.
describe('the listing never shows more than the verification gate admits', () => {
  async function canVerify(actor: ActorIdentity, athleteId: string): Promise<boolean> {
    try {
      await assertActorCanAccessAthlete(actor, athleteId);
      return true;
    } catch {
      return false;
    }
  }

  test('authorized: both allow -- and after reassignment both still allow, the whole gym being in reach', async () => {
    const client = await freshDatabase('cards_agreement');
    activeClient = client;
    try {
      const card = await issueCoachCard({
        organizationId: ORG_ID,
        athleteId: ATHLETES[0].id,
        assignedByAccountId: COACH_ID,
        drillId: 'drill-shadowbox',
        drillDifficulty: 'intermediate',
      });
      const completion = await recordCompletion({
        organizationId: ORG_ID,
        assignmentId: card.assignment_id,
        athleteId: ATHLETES[0].id,
        notes: 'Logged while the athlete was still theirs',
      });

      // (1) Currently authorized: the coach lists the card AND may verify.
      expect((await listCoachCards(coachActor)).map((row) => row.assignment_id)).toEqual([card.assignment_id]);
      expect(await canVerify(coachActor, ATHLETES[0].id)).toBe(true);
      const verified = await verifyCompletion(completion.completion_id, COACH_ID, true, ORG_ID);
      expect(verified?.verification_status).toBe('verified');

      // (2) The athlete is reassigned to another coach.
      await client.query(
        `update pilot.athletes set coach_id = $1 where organization_id = $2 and athlete_id = $3`,
        [OTHER_COACH_ID, ORG_ID, ATHLETES[0].id],
      );

      // (3) Issue #1480 (Jason, 2026-10-12): a coach's reach is the whole gym,
      // so the access gate still admits the coach after reassignment -- and
      // the card list, bounded by the same rule since #1480's PR B, still
      // shows the card. The two agree again.
      expect((await listCoachCards(coachActor)).map((row) => row.assignment_id)).toEqual([card.assignment_id]);
      expect(await canVerify(coachActor, ATHLETES[0].id)).toBe(true);

      // The coach who now HOLDS the athlete is allowed by the access gate too;
      // their own list is empty only because they issued no card of their own.
      expect(await canVerify(
        { accountId: OTHER_COACH_ID, role: 'coach', organizationId: ORG_ID, athleteId: null },
        ATHLETES[0].id,
      )).toBe(true);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('and neither side is reachable from another organization', async () => {
    const client = await freshDatabase('cards_agreement_cross_org');
    activeClient = client;
    try {
      const card = await issueCoachCard({
        organizationId: ORG_ID,
        athleteId: ATHLETES[0].id,
        assignedByAccountId: COACH_ID,
        drillId: 'drill-shadowbox',
        drillDifficulty: 'intermediate',
      });

      // A coach in another gym, carrying the SAME account id and the same
      // athlete id -- only the organization differs. Every read is scoped
      // by organization_id, so both sides must come up empty.
      const foreignActor: ActorIdentity = {
        accountId: COACH_ID,
        role: 'coach',
        organizationId: OTHER_ORG_ID,
        athleteId: null,
      };
      expect(await listCoachCards(foreignActor)).toEqual([]);
      expect(await canVerify(foreignActor, ATHLETES[0].id)).toBe(false);

      // An organization admin of the other gym is no different: the record
      // belongs to a gym that is not theirs.
      expect(await listCoachCards({
        accountId: ADMIN_ID, role: 'organization_admin', organizationId: OTHER_ORG_ID, athleteId: null,
      })).toEqual([]);

      // The verification write is scoped too, not just the read: the same
      // completion_id is untouchable from the other gym.
      const completion = await recordCompletion({
        organizationId: ORG_ID,
        assignmentId: card.assignment_id,
        athleteId: ATHLETES[0].id,
        notes: 'ours',
      });
      expect(await verifyCompletion(completion.completion_id, COACH_ID, true, OTHER_ORG_ID)).toBeNull();
      // Still pending in the gym that owns it -- the foreign attempt changed nothing.
      const [own] = await getAssignmentCompletions(ORG_ID, card.assignment_id);
      expect(own.verification_status).toBe('pending');
    } finally {
      activeClient = null;
      await client.end();
    }
  });
});

// W-D3, OD-2026-09-18-001. Every NEW card and assignment is anchored to an
// ACTIVE operational drill in the issuing gym, and its wording is the drill's
// own, snapshotted by the INSERT itself. The routes check this first; these
// cases pin that the WRITERS hold it on their own, against real rows, so a
// direct call can never create a NULL-anchored, unknown, cross-org or retired
// drill row.
describe('every new card and assignment is built from an active drill in the gym', () => {
  async function rowCount(client: Client): Promise<number> {
    const result = await client.query<{ n: string }>(`select count(*)::text as n from pilot.drill_assignments`);
    return Number(result.rows[0].n);
  }

  test("a single card is the drill's own wording, anchored to it; an explicit difficulty overrides", async () => {
    const client = await freshDatabase('cards_wd3_snapshot');
    activeClient = client;
    try {
      const card = await issueCoachCard({
        organizationId: ORG_ID,
        athleteId: ATHLETES[0].id,
        assignedByAccountId: COACH_ID,
        drillId: 'drill-bag',
      });
      expect(card.drill_id).toBe('drill-bag');
      expect(card.drill_name).toBe('Bag work');
      expect(card.drill_description).toBe('Four rounds');
      // No difficulty supplied: the drill's own.
      expect(card.drill_difficulty).toBe('advanced');
      expect(card.gap_id).toBeNull();

      const overridden = await issueCoachCard({
        organizationId: ORG_ID,
        athleteId: ATHLETES[0].id,
        assignedByAccountId: COACH_ID,
        drillId: 'drill-bag',
        drillDifficulty: 'beginner',
        repCount: 12,
      });
      expect(overridden.drill_difficulty).toBe('beginner');
      expect(overridden.rep_count).toBe(12);

      // And what is stored matches what came back.
      const stored = await client.query(
        `select drill_id, drill_name, drill_description from pilot.drill_assignments where assignment_id = $1`,
        [card.assignment_id],
      );
      expect(stored.rows[0]).toEqual({ drill_id: 'drill-bag', drill_name: 'Bag work', drill_description: 'Four rounds' });
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('a program issuance writes the same drill, and its wording, onto every member row', async () => {
    const client = await freshDatabase('cards_wd3_program');
    activeClient = client;
    try {
      await insertProgramWithMembers(client, [
        { athleteId: ATHLETES[0].id, status: 'active' },
        { athleteId: ATHLETES[2].id, status: 'active' },
      ]);

      const result = await issueCoachCardToProgram({ actor: coachActor, programId: PROGRAM_ID, drillId: 'drill-rope' });
      expect(result!.issued).toHaveLength(2);

      const rows = await client.query(
        `select drill_id, drill_name, drill_description, drill_difficulty
         from pilot.drill_assignments where organization_id = $1 order by athlete_id`,
        [ORG_ID],
      );
      expect(rows.rows).toEqual([
        { drill_id: 'drill-rope', drill_name: 'Jump rope', drill_description: 'Ten minutes, no misses', drill_difficulty: 'beginner' },
        { drill_id: 'drill-rope', drill_name: 'Jump rope', drill_description: 'Ten minutes, no misses', drill_difficulty: 'beginner' },
      ]);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  // [label, drillId, expected code]. 'drl_...' is shaped like a reference
  // library id: pilot.drill_library is not operational, so it is simply not a
  // drill here (drillsPersistence.pg.test.ts proves the same against a real
  // pilot.drill_library row).
  const REFUSED: Array<[string, unknown, string]> = [
    ['a missing drill_id', undefined, 'DRILL_ID_REQUIRED'],
    ['an empty drill_id', '', 'DRILL_ID_REQUIRED'],
    ['an unknown drill_id', 'drill-never-existed', 'DRILL_NOT_ASSIGNABLE'],
    ['a reference-library id', 'drl_3c2aad1eb8baa9', 'DRILL_NOT_ASSIGNABLE'],
    ["another gym's drill", 'drill-elsewhere', 'DRILL_NOT_ASSIGNABLE'],
    ['a retired drill', 'drill-retired', 'DRILL_NOT_ASSIGNABLE'],
  ];

  test('issueCoachCard refuses every drill that is not active in this gym, and writes nothing', async () => {
    const client = await freshDatabase('cards_wd3_refuse_card');
    activeClient = client;
    try {
      for (const [label, drillId, code] of REFUSED) {
        await expect(
          issueCoachCard({
            organizationId: ORG_ID,
            athleteId: ATHLETES[0].id,
            assignedByAccountId: COACH_ID,
            drillId: drillId as string,
          }),
        ).rejects.toMatchObject({ status: 400, code });
        // The label rides along so a failure names the case.
        expect([label, await rowCount(client)]).toEqual([label, 0]);
      }
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('issueCoachCardToProgram refuses the same drills for the whole group, and writes nothing', async () => {
    const client = await freshDatabase('cards_wd3_refuse_program');
    activeClient = client;
    try {
      await insertProgramWithMembers(client, [
        { athleteId: ATHLETES[0].id, status: 'active' },
        { athleteId: ATHLETES[2].id, status: 'active' },
      ]);
      for (const [label, drillId, code] of REFUSED) {
        await expect(
          issueCoachCardToProgram({ actor: coachActor, programId: PROGRAM_ID, drillId: drillId as string }),
        ).rejects.toMatchObject({ status: 400, code });
        expect([label, await rowCount(client)]).toEqual([label, 0]);
      }
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('assignDrill refuses the same drills, writes nothing, and leaves the gap as it was', async () => {
    const client = await freshDatabase('cards_wd3_refuse_assign');
    activeClient = client;
    try {
      await client.query(
        `insert into pilot.progression_gaps
           (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
         values ('gap-wd3', $1, $2, $3, 'technique', 'Drops the right hand', 'coach_observation')`,
        [ORG_ID, ATHLETES[0].id, COACH_ID],
      );
      const gapStatus = async () =>
        (await client.query<{ status: string }>(`select status from pilot.progression_gaps where gap_id = 'gap-wd3'`))
          .rows[0].status;
      const statusBefore = await gapStatus();

      for (const [label, drillId, code] of REFUSED) {
        await expect(
          assignDrill({
            organizationId: ORG_ID,
            gapId: 'gap-wd3',
            athleteId: ATHLETES[0].id,
            assignedByAccountId: COACH_ID,
            drillId: drillId as string,
          }),
        ).rejects.toMatchObject({ status: 400, code });
        expect([label, await rowCount(client), await gapStatus()]).toEqual([label, 0, statusBefore]);
      }

      // The same gap takes a real drill, and only then moves on.
      const assigned = await assignDrill({
        organizationId: ORG_ID,
        gapId: 'gap-wd3',
        athleteId: ATHLETES[0].id,
        assignedByAccountId: COACH_ID,
        drillId: 'drill-guard',
      });
      expect(assigned.drill_name).toBe('Guard discipline');
      expect(assigned.drill_description).toBe('Three rounds mirror work');
      expect(await gapStatus()).toBe('assigned');
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  // No migration, no rewrite: drill_id stays NULLABLE, and a card issued
  // before W-D3 with typed wording and no anchor keeps listing exactly as it
  // was written. The writers can no longer create such a row, so it goes in
  // raw -- exactly as the historical data sits.
  test('a legacy card with no drill anchor still lists, with its own text, unchanged', async () => {
    const client = await freshDatabase('cards_wd3_legacy');
    activeClient = client;
    try {
      const nullable = await client.query<{ nullable: boolean }>(
        `select (attnotnull = false) as nullable from pg_attribute
         where attrelid = to_regclass('pilot.drill_assignments') and attname = 'drill_id' and not attisdropped`,
      );
      expect(nullable.rows[0].nullable).toBe(true);

      await client.query(
        `insert into pilot.drill_assignments
           (assignment_id, organization_id, gap_id, athlete_id, assigned_by_account_id, drill_name, drill_description)
         values ('asg-legacy-card', $1, null, $2, $3, 'Typed card from before', 'Whatever the coach wrote')`,
        [ORG_ID, ATHLETES[0].id, COACH_ID],
      );

      const [legacy] = await listCoachCards(coachActor);
      expect(legacy.assignment_id).toBe('asg-legacy-card');
      expect(legacy.drill_id).toBeNull();
      expect(legacy.drill_name).toBe('Typed card from before');
      expect(legacy.drill_description).toBe('Whatever the coach wrote');

      const athleteView = await getAthleteAssignments(ORG_ID, ATHLETES[0].id);
      expect(athleteView.map((row) => row.drill_name)).toEqual(['Typed card from before']);
    } finally {
      activeClient = null;
      await client.end();
    }
  });
});
