// Real PostgreSQL-backed suite for
// infra/azure/pilot_slice_postgres_athlete_placement_spine_migration.sql
// (lane BB-1, PR BB-1c; Backbone P3): every stored placement on a spine stage
// (D2), and a foreign key from each placement to its gym's stage catalog.
//
// THE MIGRATION IS TESTED ON THE SCHEMA IT WILL MEET: `before` is the base
// schema plus every migration ahead of this one in the apply workflow's own
// order (scripts/lib/full-schema.mjs); the migration is then applied THROUGH
// ITS RUNNER, so the runner's readiness gate is exercised too. A third
// database is built by applyFullSchema itself, the path every other pg suite
// takes, to show the `all` list carries this migration.
//
// What needs a real database to prove:
//
// 1. D2 rewrites the four adult keys on every placement row, current and
//    ended, and nothing else in any row; the goal confirmations and the
//    allowances are untouched; a re-run is a no-op that takes no write lock.
// 2. The key: validated at once where every row names a catalog stage; added
//    NOT VALID where a gym's catalog is not loaded (its rows kept, new rows
//    checked), and validated by the first re-run after the catalog is loaded.
// 3. The rules the DATABASE holds afterwards: an old key, a key the catalog
//    does not hold and another gym's stage are refused; a retired stage stays
//    a valid key.
// 4. The runner refuses a database where it never ran, and, for each key of
//    its readiness gate, a database where that rule is missing or looser
//    (examples, not every way a rule could be loosened).
//
// Spins up the same disposable, local-only embedded Postgres the other
// migration suites use. It NEVER connects to production or staging.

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

jest.setTimeout(240_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-placement-spine-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-athlete-placement-spine-migration.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_athlete_placement_spine_migration.sql';

const BEFORE = 'ppbf_test_placespine_before';
const AFTER = 'ppbf_test_placespine_after';
const FULL = 'ppbf_test_placespine_full';

const ORG = 'org-placespine';
const BARE_ORG = 'org-placespine-bare'; // a gym whose stage catalog is not loaded
const COACH = 'coach-placespine';
const BARE_COACH = 'coach-placespine-bare';
const HISTORY_ATHLETE = 'ath-placespine-history';
const ELITE_ATHLETE = 'ath-placespine-elite';
const SPINE_ATHLETE = 'ath-placespine-spine';
const FKEY = 'pilot_athlete_pathway_stages_stage_fkey';
const STAGES_TABLE = 'pilot.athlete_pathway_stages';
// The other two pathway tables: this migration must leave them exactly as they were.
const UNTOUCHED = ['pilot.athlete_pathway_checkpoints', 'pilot.athlete_pathway_minor_allowances'];
const D2: Record<string, string> = { foundation: 'T1', intermediate: 'T2', advanced: 'AM1', elite: 'AM2' };

const SPINE: ReadonlyArray<readonly [string, string]> = [
  ['Y1', 'youth'], ['Y2', 'youth'], ['Y3', 'youth'], ['Y4', 'youth'], ['Y5', 'youth'],
  ['T1', 'trunk'], ['T2', 'trunk'],
  ['AM1', 'amateur'], ['AM2', 'amateur'], ['AM3', 'amateur'],
  ['PR1', 'pro'], ['PR2', 'pro'], ['PR3', 'pro'], ['PR4', 'pro'], ['PR5', 'pro'],
  ['RC1', 'recreational'], ['FT1', 'recreational'], ['EX1', 'exit'],
];

type RunnerResult = { validated: boolean; rowsWithoutCatalogStage: number };

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let migrationFilesInOrder: string[];
let applyMigrationTransaction: (client: Client, sql: string) => Promise<RunnerResult>;
let databaseCount = 0;
let lastClone = '';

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

async function asAdmin<T>(work: (admin: Client) => Promise<T>): Promise<T> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  try {
    return await work(admin);
  } finally {
    await admin.end();
  }
}

/** A fresh copy of one of the templates, connected. The caller ends it. */
async function cloneOf(template: typeof BEFORE | typeof AFTER | typeof FULL): Promise<Client> {
  databaseCount += 1;
  const name = `ppbf_test_placespine_${databaseCount}`;
  lastClone = name;
  await asAdmin(async (admin) => {
    await admin.query(`drop database if exists ${name}`);
    await admin.query(`create database ${name} template ${template}`);
  });
  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  return client;
}

