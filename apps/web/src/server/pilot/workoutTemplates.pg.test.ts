// Real PostgreSQL-backed contract test for the workout templates v2
// migration (pilot.workout_templates, pilot.workout_template_items) and
// for workoutTemplates.ts's read functions running against a real
// transaction.
//
// Five things need proving, and none can be proven by reading SQL or by a
// mocked-query unit test:
//
// 1. pilot_wti_no_contact_volume actually holds: an item with
//    contact_level='controlled_sparring' and a duration_minutes value is
//    rejected.
// 2. pilot_wti_one_source holds: an item naming both a drill_id and
//    free_text_drill is rejected, and an item naming neither is rejected.
// 3. scale_level is genuinely nullable and defaults to null -- a template
//    item never forces a level.
// 4. pilot_wti_drill_fk is real: an item referencing a nonexistent
//    drill_id is rejected.
// 5. The readiness check actually fails when the migration did not land.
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
}));

import { getWorkoutTemplateWithItems, listWorkoutTemplates } from './workoutTemplates';
import {
  committedRows,
  createSeedingGym,
  loadReferenceContent,
  loadResearchClaimsIntoPlatformLibrary,
  openFullSchemaDatabase,
} from '../../testing/referenceContentFixture';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-workout-templates-v2-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const DRILL_LIBRARY_MIGRATION_FILE = 'pilot_slice_postgres_drill_library_v3_migration.sql';
const MIGRATION_FILE = 'pilot_slice_postgres_workout_templates_v2_migration.sql';
const DRILL_LIBRARY_RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-drill-library-v3-migration.mjs',
);
const MIGRATION_RUNNER_PATH = path.resolve(
  __dirname,
  '../../../scripts/pilot-apply-workout-templates-v2-migration.mjs',
);

const ORG_A = 'org-workouttemplates-a';
// A second gym, so the organization_id predicate on every read in this module
// is proven rather than assumed. Nothing in this suite had one before.
const ORG_B = 'org-workouttemplates-b';

const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let drillLibraryMigrationSql: string;
let vocabularyWideningSql: string;
let migrationSql: string;
let detailsMigrationSql: string;
let notSetMigrationSql: string;
let baseSchemaSql: string;
let applyDrillLibraryMigrationTransaction: (client: Client, sql: string) => Promise<void>;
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

async function freshDatabase(name: string): Promise<Client> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${name}`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new Client({ connectionString: connectionStringFor(name) });
  await client.connect();
  await client.query(baseSchemaSql);
  await applyDrillLibraryMigrationTransaction(client, drillLibraryMigrationSql);
  // Part of the schema production runs (the widened drill vocabularies), so
  // these hand-built fixtures sit on the same CHECKs. The committed library
  // itself is loaded further down, into a full-schema database.
  await client.query(vocabularyWideningSql);

  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, $1, 'active') on conflict do nothing`,
    [ORG_A],
  );

  activeClient = client;
  return client;
}

async function insertDrill(
  client: Client,
  drillId: string,
  name: string,
  organizationId: string = ORG_A,
): Promise<void> {
  await client.query(
    `insert into pilot.drill_library
       (organization_id, drill_id, lineage_id, version, name, discipline, category, difficulty, target_behavior,
        purpose, standard_setup, execution, what_good_looks_like, what_bad_looks_like)
     values ($1,$2,$2,1,$3,'boxing','technical','beginner','x','x','x','x','x','x')`,
    [organizationId, drillId, name],
  );
}

