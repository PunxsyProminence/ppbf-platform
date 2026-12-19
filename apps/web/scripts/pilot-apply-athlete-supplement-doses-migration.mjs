import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// // Applies the athlete supplement doses migration (lane NUTRI-2, N2-3b: pilot.athlete_supplement_dose_amounts, the amount an athlete typed for a supplement
// use, and pilot.athlete_supplement_dose_ranges, the range a coach sets for one athlete and one Long Road row) inside one transaction. The operator names the host and database they believe they are pointing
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
    (select count(*) = 11 from pg_attribute where attrelid = to_regclass('pilot.athlete_supplement_dose_amounts') and attnum > 0 and not attisdropped) as t0_column_set_ready,
    ${columnIs('pilot.athlete_supplement_dose_amounts', 'organization_id', 'text', true)} as t0_organization_id_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_amounts', 'dose_id', 'text', true)} as t0_dose_id_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_amounts', 'athlete_id', 'text', true)} as t0_athlete_id_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_amounts', 'use_id', 'text', true)} as t0_use_id_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_amounts', 'amount', 'numeric(9,3)', true)} as t0_amount_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_amounts', 'unit', 'text', true)} as t0_unit_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_amounts', 'per', 'text', true)} as t0_per_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_amounts', 'split', 'boolean', true)} as t0_split_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_amounts', 'supersedes_dose_id', 'text', false)} as t0_supersedes_dose_id_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_amounts', 'created_by_account_id', 'text', true)} as t0_created_by_account_id_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_amounts', 'created_at', 'timestamp with time zone', true)} as t0_created_at_column_ready,
    ${constraintIs('pilot.athlete_supplement_dose_amounts', 'pilot_athlete_supplement_dose_amounts_pk', 'p',
      "PRIMARY KEY (organization_id, dose_id)")} as t0_pk_ready,
    ${constraintIs('pilot.athlete_supplement_dose_amounts', 'pilot_athlete_supplement_dose_amounts_use_dose_key', 'u',
      "UNIQUE (organization_id, athlete_id, use_id, dose_id)")} as t0_use_dose_key_ready,
    ${constraintIs('pilot.athlete_supplement_dose_amounts', 'pilot_athlete_supplement_dose_amounts_athlete_fk', 'f',
      "FOREIGN KEY (organization_id, athlete_id) REFERENCES pilot.athletes(organization_id, athlete_id) ON DELETE CASCADE")} as t0_athlete_fk_ready,
    ${constraintIs('pilot.athlete_supplement_dose_amounts', 'pilot_athlete_supplement_dose_amounts_use_fk', 'f',
      "FOREIGN KEY (organization_id, athlete_id, use_id) REFERENCES pilot.athlete_supplement_uses(organization_id, athlete_id, use_id) ON DELETE CASCADE")} as t0_use_fk_ready,
    ${constraintIs('pilot.athlete_supplement_dose_amounts', 'pilot_athlete_supplement_dose_amounts_supersedes_fk', 'f',
      "FOREIGN KEY (organization_id, athlete_id, use_id, supersedes_dose_id) REFERENCES pilot.athlete_supplement_dose_amounts(organization_id, athlete_id, use_id, dose_id)")} as t0_supersedes_fk_ready,
    ${constraintIs('pilot.athlete_supplement_dose_amounts', 'pilot_athlete_supplement_dose_amounts_not_self_check', 'c',
      "CHECK (((supersedes_dose_id IS NULL) OR (supersedes_dose_id <> dose_id)))")} as t0_not_self_check_ready,
    ${constraintIs('pilot.athlete_supplement_dose_amounts', 'pilot_athlete_supplement_dose_amounts_amount_check', 'c',
      "CHECK (((amount >= (0)::numeric) AND (amount <= (100000)::numeric)))")} as t0_amount_check_ready,
    ${constraintIs('pilot.athlete_supplement_dose_amounts', 'pilot_athlete_supplement_dose_amounts_unit_check', 'c',
      "CHECK ((unit = ANY (ARRAY['g'::text, 'mg'::text, 'mmol'::text, 'g_per_kg'::text, 'mg_per_kg'::text])))")} as t0_unit_check_ready,
    ${constraintIs('pilot.athlete_supplement_dose_amounts', 'pilot_athlete_supplement_dose_amounts_per_check', 'c',
      "CHECK ((per = ANY (ARRAY['dose'::text, 'day'::text])))")} as t0_per_check_ready,
    (select count(*) = 9 from pg_constraint where conrelid = to_regclass('pilot.athlete_supplement_dose_amounts') and contype in ('p', 'u', 'f', 'c', 'x', 't')) as t0_constraint_set_ready,
    ${indexIs('pilot.athlete_supplement_dose_amounts', 'idx_athlete_supplement_dose_amounts_successor', true, ['organization_id', 'supersedes_dose_id'], "(supersedes_dose_id IS NOT NULL)")} as t0_idx_athlete_supplement_dose_amounts_successor_ready,
    ${indexIs('pilot.athlete_supplement_dose_amounts', 'idx_athlete_supplement_dose_amounts_use_root', true, ['organization_id', 'athlete_id', 'use_id'], "(supersedes_dose_id IS NULL)")} as t0_idx_athlete_supplement_dose_amounts_use_root_ready,
    ${indexIs('pilot.athlete_supplement_dose_amounts', 'idx_athlete_supplement_dose_amounts_athlete', false, ['organization_id', 'athlete_id', 'use_id'], null)} as t0_idx_athlete_supplement_dose_amounts_athlete_ready,
    (select count(*) = 13 from pg_attribute where attrelid = to_regclass('pilot.athlete_supplement_dose_ranges') and attnum > 0 and not attisdropped) as t1_column_set_ready,
    ${columnIs('pilot.athlete_supplement_dose_ranges', 'organization_id', 'text', true)} as t1_organization_id_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_ranges', 'range_id', 'text', true)} as t1_range_id_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_ranges', 'athlete_id', 'text', true)} as t1_athlete_id_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_ranges', 'long_road_pick', 'text', true)} as t1_long_road_pick_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_ranges', 'range_low', 'numeric(9,3)', false)} as t1_range_low_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_ranges', 'range_high', 'numeric(9,3)', false)} as t1_range_high_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_ranges', 'unit', 'text', false)} as t1_unit_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_ranges', 'per', 'text', false)} as t1_per_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_ranges', 'reason', 'text', true)} as t1_reason_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_ranges', 'set_by_account_id', 'text', true)} as t1_set_by_account_id_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_ranges', 'set_by_role', 'text', true)} as t1_set_by_role_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_ranges', 'set_at', 'timestamp with time zone', true)} as t1_set_at_column_ready,
    ${columnIs('pilot.athlete_supplement_dose_ranges', 'range_seq', 'bigint', true, true)} as t1_range_seq_column_ready,
    ${constraintIs('pilot.athlete_supplement_dose_ranges', 'pilot_athlete_supplement_dose_ranges_pk', 'p',
      "PRIMARY KEY (organization_id, range_id)")} as t1_pk_ready,
    ${constraintIs('pilot.athlete_supplement_dose_ranges', 'pilot_athlete_supplement_dose_ranges_athlete_fk', 'f',
      "FOREIGN KEY (organization_id, athlete_id) REFERENCES pilot.athletes(organization_id, athlete_id) ON DELETE CASCADE")} as t1_athlete_fk_ready,
    ${constraintIs('pilot.athlete_supplement_dose_ranges', 'pilot_athlete_supplement_dose_ranges_pick_check', 'c',
      "CHECK (((char_length(btrim(long_road_pick)) >= 1) AND (char_length(long_road_pick) <= 120)))")} as t1_pick_check_ready,
    ${constraintIs('pilot.athlete_supplement_dose_ranges', 'pilot_athlete_supplement_dose_ranges_range_check', 'c',
      "CHECK ((((range_low IS NULL) = (range_high IS NULL)) AND ((range_low IS NULL) OR ((range_low >= (0)::numeric) AND (range_high <= (100000)::numeric) AND (range_low <= range_high)))))")} as t1_range_check_ready,
    ${constraintIs('pilot.athlete_supplement_dose_ranges', 'pilot_athlete_supplement_dose_ranges_unit_check', 'c',
      "CHECK ((((unit IS NULL) = (range_low IS NULL)) AND ((unit IS NULL) OR (unit = ANY (ARRAY['g'::text, 'mg'::text, 'mmol'::text, 'g_per_kg'::text, 'mg_per_kg'::text])))))")} as t1_unit_check_ready,
    ${constraintIs('pilot.athlete_supplement_dose_ranges', 'pilot_athlete_supplement_dose_ranges_per_check', 'c',
      "CHECK ((((per IS NULL) = (range_low IS NULL)) AND ((per IS NULL) OR (per = ANY (ARRAY['dose'::text, 'day'::text])))))")} as t1_per_check_ready,
    ${constraintIs('pilot.athlete_supplement_dose_ranges', 'pilot_athlete_supplement_dose_ranges_reason_check', 'c',
      "CHECK (((char_length(btrim(reason)) >= 1) AND (char_length(reason) <= 500)))")} as t1_reason_check_ready,
    ${constraintIs('pilot.athlete_supplement_dose_ranges', 'pilot_athlete_supplement_dose_ranges_role_check', 'c',
      "CHECK ((set_by_role = ANY (ARRAY['coach'::text, 'organization_admin'::text, 'admin'::text])))")} as t1_role_check_ready,
    (select count(*) = 8 from pg_constraint where conrelid = to_regclass('pilot.athlete_supplement_dose_ranges') and contype in ('p', 'u', 'f', 'c', 'x', 't')) as t1_constraint_set_ready,
    ${indexIs('pilot.athlete_supplement_dose_ranges', 'idx_athlete_supplement_dose_ranges_seq', false, ['organization_id', 'athlete_id', 'long_road_pick', 'range_seq desc'], null)} as t1_idx_athlete_supplement_dose_ranges_seq_ready,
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
      throw new Error(`ATHLETE_SUPPLEMENT_DOSES_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_athlete_supplement_doses_migration.sql',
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
  console.log(`Applied athlete supplement doses migration: ${migrationPath}`);
  console.log('PILOT ATHLETE SUPPLEMENT DOSES MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT ATHLETE SUPPLEMENT DOSES MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