/** The runner's transaction with no SQL to apply: readiness alone decides. */
function readinessOnly(client: Client): Promise<RunnerResult> {
  return applyMigrationTransaction(client, 'select 1');
}

async function addGym(client: Client, org: string, coach: string): Promise<void> {
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [org],
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
    [coach, org],
  );
}

async function addAthlete(client: Client, org: string, athlete: string, coach: string, dob = '1990-01-01'): Promise<void> {
  await client.query(
    `insert into pilot.athletes
       (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
     values ($1, $2, 'Spine Athlete', $4, '150', 'active', 'contact', true, $3, now(), now())`,
    [org, athlete, coach, dob],
  );
}

/** The 18 spine stages, in spine order, as a gym's loaded catalog. */
async function loadCatalog(client: Client, org: string): Promise<void> {
  for (const [ordinal, [stageKey, segment]] of SPINE.entries()) {
    await client.query(
      `insert into pilot.pathway_stages (organization_id, stage_key, segment, ordinal, name, contact_default)
       values ($1, $2, $3, $4, $5, 'none')`,
      [org, stageKey, segment, ordinal + 1, `Stage ${stageKey}`],
    );
  }
}

/** A placement, as the code writes one (a current placement: the athlete has none yet). */
async function place(
  client: Client,
  org: string,
  athlete: string,
  stageKey: string,
  opts: { lane?: string; note?: string; coach?: string } = {},
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `insert into pilot.athlete_pathway_stages
       (organization_id, placement_id, athlete_id, stage_key, lane, coach_note, set_by_account_id, set_by_role, set_at)
     values ($1, $2, $3, $4, $5, $6, $7, 'coach', clock_timestamp())`,
    [org, id, athlete, stageKey, opts.lane ?? 'standard', opts.note ?? '', opts.coach ?? COACH],
  );
  return id;
}

/** Ends the athlete's current placement as replaced by a new one on `stageKey` (the writer's order: stamp, then insert). */
async function replace(client: Client, org: string, athlete: string, stageKey: string): Promise<string> {
  const nextId = randomUUID();
  await client.query('BEGIN');
  await client.query(
    `update pilot.athlete_pathway_stages
        set superseded_at = clock_timestamp(), end_reason = 'replaced', superseded_by_placement_id = $3,
            ended_by_account_id = $4, ended_by_role = 'coach'
      where organization_id = $1 and athlete_id = $2 and superseded_at is null`,
    [org, athlete, nextId, COACH],
  );
  await client.query(
    `insert into pilot.athlete_pathway_stages
       (organization_id, placement_id, athlete_id, stage_key, coach_note, set_by_account_id, set_by_role, set_at)
     values ($1, $2, $3, $4, '', $5, 'coach', clock_timestamp())`,
    [org, nextId, athlete, stageKey, COACH],
  );
  await client.query('COMMIT');
  return nextId;
}

/**
 * One gym with its catalog loaded. Placements as the old code wrote them (a
 * history foundation -> intermediate -> advanced; a current 'elite' in the
 * non-contact lane with a note, for an UNDER-18 holding a minor allowance --
 * the case a migration might be tempted to end or annotate, and must not:
 * Overwatch Q3, existing placements stay as they are) and one the new code
 * wrote (T2). A row in each of the other two pathway tables.
 */