// The organization row a second-gym fixture needs. freshDatabase creates ORG_A
// only, so a cross-organization test has to create its own counterpart -- the
// foreign key on workout_templates.organization_id refuses a template for a
// gym that does not exist.
async function insertOrganization(client: Client, organizationId: string): Promise<void> {
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, $1, 'active') on conflict do nothing`,
    [organizationId],
  );
}

async function insertTemplate(
  client: Client,
  templateId: string,
  name: string,
  overrides: {
    organizationId?: string;
    sessionType?: string;
    difficulty?: string;
    ageBand?: string;
    active?: boolean;
  } = {},
): Promise<void> {
  await client.query(
    `insert into pilot.workout_templates
       (organization_id, template_id, lineage_id, name, session_type, difficulty, age_band, active,
        duration_minutes, intent)
     values ($1,$2,$2,$3,$4,$5,$6,$7,45,'Test intent')`,
    [
      overrides.organizationId ?? ORG_A,
      templateId,
      name,
      overrides.sessionType ?? 'technical',
      overrides.difficulty ?? 'intermediate',
      overrides.ageBand ?? 'any',
      overrides.active ?? true,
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
  drillLibraryMigrationSql = await fs.readFile(path.join(INFRA_DIR, DRILL_LIBRARY_MIGRATION_FILE), 'utf8');
  vocabularyWideningSql = await fs.readFile(
    path.join(INFRA_DIR, 'pilot_slice_postgres_drill_vocabulary_widening_migration.sql'), 'utf8',
  );
  migrationSql = await fs.readFile(path.join(INFRA_DIR, MIGRATION_FILE), 'utf8');
  detailsMigrationSql = await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres_workout_template_details_migration.sql'), 'utf8');
  notSetMigrationSql = await fs.readFile(path.join(INFRA_DIR, 'pilot_slice_postgres_workout_template_not_set_migration.sql'), 'utf8');

  const drillLibraryRunnerModule = await nativeDynamicImport(pathToFileURL(DRILL_LIBRARY_RUNNER_PATH).href);
  applyDrillLibraryMigrationTransaction = drillLibraryRunnerModule.applyMigrationTransaction as (
    client: Client,
    sql: string,
  ) => Promise<void>;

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

describe('workout templates v2 migration readiness against real Postgres', () => {
  test('the readiness check REFUSES a database where the migration never ran', async () => {
    const client = await freshDatabase('ppbf_test_wtpl_readiness_negative');
    try {
      await expect(applyMigrationTransaction(client, 'select 1')).rejects.toThrow(
        /WORKOUT_TEMPLATES_V2_NOT_READY/,
      );
      const table = await client.query(`select to_regclass('pilot.workout_templates') as t`);
      expect(table.rows[0].t).toBeNull();
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('re-running is a no-op: no duplicate constraints', async () => {
    const client = await freshDatabase('ppbf_test_wtpl_idempotent');
    try {
      await applyMigrationTransaction(client, migrationSql);
      await applyMigrationTransaction(client, migrationSql);
      await applyMigrationTransaction(client, migrationSql);

      const constraints = await client.query(
        `select count(*)::int as n from pg_constraint
         where conname in ('pilot_wti_no_contact_volume', 'pilot_wti_one_source', 'pilot_wti_drill_fk')`,
      );
      expect(constraints.rows[0].n).toBe(3);
    } finally {
      activeClient = null;
      await client.end();
    }
  });
});

describe('pilot_wti_no_contact_volume', () => {
  test('an item with contact_level=controlled_sparring and a duration_minutes value is rejected', async () => {
    const client = await freshDatabase('ppbf_test_wtpl_contact_volume_rejected');
    try {
      await applyMigrationTransaction(client, migrationSql);
      await insertTemplate(client, 'tpl-1', 'Sparring Session');

      await expect(
        client.query(
          `insert into pilot.workout_template_items
             (organization_id, item_id, template_id, ordinal, block, free_text_drill, duration_minutes, contact_level)
           values ($1,'item-1','tpl-1',1,'sparring','Live sparring',6,'controlled_sparring')`,
          [ORG_A],
        ),
      ).rejects.toThrow(/pilot_wti_no_contact_volume/);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('an item with contact_level=controlled_sparring and NO duration or rep count is accepted', async () => {
    const client = await freshDatabase('ppbf_test_wtpl_contact_volume_ok');
    try {
      await applyMigrationTransaction(client, migrationSql);
      await insertTemplate(client, 'tpl-1', 'Sparring Session');

      await client.query(
        `insert into pilot.workout_template_items
           (organization_id, item_id, template_id, ordinal, block, free_text_drill, contact_level, coach_note)
         values ($1,'item-1','tpl-1',1,'sparring','Live sparring','controlled_sparring','Coach sets volume in person.')`,
        [ORG_A],
      );
      const { rows } = await client.query(
        `select contact_level, duration_minutes, rep_count from pilot.workout_template_items where item_id = 'item-1'`,
      );
      expect(rows[0]).toEqual({ contact_level: 'controlled_sparring', duration_minutes: null, rep_count: null });
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('a light_technical item MAY carry a duration', async () => {
    const client = await freshDatabase('ppbf_test_wtpl_light_technical_duration_ok');
    try {
      await applyMigrationTransaction(client, migrationSql);
      await insertTemplate(client, 'tpl-1', 'Technical Session');

      await client.query(
        `insert into pilot.workout_template_items
           (organization_id, item_id, template_id, ordinal, block, free_text_drill, duration_minutes, contact_level)
         values ($1,'item-1','tpl-1',1,'technical','Jab drill',10,'light_technical')`,
        [ORG_A],
      );
      const { rows } = await client.query(
        `select duration_minutes from pilot.workout_template_items where item_id = 'item-1'`,
      );
      expect(rows[0].duration_minutes).toBe(10);
    } finally {
      activeClient = null;
      await client.end();
    }
  });
});

describe('pilot_wti_one_source', () => {
  test('an item naming both a drill_id and free_text_drill is rejected', async () => {
    const client = await freshDatabase('ppbf_test_wtpl_one_source_both');
    try {
      await applyMigrationTransaction(client, migrationSql);
      await insertDrill(client, 'drl-1', 'Jab Drill');
      await insertTemplate(client, 'tpl-1', 'Session');

      await expect(
        client.query(
          `insert into pilot.workout_template_items
             (organization_id, item_id, template_id, ordinal, block, drill_id, free_text_drill)
           values ($1,'item-1','tpl-1',1,'technical','drl-1','Also free text')`,
          [ORG_A],
        ),
      ).rejects.toThrow(/pilot_wti_one_source/);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('an item naming neither a drill_id nor free_text_drill is rejected', async () => {
    const client = await freshDatabase('ppbf_test_wtpl_one_source_neither');
    try {
      await applyMigrationTransaction(client, migrationSql);
      await insertTemplate(client, 'tpl-1', 'Session');

      await expect(
        client.query(
          `insert into pilot.workout_template_items
             (organization_id, item_id, template_id, ordinal, block)
           values ($1,'item-1','tpl-1',1,'technical')`,
          [ORG_A],
        ),
      ).rejects.toThrow(/pilot_wti_one_source/);
    } finally {
      activeClient = null;
      await client.end();
    }
  });
});

describe('pilot_wti_drill_fk', () => {
  test('an item referencing a nonexistent drill_id is rejected', async () => {
    const client = await freshDatabase('ppbf_test_wtpl_drill_fk');
    try {
      await applyMigrationTransaction(client, migrationSql);
      await insertTemplate(client, 'tpl-1', 'Session');

      await expect(
        client.query(
          `insert into pilot.workout_template_items
             (organization_id, item_id, template_id, ordinal, block, drill_id)
           values ($1,'item-1','tpl-1',1,'technical','drill-does-not-exist')`,
          [ORG_A],
        ),
      ).rejects.toThrow(/pilot_wti_drill_fk|foreign key/);
    } finally {
      activeClient = null;
      await client.end();
    }
  });
});

describe('scale_level is genuinely nullable', () => {
  test('an item with no scale_level defaults to null, never a forced level', async () => {
    const client = await freshDatabase('ppbf_test_wtpl_scale_level_null');
    try {
      await applyMigrationTransaction(client, migrationSql);
      await insertDrill(client, 'drl-1', 'Jab Drill');
      await insertTemplate(client, 'tpl-1', 'Session');

      await client.query(
        `insert into pilot.workout_template_items
           (organization_id, item_id, template_id, ordinal, block, drill_id)
         values ($1,'item-1','tpl-1',1,'technical','drl-1')`,
        [ORG_A],
      );
      const { rows } = await client.query(
        `select scale_level from pilot.workout_template_items where item_id = 'item-1'`,
      );
      expect(rows[0].scale_level).toBeNull();
    } finally {
      activeClient = null;
      await client.end();
    }
  });
});

describe('workoutTemplates.ts read functions', () => {
  test('listWorkoutTemplates and getWorkoutTemplateWithItems return ordered items', async () => {
    const client = await freshDatabase('ppbf_test_wtpl_read_functions');
    try {
      await applyMigrationTransaction(client, migrationSql);
      // The readers select item details (lane YR-a's migration, in `all` after this one).
      await client.query(detailsMigrationSql);
      await insertDrill(client, 'drl-1', 'Jab Drill');
      await insertDrill(client, 'drl-2', 'Footwork Drill');
      await insertTemplate(client, 'tpl-1', 'Beginner Footwork');

      await client.query(
        `insert into pilot.workout_template_items
           (organization_id, item_id, template_id, ordinal, block, drill_id)
         values ($1,'item-2','tpl-1',2,'technical','drl-2'), ($1,'item-1','tpl-1',1,'warmup','drl-1')`,
        [ORG_A],
      );

      const templates = await listWorkoutTemplates(ORG_A);
      expect(templates.map((t) => t.template_id)).toEqual(['tpl-1']);

      const detail = await getWorkoutTemplateWithItems(ORG_A, 'tpl-1');
      expect(detail).not.toBeNull();
      expect(detail?.items.map((i) => i.item_id)).toEqual(['item-1', 'item-2']);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  // ORGANIZATION ISOLATION.
  //
  // Every gym's templates live in one table, separated only by
  // organization_id, so that predicate IS the tenancy boundary for this
  // module. Until now nothing in this file proved it: there was no second
  // organization anywhere in the suite, so `where organization_id = $1`
  // could have been dropped from either read and all thirteen tests would
  // still have passed. sessionScripts.pg.test.ts proves exactly this for its
  // own module; these are the counterparts it has and this suite lacked.
  test('listWorkoutTemplates returns only the caller organization templates', async () => {
    const client = await freshDatabase('ppbf_test_wtpl_list_org_scope');
    try {
      await applyMigrationTransaction(client, migrationSql);
      // The readers select item details (lane YR-a's migration, in `all` after this one).
      await client.query(detailsMigrationSql);
      await insertOrganization(client, ORG_B);
      await insertTemplate(client, 'tpl-a', 'A gym template');
      await insertTemplate(client, 'tpl-b', 'B gym template', { organizationId: ORG_B });

      expect((await listWorkoutTemplates(ORG_A)).map((t) => t.template_id)).toEqual(['tpl-a']);
      expect((await listWorkoutTemplates(ORG_B)).map((t) => t.template_id)).toEqual(['tpl-b']);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  test('getWorkoutTemplateWithItems reads another organization template as absent', async () => {
    const client = await freshDatabase('ppbf_test_wtpl_detail_org_scope');
    try {
      await applyMigrationTransaction(client, migrationSql);
      // The readers select item details (lane YR-a's migration, in `all` after this one).
      await client.query(detailsMigrationSql);
      await insertOrganization(client, ORG_B);
      await insertTemplate(client, 'tpl-b', 'B gym template', { organizationId: ORG_B });

      // Null, not the other gym's row: a template_id from another gym must
      // read as "no such template here", never as someone else's template.
      expect(await getWorkoutTemplateWithItems(ORG_A, 'tpl-b')).toBeNull();
      expect(await getWorkoutTemplateWithItems(ORG_B, 'tpl-b')).not.toBeNull();
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  // The sharp case: the same template_id existing in BOTH gyms. The template
  // read is keyed on (organization_id, template_id), but the ITEMS are a
  // second query -- so an items read scoped on template_id alone would return
  // one gym's plan attached to the other gym's template, and the composite
  // primary key would not catch it.
  test('getWorkoutTemplateWithItems never mixes in another organization items', async () => {
    const client = await freshDatabase('ppbf_test_wtpl_items_org_scope');
    try {
      await applyMigrationTransaction(client, migrationSql);
      // The readers select item details (lane YR-a's migration, in `all` after this one).
      await client.query(detailsMigrationSql);
      await insertOrganization(client, ORG_B);
      await insertDrill(client, 'drl-a', 'A gym drill');
      await insertDrill(client, 'drl-b', 'B gym drill', ORG_B);
      await insertTemplate(client, 'shared-id', 'A gym template');
      await insertTemplate(client, 'shared-id', 'B gym template', { organizationId: ORG_B });

      await client.query(
        `insert into pilot.workout_template_items
           (organization_id, item_id, template_id, ordinal, block, drill_id)
         values ($1,'item-a','shared-id',1,'warmup','drl-a')`,
        [ORG_A],
      );
      await client.query(
        `insert into pilot.workout_template_items
           (organization_id, item_id, template_id, ordinal, block, drill_id)
         values ($1,'item-b','shared-id',1,'warmup','drl-b')`,
        [ORG_B],
      );

      const detailA = await getWorkoutTemplateWithItems(ORG_A, 'shared-id');
      expect(detailA?.template.name).toBe('A gym template');
      expect(detailA?.items.map((i) => i.item_id)).toEqual(['item-a']);

      const detailB = await getWorkoutTemplateWithItems(ORG_B, 'shared-id');
      expect(detailB?.template.name).toBe('B gym template');
      expect(detailB?.items.map((i) => i.item_id)).toEqual(['item-b']);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  // listWorkoutTemplates hard-codes `and active` with no includeRetired escape
  // hatch (unlike listSessionScripts). Nothing exercised that predicate, so a
  // retired template appearing in the library was untested either way.
  test('a retired template is left out of the library list', async () => {
    const client = await freshDatabase('ppbf_test_wtpl_active_predicate');
    try {
      await applyMigrationTransaction(client, migrationSql);
      // The readers select item details (lane YR-a's migration, in `all` after this one).
      await client.query(detailsMigrationSql);
      await insertTemplate(client, 'tpl-live', 'Still taught');
      await insertTemplate(client, 'tpl-retired', 'No longer taught', { active: false });

      expect((await listWorkoutTemplates(ORG_A)).map((t) => t.template_id)).toEqual(['tpl-live']);

      // Retired is hidden, not deleted -- the row is still there to be read
      // directly, which is what makes this a list predicate rather than a
      // destructive operation.
      expect(await getWorkoutTemplateWithItems(ORG_A, 'tpl-retired')).not.toBeNull();
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  // Each filter is a `($n::text is null or col = $n)` pair. sessionScripts.pg
  // .test.ts records why that idiom needs proving in both directions: a wrong
  // cast makes it silently match NOTHING, which reads as an empty library
  // rather than a broken filter. So each case asserts the filter narrows to
  // the right row AND that leaving it unset does not narrow at all.
  test('each filter narrows to its own axis, and an unset filter does not narrow', async () => {
    const client = await freshDatabase('ppbf_test_wtpl_filters');
    try {
      await applyMigrationTransaction(client, migrationSql);
      // The readers select item details (lane YR-a's migration, in `all` after this one).
      await client.query(detailsMigrationSql);
      await insertTemplate(client, 'tpl-cond', 'Conditioning', { sessionType: 'conditioning' });
      await insertTemplate(client, 'tpl-elite', 'Elite technical', { difficulty: 'elite' });
      await insertTemplate(client, 'tpl-youth', 'Youth technical', { ageBand: 'youth' });

      const all = await listWorkoutTemplates(ORG_A);
      expect(all.map((t) => t.template_id).sort()).toEqual(['tpl-cond', 'tpl-elite', 'tpl-youth']);

      expect((await listWorkoutTemplates(ORG_A, { sessionType: 'conditioning' })).map((t) => t.template_id))
        .toEqual(['tpl-cond']);
      expect((await listWorkoutTemplates(ORG_A, { difficulty: 'elite' })).map((t) => t.template_id))
        .toEqual(['tpl-elite']);
      expect((await listWorkoutTemplates(ORG_A, { ageBand: 'youth' })).map((t) => t.template_id))
        .toEqual(['tpl-youth']);

      // A filter naming something no template carries returns nothing --
      // distinguishing "this filter works" from "this filter matches
      // everything", which the positive cases alone cannot.
      expect(await listWorkoutTemplates(ORG_A, { sessionType: 'sparring' })).toEqual([]);
    } finally {
      activeClient = null;
      await client.end();
    }
  });

  // Jason, 2026-12-04 (lane NOTSET): a template's difficulty may be not set (NULL). It is no
  // difficulty, so a difficulty filter leaves it out. The list's `order by session_type, difficulty,
  // name` puts it after the set ones of its session type: an ascending order sorts NULL last.
  test('a not-set difficulty: every difficulty filter leaves it out, and the list puts it after the set ones', async () => {
    const client = await freshDatabase('ppbf_test_wtpl_not_set');
    try {
      await applyMigrationTransaction(client, migrationSql);
      await client.query(detailsMigrationSql);
      await client.query(notSetMigrationSql);
      // Named "A ..." so that, were NULL sorted first, it would lead its session type.
      await client.query(
        `insert into pilot.workout_templates
           (organization_id, template_id, lineage_id, name, session_type, difficulty, age_band, active, duration_minutes, intent)
         values ($1,'tpl-not-set','tpl-not-set','A not set','technical',null,'any',true,null,'Test intent')`,
        [ORG_A],
      );
      await insertTemplate(client, 'tpl-elite', 'Elite technical', { difficulty: 'elite' });
      await insertTemplate(client, 'tpl-beginner', 'Beginner technical', { difficulty: 'beginner' });
      await insertTemplate(client, 'tpl-cond', 'Conditioning', { sessionType: 'conditioning' });

      expect((await listWorkoutTemplates(ORG_A)).map((t) => [t.template_id, t.difficulty, t.duration_minutes])).toEqual([
        ['tpl-cond', 'intermediate', 45],
        ['tpl-beginner', 'beginner', 45],
        ['tpl-elite', 'elite', 45],
        ['tpl-not-set', null, null],
      ]);
      for (const difficulty of ['beginner', 'intermediate', 'advanced', 'elite'] as const) {
        expect((await listWorkoutTemplates(ORG_A, { difficulty })).map((t) => t.template_id)).not.toContain('tpl-not-set');
      }
      // The filter still narrows: elite returns the elite template alone.
      expect((await listWorkoutTemplates(ORG_A, { difficulty: 'elite' })).map((t) => t.template_id)).toEqual(['tpl-elite']);
    } finally {
      activeClient = null;
      await client.end();
    }
  });
});

