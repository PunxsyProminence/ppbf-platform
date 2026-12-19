import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// // Applies the athlete nutrition targets migration (lane NUTRI-2, N2-1: pilot.athlete_nutrition_targets, pilot.athlete_meal_plans and
// pilot.athlete_sleep_targets, the coach-set targets, meal plans and sleep targets) inside one transaction. The operator names the host and database they believe they are pointing
// at (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before connecting.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

// A constraint by name ON its own table, of this kind, validated, compared to the exact text PostgreSQL prints for
// this migration's own definition (runs of whitespace collapsed). A same-named constraint that admits more, keys
// other columns or cascades differently fails.
function constraintIs(table, name, contype, definition) {
  return `exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('${table}')
         and c.contype = '${contype}' and c.convalidated
         and c.conname = '${name}'
         and regexp_replace(pg_get_constraintdef(c.oid), '[[:space:]]+', ' ', 'g')
           = '${definition.replace(/'/g, "''")}'
    )`;
}

// A column of exactly this type and nullability, with no default and the type's own collation; an identity column (the
// one-order column of an append-only table) must be GENERATED ALWAYS AS IDENTITY, not a plain bigint.
function columnIs(table, column, type, notNull, identity = false) {
  return `exists (
      select 1 from pg_attribute a
       where a.attrelid = to_regclass('${table}')
         and a.attname = '${column}' and a.attnum > 0 and not a.attisdropped
         and format_type(a.atttypid, a.atttypmod) = '${type}'
         and a.attnotnull = ${notNull ? 'true' : 'false'} and not a.atthasdef
         and a.attidentity = ${identity ? "'a'" : "''"}
         and a.attcollation = (select t.typcollation from pg_type t where t.oid = a.atttypid)
    )`;
}