async function seed(client: Client): Promise<void> {
  await addGym(client, ORG, COACH);
  await loadCatalog(client, ORG);
  await addAthlete(client, ORG, HISTORY_ATHLETE, COACH);
  await addAthlete(client, ORG, ELITE_ATHLETE, COACH, '2012-01-01');
  await addAthlete(client, ORG, SPINE_ATHLETE, COACH);
  await place(client, ORG, HISTORY_ATHLETE, 'foundation');
  await replace(client, ORG, HISTORY_ATHLETE, 'intermediate');
  await replace(client, ORG, HISTORY_ATHLETE, 'advanced');
  await place(client, ORG, ELITE_ATHLETE, 'elite', { lane: 'non_contact', note: 'Seeded note' });
  await place(client, ORG, SPINE_ATHLETE, 'T2');
  await client.query(
    `insert into pilot.athlete_pathway_checkpoints
       (organization_id, confirmation_id, athlete_id, stage_key, goal_key, confirmed_by_account_id, confirmed_by_role)
     values ($1, $2, $3, 'foundation', 'footwork', $4, 'coach')`,
    [ORG, randomUUID(), HISTORY_ATHLETE, COACH],
  );
  await client.query(
    `insert into pilot.athlete_pathway_minor_allowances
       (organization_id, allowance_id, athlete_id, reason, granted_by_account_id, granted_by_role)
     values ($1, $2, $3, 'Seeded allowance', $4, 'coach')`,
    [ORG, randomUUID(), ELITE_ATHLETE, COACH],
  );
}

async function rows(client: Client, table: string, key: string) {
  const { rows: found } = await client.query(`select to_jsonb(t) as row from ${table} t order by ${key}`);
  return found.map(({ row }) => row as Record<string, unknown>);
}

/** Columns, constraints (name, printed definition, validated) and indexes (printed), as PostgreSQL holds them. */
async function shape(client: Client, table: string) {
  const columns = await client.query(
    `select a.attname, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull,
            pg_get_expr(d.adbin, d.adrelid) as default_expr
       from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped order by a.attnum`,
    [table],
  );
  // Not-null constraints (contype 'n') are left out: PostgreSQL 18 records each NOT NULL column as
  // a named constraint and earlier versions do not; attnotnull above carries the same fact.
  const constraints = await client.query(
    `select conname, pg_get_constraintdef(oid) as def, convalidated from pg_constraint
      where conrelid = $1::regclass and contype <> 'n' order by conname`,
    [table],
  );
  const indexes = await client.query(
    `select indexdef from pg_indexes where schemaname || '.' || tablename = $1 order by indexname`,
    [table],
  );
  // Triggers a migration wrote (a foreign key's own RI triggers are internal and left out).
  const triggers = await client.query(
    `select tgname, pg_get_triggerdef(oid) as def from pg_trigger
      where tgrelid = $1::regclass and not tgisinternal order by tgname`,
    [table],
  );
  return { columns: columns.rows, constraints: constraints.rows, indexes: indexes.rows, triggers: triggers.rows };
}

/** Constraints in a fixed order, whatever the database collation does with underscores. */
function byName<T extends { conname: string }>(list: readonly T[]): T[] {
  return [...list].sort((a, b) => (a.conname < b.conname ? -1 : a.conname > b.conname ? 1 : 0));
}

async function fkey(client: Client): Promise<{ def: string; convalidated: boolean } | undefined> {
  const { rows: found } = await client.query(
    `select pg_get_constraintdef(oid) as def, convalidated from pg_constraint where conrelid = $1::regclass and conname = $2`,
    [STAGES_TABLE, FKEY],
  );
  return found[0] as { def: string; convalidated: boolean } | undefined;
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

  const helper = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  const listMigrationFiles = helper.listMigrationFiles as (infraDir?: string) => Promise<string[]>;
  const applyFullSchema = helper.applyFullSchema as (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
  const baseSchemaFile = helper.BASE_SCHEMA_FILE as string;
  const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
  applyMigrationTransaction = runner.applyMigrationTransaction as typeof applyMigrationTransaction;
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
  migrationFilesInOrder = await listMigrationFiles(INFRA_DIR);

  // BEFORE: the base schema, then every migration ahead of this one, in the
  // workflow's order, each in its own transaction (as applyFullSchema does).
  const ahead = migrationFilesInOrder.slice(0, migrationFilesInOrder.indexOf(MIGRATION_FILE));
  await asAdmin(async (admin) => {
    await admin.query(`drop database if exists ${AFTER}`);
    await admin.query(`drop database if exists ${BEFORE}`);
    await admin.query(`drop database if exists ${FULL}`);
    await admin.query(`create database ${BEFORE}`);
    await admin.query(`create database ${FULL}`);
  });
  const before = new Client({ connectionString: connectionStringFor(BEFORE) });
  await before.connect();
  try {
    await before.query(await fs.readFile(path.join(INFRA_DIR, baseSchemaFile), 'utf8'));
    for (const file of ahead) {
      await before.query('BEGIN');
      await before.query(await fs.readFile(path.join(INFRA_DIR, file), 'utf8'));
      await before.query('COMMIT');
    }
    await seed(before);
  } finally {
    await before.end();
  }

  // AFTER: a copy of BEFORE with the migration applied through its runner.
  await asAdmin((admin) => admin.query(`create database ${AFTER} template ${BEFORE}`));
  const after = new Client({ connectionString: connectionStringFor(AFTER) });
  await after.connect();
  try {
    await applyMigrationTransaction(after, migrationSql);
  } finally {
    await after.end();
  }

  // FULL: what every other pg suite builds, from nothing.
  const full = new Client({ connectionString: connectionStringFor(FULL) });
  await full.connect();
  try {
    await applyFullSchema(full, { infraDir: INFRA_DIR });
  } finally {
    await full.end();
  }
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
  // On Windows kill() terminates the server script outright, so its own
  // cleanup never runs and Postgres may still hold files here for a moment.
  await fs.rm(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => {});
});

