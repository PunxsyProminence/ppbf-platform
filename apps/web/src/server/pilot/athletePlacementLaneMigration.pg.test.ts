// Real PostgreSQL-backed suite for
// infra/azure/pilot_slice_postgres_athlete_placement_lane_migration.sql (lane
// BB-1, PR BB-1a; Backbone P3): a placement's lane, and room for the spine's
// stage keys.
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
// 1. It changes no existing row (each reads lane 'standard'), touches only
//    the placement table, and re-applies as a no-op that does not wait on an
//    ordinary placement write.
// 2. The rules the DATABASE holds afterwards: the four adult keys and a
//    catalog-shaped key are accepted, anything else is refused; the lane is
//    standard or non_contact, never null, and defaults to standard -- so a
//    write shaped as today's adultPathway.ts writes still works.
// 3. The runner refuses a database where it never ran, and, for each key of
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
const DATA_DIR = path.join(os.tmpdir(), `ppbf-athlete-placement-lane-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-athlete-placement-lane-migration.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_FILE = 'pilot_slice_postgres_athlete_placement_lane_migration.sql';

const BEFORE = 'ppbf_test_placelane_before';
const AFTER = 'ppbf_test_placelane_after';
const FULL = 'ppbf_test_placelane_full';

const ORG = 'org-placelane';
const COACH = 'coach-placelane';
const ATHLETE = 'ath-placelane-1';
const SECOND_ATHLETE = 'ath-placelane-2';
const STAGES_TABLE = 'pilot.athlete_pathway_stages';
// The other two pathway tables: this migration must leave them exactly as they were.
const UNTOUCHED = ['pilot.athlete_pathway_checkpoints', 'pilot.athlete_pathway_minor_allowances'];

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let migrationSql: string;
let migrationFilesInOrder: string[];
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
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
  const name = `ppbf_test_placelane_${databaseCount}`;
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
function readinessOnly(client: Client): Promise<void> {
  return applyMigrationTransaction(client, 'select 1');
}

/** A placement, written the way adultPathway.ts writes one today: no lane named. */
async function place(client: Client, athlete: string, stageKey: string, lane?: string): Promise<string> {
  const id = randomUUID();
  if (lane === undefined) {
    await client.query(
      `insert into pilot.athlete_pathway_stages
         (organization_id, placement_id, athlete_id, stage_key, coach_note, set_by_account_id, set_by_role, set_at)
       values ($1, $2, $3, $4, '', $5, 'coach', clock_timestamp())`,
      [ORG, id, athlete, stageKey, COACH],
    );
  } else {
    await client.query(
      `insert into pilot.athlete_pathway_stages
         (organization_id, placement_id, athlete_id, stage_key, coach_note, set_by_account_id, set_by_role, set_at, lane)
       values ($1, $2, $3, $4, '', $5, 'coach', clock_timestamp(), $6)`,
      [ORG, id, athlete, stageKey, COACH, lane],
    );
  }
  return id;
}

/** Ends the athlete's current placement as replaced by `nextId` (the writer's order: stamp, then insert). */
async function replace(client: Client, athlete: string, stageKey: string): Promise<string> {
  const nextId = randomUUID();
  await client.query('BEGIN');
  await client.query(
    `update pilot.athlete_pathway_stages
        set superseded_at = clock_timestamp(), end_reason = 'replaced', superseded_by_placement_id = $3,
            ended_by_account_id = $4, ended_by_role = 'coach'
      where organization_id = $1 and athlete_id = $2 and superseded_at is null`,
    [ORG, athlete, nextId, COACH],
  );
  await client.query(
    `insert into pilot.athlete_pathway_stages
       (organization_id, placement_id, athlete_id, stage_key, coach_note, set_by_account_id, set_by_role, set_at)
     values ($1, $2, $3, $4, '', $5, 'coach', clock_timestamp())`,
    [ORG, nextId, athlete, stageKey, COACH],
  );
  await client.query('COMMIT');
  return nextId;
}

/** One gym, one coach, two adult athletes; a placement history on the first, a current placement on the second. */
async function seed(client: Client): Promise<void> {
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`,
    [ORG],
  );
  await client.query(
    `insert into pilot.accounts (account_id, role, organization_id, auth_provider) values ($1, 'coach', $2, 'microsoft')`,
    [COACH, ORG],
  );
  for (const athlete of [ATHLETE, SECOND_ATHLETE]) {
    await client.query(
      `insert into pilot.athletes
         (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
       values ($1, $2, 'Placement Athlete', '1990-01-01', '150', 'active', 'contact', true, $3, now(), now())`,
      [ORG, athlete, COACH],
    );
  }
  await place(client, ATHLETE, 'foundation');
  await replace(client, ATHLETE, 'intermediate');
  await replace(client, ATHLETE, 'advanced');
  await place(client, SECOND_ATHLETE, 'elite');
  // A row in each of the other two pathway tables, so "left exactly as they were" compares real rows.
  await client.query(
    `insert into pilot.athlete_pathway_checkpoints
       (organization_id, confirmation_id, athlete_id, stage_key, goal_key, confirmed_by_account_id, confirmed_by_role)
     values ($1, $2, $3, 'foundation', 'footwork', $4, 'coach')`,
    [ORG, randomUUID(), ATHLETE, COACH],
  );
  await client.query(
    `insert into pilot.athlete_pathway_minor_allowances
       (organization_id, allowance_id, athlete_id, reason, granted_by_account_id, granted_by_role)
     values ($1, $2, $3, 'Seeded allowance', $4, 'coach')`,
    [ORG, randomUUID(), SECOND_ATHLETE, COACH],
  );
}