// An index by name on its table: a plain btree over exactly these columns in this order, every column ascending
// with nulls last unless listed as descending, unique or not, valid, not on expressions, and partial only with
// exactly the predicate given. A column written 'name desc' must be descending.
function indexIs(table, name, unique, columns, predicate) {
  const names = columns.map((column) => column.replace(/ desc$/, ''));
  const descending = columns.map((column) => (/ desc$/.test(column) ? 3 : 0));
  return `exists (
      select 1 from pg_index i
        join pg_class c on c.oid = i.indexrelid
       where c.relname = '${name}' and c.relnamespace = to_regnamespace('pilot')
         and i.indrelid = to_regclass('${table}')
         and i.indisunique = ${unique ? 'true' : 'false'} and i.indisvalid
         and ${predicate === null ? 'i.indpred is null' : `regexp_replace(pg_get_expr(i.indpred, i.indrelid), '[[:space:]]+', ' ', 'g') = '${predicate.replace(/'/g, "''")}'`}
         and i.indexprs is null
         and c.relam = (select am.oid from pg_am am where am.amname = 'btree')
         and array(select o.flag from unnest(i.indoption::int2[]) with ordinality o(flag, n) order by o.n) = array[${descending.join(', ')}]::int2[]
         and array(select a.attname::text from unnest(i.indkey) with ordinality k(attnum, n)
                     join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
                    order by k.n)
           = array[${names.map((column) => `'${column}'`).join(', ')}]::text[]
    )`;
}

// Readiness asserts the result, not the attempt. Each name says which object failed.

const READINESS_QUERY = `
  select
    (select count(*) = 13 from pg_attribute where attrelid = to_regclass('pilot.athlete_nutrition_targets') and attnum > 0 and not attisdropped) as athlete_nutrition_targets_column_set_ready,
    ${columnIs('pilot.athlete_nutrition_targets', 'organization_id', 'text', true)} as athlete_nutrition_targets_organization_id_column_ready,
    ${columnIs('pilot.athlete_nutrition_targets', 'target_id', 'text', true)} as athlete_nutrition_targets_target_id_column_ready,
    ${columnIs('pilot.athlete_nutrition_targets', 'athlete_id', 'text', true)} as athlete_nutrition_targets_athlete_id_column_ready,
    ${columnIs('pilot.athlete_nutrition_targets', 'kind', 'text', true)} as athlete_nutrition_targets_kind_column_ready,
    ${columnIs('pilot.athlete_nutrition_targets', 'value_min', 'numeric(9,3)', false)} as athlete_nutrition_targets_value_min_column_ready,
    ${columnIs('pilot.athlete_nutrition_targets', 'value_max', 'numeric(9,3)', false)} as athlete_nutrition_targets_value_max_column_ready,
    ${columnIs('pilot.athlete_nutrition_targets', 'method', 'text', true)} as athlete_nutrition_targets_method_column_ready,
    ${columnIs('pilot.athlete_nutrition_targets', 'source_key', 'text', true)} as athlete_nutrition_targets_source_key_column_ready,
    ${columnIs('pilot.athlete_nutrition_targets', 'reason', 'text', false)} as athlete_nutrition_targets_reason_column_ready,
    ${columnIs('pilot.athlete_nutrition_targets', 'set_by_account_id', 'text', true)} as athlete_nutrition_targets_set_by_account_id_column_ready,
    ${columnIs('pilot.athlete_nutrition_targets', 'set_by_role', 'text', true)} as athlete_nutrition_targets_set_by_role_column_ready,
    ${columnIs('pilot.athlete_nutrition_targets', 'set_at', 'timestamp with time zone', true)} as athlete_nutrition_targets_set_at_column_ready,
    ${columnIs('pilot.athlete_nutrition_targets', 'target_seq', 'bigint', true, true)} as athlete_nutrition_targets_target_seq_column_ready,
    ${constraintIs('pilot.athlete_nutrition_targets', 'pilot_athlete_nutrition_targets_pk', 'p',
      "PRIMARY KEY (organization_id, target_id)")} as athlete_nutrition_targets_pilot_athlete_nutrition_targets_pk_ready,
    ${constraintIs('pilot.athlete_nutrition_targets', 'pilot_athlete_nutrition_targets_athlete_fk', 'f',
      "FOREIGN KEY (organization_id, athlete_id) REFERENCES pilot.athletes(organization_id, athlete_id) ON DELETE CASCADE")} as athlete_nutrition_targets_pilot_athlete_nutrition_targets_athlete_fk_ready,
    ${constraintIs('pilot.athlete_nutrition_targets', 'pilot_athlete_nutrition_targets_kind_check', 'c',
      "CHECK ((kind = ANY (ARRAY['energy_kcal_day'::text, 'protein_g_kg_day'::text, 'carbohydrate_g_kg_day'::text, 'fat_g_kg_day'::text, 'fluid_ml_day'::text])))")} as athlete_nutrition_targets_pilot_athlete_nutrition_targets_kind_check_ready,
    ${constraintIs('pilot.athlete_nutrition_targets', 'pilot_athlete_nutrition_targets_method_check', 'c',
      "CHECK ((method = ANY (ARRAY['coach_entered'::text, 'equation_helper'::text])))")} as athlete_nutrition_targets_pilot_athlete_nutrition_targets_method_check_ready,
    ${constraintIs('pilot.athlete_nutrition_targets', 'pilot_athlete_nutrition_targets_source_key_check', 'c',
      "CHECK (((char_length(btrim(source_key)) >= 1) AND (char_length(source_key) <= 80)))")} as athlete_nutrition_targets_pilot_athlete_nutrition_targets_source_key_check_ready,
    ${constraintIs('pilot.athlete_nutrition_targets', 'pilot_athlete_nutrition_targets_reason_check', 'c',
      "CHECK (((reason IS NULL) OR (char_length(reason) <= 500)))")} as athlete_nutrition_targets_pilot_athlete_nutrition_targets_reason_check_ready,
    ${constraintIs('pilot.athlete_nutrition_targets', 'pilot_athlete_nutrition_targets_values_check', 'c',
      "CHECK ((((value_min IS NULL) OR ((value_min >= (0)::numeric) AND (value_min <= ( CASE WHEN (kind = ANY (ARRAY['energy_kcal_day'::text, 'fluid_ml_day'::text])) THEN 20000 ELSE 50 END)::numeric))) AND ((value_max IS NULL) OR ((value_max >= (0)::numeric) AND (value_max <= ( CASE WHEN (kind = ANY (ARRAY['energy_kcal_day'::text, 'fluid_ml_day'::text])) THEN 20000 ELSE 50 END)::numeric))) AND ((value_min IS NULL) OR (value_max IS NULL) OR (value_min <= value_max))))")} as athlete_nutrition_targets_pilot_athlete_nutrition_targets_values_check_ready,
    ${constraintIs('pilot.athlete_nutrition_targets', 'pilot_athlete_nutrition_targets_role_check', 'c',
      "CHECK ((set_by_role = ANY (ARRAY['coach'::text, 'organization_admin'::text, 'admin'::text])))")} as athlete_nutrition_targets_pilot_athlete_nutrition_targets_role_check_ready,
    (select count(*) = 8 from pg_constraint where conrelid = to_regclass('pilot.athlete_nutrition_targets') and contype in ('p', 'u', 'f', 'c', 'x', 't')) as athlete_nutrition_targets_constraint_set_ready,
    ${indexIs('pilot.athlete_nutrition_targets', 'idx_athlete_nutrition_targets_athlete_kind_seq', false, ['organization_id', 'athlete_id', 'kind', 'target_seq desc'], null)} as athlete_nutrition_targets_idx_athlete_nutrition_targets_athlete_kind_seq_ready,
    (select count(*) = 10 from pg_attribute where attrelid = to_regclass('pilot.athlete_meal_plans') and attnum > 0 and not attisdropped) as athlete_meal_plans_column_set_ready,
    ${columnIs('pilot.athlete_meal_plans', 'organization_id', 'text', true)} as athlete_meal_plans_organization_id_column_ready,
    ${columnIs('pilot.athlete_meal_plans', 'plan_id', 'text', true)} as athlete_meal_plans_plan_id_column_ready,
    ${columnIs('pilot.athlete_meal_plans', 'athlete_id', 'text', true)} as athlete_meal_plans_athlete_id_column_ready,
    ${columnIs('pilot.athlete_meal_plans', 'plan_text', 'text', false)} as athlete_meal_plans_plan_text_column_ready,
    ${columnIs('pilot.athlete_meal_plans', 'starts_on', 'date', true)} as athlete_meal_plans_starts_on_column_ready,
    ${columnIs('pilot.athlete_meal_plans', 'ends_on', 'date', false)} as athlete_meal_plans_ends_on_column_ready,
    ${columnIs('pilot.athlete_meal_plans', 'set_by_account_id', 'text', true)} as athlete_meal_plans_set_by_account_id_column_ready,
    ${columnIs('pilot.athlete_meal_plans', 'set_by_role', 'text', true)} as athlete_meal_plans_set_by_role_column_ready,
    ${columnIs('pilot.athlete_meal_plans', 'set_at', 'timestamp with time zone', true)} as athlete_meal_plans_set_at_column_ready,
    ${columnIs('pilot.athlete_meal_plans', 'plan_seq', 'bigint', true, true)} as athlete_meal_plans_plan_seq_column_ready,
    ${constraintIs('pilot.athlete_meal_plans', 'pilot_athlete_meal_plans_pk', 'p',
      "PRIMARY KEY (organization_id, plan_id)")} as athlete_meal_plans_pilot_athlete_meal_plans_pk_ready,
    ${constraintIs('pilot.athlete_meal_plans', 'pilot_athlete_meal_plans_athlete_fk', 'f',
      "FOREIGN KEY (organization_id, athlete_id) REFERENCES pilot.athletes(organization_id, athlete_id) ON DELETE CASCADE")} as athlete_meal_plans_pilot_athlete_meal_plans_athlete_fk_ready,
    ${constraintIs('pilot.athlete_meal_plans', 'pilot_athlete_meal_plans_text_check', 'c',
      "CHECK (((plan_text IS NULL) OR ((char_length(btrim(plan_text)) >= 1) AND (char_length(plan_text) <= 4000))))")} as athlete_meal_plans_pilot_athlete_meal_plans_text_check_ready,
    ${constraintIs('pilot.athlete_meal_plans', 'pilot_athlete_meal_plans_dates_check', 'c',
      "CHECK (((ends_on IS NULL) OR (ends_on >= starts_on)))")} as athlete_meal_plans_pilot_athlete_meal_plans_dates_check_ready,
    ${constraintIs('pilot.athlete_meal_plans', 'pilot_athlete_meal_plans_role_check', 'c',
      "CHECK ((set_by_role = ANY (ARRAY['coach'::text, 'organization_admin'::text, 'admin'::text])))")} as athlete_meal_plans_pilot_athlete_meal_plans_role_check_ready,
    (select count(*) = 5 from pg_constraint where conrelid = to_regclass('pilot.athlete_meal_plans') and contype in ('p', 'u', 'f', 'c', 'x', 't')) as athlete_meal_plans_constraint_set_ready,
    ${indexIs('pilot.athlete_meal_plans', 'idx_athlete_meal_plans_athlete_seq', false, ['organization_id', 'athlete_id', 'plan_seq desc'], null)} as athlete_meal_plans_idx_athlete_meal_plans_athlete_seq_ready,
    (select count(*) = 11 from pg_attribute where attrelid = to_regclass('pilot.athlete_sleep_targets') and attnum > 0 and not attisdropped) as athlete_sleep_targets_column_set_ready,
    ${columnIs('pilot.athlete_sleep_targets', 'organization_id', 'text', true)} as athlete_sleep_targets_organization_id_column_ready,
    ${columnIs('pilot.athlete_sleep_targets', 'target_id', 'text', true)} as athlete_sleep_targets_target_id_column_ready,
    ${columnIs('pilot.athlete_sleep_targets', 'athlete_id', 'text', true)} as athlete_sleep_targets_athlete_id_column_ready,
    ${columnIs('pilot.athlete_sleep_targets', 'min_hours', 'numeric(3,1)', false)} as athlete_sleep_targets_min_hours_column_ready,
    ${columnIs('pilot.athlete_sleep_targets', 'max_hours', 'numeric(3,1)', false)} as athlete_sleep_targets_max_hours_column_ready,
    ${columnIs('pilot.athlete_sleep_targets', 'source_key', 'text', true)} as athlete_sleep_targets_source_key_column_ready,
    ${columnIs('pilot.athlete_sleep_targets', 'reason', 'text', false)} as athlete_sleep_targets_reason_column_ready,
    ${columnIs('pilot.athlete_sleep_targets', 'set_by_account_id', 'text', true)} as athlete_sleep_targets_set_by_account_id_column_ready,
    ${columnIs('pilot.athlete_sleep_targets', 'set_by_role', 'text', true)} as athlete_sleep_targets_set_by_role_column_ready,
    ${columnIs('pilot.athlete_sleep_targets', 'set_at', 'timestamp with time zone', true)} as athlete_sleep_targets_set_at_column_ready,
    ${columnIs('pilot.athlete_sleep_targets', 'target_seq', 'bigint', true, true)} as athlete_sleep_targets_target_seq_column_ready,
    ${constraintIs('pilot.athlete_sleep_targets', 'pilot_athlete_sleep_targets_pk', 'p',
      "PRIMARY KEY (organization_id, target_id)")} as athlete_sleep_targets_pilot_athlete_sleep_targets_pk_ready,
    ${constraintIs('pilot.athlete_sleep_targets', 'pilot_athlete_sleep_targets_athlete_fk', 'f',
      "FOREIGN KEY (organization_id, athlete_id) REFERENCES pilot.athletes(organization_id, athlete_id) ON DELETE CASCADE")} as athlete_sleep_targets_pilot_athlete_sleep_targets_athlete_fk_ready,
    ${constraintIs('pilot.athlete_sleep_targets', 'pilot_athlete_sleep_targets_hours_check', 'c',
      "CHECK ((((min_hours IS NULL) AND (max_hours IS NULL)) OR ((min_hours IS NOT NULL) AND (max_hours IS NOT NULL) AND (min_hours >= (0)::numeric) AND (max_hours <= (24)::numeric) AND (min_hours <= max_hours))))")} as athlete_sleep_targets_pilot_athlete_sleep_targets_hours_check_ready,
    ${constraintIs('pilot.athlete_sleep_targets', 'pilot_athlete_sleep_targets_source_key_check', 'c',
      "CHECK (((char_length(btrim(source_key)) >= 1) AND (char_length(source_key) <= 80)))")} as athlete_sleep_targets_pilot_athlete_sleep_targets_source_key_check_ready,
    ${constraintIs('pilot.athlete_sleep_targets', 'pilot_athlete_sleep_targets_reason_check', 'c',
      "CHECK (((reason IS NULL) OR (char_length(reason) <= 500)))")} as athlete_sleep_targets_pilot_athlete_sleep_targets_reason_check_ready,
    ${constraintIs('pilot.athlete_sleep_targets', 'pilot_athlete_sleep_targets_role_check', 'c',
      "CHECK ((set_by_role = ANY (ARRAY['coach'::text, 'organization_admin'::text, 'admin'::text])))")} as athlete_sleep_targets_pilot_athlete_sleep_targets_role_check_ready,
    (select count(*) = 6 from pg_constraint where conrelid = to_regclass('pilot.athlete_sleep_targets') and contype in ('p', 'u', 'f', 'c', 'x', 't')) as athlete_sleep_targets_constraint_set_ready,
    ${indexIs('pilot.athlete_sleep_targets', 'idx_athlete_sleep_targets_athlete_seq', false, ['organization_id', 'athlete_id', 'target_seq desc'], null)} as athlete_sleep_targets_idx_athlete_sleep_targets_athlete_seq_ready,
    (select count(*) = 1 from pg_constraint where conrelid = to_regclass('pilot.athletes') and contype = 'p' and pg_get_constraintdef(oid) = 'PRIMARY KEY (organization_id, athlete_id)') as athletes_key_intact
`;


export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  try {
    // Adding a foreign key takes a SHARE ROW EXCLUSIVE lock on the table it points at (pilot.athletes), which holds
    // its writes for a moment on the first apply. Rather than queue behind a long transaction, give up and let the
    // operator re-run in a quieter moment. Nothing is half-applied: it is one transaction.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    // pg_get_constraintdef leaves out `pilot.` on a foreign key's target when pilot is on the search_path, as it is
    // on the deployed databases. Read the definitions with only the catalog on the path, so the printed text is the
    // same everywhere. `set local` ends with the transaction.
    await client.query('set local search_path to pg_catalog');
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`ATHLETE_NUTRITION_TARGETS_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_athlete_nutrition_targets_migration.sql',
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
  console.log(`Applied athlete nutrition targets migration: ${migrationPath}`);
  console.log('PILOT ATHLETE NUTRITION TARGETS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT ATHLETE NUTRITION TARGETS MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