describe('where the migration sits', () => {
  test('after the migrations that make room for spine keys and create the catalog', () => {
    const position = (file: string) => migrationFilesInOrder.indexOf(file);
    expect(position(MIGRATION_FILE)).toBeGreaterThan(-1);
    for (const prerequisite of [
      'pilot_slice_postgres_athlete_pathway_migration.sql',
      'pilot_slice_postgres_pathway_catalog_migration.sql',
      'pilot_slice_postgres_athlete_placement_lane_migration.sql',
    ]) {
      expect(position(prerequisite)).toBeGreaterThan(-1);
      expect(position(prerequisite)).toBeLessThan(position(MIGRATION_FILE));
    }
  });

  test('the full schema every pg suite builds is the shape the runner leaves', async () => {
    const full = await cloneOf(FULL);
    const after = await cloneOf(AFTER);
    try {
      await expect(readinessOnly(full)).resolves.toEqual({ validated: true, rowsWithoutCatalogStage: 0 });
      expect(await shape(full, STAGES_TABLE)).toEqual(await shape(after, STAGES_TABLE));
    } finally {
      await full.end();
      await after.end();
    }
  });
});

describe('the migration changes only what it says', () => {
  test('every old key becomes its spine key (D2), current and ended; nothing else changes; a re-run is a no-op', async () => {
    const client = await cloneOf(BEFORE);
    try {
      const placementsBefore = await rows(client, STAGES_TABLE, 'placement_id');
      expect(placementsBefore).toHaveLength(5);
      expect(placementsBefore.map((row) => row.stage_key).sort()).toEqual(
        ['T2', 'advanced', 'elite', 'foundation', 'intermediate'],
      );
      const stagesShapeBefore = await shape(client, STAGES_TABLE);
      expect(await fkey(client)).toBeUndefined();
      const untouchedBefore = [];
      for (const table of UNTOUCHED) untouchedBefore.push({ shape: await shape(client, table), rows: await rows(client, table, '1') });
      for (const { rows: seeded } of untouchedBefore) expect(seeded).toHaveLength(1);
      const catalogBefore = await rows(client, 'pilot.pathway_stages', 'organization_id, stage_key');
      const catalogShapeBefore = await shape(client, 'pilot.pathway_stages');

      await expect(applyMigrationTransaction(client, migrationSql)).resolves.toEqual({ validated: true, rowsWithoutCatalogStage: 0 });

      // Only stage_key moves, and only for the four old keys; the chain, the lane, the note, who and when are kept.
      const placementsAfter = await rows(client, STAGES_TABLE, 'placement_id');
      expect(placementsAfter).toEqual(
        placementsBefore.map((row) => ({ ...row, stage_key: D2[row.stage_key as string] ?? row.stage_key })),
      );
      const stagesShapeAfter = await shape(client, STAGES_TABLE);
      expect(stagesShapeAfter.columns).toEqual(stagesShapeBefore.columns);
      expect(stagesShapeAfter.indexes).toEqual(stagesShapeBefore.indexes);
      expect(stagesShapeAfter.triggers).toEqual(stagesShapeBefore.triggers);
      // Every constraint that was there is the same constraint (definition and validation); the key is the one addition.
      expect(byName(stagesShapeAfter.constraints)).toEqual(byName([
        ...stagesShapeBefore.constraints,
        {
          conname: FKEY,
          def: 'FOREIGN KEY (organization_id, stage_key) REFERENCES pilot.pathway_stages(organization_id, stage_key)',
          convalidated: true,
        },
      ]));
      const untouchedAfter = [];
      for (const table of UNTOUCHED) untouchedAfter.push({ shape: await shape(client, table), rows: await rows(client, table, '1') });
      expect(untouchedAfter).toEqual(untouchedBefore);
      expect(await rows(client, 'pilot.pathway_stages', 'organization_id, stage_key')).toEqual(catalogBefore);
      expect(await shape(client, 'pilot.pathway_stages')).toEqual(catalogShapeBefore);

      // The `all` chain re-runs every migration on every dispatch.
      const beforeRerun = { rows: await rows(client, STAGES_TABLE, 'placement_id'), shape: await shape(client, STAGES_TABLE) };
      await expect(applyMigrationTransaction(client, migrationSql)).resolves.toEqual({ validated: true, rowsWithoutCatalogStage: 0 });
      expect({ rows: await rows(client, STAGES_TABLE, 'placement_id'), shape: await shape(client, STAGES_TABLE) }).toEqual(beforeRerun);
    } finally {
      await client.end();
    }
  });

  test('a re-run takes no write lock on either table', async () => {
    const client = await cloneOf(AFTER);
    const holder = new Client({ connectionString: connectionStringFor(lastClone) });
    await holder.connect();
    try {
      // EXCLUSIVE allows only plain reads: it conflicts with the row writes D2 makes, the SHARE ROW
      // EXCLUSIVE lock adding a foreign key takes on both tables, and the lock VALIDATE takes.
      await holder.query('BEGIN');
      await holder.query('lock table pilot.athlete_pathway_stages in exclusive mode');
      await holder.query('lock table pilot.pathway_stages in exclusive mode');
      const started = Date.now();
      await expect(applyMigrationTransaction(client, migrationSql)).resolves.toEqual({ validated: true, rowsWithoutCatalogStage: 0 });
      // The runner's lock_timeout is 10 s: a re-run that waited for a lock would fail, not just be slow.
      expect(Date.now() - started).toBeLessThan(10_000);
      await holder.query('ROLLBACK');
    } finally {
      await holder.end();
      await client.end();
    }
  });
});