async function rows(client: Client, table: string, key: string) {
  const { rows: found } = await client.query(`select to_jsonb(t) as row from ${table} t order by ${key}`);
  return found.map(({ row }) => row as Record<string, unknown>);
}

/** Columns, constraints (name and printed definition) and indexes (printed), as PostgreSQL holds them. */
async function shape(client: Client, table: string) {
  const columns = await client.query(
    `select a.attname, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull,
            pg_get_expr(d.adbin, d.adrelid) as default_expr
       from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped order by a.attnum`,
    [table],
  );
  // Not-null constraints (contype 'n') are left out: PostgreSQL 18 records each NOT NULL column as
  // a named constraint and earlier versions do not, and the columns' attnotnull above already
  // carries the same fact on every version.
  const constraints = await client.query(
    `select conname, pg_get_constraintdef(oid) as def, convalidated from pg_constraint
      where conrelid = $1::regclass and contype <> 'n' order by conname`,
    [table],
  );
  const indexes = await client.query(
    `select indexdef from pg_indexes where schemaname || '.' || tablename = $1 order by indexname`,
    [table],
  );
  return { columns: columns.rows, constraints: constraints.rows, indexes: indexes.rows };
}

function constraintNames(tableShape: Awaited<ReturnType<typeof shape>>): string[] {
  return tableShape.constraints.map((c: { conname: string }) => c.conname);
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
  test('it is applied after the migration that creates the placement table', () => {
    const position = (file: string) => migrationFilesInOrder.indexOf(file);
    expect(position(MIGRATION_FILE)).toBeGreaterThan(-1);
    expect(position('pilot_slice_postgres_athlete_pathway_migration.sql')).toBeGreaterThan(-1);
    expect(position('pilot_slice_postgres_athlete_pathway_migration.sql')).toBeLessThan(position(MIGRATION_FILE));
  });

  test('the full schema every pg suite builds is the shape the runner leaves', async () => {
    const full = await cloneOf(FULL);
    const after = await cloneOf(AFTER);
    // Rules a LATER migration adds to this table, left out of the comparison:
    // athlete-placement-spine's foreign key (lane BB-1c). Its own suite checks it.
    const addedLater = ['pilot_athlete_pathway_stages_stage_fkey'];
    const ownShape = async (client: Client) => {
      const s = await shape(client, STAGES_TABLE);
      return { ...s, constraints: s.constraints.filter((c: { conname: string }) => !addedLater.includes(c.conname)) };
    };
    try {
      await expect(readinessOnly(full)).resolves.toBeUndefined();
      expect(await ownShape(full)).toEqual(await ownShape(after));
    } finally {
      await full.end();
      await after.end();
    }
  });
});

