// Workout templates "not set" (lane NOTSET, PR-1; Jason 2026-12-04: "let get this in Workout
// templates showing "not set" for length and difficulty"): the workout_template_not_set migration
// lets pilot.workout_templates.difficulty and .duration_minutes be NULL, drops the 'intermediate'
// default from difficulty, and rewrites the two checks as "is null or ..." under their existing
// names. What needs a real database to prove:
//
// BEFORE AND AFTER. The "before" database is the base schema plus every migration that comes ahead
// of this one in the workflow's `all` order, applied the way applyFullSchema applies them, so it
// is the schema production has until this migration runs. There a NULL is refused and a template
// sent without a difficulty gets 'intermediate'. After the migration (through its runner) a NULL is
// stored for either, a template sent without a difficulty has none, every row that existed before
// keeps every value (the 'intermediate' it got from the old default included), the allowed values
// are unchanged ('expert', 0 and 181 refused; the four levels, 1 and 180 taken), session_type and
// intent still refuse NULL, and nothing else on the table changes.
//
// RE-RUN. A re-run through the runner changes nothing, and the file run again takes no lock on any
// pilot table (every release re-runs the `all` list); workout-templates-v2 and
// workout-template-details re-run after it through their own runners and change nothing, each
// compared right after it runs. A NOT NULL or default put back is taken off again.
//
// REFUSALS. A same-named check that is not the old one is kept, not overwritten, and the runner's
// readiness refuses it, names it and rolls everything back; so does a check that allows NULL but a
// wider set. Readiness refuses each part on its own: a column still NOT NULL or with a default, and
// a check added NOT VALID. A lock held on the table stops the first apply after 10 seconds with
// nothing changed; the migration refuses a database without the templates table or before
// workout-template-details.
//
// Spins up the same disposable, local-only embedded Postgres the other pg suites use. It NEVER
// connects to production or staging.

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

jest.setTimeout(300_000);

const PG_USER = 'postgres';
const PG_PASSWORD = 'postgres';
const DATA_DIR = path.join(os.tmpdir(), `ppbf-workout-template-not-set-pg-test-${Date.now()}`);
const WEB_DIR = path.resolve(__dirname, '../../..');
const SERVER_SCRIPT_PATH = path.join(WEB_DIR, 'scripts/test-embedded-pg-server.mjs');
const INFRA_DIR = path.resolve(WEB_DIR, '../../infra/azure');
const FULL_SCHEMA_HELPER_PATH = path.join(WEB_DIR, 'scripts/lib/full-schema.mjs');
const RUNNER_PATH = path.join(WEB_DIR, 'scripts/pilot-apply-workout-template-not-set-migration.mjs');
const V2_RUNNER_PATH = path.join(WEB_DIR, 'scripts/pilot-apply-workout-templates-v2-migration.mjs');
const DETAILS_RUNNER_PATH = path.join(WEB_DIR, 'scripts/pilot-apply-workout-template-details-migration.mjs');
const MIGRATION_FILE = 'pilot_slice_postgres_workout_template_not_set_migration.sql';
const V2_FILE = 'pilot_slice_postgres_workout_templates_v2_migration.sql';
const DETAILS_FILE = 'pilot_slice_postgres_workout_template_details_migration.sql';
const NOT_READY = 'WORKOUT_TEMPLATE_NOT_SET_NOT_READY';

const DIFFICULTY_CHECK = 'pilot_workout_templates_difficulty_check';
const DURATION_CHECK = 'workout_templates_duration_minutes_check';
/** What the migrations ahead of this one leave (workout_templates_v2 :105-108, workout_template_details :73-82). */
const OLD_DIFFICULTY_DEF = "CHECK ((difficulty = ANY (ARRAY['beginner'::text, 'intermediate'::text, 'advanced'::text, 'elite'::text])))";
const OLD_DURATION_DEF = 'CHECK (((duration_minutes >= 1) AND (duration_minutes <= 180)))';
const NEW_DIFFICULTY_DEF =
  "CHECK (((difficulty IS NULL) OR (difficulty = ANY (ARRAY['beginner'::text, 'intermediate'::text, 'advanced'::text, 'elite'::text]))))";
const NEW_DURATION_DEF = 'CHECK (((duration_minutes IS NULL) OR ((duration_minutes >= 1) AND (duration_minutes <= 180))))';

const BEFORE_TEMPLATE_DB = 'wtnotset_before_template';
const FULL_TEMPLATE_DB = 'wtnotset_full_template';
const GYM = 'gym-wtnotset';