describe("the runner's transaction", () => {
  test('a run readiness refuses leaves nothing applied', async () => {
    const client = await cloneOf(BEFORE);
    try {
      const placementsBefore = await rows(client, STAGES_TABLE, 'placement_id');
      const broken = `${migrationSql}
        alter table pilot.athlete_pathway_stages drop constraint pilot_athlete_pathway_stages_stage_key_shape_check;`;
      await expect(applyMigrationTransaction(client, broken)).rejects.toThrow(
        /ATHLETE_PLACEMENT_SPINE_NOT_READY: stage_key_shape_check_kept$/,
      );
      expect(await rows(client, STAGES_TABLE, 'placement_id')).toEqual(placementsBefore);
      expect(await fkey(client)).toBeUndefined();
    } finally {
      await client.end();
    }
  });

  test('a first run behind a long lock gives up after lock_timeout instead of queueing, and changes nothing', async () => {
    const client = await cloneOf(BEFORE);
    const holder = new Client({ connectionString: connectionStringFor(lastClone) });
    await holder.connect();
    try {
      const placementsBefore = await rows(client, STAGES_TABLE, 'placement_id');
      await holder.query('BEGIN');
      await holder.query('lock table pilot.athlete_pathway_stages in exclusive mode');
      const started = Date.now();
      await expect(applyMigrationTransaction(client, migrationSql)).rejects.toMatchObject({ code: '55P03' });
      expect(Date.now() - started).toBeLessThan(15_000);
      await holder.query('ROLLBACK');
      expect(await rows(client, STAGES_TABLE, 'placement_id')).toEqual(placementsBefore);
      expect(await fkey(client)).toBeUndefined();
    } finally {
      await holder.end();
      await client.end();
    }
  });
});

