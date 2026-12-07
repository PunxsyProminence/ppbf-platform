// The named pass/fail test of lane HOME-1 (CAP-L-014 "Parent-safe exercise
// library"; docs/current/HOME1_PLAN.md section 5), on a REAL database.
//
// HOME-1b, the parent read: listAthleteDrillLibrary(org, { homeSafeOnly }),
// which GET /api/pilot/drill-library?home_safe=1 answers parents with -- only
// the drills the gym marked and still runs, in the unchanged athlete projection.
//
// HOME-1a, the write side: the drill-home-safe-marks migration and its runner,
// and drillHomeSafeMarks.ts -- a coach or admin of a gym marks one of the gym's
// drills safe to do at home, and the coach's view reads it back.
//
//   * ONE GYM AT A TIME. The mark is looked up and written by the caller's
//     organization alone. A second gym holds the very same drill ids and
//     lineage id, so a dropped organization term changes an answer here.
//   * THE MARK FOLLOWS THE GYM'S DRILL, not one version (Overwatch, PR #2482,
//     Q1 = A): a refinement and a reinstate of the gym's drill keep it.
//   * ONLY A DRILL ADOPTED FROM THE LIBRARY: a gym-authored drill is refused
//     and nothing is stored.
//
// './db' is mocked to route into the embedded server, so every function below
// is production code running its production SQL. './audit' is stubbed: the
// reinstate writer audits, and who acted is not what this suite proves.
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

/* ts-jest compiles a plain `await import()` down to require(), which cannot
   load an ES module here. Building it through Function keeps a real dynamic
   import in the emitted code, honored under --experimental-vm-modules. */
const nativeDynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<Record<string, unknown>>;

const FULL_SCHEMA_HELPER_PATH = path.resolve(__dirname, '../../../scripts/lib/full-schema.mjs');

// Routes every query into the one embedded database. Declared before the
// imports so jest's mock hoisting sees it.
let activeClient: Client | null = null;
let activeConnectionString: string | null = null;