type Apply = (client: Client, sql: string) => Promise<void>;

let PG_PORT: number;
let serverProcess: ChildProcessByStdio<null, Readable, Readable>;
let applyRunner: Apply;
let applyV2Runner: Apply;
let applyDetailsRunner: Apply;
let migrationSql: string;
let fullOrder: string[];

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

async function adminQuery(statements: string[]): Promise<void> {
  const admin = new Client({ connectionString: connectionStringFor('postgres') });
  await admin.connect();
  try {
    for (const statement of statements) await admin.query(statement);
  } finally {
    await admin.end();
  }
}

async function connect(database: string): Promise<Client> {
  const client = new Client({ connectionString: connectionStringFor(database) });
  await client.connect();
  return client;
}

/** A database copied from one of the two templates, or an empty one. */
async function freshDatabase(name: string, from: 'before' | 'full' | 'empty'): Promise<Client> {
  const template = from === 'before' ? ` template ${BEFORE_TEMPLATE_DB}` : from === 'full' ? ` template ${FULL_TEMPLATE_DB}` : '';
  await adminQuery([`drop database if exists ${name} with (force)`, `create database ${name}${template}`]);
  return connect(name);
}

async function readSql(file: string): Promise<string> {
  return fs.readFile(path.join(INFRA_DIR, file), 'utf8');
}

let nextTemplate = 0;

/** Inserts one template; `undefined` leaves a column out of the insert, `null` sends NULL. */
async function insertTemplate(
  client: Client,
  values: { difficulty?: string | null; duration?: number | null; sessionType?: string | null; intent?: string | null } = {},
): Promise<string> {
  nextTemplate += 1;
  const templateId = `wtp_notset_${String(nextTemplate).padStart(4, '0')}`;
  const columns = ['organization_id', 'template_id', 'lineage_id', 'name', 'session_type', 'intent', 'duration_minutes'];
  const params: unknown[] = [
    GYM,
    templateId,
    templateId,
    `Template ${templateId}`,
    values.sessionType === undefined ? 'technical' : values.sessionType,
    values.intent === undefined ? 'An existing template' : values.intent,
    values.duration === undefined ? 60 : values.duration,
  ];
  if (values.difficulty !== undefined) {
    columns.push('difficulty');
    params.push(values.difficulty);
  }
  await client.query(
    `insert into pilot.workout_templates (${columns.join(', ')}) values (${columns.map((_, index) => `$${index + 1}`).join(', ')})`,
    params,
  );
  return templateId;
}

async function storedTemplate(client: Client, templateId: string): Promise<{ difficulty: string | null; duration_minutes: number | null }> {
  const result = await client.query(
    'select difficulty, duration_minutes from pilot.workout_templates where organization_id = $1 and template_id = $2',
    [GYM, templateId],
  );
  return result.rows[0];
}

async function dbRefusal(promise: Promise<unknown>): Promise<{ code?: string; constraint?: string; column?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as { code?: string; constraint?: string; column?: string };
  }
  throw new Error('expected the write to be refused');
}

/** Every catalog fact about the table this migration could touch. */
async function tableShape(client: Client) {
  const columns = await client.query(
    `select attname::text as name, format_type(atttypid, atttypmod) as type, attnotnull as not_null,
            pg_get_expr(d.adbin, d.adrelid) as default_expr, col_description(a.attrelid, a.attnum) as comment
       from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = 'pilot.workout_templates'::regclass and a.attnum > 0 and not a.attisdropped
      order by a.attnum`,
  );
  const constraints = await client.query(
    `select conname::text as name, contype::text as type, convalidated as validated, pg_get_constraintdef(oid) as def
       from pg_constraint where conrelid = 'pilot.workout_templates'::regclass order by conname`,
  );
  const indexes = await client.query(
    `select indexname::text as name, indexdef as def from pg_indexes
      where schemaname = 'pilot' and tablename = 'workout_templates' order by indexname`,
  );
  return { columns: columns.rows, constraints: constraints.rows, indexes: indexes.rows };
}

async function allTemplates(client: Client) {
  return (await client.query('select * from pilot.workout_templates order by organization_id, template_id')).rows;
}

