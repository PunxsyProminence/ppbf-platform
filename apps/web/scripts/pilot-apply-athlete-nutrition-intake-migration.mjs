import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the athlete intake logs migration (lane NUTRI-1, PR 6b: pilot.athlete_intake_logs, the
// food, fluid and tolerance half of the food and supplements log) inside one transaction. The operator names the host and database they believe
// they are pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const TABLE = 'pilot.athlete_intake_logs';

// A constraint by name ON its own table, of this kind, validated, compared to the exact text
// PostgreSQL prints for this migration's own definition (runs of whitespace collapsed). A same-named
// constraint that admits more, keys other columns or cascades differently fails.
function constraintIs(name, contype, definition) {
  return `exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('${TABLE}')
         and c.contype = '${contype}' and c.convalidated
         and c.conname = '${name}'
         and regexp_replace(pg_get_constraintdef(c.oid), '[[:space:]]+', ' ', 'g')
           = '${definition.replace(/'/g, "''")}'
    )`;
}

// A column of exactly this type and nullability, with no default and the type's own collation: the
// migration invents no value for a row that did not report one, and no time for a row the writer
// did not stamp.
function columnIs(column, type, notNull) {
  return `exists (
      select 1 from pg_attribute a
       where a.attrelid = to_regclass('${TABLE}')
         and a.attname = '${column}' and a.attnum > 0 and not a.attisdropped
         and format_type(a.atttypid, a.atttypmod) = '${type}'
         and a.attnotnull = ${notNull ? 'true' : 'false'} and not a.atthasdef
         and a.attcollation = (select t.typcollation from pg_type t where t.oid = a.atttypid)
    )`;
}

// An index by name on its table: a plain btree over exactly these columns in this order, every
// column ascending with nulls last, unique or not, valid, not on expressions, and partial only with
// exactly the predicate given.
function indexIs(name, table, unique, columns, predicate = null) {
  return `exists (
      select 1 from pg_index i
        join pg_class c on c.oid = i.indexrelid
       where c.relname = '${name}' and c.relnamespace = to_regnamespace('pilot')
         and i.indrelid = to_regclass('${table}')
         and i.indisunique = ${unique ? 'true' : 'false'} and i.indisvalid
         and ${predicate === null ? 'i.indpred is null' : `regexp_replace(pg_get_expr(i.indpred, i.indrelid), '[[:space:]]+', ' ', 'g') = '${predicate.replace(/'/g, "''")}'`}
         and i.indexprs is null
         and c.relam = (select am.oid from pg_am am where am.amname = 'btree')
         and not exists (select 1 from unnest(i.indoption::int2[]) o(flag) where o.flag <> 0)
         and array(select a.attname::text from unnest(i.indkey) with ordinality k(attnum, n)
                     join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
                    order by k.n)
           = array[${columns.map((column) => `'${column}'`).join(', ')}]::text[]
    )`;
}

// Readiness asserts the result, not the attempt. Each name says which object failed. The table is
// created without its keys and checks, which are added in separate guarded statements: an
// environment that gained the table without them would take a second first row for a day, a correction
// across days or athletes, or a note of any length, so each is asserted on its own.
const READINESS_QUERY = `
  select
    (
      -- Exactly these thirteen columns: nothing more, nothing missing (each is checked below by its exact type).
      select count(*) = 13 from pg_attribute
       where attrelid = to_regclass('${TABLE}') and attnum > 0 and not attisdropped
    ) as column_set_ready,
    ${columnIs('organization_id', 'text', true)} as organization_id_column_ready,
    ${columnIs('intake_id', 'text', true)} as intake_id_column_ready,
    ${columnIs('athlete_id', 'text', true)} as athlete_id_column_ready,
    ${columnIs('logged_on', 'date', true)} as logged_on_column_ready,
    ${columnIs('intake_before', 'text', false)} as intake_before_column_ready,
    ${columnIs('intake_during', 'text', false)} as intake_during_column_ready,
    ${columnIs('intake_after', 'text', false)} as intake_after_column_ready,
    ${columnIs('hydration_note', 'text', false)} as hydration_note_column_ready,
    ${columnIs('tolerance_note', 'text', false)} as tolerance_note_column_ready,
    ${columnIs('body_mass_coach_note', 'text', false)} as body_mass_coach_note_column_ready,
    ${columnIs('supersedes_intake_id', 'text', false)} as supersedes_intake_id_column_ready,
    ${columnIs('created_by_account_id', 'text', true)} as created_by_account_id_column_ready,
    ${columnIs('created_at', 'timestamp with time zone', true)} as created_at_column_ready,
    ${constraintIs('pilot_athlete_intake_logs_pk', 'p',
      'PRIMARY KEY (organization_id, intake_id)')} as primary_key_ready,
    ${constraintIs('pilot_athlete_intake_logs_athlete_day_key', 'u',
      'UNIQUE (organization_id, athlete_id, logged_on, intake_id)')} as athlete_day_key_ready,
    ${constraintIs('pilot_athlete_intake_logs_athlete_fk', 'f',
      'FOREIGN KEY (organization_id, athlete_id) REFERENCES pilot.athletes(organization_id, athlete_id) ON DELETE CASCADE')} as athlete_fk_ready,
    ${constraintIs('pilot_athlete_intake_logs_supersedes_fk', 'f',
      'FOREIGN KEY (organization_id, athlete_id, logged_on, supersedes_intake_id) REFERENCES pilot.athlete_intake_logs(organization_id, athlete_id, logged_on, intake_id)')} as supersedes_fk_ready,
    ${constraintIs('pilot_athlete_intake_logs_intake_before_check', 'c',
      'CHECK (((intake_before IS NULL) OR (char_length(intake_before) <= 200)))')} as intake_before_check_ready,
    ${constraintIs('pilot_athlete_intake_logs_intake_during_check', 'c',
      'CHECK (((intake_during IS NULL) OR (char_length(intake_during) <= 200)))')} as intake_during_check_ready,
    ${constraintIs('pilot_athlete_intake_logs_intake_after_check', 'c',
      'CHECK (((intake_after IS NULL) OR (char_length(intake_after) <= 200)))')} as intake_after_check_ready,
    ${constraintIs('pilot_athlete_intake_logs_hydration_note_check', 'c',
      'CHECK (((hydration_note IS NULL) OR (char_length(hydration_note) <= 200)))')} as hydration_note_check_ready,
    ${constraintIs('pilot_athlete_intake_logs_tolerance_note_check', 'c',
      'CHECK (((tolerance_note IS NULL) OR (char_length(tolerance_note) <= 200)))')} as tolerance_note_check_ready,
    ${constraintIs('pilot_athlete_intake_logs_body_mass_coach_note_check', 'c',
      'CHECK (((body_mass_coach_note IS NULL) OR (char_length(body_mass_coach_note) <= 300)))')} as body_mass_coach_note_check_ready,
    ${constraintIs('pilot_athlete_intake_logs_not_self_check', 'c',
      'CHECK (((supersedes_intake_id IS NULL) OR (supersedes_intake_id <> intake_id)))')} as not_self_check_ready,
    (
      -- Only the keys and checks above: no other key, check, exclusion or constraint trigger rides
      -- along. (NOT NULL is asserted per column; PostgreSQL 18 also lists it here as contype 'n'.)
      select count(*) = 11 from pg_constraint
       where conrelid = to_regclass('${TABLE}') and contype in ('p', 'u', 'f', 'c', 'x', 't')
    ) as constraint_set_ready,
    ${indexIs('idx_athlete_intake_logs_successor', TABLE, true,
      ['organization_id', 'supersedes_intake_id'], '(supersedes_intake_id IS NOT NULL)')} as successor_index_ready,
    ${indexIs('idx_athlete_intake_logs_day_root', TABLE, true,
      ['organization_id', 'athlete_id', 'logged_on'], '(supersedes_intake_id IS NULL)')} as day_root_index_ready,
    ${indexIs('idx_athlete_intake_logs_athlete', TABLE, false,
      ['organization_id', 'athlete_id', 'logged_on'])} as athlete_index_ready,
    (
      -- This file must not disturb pilot.athletes' own key, on its own two columns: it is what the
      -- athlete key points at.
      select count(*) = 1 from pg_constraint
       where conrelid = to_regclass('pilot.athletes') and contype = 'p'
         and pg_get_constraintdef(oid) = 'PRIMARY KEY (organization_id, athlete_id)'
    ) as athletes_key_intact
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  try {
    // Adding a foreign key takes a SHARE ROW EXCLUSIVE lock on the table it points at
    // (pilot.athletes), which holds its writes for a moment on the first apply. Rather than queue
    // behind a long transaction, give up and let the operator re-run in a quieter moment. Nothing is
    // half-applied: it is one transaction. A re-run finds every constraint by name and adds none.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    // pg_get_constraintdef leaves out `pilot.` on a foreign key's target when pilot is on the
    // search_path, as it is on the deployed databases. Read the definitions with only the catalog
    // on the path, so the printed text is the same everywhere. `set local` ends with the
    // transaction: the caller's search_path is left as it was.
    await client.query('set local search_path to pg_catalog');
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`ATHLETE_INTAKE_LOGS_NOT_READY: ${missing.join(', ')}`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

export async function run() {
  const connectionString = process.env.AZURE_POSTGRES_CONNECTION_STRING?.trim();
  if (!connectionString) throw new Error('MISSING_AZURE_POSTGRES_CONNECTION_STRING');
  const target = assertDeclaredWriteTargetFromEnv(connectionString);

  const migrationPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../infra/azure/pilot_slice_postgres_athlete_nutrition_intake_migration.sql',
  );
  const sql = await fs.readFile(migrationPath, 'utf8');
  const client = new Client({ connectionString, ssl: sslConfig() });
  await client.connect();
  try {
    await applyMigrationTransaction(client, sql);
  } finally {
    await client.end();
  }

  console.log(`target_hostname: ${target.hostname}`);
  console.log(`target_database: ${target.database}`);
  console.log(`Applied athlete intake logs migration: ${migrationPath}`);
  console.log('PILOT ATHLETE NUTRITION INTAKE MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT ATHLETE NUTRITION INTAKE MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