// withTransaction opens its OWN connection per call, as db.ts's pool does, so
// a restore can genuinely wait on a row lock another connection holds -- the
// one way to prove the restore serializes against a concurrent adoption.
jest.mock('./db', () => ({
  withTransaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => {
    if (!activeConnectionString) throw new Error('test bug: no active embedded database');
    const own = new Client({ connectionString: activeConnectionString });
    await own.connect();
    try {
      await own.query('BEGIN');
      try {
        const result = await fn({ query: (text: string, values: unknown[]) => own.query(text, values) });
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
    const result = await activeClient.query(text, params);
    return result.rows;
  }),
  queryOne: jest.fn(async (text: string, params: unknown[] = []) => {
    if (!activeClient) throw new Error('test bug: no active embedded client');
    const result = await activeClient.query(text, params);
    return result.rows[0] ?? null;
  }),
}));

jest.mock('./audit', () => ({ writePilotAuditEvent: jest.fn(async () => undefined) }));

import { HOME_SAFE_NEEDS_LIBRARY_DRILL, readReferenceHomeSafe, setDrillHomeSafe } from './drillHomeSafeMarks';
import { listAthleteDrillLibrary } from './drillLibraryV3';
import { promoteReferenceDrill } from './drills';
import { reinstateDrillVersion, updateDrillToReferenceVersion } from './drillVersioning';
import { ConflictError, NotFoundError } from './errors';

jest.setTimeout(180_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-drill-home-safe-marks-pg-test-${Date.now()}`);
const SERVER_SCRIPT_PATH = path.resolve(__dirname, '../../../scripts/test-embedded-pg-server.mjs');
const RUNNER_PATH = path.resolve(__dirname, '../../../scripts/pilot-apply-drill-home-safe-marks-migration.mjs');
const INFRA_DIR = path.resolve(__dirname, '../../../../../infra/azure');
const MIGRATION_PATH = path.join(INFRA_DIR, 'pilot_slice_postgres_drill_home_safe_marks_migration.sql');
const DATABASE_NAME = 'ppbf_test_home1_drill_home_safe_marks';
const BARE_DATABASE_NAME = 'ppbf_test_home1_drill_home_safe_marks_bare';

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyFullSchema: (client: Client, opts?: { infraDir?: string }) => Promise<unknown>;
let applyMigrationTransaction: (client: Client, sql: string) => Promise<void>;
let client: Client;
let gymCount = 0;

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

/** A fresh gym for one test, so ids can be reused across gyms on purpose. */
async function newGym(label: string): Promise<string> {
  gymCount += 1;
  const organizationId = `org-home1-${label}-${gymCount}`;
  await client.query(
    `insert into pilot.organizations (organization_id, organization_name, status)
     values ($1, $1, 'active')`,
    [organizationId],
  );
  // pilot.drill_library.discipline references pilot.disciplines.
  await client.query(
    `insert into pilot.disciplines (organization_id, discipline, display_name, lane, exposure_model)
     values ($1, 'boxing', 'Boxing', 'striking', 'head_impact')`,
    [organizationId],
  );
  return organizationId;
}

/** One reference drill version, no children: nothing here reads them. */
async function insertReference(
  organizationId: string,
  drillId: string,
  name: string,
  newerVersionOf?: string,
): Promise<void> {
  await client.query(
    `insert into pilot.drill_library
       (organization_id, drill_id, lineage_id, version, supersedes_drill_id, name, discipline, category, difficulty,
        target_behavior, purpose, standard_setup, execution, what_good_looks_like, what_bad_looks_like)
     values ($1,$2,coalesce($4,$2),case when $4::text is null then 1 else 2 end,$4,$3,'boxing','footwork','intermediate',
             $3 || ' target.', $3 || ' purpose.', $3 || ' setup.', $3 || ' execution.', $3 || ' good.', $3 || ' bad.')`,
    [organizationId, drillId, name, newerVersionOf ?? null],
  );
}

/** An operational drill written raw, for a chosen id (the same id in two gyms). */
async function insertOperationalDrill(
  organizationId: string,
  opts: { drillId: string; name: string; referenceDrillId: string | null },
): Promise<void> {
  await client.query(
    `insert into pilot.drills (organization_id, drill_id, name, category, focus, reference_drill_id)
     values ($1,$2,$3,'footwork','Focus.',$4)`,
    [organizationId, opts.drillId, opts.name, opts.referenceDrillId],
  );
}

/**
 * A refinement, written the way adoptDrillChangeProposal writes it
 * (drillVersioning.ts): the current version deactivated and stamped superseded,
 * the successor inserted active in the SAME lineage with the SAME reference.
 */
async function refine(organizationId: string, currentDrillId: string, newDrillId: string): Promise<void> {
  const { rows } = await client.query<{ lineage_id: string; version: number; name: string; reference_drill_id: string | null }>(
    `update pilot.drills set active = false, superseded_at = now(), updated_at = now()
     where organization_id = $1 and drill_id = $2
     returning lineage_id, version, name, reference_drill_id`,
    [organizationId, currentDrillId],
  );
  if (!rows[0]) throw new Error(`test bug: ${currentDrillId} is not in ${organizationId}`);
  await client.query(
    `insert into pilot.drills
       (organization_id, drill_id, name, category, focus, active, lineage_id, supersedes_drill_id, reference_drill_id, version)
     values ($1,$2,$3,'footwork','Focus.',true,$4,$5,$6,$7)`,
    [organizationId, newDrillId, rows[0].name, rows[0].lineage_id, currentDrillId, rows[0].reference_drill_id, rows[0].version + 1],
  );
  await client.query(
    `update pilot.drills set superseded_by_drill_id = $3 where organization_id = $1 and drill_id = $2`,
    [organizationId, currentDrillId, newDrillId],
  );
}

/** Every mark row, in every gym, in a stable order. */
async function allMarks(): Promise<{ organization_id: string; lineage_id: string }[]> {
  const { rows } = await client.query<{ organization_id: string; lineage_id: string }>(
    `select organization_id, lineage_id from pilot.drill_home_safe_marks order by organization_id, lineage_id`,
  );
  return rows;
}

async function marksOf(organizationId: string): Promise<string[]> {
  return (await allMarks()).filter((row) => row.organization_id === organizationId).map((row) => row.lineage_id);
}

/** A gym running one adopted reference drill: its reference id and operational drill id. */
async function gymRunning(label: string): Promise<{ gym: string; referenceId: string; drillId: string }> {
  const gym = await newGym(label);
  await insertReference(gym, 'ref-jab', 'Jab return');
  const drill = await promoteReferenceDrill({
    organizationId: gym,
    referenceDrillId: 'ref-jab',
    name: 'Jab return',
    category: 'footwork',
    focus: 'Jab return focus.',
  });
  return { gym, referenceId: 'ref-jab', drillId: drill.drill_id };
}

async function expectRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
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
  applyFullSchema = helper.applyFullSchema as typeof applyFullSchema;
  const runner = await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href);
  applyMigrationTransaction = runner.applyMigrationTransaction as typeof applyMigrationTransaction;

  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists ${DATABASE_NAME}`);
  await admin.query(`create database ${DATABASE_NAME}`);
  await admin.end();

  client = new Client({ connectionString: connectionStringFor(DATABASE_NAME) });
  await client.connect();
  /* THE WHOLE SCHEMA, not a hand-picked subset (see scripts/lib/full-schema.mjs),
     drill-home-safe-marks included in its `all` place. */
  await applyFullSchema(client, { infraDir: INFRA_DIR });
  activeClient = client;
  activeConnectionString = connectionStringFor(DATABASE_NAME);
});