/*
  THE COMMITTED TEMPLATES, LOADED THE WAY THE SEED WORKFLOW LOADS THEM.

  Until IMP-10 these ran seed-drill-library.mjs and seed-workout-templates.mjs.
  Both are retired; the content-import core loads every dataset, run as
  runApply (the `content:apply` the seed workflow calls). The templates load
  AFTER the real drill library, in the same transaction, because
  pilot.workout_template_items carries a foreign key into pilot.drill_library
  -- and every count comes from the committed files.
*/
describe('the committed workout templates, loaded through the content-import core', () => {
  let seedDb: Client;
  const TEMPLATES = committedRows('workout-templates/seed_workout_templates.csv');
  const ITEMS = committedRows('workout-templates/seed_workout_template_items.csv');
  const DATASETS = 'disciplines,pathway-catalog,drill-library,workout-templates';

  beforeAll(async () => {
    seedDb = await openFullSchemaDatabase(Client, connectionStringFor, 'ppbf_test_wtpl_core_seed');
    await loadResearchClaimsIntoPlatformLibrary(seedDb);
  });

  afterAll(async () => {
    await seedDb?.end().catch(() => {});
  });

  async function count(table: string, organizationId: string): Promise<number> {
    const { rows } = await seedDb.query(`select count(*)::int as n from pilot.${table} where organization_id = $1`, [organizationId]);
    return rows[0].n;
  }

  test('--dry-run applies every row and rolls it back: nothing is written', async () => {
    const organizationId = 'gym_wtpl_dry_run';
    const admin = await createSeedingGym(seedDb, organizationId);
    const loaded = await loadReferenceContent(seedDb, { organizationId, actorAccountId: admin, datasets: DATASETS, dryRun: true });
    expect(loaded.code).toBe(0);
    expect(loaded.lines).toContain(`  workout-templates: ${TEMPLATES.length} new, 0 new version, 0 unchanged, 0 absent, 0 reject`);
    expect(await count('workout_templates', organizationId)).toBe(0);
  });

  test('a real load writes every committed template and item, every item resolving a real drill_id', async () => {
    const organizationId = 'gym_wtpl_real';
    const admin = await createSeedingGym(seedDb, organizationId);
    const loaded = await loadReferenceContent(seedDb, { organizationId, actorAccountId: admin, datasets: DATASETS });
    expect(loaded.code).toBe(0);

    expect(TEMPLATES.length).toBeGreaterThanOrEqual(12);
    expect(await count('workout_templates', organizationId)).toBe(TEMPLATES.length);
    expect(await count('workout_template_items', organizationId)).toBe(ITEMS.length);

    // Every template carries the seed account and ITS role, read from
    // pilot.accounts after the core checked it -- not a value from the CSV.
    const provenance = await seedDb.query(
      `select created_by_account_id, created_by_role, count(*)::int as n
       from pilot.workout_templates where organization_id = $1
       group by 1, 2`,
      [organizationId],
    );
    expect(provenance.rows).toEqual([{ created_by_account_id: admin, created_by_role: 'organization_admin', n: TEMPLATES.length }]);

    const orphanDrillRefs = await seedDb.query(
      `select count(*)::int as n from pilot.workout_template_items wti
       where wti.organization_id = $1 and wti.drill_id is not null
         and not exists (
           select 1 from pilot.drill_library dl
           where dl.organization_id = wti.organization_id and dl.drill_id = wti.drill_id
         )`,
      [organizationId],
    );
    expect(orphanDrillRefs.rows[0].n).toBe(0);
    // Not vacuous: the committed items do name drills.
    expect(ITEMS.filter((row) => row.drill_id).length).toBeGreaterThan(0);
  });

  test('loading it again writes nothing: no duplicate, no new version', async () => {
    const organizationId = 'gym_wtpl_again';
    const admin = await createSeedingGym(seedDb, organizationId);
    expect((await loadReferenceContent(seedDb, { organizationId, actorAccountId: admin, datasets: DATASETS })).code).toBe(0);

    const again = await loadReferenceContent(seedDb, { organizationId, actorAccountId: admin, datasets: DATASETS });
    expect(again.lines).toContain(`  workout-templates: 0 new, 0 new version, ${TEMPLATES.length} unchanged, 0 absent, 0 reject`);
    expect(again.lines).toContain('RESULT: NOTHING TO APPLY -- every item is unchanged or absent; nothing was written.');
    expect(await count('workout_templates', organizationId)).toBe(TEMPLATES.length);
    expect(await count('workout_template_items', organizationId)).toBe(ITEMS.length);
  });
  // P1CONTENT-1 (wave 5 brief, 2026-12-14): the first five rewritten Phase 1
  // workouts, read back through the app's own read after the real load. Each
  // step links a drill, a live step carries no minutes (OD-2026-11-17-002) and
  // the sparring source minutes stay in its details as information, and the
  // Boxing skill step placed inside the cool-down names the cool-down's id.
  test('the five rewritten Phase 1 workouts read back step by step through getWorkoutTemplateWithItems', async () => {
    const organizationId = 'gym_wtpl_phase1';
    const admin = await createSeedingGym(seedDb, organizationId);
    expect((await loadReferenceContent(seedDb, { organizationId, actorAccountId: admin, datasets: DATASETS })).code).toBe(0);
    const STEPS: Record<string, number> = {
      wtp_c2c4bec001a56b: 7, // Boxing skill, 90
      wtp_6de6cb7607bb2b: 5, // Conditioning (HIIT), 45
      wtp_363e43d4f3f870: 12, // Strength, lower emphasis, 70
      wtp_040289603033b6: 8, // Sparring, 75
      wtp_f76a229c0ca26a: 9, // Scenario B Friday, 90
    };
    activeClient = seedDb;
    try {
      for (const [templateId, steps] of Object.entries(STEPS)) {
        const read = await getWorkoutTemplateWithItems(organizationId, templateId);
        expect(read).not.toBeNull();
        expect(read!.template.coach_notes).toMatch(/^AI draft — coach to edit\./);
        expect(read!.items.map((item) => item.ordinal)).toEqual(Array.from({ length: steps }, (_, index) => index + 1));
        for (const item of read!.items) {
          expect(item.drill_id).toBeTruthy();
          expect(item.drill_name).toBeTruthy();
          expect(item.free_text_drill ?? null).toBeNull();
          if (!['none', 'light_technical'].includes(item.contact_level)) expect(item.duration_minutes).toBeNull();
        }
        const live = read!.items.filter((item) => item.contact_level === 'controlled_sparring');
        expect(live).toHaveLength(templateId === 'wtp_040289603033b6' || templateId === 'wtp_f76a229c0ca26a' ? 1 : 0);
      }
      const sparring = await getWorkoutTemplateWithItems(organizationId, 'wtp_040289603033b6');
      const liveStep = sparring!.items.find((item) => item.contact_level === 'controlled_sparring')!;
      expect(liveStep.ordinal).toBe(4);
      expect((liveStep.details as Record<string, unknown>).duration_minutes).toBe(30);
      const skill = await getWorkoutTemplateWithItems(organizationId, 'wtp_c2c4bec001a56b');
      const coolDown = skill!.items.find((item) => item.ordinal === 6)!;
      const inside = skill!.items.find((item) => item.ordinal === 7)!;
      expect((inside.details as Record<string, unknown>).within_item_id).toBe(coolDown.item_id);
    } finally {
      activeClient = null;
    }
  });
});
