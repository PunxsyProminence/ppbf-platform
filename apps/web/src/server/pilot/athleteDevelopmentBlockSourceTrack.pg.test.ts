// Real PostgreSQL-backed contract test for the athlete development block ->
// source track block migration (SCHEMA_PROPOSAL P17, lane W6-TRK step TRK-1).
//
// WHAT NEEDS REAL ROWS HERE. Everything this migration adds is a database
// rule, invisible to a unit test:
//
//   * the composite foreign key -- a block cannot point at another gym's
//     track block. Not "should not": cannot.
//   * no action on delete -- removing a referenced track block is refused,
//     while removing a whole organization still removes both sides.
//   * existing rows are untouched: the column arrives null everywhere.
//   * idempotency -- the `all` chain re-runs every migration on every
//     dispatch, constraint add included.
//   * the runner's readiness gate failing on a database this migration never
//     reached, and the migration's own refusal when the track tables are
//     absent.
//
// The pre-state is built by hand from this migration's DEPENDS ON line rather
// than by applyFullSchema, which applies every migration including this one.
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

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-adb-source-track-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_athlete_development_block_source_track_migration.sql';

/* This migration's own DEPENDS ON line, made executable: the table it widens
   and the table it points at. Applied on top of the base schema to build
   the PRE-state -- a database that has the foundation and the track tables
   but has never seen this widening. That pre-state is the only place
   the runner's readiness gate can be shown to fail, which is the property
   migrationReadinessGates.pg.test.ts holds runners to.

   Hand-picked deliberately and narrowly, unlike a feature suite: applyFullSchema
   applies EVERY migration including this one, so it cannot build a database
   this migration has not reached. */
const PREREQUISITE_FILES = [
  'pilot_slice_postgres_athlete_development_blocks_migration.sql',
  'pilot_slice_postgres_training_tracks_migration.sql',
] as const;
const MIGRATION_RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-athlete-development-block-source-track-migration.mjs',
);

// Jest's CJS transform rewrites a bare `import()` into `require()`, which
// cannot load an ESM .mjs runner. Building the import through `new Function`
// keeps a real dynamic import in the emitted code, which Node honors under
// --experimental-vm-modules (the flag every test:migrations:* script already
// passes). Same pattern as activityLog.pg.test.ts.
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const ORG_ID = 'org-blocks';
const OTHER_ORG_ID = 'org-elsewhere';
const ADMIN_ID = 'acct-blocks-admin';
const COACH_ID = 'acct-blocks-coach';
// Home organization here, membership deactivated: still an account, no
// longer a writer.
const LAPSED_COACH_ID = 'acct-blocks-lapsed';
// Home organization elsewhere, ACTIVE membership here. The multi-org case
// pilot.accounts.organization_id gets wrong.
const VISITING_COACH_ID = 'acct-blocks-visiting';
// Home organization elsewhere, membership only there.
const OTHER_COACH_ID = 'acct-blocks-other-coach';
const ATHLETE_ID = 'ath-blocks-1';
const SECOND_ATHLETE_ID = 'ath-blocks-2';
const OTHER_ATHLETE_ID = 'ath-blocks-other';

const EMPHASIS = 'Rebuild round-3 work rate; heavier legs, less volume on the bag.';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
let baseSchemaSql: string;
let prerequisiteSql: string[];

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
 * Two gyms, five accounts with four different standings, and an athlete in
 * each gym. The membership rows are the point: every provenance assertion
 * below distinguishes an active membership from a deactivated one and from
 * the account's denormalized home organization.
 */
async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await client.query(baseSchemaSql);
  for (const sql of prerequisiteSql) {
    await client.query(sql);
  }

  for (const org of [ORG_ID, OTHER_ORG_ID]) {
    await client.query(
      `insert into pilot.organizations (organization_id, organization_name, status)
       values ($1, $1, 'active') on conflict do nothing`,
      [org],
    );
  }

  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider)
     values ($1, 'organization_admin', $5, 'microsoft'),
            ($2, 'coach', $5, 'microsoft'),
            ($3, 'coach', $5, 'microsoft'),
            ($4, 'coach', $6, 'microsoft'),
            ($7, 'coach', $6, 'microsoft')
     on conflict do nothing`,
    [ADMIN_ID, COACH_ID, LAPSED_COACH_ID, VISITING_COACH_ID, ORG_ID, OTHER_ORG_ID, OTHER_COACH_ID],
  );

  await client.query(
    `insert into pilot.organization_memberships (account_id, organization_id, role, active_flag)
     values ($1, $5, 'organization_admin', true),
            ($2, $5, 'coach', true),
            ($3, $5, 'coach', false),
            ($4, $5, 'coach', true),
            ($4, $6, 'coach', true),
            ($7, $6, 'coach', true)
     on conflict do nothing`,
    [ADMIN_ID, COACH_ID, LAPSED_COACH_ID, VISITING_COACH_ID, ORG_ID, OTHER_ORG_ID, OTHER_COACH_ID],
  );

  for (const [org, athleteId, coachId] of [
    [ORG_ID, ATHLETE_ID, COACH_ID],
    [ORG_ID, SECOND_ATHLETE_ID, COACH_ID],
    [OTHER_ORG_ID, OTHER_ATHLETE_ID, OTHER_COACH_ID],
  ] as const) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status,
          emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Blocks Athlete', '2012-01-01', '100', 'active', 'contact', true, $3, now(), now())
       on conflict do nothing`,
      [org, athleteId, coachId],
    );
  }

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
  prerequisiteSql = await Promise.all(
    PREREQUISITE_FILES.map((file) => fs.readFile(path.join(INFRA_DIR, file), 'utf8')),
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
  await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});