describe('a gym whose catalog is not loaded', () => {
  test('its rows are kept under the key NOT VALID, new rows are checked, and a re-run validates once the catalog is loaded', async () => {
    const client = await cloneOf(BEFORE);
    try {
      await addGym(client, BARE_ORG, BARE_COACH);
      await addAthlete(client, BARE_ORG, 'ath-placespine-bare', BARE_COACH);
      await addAthlete(client, BARE_ORG, 'ath-placespine-bare-2', BARE_COACH);
      const bareRow = await place(client, BARE_ORG, 'ath-placespine-bare', 'foundation', { coach: BARE_COACH });

      await expect(applyMigrationTransaction(client, migrationSql)).resolves.toEqual({ validated: false, rowsWithoutCatalogStage: 1 });
      expect(await fkey(client)).toEqual({
        def: 'FOREIGN KEY (organization_id, stage_key) REFERENCES pilot.pathway_stages(organization_id, stage_key) NOT VALID',
        convalidated: false,
      });
      // The row is kept, mapped like every other.
      const { rows: kept } = await client.query(`select stage_key from pilot.athlete_pathway_stages where placement_id = $1`, [bareRow]);
      expect(kept).toEqual([{ stage_key: 'T1' }]);
      // New rows are checked even while the key is NOT VALID: this gym has no T2 yet; the gym with a catalog does.
      await expect(place(client, BARE_ORG, 'ath-placespine-bare-2', 'T2', { coach: BARE_COACH })).rejects.toThrow(new RegExp(FKEY));
      await addAthlete(client, ORG, 'ath-placespine-new', COACH);
      await expect(place(client, ORG, 'ath-placespine-new', 'T2')).resolves.toEqual(expect.any(String));

      // A re-run before the catalog is loaded leaves it as it is.
      await expect(applyMigrationTransaction(client, migrationSql)).resolves.toEqual({ validated: false, rowsWithoutCatalogStage: 1 });

      // Once the catalog is loaded, a key left NOT VALID is refused by readiness, and the re-run
      // validates it -- even with the row's stage already retired: retired is still a stage.
      await loadCatalog(client, BARE_ORG);
      await client.query(`update pilot.pathway_stages set active_flag = false where organization_id = $1 and stage_key = 'T1'`, [BARE_ORG]);
      await expect(readinessOnly(client)).rejects.toThrow(/ATHLETE_PLACEMENT_SPINE_NOT_READY: stage_fkey_validated_when_possible$/);
      await expect(applyMigrationTransaction(client, migrationSql)).resolves.toEqual({ validated: true, rowsWithoutCatalogStage: 0 });
      expect((await fkey(client))?.convalidated).toBe(true);
    } finally {
      await client.end();
    }
  });
});

describe('the rules the database holds afterwards', () => {
  test("an old key, a key the catalog does not hold and another gym's stage are refused; a retired stage stays valid", async () => {
    const client = await cloneOf(AFTER);
    try {
      // Another gym, whose catalog holds a stage this gym's does not.
      await addGym(client, BARE_ORG, BARE_COACH);
      await client.query(
        `insert into pilot.pathway_stages (organization_id, stage_key, segment, ordinal, name, contact_default)
         values ($1, 'ZZ1', 'exit', 1, 'Elsewhere only', 'none')`,
        [BARE_ORG],
      );
      const unplaced = 'ath-placespine-unplaced';
      await addAthlete(client, ORG, unplaced, COACH);
      for (const refused of ['foundation', 'elite', 'PR9', 'ZZ1']) {
        await expect(place(client, ORG, unplaced, refused)).rejects.toThrow(new RegExp(FKEY));
      }
      // An existing row cannot be moved off the catalog either.
      await expect(
        client.query(`update pilot.athlete_pathway_stages set stage_key = 'PR9' where organization_id = $1 and athlete_id = $2`, [ORG, SPINE_ATHLETE]),
      ).rejects.toThrow(new RegExp(FKEY));

      // A retired stage: the rows on it stay, and the database still takes it (the code refuses NEW
      // placements on it; adultPathway.ts).
      await client.query(`update pilot.pathway_stages set active_flag = false where organization_id = $1 and stage_key = 'AM2'`, [ORG]);
      const { rows: onRetired } = await client.query(
        `select count(*)::int as n from pilot.athlete_pathway_stages where organization_id = $1 and stage_key = 'AM2'`,
        [ORG],
      );
      expect(onRetired).toEqual([{ n: 1 }]);
      await expect(place(client, ORG, unplaced, 'AM2')).resolves.toEqual(expect.any(String));
      await expect(readinessOnly(client)).resolves.toEqual({ validated: true, rowsWithoutCatalogStage: 0 });
    } finally {
      await client.end();
    }
  });
});