describe('the migration changes only what it says', () => {
  test('existing rows are kept, each reads lane standard; only the placement table changes; a re-run is a no-op', async () => {
    const client = await cloneOf(BEFORE);
    try {
      const placementsBefore = await rows(client, STAGES_TABLE, 'placement_id');
      expect(placementsBefore).toHaveLength(4);
      const stagesShapeBefore = await shape(client, STAGES_TABLE);
      expect(constraintNames(stagesShapeBefore)).toContain('pilot_athlete_pathway_stages_stage_check');
      const untouchedBefore = [];
      for (const table of UNTOUCHED) untouchedBefore.push({ shape: await shape(client, table), rows: await rows(client, table, '1') });
      for (const { rows: seeded } of untouchedBefore) expect(seeded).toHaveLength(1);

      await applyMigrationTransaction(client, migrationSql);
      const placementsAfter = await rows(client, STAGES_TABLE, 'placement_id');
      expect(placementsAfter).toEqual(placementsBefore.map((row) => ({ ...row, lane: 'standard' })));

      const stagesShapeAfter = await shape(client, STAGES_TABLE);
      // The four-key check is gone; the shape check and the lane check are new; nothing else moved.
      expect(constraintNames(stagesShapeAfter).sort()).toEqual(
        [
          ...constraintNames(stagesShapeBefore).filter((name) => name !== 'pilot_athlete_pathway_stages_stage_check'),
          'pilot_athlete_pathway_stages_lane_check',
          'pilot_athlete_pathway_stages_stage_key_shape_check',
        ].sort(),
      );
      // Every constraint that was kept is the same constraint: definition and validation, not just name.
      const kept = (s: Awaited<ReturnType<typeof shape>>) =>
        s.constraints.filter((c: { conname: string }) => ![
          'pilot_athlete_pathway_stages_stage_check',
          'pilot_athlete_pathway_stages_lane_check',
          'pilot_athlete_pathway_stages_stage_key_shape_check',
        ].includes(c.conname));
      expect(kept(stagesShapeAfter)).toEqual(kept(stagesShapeBefore));
      expect(stagesShapeAfter.columns).toEqual([
        ...stagesShapeBefore.columns,
        { attname: 'lane', type: 'text', attnotnull: true, default_expr: "'standard'::text" },
      ]);
      expect(stagesShapeAfter.indexes).toEqual(stagesShapeBefore.indexes);
      const untouchedAfter = [];
      for (const table of UNTOUCHED) untouchedAfter.push({ shape: await shape(client, table), rows: await rows(client, table, '1') });
      expect(untouchedAfter).toEqual(untouchedBefore);

      // The `all` chain re-runs every migration on every dispatch. A coach's lane choice made
      // between the two runs is kept.
      await client.query(
        `update pilot.athlete_pathway_stages set lane = 'non_contact'
          where organization_id = $1 and athlete_id = $2 and superseded_at is null`,
        [ORG, ATHLETE],
      );
      const beforeRerun = { rows: await rows(client, STAGES_TABLE, 'placement_id'), shape: await shape(client, STAGES_TABLE) };
      await applyMigrationTransaction(client, migrationSql);
      expect({ rows: await rows(client, STAGES_TABLE, 'placement_id'), shape: await shape(client, STAGES_TABLE) }).toEqual(beforeRerun);
    } finally {
      await client.end();
    }
  });

  test('a re-run does not wait on a placement write in progress', async () => {
    const client = await cloneOf(AFTER);
    const writer = new Client({ connectionString: connectionStringFor(lastClone) });
    await writer.connect();
    try {
      // An open transaction holding ROW EXCLUSIVE on the placement table, as a coach's save does,
      // and SHARE UPDATE EXCLUSIVE, as a VACUUM or ANALYZE does: the second conflicts with the lock
      // a COMMENT takes, so an unguarded comment write would wait here too.
      await writer.query('BEGIN');
      await writer.query(
        `update pilot.athlete_pathway_stages set coach_note = 'held' where organization_id = $1 and athlete_id = $2 and superseded_at is null`,
        [ORG, SECOND_ATHLETE],
      );
      await writer.query('lock table pilot.athlete_pathway_stages in share update exclusive mode');
      const started = Date.now();
      await expect(applyMigrationTransaction(client, migrationSql)).resolves.toBeUndefined();
      // The runner's lock_timeout is 10 s: a re-run that waited for the lock would fail, not just be slow.
      expect(Date.now() - started).toBeLessThan(10_000);
      await writer.query('ROLLBACK');
    } finally {
      await writer.end();
      await client.end();
    }
  });
});

