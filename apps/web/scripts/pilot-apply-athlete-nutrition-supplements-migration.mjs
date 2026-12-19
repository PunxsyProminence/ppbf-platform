import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the athlete supplement uses migration (lane NUTRI-1, PR 6a: pilot.athlete_supplement_uses, the
// supplements half of the food and supplements log) inside one transaction. The operator names the host and database they believe
// they are pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const TABLE = 'pilot.athlete_supplement_uses';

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
// environment that gained the table without them would take a second successor, a correction across
// athletes or a dose of any length, so each is asserted on its own.
const READINESS_QUERY = `
  select
    (
      -- Exactly these fourteen columns: nothing more, nothing missing, and none of them numeric
      -- (each is checked below by its exact type).
      select count(*) = 14 from pg_attribute
       where attrelid = to_regclass('${TABLE}') and attnum > 0 and not attisdropped
    ) as column_set_ready,
    ${columnIs('organization_id', 'text', true)} as organization_id_column_ready,
    ${columnIs('use_id', 'text', true)} as use_id_column_ready,
    ${columnIs('athlete_id', 'text', true)} as athlete_id_column_ready,
    ${columnIs('product', 'text', true)} as product_column_ready,
    ${columnIs('batch_number', 'text', false)} as batch_number_column_ready,
    ${columnIs('started_on', 'date', true)} as started_on_column_ready,
    ${columnIs('ended_on', 'date', false)} as ended_on_column_ready,
    ${columnIs('dose_text', 'text', false)} as dose_text_column_ready,
    ${columnIs('timing', 'text', false)} as timing_column_ready,
    ${columnIs('note', 'text', false)} as note_column_ready,
    ${columnIs('long_road_pick', 'text', false)} as long_road_pick_column_ready,
    ${columnIs('supersedes_use_id', 'text', false)} as supersedes_use_id_column_ready,
    ${columnIs('created_by_account_id', 'text', true)} as created_by_account_id_column_ready,
    ${columnIs('created_at', 'timestamp with time zone', true)} as created_at_column_ready,
    ${constraintIs('pilot_athlete_supplement_uses_pk', 'p',
      'PRIMARY KEY (organization_id, use_id)')} as primary_key_ready,
    ${constraintIs('pilot_athlete_supplement_uses_athlete_use_key', 'u',
      'UNIQUE (organization_id, athlete_id, use_id)')} as athlete_use_key_ready,
    ${constraintIs('pilot_athlete_supplement_uses_athlete_fk', 'f',
      'FOREIGN KEY (organization_id, athlete_id) REFERENCES pilot.athletes(organization_id, athlete_id) ON DELETE CASCADE')} as athlete_fk_ready,
    ${constraintIs('pilot_athlete_supplement_uses_supersedes_fk', 'f',
      'FOREIGN KEY (organization_id, athlete_id, supersedes_use_id) REFERENCES pilot.athlete_supplement_uses(organization_id, athlete_id, use_id)')} as supersedes_fk_ready,
    ${constraintIs('pilot_athlete_supplement_uses_product_check', 'c',
      'CHECK (((char_length(btrim(product)) >= 1) AND (char_length(product) <= 120)))')} as product_check_ready,
    ${constraintIs('pilot_athlete_supplement_uses_batch_number_check', 'c',
      'CHECK (((batch_number IS NULL) OR (char_length(batch_number) <= 80)))')} as batch_number_check_ready,
    ${constraintIs('pilot_athlete_supplement_uses_dates_check', 'c',
      'CHECK (((ended_on IS NULL) OR (ended_on >= started_on)))')} as dates_check_ready,
    ${constraintIs('pilot_athlete_supplement_uses_dose_text_check', 'c',
      'CHECK (((dose_text IS NULL) OR (char_length(dose_text) <= 120)))')} as dose_text_check_ready,
    ${constraintIs('pilot_athlete_supplement_uses_timing_check', 'c',
      "CHECK (((timing IS NULL) OR (timing = ANY (ARRAY['before'::text, 'during'::text, 'after'::text, 'other'::text]))))")} as timing_check_ready,
    ${constraintIs('pilot_athlete_supplement_uses_note_check', 'c',
      'CHECK (((note IS NULL) OR (char_length(note) <= 300)))')} as note_check_ready,
    ${constraintIs('pilot_athlete_supplement_uses_long_road_pick_check', 'c',
      'CHECK (((long_road_pick IS NULL) OR (char_length(long_road_pick) <= 120)))')} as long_road_pick_check_ready,
    ${constraintIs('pilot_athlete_supplement_uses_not_self_check', 'c',
      'CHECK (((supersedes_use_id IS NULL) OR (supersedes_use_id <> use_id)))')} as not_self_check_ready,
    (
      -- Only the keys and checks above: no other key, check, exclusion or constraint trigger rides
      -- along. (NOT NULL is asserted per column; PostgreSQL 18 also lists it here as contype 'n'.)
      select count(*) = 12 from pg_constraint
       where conrelid = to_regclass('${TABLE}') and contype in ('p', 'u', 'f', 'c', 'x', 't')
    ) as constraint_set_ready,
    ${indexIs('idx_athlete_supplement_uses_successor', TABLE, true,
      ['organization_id', 'supersedes_use_id'], '(supersedes_use_id IS NOT NULL)')} as successor_index_ready,
    ${indexIs('idx_athlete_supplement_uses_athlete', TABLE, false,
      ['organization_id', 'athlete_id', 'started_on'])} as athlete_index_ready,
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
      throw new Error(`ATHLETE_SUPPLEMENT_USES_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_athlete_nutrition_supplements_migration.sql',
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
  console.log(`Applied athlete supplement uses migration: ${migrationPath}`);
  console.log('PILOT ATHLETE NUTRITION SUPPLEMENTS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT ATHLETE NUTRITION SUPPLEMENTS MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
