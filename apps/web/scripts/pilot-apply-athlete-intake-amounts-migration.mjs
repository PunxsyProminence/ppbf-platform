import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// // Applies the athlete intake amounts migration (lane NUTRI-2, N2-3a: pilot.athlete_intake_amounts, an athlete's own numbers for one gym day:
// calories, protein, carbohydrate, fat and fluid, kept apart from the words in the NUTRI-1 intake words table (PR 6b)) inside one transaction. The operator names the host and database they believe they are pointing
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
    (select count(*) = 12 from pg_attribute where attrelid = to_regclass('pilot.athlete_intake_amounts') and attnum > 0 and not attisdropped) as t0_column_set_ready,
    ${columnIs('pilot.athlete_intake_amounts', 'organization_id', 'text', true)} as t0_organization_id_column_ready,
    ${columnIs('pilot.athlete_intake_amounts', 'amount_id', 'text', true)} as t0_amount_id_column_ready,
    ${columnIs('pilot.athlete_intake_amounts', 'athlete_id', 'text', true)} as t0_athlete_id_column_ready,
    ${columnIs('pilot.athlete_intake_amounts', 'logged_on', 'date', true)} as t0_logged_on_column_ready,
    ${columnIs('pilot.athlete_intake_amounts', 'energy_kcal', 'integer', false)} as t0_energy_kcal_column_ready,
    ${columnIs('pilot.athlete_intake_amounts', 'protein_g', 'numeric(6,1)', false)} as t0_protein_g_column_ready,
    ${columnIs('pilot.athlete_intake_amounts', 'carbohydrate_g', 'numeric(6,1)', false)} as t0_carbohydrate_g_column_ready,
    ${columnIs('pilot.athlete_intake_amounts', 'fat_g', 'numeric(6,1)', false)} as t0_fat_g_column_ready,
    ${columnIs('pilot.athlete_intake_amounts', 'fluid_ml', 'integer', false)} as t0_fluid_ml_column_ready,
    ${columnIs('pilot.athlete_intake_amounts', 'supersedes_amount_id', 'text', false)} as t0_supersedes_amount_id_column_ready,
    ${columnIs('pilot.athlete_intake_amounts', 'created_by_account_id', 'text', true)} as t0_created_by_account_id_column_ready,
    ${columnIs('pilot.athlete_intake_amounts', 'created_at', 'timestamp with time zone', true)} as t0_created_at_column_ready,
    ${constraintIs('pilot.athlete_intake_amounts', 'pilot_athlete_intake_amounts_pk', 'p',
      "PRIMARY KEY (organization_id, amount_id)")} as t0_pk_ready,
    ${constraintIs('pilot.athlete_intake_amounts', 'pilot_athlete_intake_amounts_athlete_day_key', 'u',
      "UNIQUE (organization_id, athlete_id, logged_on, amount_id)")} as t0_athlete_day_key_ready,
    ${constraintIs('pilot.athlete_intake_amounts', 'pilot_athlete_intake_amounts_athlete_fk', 'f',
      "FOREIGN KEY (organization_id, athlete_id) REFERENCES pilot.athletes(organization_id, athlete_id) ON DELETE CASCADE")} as t0_athlete_fk_ready,
    ${constraintIs('pilot.athlete_intake_amounts', 'pilot_athlete_intake_amounts_supersedes_fk', 'f',
      "FOREIGN KEY (organization_id, athlete_id, logged_on, supersedes_amount_id) REFERENCES pilot.athlete_intake_amounts(organization_id, athlete_id, logged_on, amount_id)")} as t0_supersedes_fk_ready,
    ${constraintIs('pilot.athlete_intake_amounts', 'pilot_athlete_intake_amounts_not_self_check', 'c',
      "CHECK (((supersedes_amount_id IS NULL) OR (supersedes_amount_id <> amount_id)))")} as t0_not_self_check_ready,
    ${constraintIs('pilot.athlete_intake_amounts', 'pilot_athlete_intake_amounts_energy_check', 'c',
      "CHECK (((energy_kcal IS NULL) OR ((energy_kcal >= 0) AND (energy_kcal <= 20000))))")} as t0_energy_check_ready,
    ${constraintIs('pilot.athlete_intake_amounts', 'pilot_athlete_intake_amounts_protein_check', 'c',
      "CHECK (((protein_g IS NULL) OR ((protein_g >= (0)::numeric) AND (protein_g <= (2000)::numeric))))")} as t0_protein_check_ready,
    ${constraintIs('pilot.athlete_intake_amounts', 'pilot_athlete_intake_amounts_carbohydrate_check', 'c',
      "CHECK (((carbohydrate_g IS NULL) OR ((carbohydrate_g >= (0)::numeric) AND (carbohydrate_g <= (2000)::numeric))))")} as t0_carbohydrate_check_ready,
    ${constraintIs('pilot.athlete_intake_amounts', 'pilot_athlete_intake_amounts_fat_check', 'c',
      "CHECK (((fat_g IS NULL) OR ((fat_g >= (0)::numeric) AND (fat_g <= (2000)::numeric))))")} as t0_fat_check_ready,
    ${constraintIs('pilot.athlete_intake_amounts', 'pilot_athlete_intake_amounts_fluid_check', 'c',
      "CHECK (((fluid_ml IS NULL) OR ((fluid_ml >= 0) AND (fluid_ml <= 20000))))")} as t0_fluid_check_ready,
    (select count(*) = 10 from pg_constraint where conrelid = to_regclass('pilot.athlete_intake_amounts') and contype in ('p', 'u', 'f', 'c', 'x', 't')) as t0_constraint_set_ready,
    ${indexIs('pilot.athlete_intake_amounts', 'idx_athlete_intake_amounts_successor', true, ['organization_id', 'supersedes_amount_id'], "(supersedes_amount_id IS NOT NULL)")} as t0_idx_athlete_intake_amounts_successor_ready,
    ${indexIs('pilot.athlete_intake_amounts', 'idx_athlete_intake_amounts_day_root', true, ['organization_id', 'athlete_id', 'logged_on'], "(supersedes_amount_id IS NULL)")} as t0_idx_athlete_intake_amounts_day_root_ready,
    ${indexIs('pilot.athlete_intake_amounts', 'idx_athlete_intake_amounts_athlete', false, ['organization_id', 'athlete_id', 'logged_on'], null)} as t0_idx_athlete_intake_amounts_athlete_ready,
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
      throw new Error(`ATHLETE_INTAKE_AMOUNTS_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_athlete_intake_amounts_migration.sql',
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
  console.log(`Applied athlete intake amounts migration: ${migrationPath}`);
  console.log('PILOT ATHLETE INTAKE AMOUNTS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT ATHLETE INTAKE AMOUNTS MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