describe('the rules the database holds afterwards', () => {
  test('the four adult keys and catalog-shaped keys are accepted; anything else is refused', async () => {
    const client = await cloneOf(AFTER);
    try {
      // Today's code: an adult key, no lane named -- it saves and reads standard.
      const athlete = 'ath-placelane-rules';
      await client.query(
        `insert into pilot.athletes
           (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
         values ($1, $2, 'Rules Athlete', '1990-01-01', '150', 'active', 'contact', true, $3, now(), now())`,
        [ORG, athlete, COACH],
      );
      const legacy = await place(client, athlete, 'foundation');
      const { rows: legacyRow } = await client.query(
        `select stage_key, lane from pilot.athlete_pathway_stages where placement_id = $1`,
        [legacy],
      );
      expect(legacyRow).toEqual([{ stage_key: 'foundation', lane: 'standard' }]);

      // Spine-shaped keys, each saved as a replacement (one current placement per athlete).
      for (const key of ['T1', 'Y3', 'AM2', 'PR5', 'RC1', 'FT1', 'EX1']) {
        await expect(replace(client, athlete, key)).resolves.toEqual(expect.any(String));
      }
      // An athlete with no placement, so nothing but the key can refuse the row.
      const unplaced = 'ath-placelane-unplaced';
      await client.query(
        `insert into pilot.athletes
           (organization_id, athlete_id, full_name, dob, weight_class, gym_status, emergency_contact, active_flag, coach_id, created_at, updated_at)
         values ($1, $2, 'Unplaced Athlete', '1990-01-01', '150', 'active', 'contact', true, $3, now(), now())`,
        [ORG, unplaced, COACH],
      );
      for (const bad of ['t1', 'T', '1', 'T1 ', 'Foundation', 'novice', '', 'T-1', 'AM1a']) {
        await expect(place(client, unplaced, bad)).rejects.toThrow(/pilot_athlete_pathway_stages_stage_key_shape_check/);
      }
      await expect(place(client, unplaced, 'T1')).resolves.toEqual(expect.any(String));
    } finally {
      await client.end();
    }
  });

  test('the lane is standard or non_contact, never null, and defaults to standard', async () => {
    const client = await cloneOf(AFTER);
    try {
      await client.query('BEGIN');
      // End the second athlete's current placement so new current ones can be written.
      await client.query(
        `update pilot.athlete_pathway_stages set superseded_at = clock_timestamp(), end_reason = 'allowance_withdrawn',
                ended_by_account_id = $3, ended_by_role = 'coach'
          where organization_id = $1 and athlete_id = $2 and superseded_at is null`,
        [ORG, SECOND_ATHLETE, COACH],
      );
      const nonContact = await place(client, SECOND_ATHLETE, 'T2', 'non_contact');
      const { rows: saved } = await client.query(`select lane from pilot.athlete_pathway_stages where placement_id = $1`, [nonContact]);
      expect(saved).toEqual([{ lane: 'non_contact' }]);
      await client.query('ROLLBACK');

      for (const bad of ['contact', 'Standard', 'NON_CONTACT', 'non-contact', '']) {
        await client.query('BEGIN');
        await client.query(
          `update pilot.athlete_pathway_stages set superseded_at = clock_timestamp(), end_reason = 'allowance_withdrawn',
                  ended_by_account_id = $3, ended_by_role = 'coach'
            where organization_id = $1 and athlete_id = $2 and superseded_at is null`,
          [ORG, SECOND_ATHLETE, COACH],
        );
        await expect(place(client, SECOND_ATHLETE, 'T2', bad)).rejects.toThrow(/pilot_athlete_pathway_stages_lane_check/);
        await client.query('ROLLBACK');
      }
      await expect(
        client.query(`update pilot.athlete_pathway_stages set lane = null where organization_id = $1`, [ORG]),
      ).rejects.toThrow(/null value in column "lane"/);
    } finally {
      await client.end();
    }
  });
});