describe('the runner refuses a database that does not hold every rule', () => {
  test('a database where it never ran', async () => {
    const client = await cloneOf(BEFORE);
    try {
      await expect(readinessOnly(client)).rejects.toThrow(/ATHLETE_PLACEMENT_SPINE_NOT_READY: old_keys_mapped, stage_fkey_ready$/);
    } finally {
      await client.end();
    }
  });

  const drop = `alter table pilot.athlete_pathway_stages drop constraint ${FKEY};`;
  const add = (tail: string) =>
    `alter table pilot.athlete_pathway_stages add constraint ${FKEY}
       foreign key (organization_id, stage_key) references pilot.pathway_stages (organization_id, stage_key) ${tail};`;

  const loosened: Array<[string, string, string]> = [
    ['the key dropped', drop, 'stage_fkey_ready'],
    ['the key on the organization alone', `${drop}
       alter table pilot.athlete_pathway_stages add constraint ${FKEY}
         foreign key (organization_id) references pilot.organizations (organization_id);`, 'stage_fkey_ready'],
    ['the key on another column', `${drop}
       alter table pilot.athlete_pathway_stages add constraint ${FKEY}
         foreign key (organization_id, lane) references pilot.pathway_stages (organization_id, stage_key) not valid;`,
    'stage_fkey_ready'],
    ['the key deferrable', `${drop} ${add('deferrable initially deferred')}`, 'stage_fkey_ready'],
    ['the key not enforced (PostgreSQL 18)', `${drop} ${add('not enforced')}`, 'stage_fkey_ready'],
    ['the key cascading deletes', `${drop} ${add('on delete cascade')}`, 'stage_fkey_ready'],
    ['the key cascading updates', `${drop} ${add('on update cascade')}`, 'stage_fkey_ready'],
    ['the key left NOT VALID with every row on a catalog stage', `${drop} ${add('not valid')}`, 'stage_fkey_validated_when_possible'],
    [
      'an old key put back',
      `${drop}
       update pilot.athlete_pathway_stages set stage_key = 'foundation' where organization_id = '${ORG}' and athlete_id = '${SPINE_ATHLETE}';
       ${add('not valid')}`,
      'old_keys_mapped',
    ],
    [
      "migration A's shape check widened",
      `alter table pilot.athlete_pathway_stages drop constraint pilot_athlete_pathway_stages_stage_key_shape_check;
       alter table pilot.athlete_pathway_stages add constraint pilot_athlete_pathway_stages_stage_key_shape_check
         check (length(stage_key) > 0)`,
      'stage_key_shape_check_kept',
    ],
  ];

  test('accepts a correct database when pilot is on the search_path (printed definitions drop the prefix)', async () => {
    const client = await cloneOf(AFTER);
    try {
      await client.query('set search_path to pilot, public');
      await expect(readinessOnly(client)).resolves.toEqual({ validated: true, rowsWithoutCatalogStage: 0 });
    } finally {
      await client.end();
    }
  });

  test.each(loosened)('%s', async (_label, loosen, key) => {
    const client = await cloneOf(AFTER);
    try {
      await expect(readinessOnly(client)).resolves.toEqual({ validated: true, rowsWithoutCatalogStage: 0 });
      await client.query(loosen);
      await expect(readinessOnly(client)).rejects.toThrow(new RegExp(`ATHLETE_PLACEMENT_SPINE_NOT_READY: .*\\b${key}\\b`));
    } finally {
      await client.end();
    }
  });
});