afterAll(async () => {
  activeClient = null;
  activeConnectionString = null;
  await client?.end().catch(() => {});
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
  // Retrying on EBUSY/EPERM keeps the data directory from leaking on a
  // passing run.
  await fs.rm(DATA_DIR, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
});

describe('the drill-home-safe-marks migration', () => {
  test('builds the table keyed on (organization_id, lineage_id), and the runner re-applies it as a no-op', async () => {
    const { rows } = await client.query<{ def: string }>(
      `select pg_get_constraintdef(c.oid) as def
       from pg_constraint c
       where c.conrelid = 'pilot.drill_home_safe_marks'::regclass and c.contype in ('p', 'f')
       order by c.contype desc`,
    );
    expect(rows.map((row) => row.def)).toEqual([
      'PRIMARY KEY (organization_id, lineage_id)',
      'FOREIGN KEY (organization_id) REFERENCES pilot.organizations(organization_id) ON DELETE CASCADE',
    ]);

    const { gym, drillId } = await gymRunning('reapply');
    await setDrillHomeSafe({ organizationId: gym, drillId, homeSafe: true });
    const before = await allMarks();

    await applyMigrationTransaction(client, await fs.readFile(MIGRATION_PATH, 'utf8'));

    expect(await allMarks()).toEqual(before);
    expect(await marksOf(gym)).toHaveLength(1);
  });

  test('refuses a database without pilot.drills.lineage_id, or whose table misses any property of the migration\'s own, changing nothing', async () => {
    const admin = new Client({ connectionString: connectionStringFor('postgres') });
    await admin.connect();
    await admin.query(`drop database if exists ${BARE_DATABASE_NAME}`);
    await admin.query(`create database ${BARE_DATABASE_NAME}`);
    await admin.end();
    const bare = new Client({ connectionString: connectionStringFor(BARE_DATABASE_NAME) });
    await bare.connect();
    try {
      const sql = await fs.readFile(MIGRATION_PATH, 'utf8');
      await bare.query('create schema pilot');
      await bare.query('create table pilot.organizations (organization_id text primary key)');
      await bare.query('create table pilot.drills (drill_id text)');
      await expect(applyMigrationTransaction(bare, sql)).rejects.toThrow(/DRILL_HOME_SAFE_MARKS_NOT_READY/);

      await bare.query('alter table pilot.drills add column lineage_id text');
      // A table left by something else is kept by `create table if not exists`,
      // so the runner must read what is there. Each table below misses exactly
      // one property the migration's own table has, and each is refused.
      const column = {
        organization: 'organization_id text not null references pilot.organizations(organization_id) on delete cascade',
        lineage: 'lineage_id text not null',
        markedAt: 'marked_at timestamptz not null default now()',
        key: 'primary key (organization_id, lineage_id)',
      };
      const missingOne: Array<[string, string[]]> = [
        ['keyed on the lineage alone', [column.organization, column.lineage, column.markedAt, 'primary key (lineage_id)']],
        ['marked_at may be empty', [column.organization, column.lineage, 'marked_at timestamptz default now()', column.key]],
        ['no tie to its gym', ['organization_id text not null', column.lineage, column.markedAt, column.key]],
        ['a mark that outlives its gym', [column.organization.replace(' on delete cascade', ''), column.lineage, column.markedAt, column.key]],
      ];
      const outcomes: Array<[string, string]> = [];
      for (const [label, columns] of missingOne) {
        await bare.query('drop table if exists pilot.drill_home_safe_marks');
        await bare.query(`create table pilot.drill_home_safe_marks (${columns.join(', ')})`);
        const refusal = await applyMigrationTransaction(bare, sql).then(() => 'accepted', (error: Error) => error.message);
        outcomes.push([label, refusal]);
      }
      expect(outcomes).toEqual(missingOne.map(([label]) => [label, 'DRILL_HOME_SAFE_MARKS_NOT_READY']));
      // The table the migration itself would create is accepted: the cases above
      // fail on what they miss, not on something else.
      await bare.query('drop table pilot.drill_home_safe_marks');
      await bare.query(`create table pilot.drill_home_safe_marks (${Object.values(column).join(', ')})`);
      await applyMigrationTransaction(bare, sql);
    } finally {
      await bare.end();
    }
  });
});

describe('setDrillHomeSafe and readReferenceHomeSafe (real database)', () => {
  test('marks the gym\'s adopted drill on its lineage, reads it back, is idempotent, and clears', async () => {
    const { gym, referenceId, drillId } = await gymRunning('mark');
    expect(await readReferenceHomeSafe(gym, referenceId)).toBe(false);

    expect(await setDrillHomeSafe({ organizationId: gym, drillId, homeSafe: true })).toEqual({ drill_id: drillId, home_safe: true, changed: true });
    // The lineage of a v1 row is its own drill id (the versioning trigger).
    expect(await marksOf(gym)).toEqual([drillId]);
    expect(await readReferenceHomeSafe(gym, referenceId)).toBe(true);

    // A resend of the same value writes nothing and says so (no audit row).
    expect(await setDrillHomeSafe({ organizationId: gym, drillId, homeSafe: true })).toEqual({ drill_id: drillId, home_safe: true, changed: false });
    expect(await marksOf(gym)).toEqual([drillId]);

    expect(await setDrillHomeSafe({ organizationId: gym, drillId, homeSafe: false })).toEqual({ drill_id: drillId, home_safe: false, changed: true });
    expect(await marksOf(gym)).toEqual([]);
    expect(await readReferenceHomeSafe(gym, referenceId)).toBe(false);
    expect(await setDrillHomeSafe({ organizationId: gym, drillId, homeSafe: false })).toEqual({ drill_id: drillId, home_safe: false, changed: false });
    expect(await marksOf(gym)).toEqual([]);
  });

  test('reads null for a reference the gym has no drill for: there is nothing to mark', async () => {
    const gym = await newGym('unadopted');
    await insertReference(gym, 'ref-jab', 'Jab return');
    expect(await readReferenceHomeSafe(gym, 'ref-jab')).toBeNull();
  });

  test('refuses a drill the gym wrote itself and stores nothing', async () => {
    const gym = await newGym('authored');
    await insertOperationalDrill(gym, { drillId: 'own-drill', name: 'Own drill', referenceDrillId: null });

    const error = await expectRejection(setDrillHomeSafe({ organizationId: gym, drillId: 'own-drill', homeSafe: true }));

    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).message).toBe(HOME_SAFE_NEEDS_LIBRARY_DRILL);
    expect((error as ConflictError).code).toBe('HOME_SAFE_NEEDS_LIBRARY_DRILL');
    expect(await marksOf(gym)).toEqual([]);
  });

  test('one gym at a time: another gym\'s drill id is not found, and the same ids in two gyms are two marks', async () => {
    const { gym: gymA, referenceId, drillId } = await gymRunning('isolation-a');
    const gymB = await newGym('isolation-b');

    // Gym B holds no drill by that id: not found, and no row written anywhere.
    const before = await allMarks();
    const error = await expectRejection(setDrillHomeSafe({ organizationId: gymB, drillId, homeSafe: true }));
    expect(error).toBeInstanceOf(NotFoundError);
    expect(await allMarks()).toEqual(before);

    // Gym B now holds the very same reference id, drill id and lineage id.
    await insertReference(gymB, referenceId, 'Jab return');
    await insertOperationalDrill(gymB, { drillId, name: 'Jab return', referenceDrillId: referenceId });

    await setDrillHomeSafe({ organizationId: gymA, drillId, homeSafe: true });
    expect(await readReferenceHomeSafe(gymA, referenceId)).toBe(true);
    expect(await readReferenceHomeSafe(gymB, referenceId)).toBe(false);
    expect(await marksOf(gymB)).toEqual([]);

    await setDrillHomeSafe({ organizationId: gymB, drillId, homeSafe: true });
    await setDrillHomeSafe({ organizationId: gymA, drillId, homeSafe: false });
    expect(await readReferenceHomeSafe(gymA, referenceId)).toBe(false);
    expect(await readReferenceHomeSafe(gymB, referenceId)).toBe(true);
    expect(await marksOf(gymA)).toEqual([]);
    expect(await marksOf(gymB)).toEqual([drillId]);
  });

  test('stays with the gym\'s drill through a refinement and a reinstate (Q1 = A)', async () => {
    const { gym, referenceId, drillId } = await gymRunning('versions');
    await setDrillHomeSafe({ organizationId: gym, drillId, homeSafe: true });

    await refine(gym, drillId, 'jab-v2');
    expect(await readReferenceHomeSafe(gym, referenceId)).toBe(true);

    const { drill: reinstated } = await reinstateDrillVersion({
      organizationId: gym,
      drillId,
      actorAccountId: 'coach-1',
      actorRole: 'coach',
    });
    expect(reinstated.version).toBe(3);
    expect(reinstated.active).toBe(true);
    expect(await readReferenceHomeSafe(gym, referenceId)).toBe(true);
    // Still one mark, on the lineage, and the newest version clears it.
    expect(await marksOf(gym)).toEqual([drillId]);
    await setDrillHomeSafe({ organizationId: gym, drillId: reinstated.drill_id, homeSafe: false });
    expect(await readReferenceHomeSafe(gym, referenceId)).toBe(false);
    // Marked again from the newest version, whose id is not the lineage id: the
    // row is still the lineage's, so every version of the gym's drill reads it.
    await setDrillHomeSafe({ organizationId: gym, drillId: reinstated.drill_id, homeSafe: true });
    expect(await marksOf(gym)).toEqual([drillId]);
    expect(await readReferenceHomeSafe(gym, referenceId)).toBe(true);
  });

  test('stays with the gym\'s drill through "Update to newer version" (D1), read from either reference version', async () => {
    const { gym, referenceId, drillId } = await gymRunning('update-in-place');
    // A library revision the way the content import writes one
    // (referenceDrillVersions.pg.test.ts, revise): the head is stamped
    // superseded first, then the next version joins its lineage.
    await client.query(
      `update pilot.drill_library set superseded_at = now() where organization_id = $1 and drill_id = $2`,
      [gym, referenceId],
    );
    await insertReference(gym, 'ref-jab-v2', 'Jab return', referenceId);
    await setDrillHomeSafe({ organizationId: gym, drillId, homeSafe: true });
    // No drill of this gym pins the newer version yet: nothing to mark there.
    expect(await readReferenceHomeSafe(gym, 'ref-jab-v2')).toBeNull();

    const { drill: updated } = await updateDrillToReferenceVersion({
      organizationId: gym,
      drillId,
      referenceDrillId: 'ref-jab-v2',
      content: { name: 'Jab return', category: 'footwork', focus: 'Jab return focus.', cues: [], difficulty: 'intermediate' },
      actorAccountId: 'coach-1',
      actorRole: 'coach',
    });

    expect(updated.reference_drill_id).toBe('ref-jab-v2');
    expect(await readReferenceHomeSafe(gym, 'ref-jab-v2')).toBe(true);
    expect(await readReferenceHomeSafe(gym, referenceId)).toBe(true);
    expect(await marksOf(gym)).toEqual([drillId]);
  });
});