beforeAll(async () => {
  PG_PORT = await findFreePort();
  serverProcess = spawn(process.execPath, [SERVER_SCRIPT_PATH, DATA_DIR, String(PG_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderrOutput = '';
  serverProcess.stderr.on('data', (chunk) => { stderrOutput += chunk.toString(); });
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
  serverProcess.stdout.resume();

  const fullSchema = await nativeDynamicImport(pathToFileURL(FULL_SCHEMA_HELPER_PATH).href);
  const applyFullSchema = fullSchema.applyFullSchema as (c: Client, opts?: { infraDir?: string }) => Promise<{ order: string[] }>;
  const listMigrationFiles = fullSchema.listMigrationFiles as (infraDir?: string) => Promise<string[]>;
  const baseSchemaFile = fullSchema.BASE_SCHEMA_FILE as string;
  applyRunner = (await nativeDynamicImport(pathToFileURL(RUNNER_PATH).href)).applyMigrationTransaction as Apply;
  applyV2Runner = (await nativeDynamicImport(pathToFileURL(V2_RUNNER_PATH).href)).applyMigrationTransaction as Apply;
  applyDetailsRunner = (await nativeDynamicImport(pathToFileURL(DETAILS_RUNNER_PATH).href)).applyMigrationTransaction as Apply;
  migrationSql = await readSql(MIGRATION_FILE);

  // The full schema, this migration included, in `all` order.
  await adminQuery([`drop database if exists ${FULL_TEMPLATE_DB} with (force)`, `create database ${FULL_TEMPLATE_DB}`]);
  const full = await connect(FULL_TEMPLATE_DB);
  try {
    fullOrder = (await applyFullSchema(full, { infraDir: INFRA_DIR })).order;
    await full.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [GYM]);
  } finally {
    await full.end();
  }

  // Everything ahead of this migration in `all` order, each in its own transaction as
  // applyFullSchema applies it: the schema production has until this migration runs.
  const files = await listMigrationFiles(INFRA_DIR);
  const position = files.indexOf(MIGRATION_FILE);
  if (position < 0) throw new Error(`${MIGRATION_FILE} is not in the \`all\` list`);
  await adminQuery([`drop database if exists ${BEFORE_TEMPLATE_DB} with (force)`, `create database ${BEFORE_TEMPLATE_DB}`]);
  const before = await connect(BEFORE_TEMPLATE_DB);
  try {
    await before.query(await readSql(baseSchemaFile));
    for (const file of files.slice(0, position)) {
      await before.query('BEGIN');
      try {
        await before.query(await readSql(file));
        await before.query('COMMIT');
      } catch (error) {
        await before.query('ROLLBACK').catch(() => {});
        throw new Error(`building the before database stopped at ${file}: ${(error as Error).message}`);
      }
    }
    await before.query(`insert into pilot.organizations (organization_id, organization_name, status) values ($1, $1, 'active')`, [GYM]);
  } finally {
    await before.end();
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
  await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
});

describe('the workout_template_not_set migration', () => {
  it('runs in `all` order after workout-template-details, and the before database has the old rules', async () => {
    const at = (file: string) => fullOrder.findIndex((entry) => path.basename(entry) === file);
    expect(at(MIGRATION_FILE)).toBeGreaterThan(at(DETAILS_FILE));
    expect(at(DETAILS_FILE)).toBeGreaterThan(at(V2_FILE));

    const client = await freshDatabase('wtnotset_before_rules', 'before');
    try {
      const shape = await tableShape(client);
      const column = (name: string) => shape.columns.find((row) => row.name === name);
      expect(column('difficulty')).toMatchObject({ type: 'text', not_null: true, default_expr: "'intermediate'::text" });
      expect(column('duration_minutes')).toMatchObject({ type: 'integer', not_null: true, default_expr: null });
      const def = (name: string) => shape.constraints.find((row) => row.name === name)?.def;
      expect(def(DIFFICULTY_CHECK)).toBe(OLD_DIFFICULTY_DEF);
      expect(def(DURATION_CHECK)).toBe(OLD_DURATION_DEF);

      expect(await dbRefusal(insertTemplate(client, { difficulty: null }))).toMatchObject({ code: '23502', column: 'difficulty' });
      expect(await dbRefusal(insertTemplate(client, { duration: null }))).toMatchObject({ code: '23502', column: 'duration_minutes' });
      const sentWithout = await insertTemplate(client);
      expect(await storedTemplate(client, sentWithout)).toEqual({ difficulty: 'intermediate', duration_minutes: 60 });
    } finally {
      await client.end();
    }
  });

  it('after it, either may be not set; every row that existed keeps every value; nothing else changes', async () => {
    const client = await freshDatabase('wtnotset_after', 'before');
    try {
      const fromDefault = await insertTemplate(client);
      for (const difficulty of ['beginner', 'intermediate', 'advanced', 'elite']) {
        await insertTemplate(client, { difficulty, duration: difficulty === 'elite' ? 180 : 1 });
      }
      const rowsBefore = await allTemplates(client);
      const shapeBefore = await tableShape(client);

      await applyRunner(client, migrationSql);

      // No row was updated, backfilled or deleted; the 'intermediate' from the old default stays.
      expect(await allTemplates(client)).toEqual(rowsBefore);
      expect(await storedTemplate(client, fromDefault)).toEqual({ difficulty: 'intermediate', duration_minutes: 60 });

      // Only the two columns' NOT NULL, the default, the two checks and the two comments changed.
      const shapeAfter = await tableShape(client);
      const changedColumns = shapeAfter.columns.filter((row, index) => JSON.stringify(row) !== JSON.stringify(shapeBefore.columns[index]));
      expect(changedColumns.map((row) => row.name)).toEqual(['difficulty', 'duration_minutes']);
      expect(changedColumns[0]).toMatchObject({ type: 'text', not_null: false, default_expr: null });
      expect(changedColumns[0].comment).toMatch(/NULL means not set/);
      expect(changedColumns[1]).toMatchObject({ type: 'integer', not_null: false, default_expr: null });
      expect(changedColumns[1].comment).toMatch(/NULL means not set/);
      // Postgres 18 also lists each NOT NULL in pg_constraint (contype 'n'); those for the two
      // columns go with the NOT NULL itself, read above from pg_attribute on any version.
      const changed = new Set([DIFFICULTY_CHECK, DURATION_CHECK, 'NOT NULL difficulty', 'NOT NULL duration_minutes']);
      const others = (shape: typeof shapeAfter) => shape.constraints.filter((row) => !changed.has(row.name) && !changed.has(row.def));
      expect(others(shapeAfter)).toEqual(others(shapeBefore));
      expect(shapeAfter.indexes).toEqual(shapeBefore.indexes);
      const def = (name: string) => shapeAfter.constraints.find((row) => row.name === name);
      expect(def(DIFFICULTY_CHECK)).toEqual({ name: DIFFICULTY_CHECK, type: 'c', validated: true, def: NEW_DIFFICULTY_DEF });
      expect(def(DURATION_CHECK)).toEqual({ name: DURATION_CHECK, type: 'c', validated: true, def: NEW_DURATION_DEF });

      // Not set is stored for either, and for both.
      const noDifficulty = await insertTemplate(client, { difficulty: null });
      expect(await storedTemplate(client, noDifficulty)).toEqual({ difficulty: null, duration_minutes: 60 });
      const noLength = await insertTemplate(client, { difficulty: 'advanced', duration: null });
      expect(await storedTemplate(client, noLength)).toEqual({ difficulty: 'advanced', duration_minutes: null });
      const neither = await insertTemplate(client, { difficulty: null, duration: null });
      expect(await storedTemplate(client, neither)).toEqual({ difficulty: null, duration_minutes: null });
      // A template sent without a difficulty has none: it is not "intermediate".
      const sentWithout = await insertTemplate(client);
      expect(await storedTemplate(client, sentWithout)).toEqual({ difficulty: null, duration_minutes: 60 });

      // The allowed values are unchanged.
      expect(await dbRefusal(insertTemplate(client, { difficulty: 'expert' }))).toMatchObject({ code: '23514', constraint: DIFFICULTY_CHECK });
      expect(await dbRefusal(insertTemplate(client, { difficulty: '' }))).toMatchObject({ code: '23514', constraint: DIFFICULTY_CHECK });
      expect(await dbRefusal(insertTemplate(client, { duration: 0 }))).toMatchObject({ code: '23514', constraint: DURATION_CHECK });
      expect(await dbRefusal(insertTemplate(client, { duration: 181 }))).toMatchObject({ code: '23514', constraint: DURATION_CHECK });
      // session_type and intent stay required.
      expect(await dbRefusal(insertTemplate(client, { sessionType: null }))).toMatchObject({ code: '23502', column: 'session_type' });
      expect(await dbRefusal(insertTemplate(client, { intent: null }))).toMatchObject({ code: '23502', column: 'intent' });
    } finally {
      await client.end();
    }
  });

  it('a template set to not set can be set again, and set back to not set', async () => {
    const client = await freshDatabase('wtnotset_update', 'full');
    try {
      const templateId = await insertTemplate(client, { difficulty: 'beginner', duration: 45 });
      await client.query(
        'update pilot.workout_templates set difficulty = null, duration_minutes = null where organization_id = $1 and template_id = $2',
        [GYM, templateId],
      );
      expect(await storedTemplate(client, templateId)).toEqual({ difficulty: null, duration_minutes: null });
      await client.query(
        "update pilot.workout_templates set difficulty = 'elite', duration_minutes = 90 where organization_id = $1 and template_id = $2",
        [GYM, templateId],
      );
      expect(await storedTemplate(client, templateId)).toEqual({ difficulty: 'elite', duration_minutes: 90 });
    } finally {
      await client.end();
    }
  });

  it('a re-run through its runner changes nothing, and the older template migrations re-run after it change nothing', async () => {
    const client = await freshDatabase('wtnotset_rerun', 'full');
    try {
      await insertTemplate(client, { difficulty: null, duration: null });
      await insertTemplate(client, { difficulty: 'elite', duration: 120 });
      const rowsBefore = await allTemplates(client);
      const shapeBefore = await tableShape(client);

      // Compared after every step, so a later step cannot undo what an earlier one changed.
      const steps: Array<[string, () => Promise<void>]> = [
        ['this runner', () => applyRunner(client, migrationSql)],
        ['this runner again', () => applyRunner(client, migrationSql)],
        ['workout-templates-v2', async () => applyV2Runner(client, await readSql(V2_FILE))],
        ['workout-template-details', async () => applyDetailsRunner(client, await readSql(DETAILS_FILE))],
        ['this runner after them', () => applyRunner(client, migrationSql)],
      ];
      for (const [label, step] of steps) {
        await step();
        expect({ label, shape: await tableShape(client) }).toEqual({ label, shape: shapeBefore });
        expect({ label, rows: await allTemplates(client) }).toEqual({ label, rows: rowsBefore });
      }
    } finally {
      await client.end();
    }
  });

  it('the file run again takes no lock on any pilot table, and the lock timeout does not outlive a committed apply', async () => {
    const client = await freshDatabase('wtnotset_rerun_locks', 'full');
    try {
      // Every release re-runs the `all` list, so a re-run must not queue behind anything.
      await client.query('BEGIN');
      try {
        await client.query(migrationSql);
        const held = await client.query(
          `select c.relname::text, l.mode from pg_locks l join pg_class c on c.oid = l.relation
            where l.pid = pg_backend_pid() and c.relnamespace = 'pilot'::regnamespace
            order by 1, 2`,
        );
        expect(held.rows).toEqual([]);
      } finally {
        await client.query('ROLLBACK');
      }
      await applyRunner(client, migrationSql);
      expect((await client.query('show lock_timeout')).rows[0].lock_timeout).toBe('0');
    } finally {
      await client.end();
    }
  });

  it('a NOT NULL or default put back on difficulty or length is taken off again by a re-run', async () => {
    const client = await freshDatabase('wtnotset_repair', 'full');
    try {
      const shapeBefore = await tableShape(client);
      await client.query(`alter table pilot.workout_templates
        alter column difficulty set not null, alter column difficulty set default 'beginner',
        alter column duration_minutes set not null, alter column duration_minutes set default 60`);
      await applyRunner(client, migrationSql);
      expect(await tableShape(client)).toEqual(shapeBefore);
    } finally {
      await client.end();
    }
  });

  it.each([
    ['difficulty_wider', DIFFICULTY_CHECK, "check (difficulty in ('beginner','intermediate','advanced','elite','expert'))", 'difficulty_check_ready'],
    ['difficulty_null_wider', DIFFICULTY_CHECK, "check (difficulty is null or difficulty in ('beginner','intermediate','advanced','elite','expert'))", 'difficulty_check_ready'],
    ['duration_wider', DURATION_CHECK, 'check (duration_minutes between 1 and 240)', 'duration_check_ready'],
    ['duration_null_wider', DURATION_CHECK, 'check (duration_minutes is null or duration_minutes between 1 and 240)', 'duration_check_ready'],
  ])('a same-named check that is not the old one (%s) is kept, refused by the runner, and rolled back', async (label, name, other, ready) => {
    const client = await freshDatabase(`wtnotset_refuse_${label}`, 'before');
    try {
      await client.query(`alter table pilot.workout_templates drop constraint ${name}, add constraint ${name} ${other}`);
      const shapeBefore = await tableShape(client);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: ${ready}`);
      // Rolled back: difficulty is still NOT NULL with its default; the other check is still there.
      expect(await tableShape(client)).toEqual(shapeBefore);
    } finally {
      await client.end();
    }
  });

  it('readiness refuses each part on its own: a column still NOT NULL or with a default, a check added NOT VALID', async () => {
    // `select 1` in place of the migration: readiness reads the database as it is.
    const before = await freshDatabase('wtnotset_ready_before', 'before');
    try {
      await expect(applyRunner(before, 'select 1')).rejects.toThrow(
        `${NOT_READY}: difficulty_column_ready, duration_column_ready, difficulty_check_ready, duration_check_ready`,
      );
    } finally {
      await before.end();
    }

    const cases: Array<[string, string, string]> = [
      ['difficulty_default', "alter table pilot.workout_templates alter column difficulty set default 'intermediate'", 'difficulty_column_ready'],
      ['difficulty_not_null', 'alter table pilot.workout_templates alter column difficulty set not null', 'difficulty_column_ready'],
      ['duration_default', 'alter table pilot.workout_templates alter column duration_minutes set default 60', 'duration_column_ready'],
      ['duration_not_null', 'alter table pilot.workout_templates alter column duration_minutes set not null', 'duration_column_ready'],
      [
        'difficulty_not_valid',
        `alter table pilot.workout_templates drop constraint ${DIFFICULTY_CHECK}, add constraint ${DIFFICULTY_CHECK}
           check (difficulty is null or difficulty in ('beginner','intermediate','advanced','elite')) not valid`,
        'difficulty_check_ready',
      ],
      [
        'duration_not_valid',
        `alter table pilot.workout_templates drop constraint ${DURATION_CHECK}, add constraint ${DURATION_CHECK}
           check (duration_minutes is null or duration_minutes between 1 and 180) not valid`,
        'duration_check_ready',
      ],
    ];
    // A check added NOT VALID is stored with " NOT VALID" at the end of its text, so the full-text
    // comparison refuses it as well as `convalidated` does (probed on Postgres 18.4).
    for (const [label, change, ready] of cases) {
      const client = await freshDatabase(`wtnotset_ready_${label}`, 'full');
      try {
        await client.query(change);
        await expect(applyRunner(client, 'select 1')).rejects.toThrow(`${NOT_READY}: ${ready}`);
      } finally {
        await client.end();
      }
    }
  });

  it('a lock held on the templates table stops the first apply after 10 seconds, with nothing changed', async () => {
    const client = await freshDatabase('wtnotset_locktimeout', 'before');
    const holder = await connect('wtnotset_locktimeout');
    try {
      const shapeBefore = await tableShape(client);
      await holder.query('begin');
      // A plain read holds ACCESS SHARE until it commits; dropping NOT NULL needs ACCESS EXCLUSIVE.
      await holder.query('select count(*) from pilot.workout_templates');

      const started = Date.now();
      await expect(applyRunner(client, migrationSql)).rejects.toMatchObject({ code: '55P03' });
      const waited = Date.now() - started;
      // Bounded by the runner's set local lock_timeout = '10s', not by the holder.
      expect(waited).toBeGreaterThanOrEqual(9_000);
      expect(waited).toBeLessThan(15_000);

      await holder.query('rollback');
      expect(await tableShape(client)).toEqual(shapeBefore);
      expect((await client.query('show lock_timeout')).rows[0].lock_timeout).toBe('0');
    } finally {
      await holder.end().catch(() => {});
      await client.end();
    }
  });

  it('refuses a database without the templates table, or before workout-template-details', async () => {
    const empty = await freshDatabase('wtnotset_empty', 'empty');
    try {
      await expect(applyRunner(empty, migrationSql)).rejects.toThrow(`${NOT_READY}: pilot.workout_templates does not exist`);
    } finally {
      await empty.end();
    }

    const client = await freshDatabase('wtnotset_no_details', 'before');
    try {
      // The schema as workout-templates-v2 left it, before workout-template-details added `details`.
      await client.query('alter table pilot.workout_templates drop column details');
      const shapeBefore = await tableShape(client);
      await expect(applyRunner(client, migrationSql)).rejects.toThrow(`${NOT_READY}: pilot.workout_templates has no details column`);
      expect(await tableShape(client)).toEqual(shapeBefore);
    } finally {
      await client.end();
    }
  });
});
