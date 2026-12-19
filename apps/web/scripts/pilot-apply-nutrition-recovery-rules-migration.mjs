import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// // Applies the nutrition recovery rule settings migration (lane NUTRI-2, N2-2a: pilot.nutrition_recovery_gym_rule_settings and
// pilot.nutrition_recovery_athlete_rule_settings, the gym defaults and per-athlete overrides of the nutrition and recovery rules) inside one transaction. The operator names the host and database they believe they are pointing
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
    (select count(*) = 13 from pg_attribute where attrelid = to_regclass('pilot.nutrition_recovery_gym_rule_settings') and attnum > 0 and not attisdropped) as t0_column_set_ready,
    ${columnIs('pilot.nutrition_recovery_gym_rule_settings', 'organization_id', 'text', true)} as t0_organization_id_column_ready,
    ${columnIs('pilot.nutrition_recovery_gym_rule_settings', 'setting_id', 'text', true)} as t0_setting_id_column_ready,
    ${columnIs('pilot.nutrition_recovery_gym_rule_settings', 'rule_key', 'text', true)} as t0_rule_key_column_ready,
    ${columnIs('pilot.nutrition_recovery_gym_rule_settings', 'enabled', 'boolean', true)} as t0_enabled_column_ready,
    ${columnIs('pilot.nutrition_recovery_gym_rule_settings', 'threshold', 'numeric(9,3)', false)} as t0_threshold_column_ready,
    ${columnIs('pilot.nutrition_recovery_gym_rule_settings', 'min_days', 'integer', false)} as t0_min_days_column_ready,
    ${columnIs('pilot.nutrition_recovery_gym_rule_settings', 'drafts_hold', 'boolean', true)} as t0_drafts_hold_column_ready,
    ${columnIs('pilot.nutrition_recovery_gym_rule_settings', 'source_key', 'text', true)} as t0_source_key_column_ready,
    ${columnIs('pilot.nutrition_recovery_gym_rule_settings', 'reason', 'text', false)} as t0_reason_column_ready,
    ${columnIs('pilot.nutrition_recovery_gym_rule_settings', 'set_by_account_id', 'text', true)} as t0_set_by_account_id_column_ready,
    ${columnIs('pilot.nutrition_recovery_gym_rule_settings', 'set_by_role', 'text', true)} as t0_set_by_role_column_ready,
    ${columnIs('pilot.nutrition_recovery_gym_rule_settings', 'set_at', 'timestamp with time zone', true)} as t0_set_at_column_ready,
    ${columnIs('pilot.nutrition_recovery_gym_rule_settings', 'setting_seq', 'bigint', true, true)} as t0_setting_seq_column_ready,
    ${constraintIs('pilot.nutrition_recovery_gym_rule_settings', 'pilot_nutrition_recovery_gym_rule_settings_pk', 'p',
      "PRIMARY KEY (organization_id, setting_id)")} as t0_pk_ready,
    ${constraintIs('pilot.nutrition_recovery_gym_rule_settings', 'pilot_nutrition_recovery_gym_rule_settings_org_fk', 'f',
      "FOREIGN KEY (organization_id) REFERENCES pilot.organizations(organization_id) ON DELETE CASCADE")} as t0_org_fk_ready,
    ${constraintIs('pilot.nutrition_recovery_gym_rule_settings', 'pilot_nutrition_recovery_gym_rule_settings_rule_key_check', 'c',
      "CHECK ((rule_key ~ '^[a-z][a-z0-9_]{2,59}$'::text))")} as t0_rule_key_check_ready,
    ${constraintIs('pilot.nutrition_recovery_gym_rule_settings', 'pilot_nutrition_recovery_gym_rule_settings_threshold_check', 'c',
      "CHECK (((threshold IS NULL) OR ((threshold >= (0)::numeric) AND (threshold <= (100000)::numeric))))")} as t0_threshold_check_ready,
    ${constraintIs('pilot.nutrition_recovery_gym_rule_settings', 'pilot_nutrition_recovery_gym_rule_settings_min_days_check', 'c',
      "CHECK (((min_days IS NULL) OR ((min_days >= 1) AND (min_days <= 60))))")} as t0_min_days_check_ready,
    ${constraintIs('pilot.nutrition_recovery_gym_rule_settings', 'pilot_nutrition_recovery_gym_rule_settings_source_key_check', 'c',
      "CHECK (((char_length(btrim(source_key)) >= 1) AND (char_length(source_key) <= 80)))")} as t0_source_key_check_ready,
    ${constraintIs('pilot.nutrition_recovery_gym_rule_settings', 'pilot_nutrition_recovery_gym_rule_settings_reason_check', 'c',
      "CHECK (((reason IS NULL) OR (char_length(reason) <= 500)))")} as t0_reason_check_ready,
    ${constraintIs('pilot.nutrition_recovery_gym_rule_settings', 'pilot_nutrition_recovery_gym_rule_settings_role_check', 'c',
      "CHECK ((set_by_role = ANY (ARRAY['coach'::text, 'organization_admin'::text, 'admin'::text])))")} as t0_role_check_ready,
    (select count(*) = 8 from pg_constraint where conrelid = to_regclass('pilot.nutrition_recovery_gym_rule_settings') and contype in ('p', 'u', 'f', 'c', 'x', 't')) as t0_constraint_set_ready,
    ${indexIs('pilot.nutrition_recovery_gym_rule_settings', 'idx_nutrition_recovery_gym_rule_settings_seq', false, ['organization_id', 'rule_key', 'setting_seq desc'], null)} as t0_idx_nutrition_recovery_gym_rule_settings_seq_ready,
    (select count(*) = 14 from pg_attribute where attrelid = to_regclass('pilot.nutrition_recovery_athlete_rule_settings') and attnum > 0 and not attisdropped) as t1_column_set_ready,
    ${columnIs('pilot.nutrition_recovery_athlete_rule_settings', 'organization_id', 'text', true)} as t1_organization_id_column_ready,
    ${columnIs('pilot.nutrition_recovery_athlete_rule_settings', 'setting_id', 'text', true)} as t1_setting_id_column_ready,
    ${columnIs('pilot.nutrition_recovery_athlete_rule_settings', 'athlete_id', 'text', true)} as t1_athlete_id_column_ready,
    ${columnIs('pilot.nutrition_recovery_athlete_rule_settings', 'rule_key', 'text', true)} as t1_rule_key_column_ready,
    ${columnIs('pilot.nutrition_recovery_athlete_rule_settings', 'enabled', 'boolean', false)} as t1_enabled_column_ready,
    ${columnIs('pilot.nutrition_recovery_athlete_rule_settings', 'threshold', 'numeric(9,3)', false)} as t1_threshold_column_ready,
    ${columnIs('pilot.nutrition_recovery_athlete_rule_settings', 'min_days', 'integer', false)} as t1_min_days_column_ready,
    ${columnIs('pilot.nutrition_recovery_athlete_rule_settings', 'drafts_hold', 'boolean', false)} as t1_drafts_hold_column_ready,
    ${columnIs('pilot.nutrition_recovery_athlete_rule_settings', 'source_key', 'text', true)} as t1_source_key_column_ready,
    ${columnIs('pilot.nutrition_recovery_athlete_rule_settings', 'reason', 'text', false)} as t1_reason_column_ready,
    ${columnIs('pilot.nutrition_recovery_athlete_rule_settings', 'set_by_account_id', 'text', true)} as t1_set_by_account_id_column_ready,
    ${columnIs('pilot.nutrition_recovery_athlete_rule_settings', 'set_by_role', 'text', true)} as t1_set_by_role_column_ready,
    ${columnIs('pilot.nutrition_recovery_athlete_rule_settings', 'set_at', 'timestamp with time zone', true)} as t1_set_at_column_ready,
    ${columnIs('pilot.nutrition_recovery_athlete_rule_settings', 'setting_seq', 'bigint', true, true)} as t1_setting_seq_column_ready,
    ${constraintIs('pilot.nutrition_recovery_athlete_rule_settings', 'pilot_nutrition_recovery_athlete_rule_settings_pk', 'p',
      "PRIMARY KEY (organization_id, setting_id)")} as t1_pk_ready,
    ${constraintIs('pilot.nutrition_recovery_athlete_rule_settings', 'pilot_nutrition_recovery_athlete_rule_settings_org_fk', 'f',
      "FOREIGN KEY (organization_id) REFERENCES pilot.organizations(organization_id) ON DELETE CASCADE")} as t1_org_fk_ready,
    ${constraintIs('pilot.nutrition_recovery_athlete_rule_settings', 'pilot_nutrition_recovery_athlete_rule_settings_athlete_fk', 'f',
      "FOREIGN KEY (organization_id, athlete_id) REFERENCES pilot.athletes(organization_id, athlete_id) ON DELETE CASCADE")} as t1_athlete_fk_ready,
    ${constraintIs('pilot.nutrition_recovery_athlete_rule_settings', 'pilot_nutrition_recovery_athlete_rule_settings_rule_key_check', 'c',
      "CHECK ((rule_key ~ '^[a-z][a-z0-9_]{2,59}$'::text))")} as t1_rule_key_check_ready,
    ${constraintIs('pilot.nutrition_recovery_athlete_rule_settings', 'pilot_nutrition_recovery_athlete_rule_settings_threshold_check', 'c',
      "CHECK (((threshold IS NULL) OR ((threshold >= (0)::numeric) AND (threshold <= (100000)::numeric))))")} as t1_threshold_check_ready,
    ${constraintIs('pilot.nutrition_recovery_athlete_rule_settings', 'pilot_nutrition_recovery_athlete_rule_settings_min_days_check', 'c',
      "CHECK (((min_days IS NULL) OR ((min_days >= 1) AND (min_days <= 60))))")} as t1_min_days_check_ready,
    ${constraintIs('pilot.nutrition_recovery_athlete_rule_settings', 'pilot_nutrition_recovery_athlete_rule_settings_source_key_check', 'c',
      "CHECK (((char_length(btrim(source_key)) >= 1) AND (char_length(source_key) <= 80)))")} as t1_source_key_check_ready,
    ${constraintIs('pilot.nutrition_recovery_athlete_rule_settings', 'pilot_nutrition_recovery_athlete_rule_settings_reason_check', 'c',
      "CHECK (((reason IS NULL) OR (char_length(reason) <= 500)))")} as t1_reason_check_ready,
    ${constraintIs('pilot.nutrition_recovery_athlete_rule_settings', 'pilot_nutrition_recovery_athlete_rule_settings_role_check', 'c',
      "CHECK ((set_by_role = ANY (ARRAY['coach'::text, 'organization_admin'::text, 'admin'::text])))")} as t1_role_check_ready,
    ${constraintIs('pilot.nutrition_recovery_athlete_rule_settings', 'pilot_nutrition_recovery_athlete_rule_settings_inherit_check', 'c',
      "CHECK ((((enabled IS NULL) AND (threshold IS NULL) AND (min_days IS NULL) AND (drafts_hold IS NULL)) OR ((enabled IS NOT NULL) AND (drafts_hold IS NOT NULL))))")} as t1_inherit_check_ready,
    (select count(*) = 10 from pg_constraint where conrelid = to_regclass('pilot.nutrition_recovery_athlete_rule_settings') and contype in ('p', 'u', 'f', 'c', 'x', 't')) as t1_constraint_set_ready,
    ${indexIs('pilot.nutrition_recovery_athlete_rule_settings', 'idx_nutrition_recovery_athlete_rule_settings_seq', false, ['organization_id', 'athlete_id', 'rule_key', 'setting_seq desc'], null)} as t1_idx_nutrition_recovery_athlete_rule_settings_seq_ready,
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
      throw new Error(`NUTRITION_RECOVERY_RULES_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_nutrition_recovery_rules_migration.sql',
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
  console.log(`Applied nutrition recovery rules migration: ${migrationPath}`);
  console.log('PILOT NUTRITION RECOVERY RULES MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT NUTRITION RECOVERY RULES MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