const TRACK_ID = 'trk_00000000000001';
const OTHER_TRACK_ID = 'trk_00000000000002';
const TRACK_BLOCK_ID = 'trb_00000000000001';
const OTHER_TRACK_BLOCK_ID = 'trb_00000000000002';
const BLOCK_ID = 'blk-source-1';

async function insertTrackWithBlock(
  client: Client,
  organizationId: string,
  trackId: string,
  trackBlockId: string,
) {
  await client.query(
    `insert into pilot.training_tracks
       (organization_id, track_id, lineage_id, name, lane, status)
     values ($1, $2, $2, 'Test track', 'standard', 'OBSERVED')`,
    [organizationId, trackId],
  );
  await client.query(
    `insert into pilot.track_blocks
       (organization_id, track_block_id, block_lineage_id, track_id, block_order, title, weeks, status)
     values ($1, $2, $2, $3, 1, 'Week 1', 1, 'OBSERVED')`,
    [organizationId, trackBlockId, trackId],
  );
}

async function insertBlock(client: Client, sourceTrackBlockId: string | null = null, blockId = BLOCK_ID) {
  await client.query(
    `insert into pilot.athlete_development_blocks
       (organization_id, block_id, athlete_id, title, training_emphasis,
        starts_on, ends_on, status, created_by_account_id, source_track_block_id)
     values ($1, $2, $3, 'Week 1', $4, '2026-12-01'::date, '2026-12-07'::date, 'draft', $5, $6)`,
    [ORG_ID, blockId, ATHLETE_ID, EMPHASIS, COACH_ID, sourceTrackBlockId],
  );
}

async function columnReady(client: Client): Promise<boolean> {
  const result = await client.query(
    `select 1 from information_schema.columns
      where table_schema = 'pilot' and table_name = 'athlete_development_blocks'
        and column_name = 'source_track_block_id' and is_nullable = 'YES'`,
  );
  return result.rowCount === 1;
}

describe('the source track migration itself', () => {
  test('adds the nullable column, the composite foreign key and the partial index', async () => {
    const client = await freshDatabase('adbst_fresh');
    try {
      expect(await columnReady(client)).toBe(false);
      await client.query(migrationSql);
      expect(await columnReady(client)).toBe(true);

      const fk = await client.query(
        `select confrelid::regclass::text as target, array_length(conkey, 1) as cols
           from pg_constraint
          where conrelid = 'pilot.athlete_development_blocks'::regclass
            and conname = 'pilot_athlete_development_blocks_source_track_block_fk'`,
      );
      expect(fk.rows).toEqual([{ target: 'pilot.track_blocks', cols: 2 }]);

      const index = await client.query(
        `select indexdef from pg_indexes
          where schemaname = 'pilot' and indexname = 'idx_athlete_development_blocks_by_source_track_block'`,
      );
      expect(index.rows[0].indexdef).toContain('WHERE (source_track_block_id IS NOT NULL)');
    } finally {
      await client.end();
    }
  });

  test('existing rows arrive with a null source and nothing else changes', async () => {
    const client = await freshDatabase('adbst_existing');
    try {
      await client.query(
        `insert into pilot.athlete_development_blocks
           (organization_id, block_id, athlete_id, title, training_emphasis,
            starts_on, ends_on, status, created_by_account_id)
         values ($1, 'blk-before', $2, 'Autumn block', $3, '2026-09-01'::date, '2026-11-10'::date, 'active', $4)`,
        [ORG_ID, ATHLETE_ID, EMPHASIS, COACH_ID],
      );
      await client.query(migrationSql);
      const row = await client.query(
        `select title, status, source_track_block_id from pilot.athlete_development_blocks
          where block_id = 'blk-before'`,
      );
      expect(row.rows).toEqual([{ title: 'Autumn block', status: 'active', source_track_block_id: null }]);
    } finally {
      await client.end();
    }
  });

  test('survives its own second pass, constraint add included', async () => {
    const client = await freshDatabase('adbst_twice');
    try {
      await client.query(migrationSql);
      await client.query(migrationSql);
      const count = await client.query(
        `select count(*)::int as n from pg_constraint
          where conrelid = 'pilot.athlete_development_blocks'::regclass
            and conname = 'pilot_athlete_development_blocks_source_track_block_fk'`,
      );
      expect(count.rows[0].n).toBe(1);
    } finally {
      await client.end();
    }
  });

  test('refuses by name when the track tables are not there', async () => {
    const client = await freshDatabase('adbst_notracks');
    try {
      await client.query('drop table pilot.track_block_sessions, pilot.track_blocks, pilot.training_tracks');
      await expect(client.query(migrationSql)).rejects.toThrow(/ADB_SOURCE_TRACK_NOT_READY/);
    } finally {
      await client.end();
    }
  });
});