describe('the runner refuses a database that does not hold every rule', () => {
  test('a database where it never ran', async () => {
    const client = await cloneOf(BEFORE);
    try {
      await expect(readinessOnly(client)).rejects.toThrow(
        /ATHLETE_PLACEMENT_LANE_NOT_READY: four_key_check_gone, stage_key_shape_check_ready, lane_column_ready, lane_check_ready/,
      );
    } finally {
      await client.end();
    }
  });

  const loosened: Array<[string, string, string]> = [
    [
      'the four-key check put back',
      `alter table pilot.athlete_pathway_stages add constraint pilot_athlete_pathway_stages_stage_check
         check (stage_key in ('foundation', 'intermediate', 'advanced', 'elite'))`,
      'four_key_check_gone',
    ],
    [
      'the shape check widened to any key',
      `alter table pilot.athlete_pathway_stages drop constraint pilot_athlete_pathway_stages_stage_key_shape_check;
       alter table pilot.athlete_pathway_stages add constraint pilot_athlete_pathway_stages_stage_key_shape_check
         check (length(stage_key) > 0)`,
      'stage_key_shape_check_ready',
    ],
    [
      'the shape check left NOT VALID',
      `alter table pilot.athlete_pathway_stages drop constraint pilot_athlete_pathway_stages_stage_key_shape_check;
       alter table pilot.athlete_pathway_stages add constraint pilot_athlete_pathway_stages_stage_key_shape_check
         check (stage_key in ('foundation', 'intermediate', 'advanced', 'elite') or stage_key ~ '^[A-Z]+[0-9]+$') not valid`,
      'stage_key_shape_check_ready',
    ],
    [
      'the lane default changed',
      `alter table pilot.athlete_pathway_stages alter column lane set default 'non_contact'`,
      'lane_column_ready',
    ],
    [
      'the lane made nullable',
      `alter table pilot.athlete_pathway_stages alter column lane drop not null`,
      'lane_column_ready',
    ],
    [
      'the lane check widened',
      `alter table pilot.athlete_pathway_stages drop constraint pilot_athlete_pathway_stages_lane_check;
       alter table pilot.athlete_pathway_stages add constraint pilot_athlete_pathway_stages_lane_check
         check (lane in ('standard', 'non_contact', 'contact'))`,
      'lane_check_ready',
    ],
    [
      'the lane check dropped',
      `alter table pilot.athlete_pathway_stages drop constraint pilot_athlete_pathway_stages_lane_check`,
      'lane_check_ready',
    ],
  ];

  test.each(loosened)('%s', async (_label, loosen, key) => {
    const client = await cloneOf(AFTER);
    try {
      await expect(readinessOnly(client)).resolves.toBeUndefined();
      await client.query(loosen);
      await expect(readinessOnly(client)).rejects.toThrow(new RegExp(`ATHLETE_PLACEMENT_LANE_NOT_READY: .*\\b${key}\\b`));
    } finally {
      await client.end();
    }
  });
});