/** The athlete projection's keys, and no others (OD-2026-10-08-008 D9). */
const PROJECTION_KEYS = ['contact_level', 'cues', 'drill_id', 'execution', 'name', 'purpose', 'requires_coach_authorization', 'setup'];

async function homeList(organizationId: string): Promise<string[]> {
  return (await listAthleteDrillLibrary(organizationId, { homeSafeOnly: true })).map((drill) => drill.drill_id);
}

describe('the parent home list: listAthleteDrillLibrary(org, { homeSafeOnly: true }) (real database)', () => {
  test('returns only the marked drills the gym runs, in the athlete projection, and the full list is unchanged', async () => {
    const { gym, referenceId, drillId } = await gymRunning('home-list');
    await insertReference(gym, 'ref-slip', 'Slip line');
    const slip = await promoteReferenceDrill({
      organizationId: gym, referenceDrillId: 'ref-slip', name: 'Slip line', category: 'footwork', focus: 'Slip focus.',
    });
    await insertOperationalDrill(gym, { drillId: 'own-drill', name: 'Own drill', referenceDrillId: null });
    await client.query(
      `insert into pilot.drill_cues (organization_id, cue_id, drill_id, cue_text, cue_family, focus_type)
       values ($1, 'cue-jab', $2, 'Hand home first', 'guard', 'external'),
              ($1, 'cue-slip', 'ref-slip', 'Eyes up', 'defence', 'external')`,
      [gym, referenceId],
    );

    expect(await homeList(gym)).toEqual([]);
    await setDrillHomeSafe({ organizationId: gym, drillId, homeSafe: true });

    const list = await listAthleteDrillLibrary(gym, { homeSafeOnly: true });
    expect(list.map((drill) => drill.drill_id)).toEqual([referenceId]);
    expect(Object.keys(list[0]!).sort()).toEqual(PROJECTION_KEYS);
    expect(list[0]!.cues).toEqual(['Hand home first']);

    // Without the option the list is the gym's whole adopted set, as before.
    expect((await listAthleteDrillLibrary(gym)).map((drill) => drill.drill_id)).toEqual([referenceId, 'ref-slip']);

    // Marking the second adds it; clearing the first takes it off.
    await setDrillHomeSafe({ organizationId: gym, drillId: slip.drill_id, homeSafe: true });
    expect(await homeList(gym)).toEqual([referenceId, 'ref-slip']);
    await setDrillHomeSafe({ organizationId: gym, drillId, homeSafe: false });
    expect(await homeList(gym)).toEqual(['ref-slip']);
  });

  test('a retired drill leaves the list while its mark is kept, and comes back on restore', async () => {
    const { gym, referenceId, drillId } = await gymRunning('home-retired');
    await setDrillHomeSafe({ organizationId: gym, drillId, homeSafe: true });

    await client.query(`update pilot.drills set active = false where organization_id = $1 and drill_id = $2`, [gym, drillId]);
    expect(await homeList(gym)).toEqual([]);
    expect(await marksOf(gym)).toEqual([drillId]);

    await client.query(`update pilot.drills set active = true where organization_id = $1 and drill_id = $2`, [gym, drillId]);
    expect(await homeList(gym)).toEqual([referenceId]);
  });

  test('stays on the list through a new version of the gym\'s drill', async () => {
    const { gym, referenceId, drillId } = await gymRunning('home-versions');
    await setDrillHomeSafe({ organizationId: gym, drillId, homeSafe: true });

    await refine(gym, drillId, 'jab-v2');

    expect(await homeList(gym)).toEqual([referenceId]);
  });

  test('after "Update to newer version" (D1) the list shows the version the gym now runs', async () => {
    const { gym, referenceId, drillId } = await gymRunning('home-update-in-place');
    await setDrillHomeSafe({ organizationId: gym, drillId, homeSafe: true });
    await client.query(
      `update pilot.drill_library set superseded_at = now() where organization_id = $1 and drill_id = $2`,
      [gym, referenceId],
    );
    await insertReference(gym, 'ref-jab-v2', 'Jab return', referenceId);
    // A newer library version alone changes nothing: the gym still runs v1.
    expect(await homeList(gym)).toEqual([referenceId]);

    await updateDrillToReferenceVersion({
      organizationId: gym,
      drillId,
      referenceDrillId: 'ref-jab-v2',
      content: { name: 'Jab return', category: 'footwork', focus: 'Jab return focus.', cues: [], difficulty: 'intermediate' },
      actorAccountId: 'coach-1',
      actorRole: 'coach',
    });

    expect(await homeList(gym)).toEqual(['ref-jab-v2']);
  });

  test('one gym at a time: the same ids marked in one gym put nothing on the other\'s list', async () => {
    const { gym: gymA, referenceId, drillId } = await gymRunning('home-isolation-a');
    const gymB = await newGym('home-isolation-b');
    await insertReference(gymB, referenceId, 'Jab return');
    await insertOperationalDrill(gymB, { drillId, name: 'Jab return', referenceDrillId: referenceId });

    await setDrillHomeSafe({ organizationId: gymA, drillId, homeSafe: true });
    expect(await homeList(gymA)).toEqual([referenceId]);
    expect(await homeList(gymB)).toEqual([]);

    await setDrillHomeSafe({ organizationId: gymA, drillId, homeSafe: false });
    await setDrillHomeSafe({ organizationId: gymB, drillId, homeSafe: true });
    expect(await homeList(gymA)).toEqual([]);
    expect(await homeList(gymB)).toEqual([referenceId]);
  });
});