describe('what the foreign key holds', () => {
  test('accepts a block pointing at its own gym\'s track block, and null', async () => {
    const client = await freshDatabase('adbst_fk_ok');
    try {
      await client.query(migrationSql);
      await insertTrackWithBlock(client, ORG_ID, TRACK_ID, TRACK_BLOCK_ID);
      await insertBlock(client, TRACK_BLOCK_ID);
      await insertBlock(client, null, 'blk-source-2');
      const rows = await client.query(
        'select block_id, source_track_block_id from pilot.athlete_development_blocks order by block_id',
      );
      expect(rows.rows).toEqual([
        { block_id: BLOCK_ID, source_track_block_id: TRACK_BLOCK_ID },
        { block_id: 'blk-source-2', source_track_block_id: null },
      ]);
    } finally {
      await client.end();
    }
  });

  test('refuses another gym\'s track block and an id that does not exist', async () => {
    const client = await freshDatabase('adbst_fk_tenancy');
    try {
      await client.query(migrationSql);
      await insertTrackWithBlock(client, OTHER_ORG_ID, OTHER_TRACK_ID, OTHER_TRACK_BLOCK_ID);
      await expect(insertBlock(client, OTHER_TRACK_BLOCK_ID)).rejects.toThrow(
        /pilot_athlete_development_blocks_source_track_block_fk/,
      );
      await expect(insertBlock(client, 'trb_00000000000099', 'blk-source-3')).rejects.toThrow(
        /pilot_athlete_development_blocks_source_track_block_fk/,
      );
    } finally {
      await client.end();
    }
  });

  test('refuses deleting a track block that a block points at, and the block survives', async () => {
    const client = await freshDatabase('adbst_fk_delete');
    try {
      await client.query(migrationSql);
      await insertTrackWithBlock(client, ORG_ID, TRACK_ID, TRACK_BLOCK_ID);
      await insertBlock(client, TRACK_BLOCK_ID);
      await expect(
        client.query('delete from pilot.track_blocks where organization_id = $1 and track_block_id = $2', [
          ORG_ID,
          TRACK_BLOCK_ID,
        ]),
      ).rejects.toThrow(/violates foreign key constraint/);
      const left = await client.query('select count(*)::int as n from pilot.athlete_development_blocks');
      expect(left.rows[0].n).toBe(1);
    } finally {
      await client.end();
    }
  });

  test('the organization cascade still removes both sides under the new no-action key', async () => {
    const client = await freshDatabase('adbst_fk_cascade');
    try {
      await client.query(migrationSql);
      await insertTrackWithBlock(client, ORG_ID, TRACK_ID, TRACK_BLOCK_ID);
      await insertBlock(client, TRACK_BLOCK_ID);
      /* A whole-gym delete is not a supported operation today: accounts and
         athletes reference organizations with no cascade and would refuse it
         first. Those two unrelated keys are dropped in this scratch database
         only, so the delete reaches the two tables this migration joins and
         shows that the new key does not block their own cascades (both are
         removed by one statement, and a no-action key is checked at the end
         of the statement). */
      await client.query('alter table pilot.athletes drop constraint athletes_organization_id_fkey');
      await client.query('alter table pilot.accounts drop constraint accounts_organization_id_fkey');
      await client.query('delete from pilot.organizations where organization_id = $1', [ORG_ID]);
      const left = await client.query(
        `select (select count(*) from pilot.athlete_development_blocks where organization_id = $1)::int as blocks,
                (select count(*) from pilot.track_blocks where organization_id = $1)::int as track_blocks`,
        [ORG_ID],
      );
      expect(left.rows[0]).toEqual({ blocks: 0, track_blocks: 0 });
    } finally {
      await client.end();
    }
  });
});

describe('the runner readiness gate', () => {
  test('refuses a database this migration never reached, and passes one it did', async () => {
    const client = await freshDatabase('adbst_gate');
    try {
      // A no-op "migration" on the pre-state: the gate must see the column is missing.
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(
        /ATHLETE_DEVELOPMENT_BLOCK_SOURCE_TRACK_NOT_READY/,
      );
      expect(await columnReady(client)).toBe(false);

      await applyMigrationTransaction(client, migrationSql);
      expect(await columnReady(client)).toBe(true);
    } finally {
      await client.end();
    }
  });
});
