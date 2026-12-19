import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// // Applies the nutrition recovery alerts migration (lane NUTRI-2, N2-2b: pilot.nutrition_recovery_alerts, pilot.nutrition_recovery_alert_actions and
// pilot.nutrition_recovery_rule_runs, the alerts the rules raise, what a coach did about each, and the log of rule runs) inside one transaction. The operator names the host and database they believe they are pointing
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
    (select count(*) = 13 from pg_attribute where attrelid = to_regclass('pilot.nutrition_recovery_alerts') and attnum > 0 and not attisdropped) as t0_column_set_ready,
    ${columnIs('pilot.nutrition_recovery_alerts', 'organization_id', 'text', true)} as t0_organization_id_column_ready,
    ${columnIs('pilot.nutrition_recovery_alerts', 'alert_id', 'text', true)} as t0_alert_id_column_ready,
    ${columnIs('pilot.nutrition_recovery_alerts', 'athlete_id', 'text', true)} as t0_athlete_id_column_ready,
    ${columnIs('pilot.nutrition_recovery_alerts', 'rule_key', 'text', true)} as t0_rule_key_column_ready,
    ${columnIs('pilot.nutrition_recovery_alerts', 'observed_value', 'numeric(12,3)', true)} as t0_observed_value_column_ready,
    ${columnIs('pilot.nutrition_recovery_alerts', 'threshold_value', 'numeric(12,3)', false)} as t0_threshold_value_column_ready,
    ${columnIs('pilot.nutrition_recovery_alerts', 'unit', 'text', true)} as t0_unit_column_ready,
    ${columnIs('pilot.nutrition_recovery_alerts', 'window_start', 'date', true)} as t0_window_start_column_ready,
    ${columnIs('pilot.nutrition_recovery_alerts', 'window_end', 'date', true)} as t0_window_end_column_ready,
    ${columnIs('pilot.nutrition_recovery_alerts', 'source_key', 'text', true)} as t0_source_key_column_ready,
    ${columnIs('pilot.nutrition_recovery_alerts', 'gym_setting_id', 'text', false)} as t0_gym_setting_id_column_ready,
    ${columnIs('pilot.nutrition_recovery_alerts', 'athlete_setting_id', 'text', false)} as t0_athlete_setting_id_column_ready,
    ${columnIs('pilot.nutrition_recovery_alerts', 'raised_at', 'timestamp with time zone', true)} as t0_raised_at_column_ready,
    ${constraintIs('pilot.nutrition_recovery_alerts', 'pilot_nutrition_recovery_alerts_pk', 'p',
      "PRIMARY KEY (organization_id, alert_id)")} as t0_pk_ready,
    ${constraintIs('pilot.nutrition_recovery_alerts', 'pilot_nutrition_recovery_alerts_athlete_fk', 'f',
      "FOREIGN KEY (organization_id, athlete_id) REFERENCES pilot.athletes(organization_id, athlete_id) ON DELETE CASCADE")} as t0_athlete_fk_ready,
    ${constraintIs('pilot.nutrition_recovery_alerts', 'pilot_nutrition_recovery_alerts_gym_setting_fk', 'f',
      "FOREIGN KEY (organization_id, gym_setting_id) REFERENCES pilot.nutrition_recovery_gym_rule_settings(organization_id, setting_id) DEFERRABLE INITIALLY DEFERRED")} as t0_gym_setting_fk_ready,
    ${constraintIs('pilot.nutrition_recovery_alerts', 'pilot_nutrition_recovery_alerts_athlete_setting_fk', 'f',
      "FOREIGN KEY (organization_id, athlete_setting_id) REFERENCES pilot.nutrition_recovery_athlete_rule_settings(organization_id, setting_id) DEFERRABLE INITIALLY DEFERRED")} as t0_athlete_setting_fk_ready,
    ${constraintIs('pilot.nutrition_recovery_alerts', 'pilot_nutrition_recovery_alerts_rule_key_check', 'c',
      "CHECK ((rule_key ~ '^[a-z][a-z0-9_]{2,59}$'::text))")} as t0_rule_key_check_ready,
    ${constraintIs('pilot.nutrition_recovery_alerts', 'pilot_nutrition_recovery_alerts_values_check', 'c',
      "CHECK ((((observed_value >= ('-999999999'::integer)::numeric) AND (observed_value <= (999999999)::numeric)) AND ((threshold_value IS NULL) OR ((threshold_value >= ('-999999999'::integer)::numeric) AND (threshold_value <= (999999999)::numeric)))))")} as t0_values_check_ready,
    ${constraintIs('pilot.nutrition_recovery_alerts', 'pilot_nutrition_recovery_alerts_unit_check', 'c',
      "CHECK (((char_length(btrim(unit)) >= 1) AND (char_length(unit) <= 40)))")} as t0_unit_check_ready,
    ${constraintIs('pilot.nutrition_recovery_alerts', 'pilot_nutrition_recovery_alerts_window_check', 'c',
      "CHECK ((window_end >= window_start))")} as t0_window_check_ready,
    ${constraintIs('pilot.nutrition_recovery_alerts', 'pilot_nutrition_recovery_alerts_source_key_check', 'c',
      "CHECK (((char_length(btrim(source_key)) >= 1) AND (char_length(source_key) <= 80)))")} as t0_source_key_check_ready,
    ${constraintIs('pilot.nutrition_recovery_alerts', 'pilot_nutrition_recovery_alerts_one_setting_check', 'c',
      "CHECK (((gym_setting_id IS NULL) OR (athlete_setting_id IS NULL)))")} as t0_one_setting_check_ready,
    (select count(*) = 10 from pg_constraint where conrelid = to_regclass('pilot.nutrition_recovery_alerts') and contype in ('p', 'u', 'f', 'c', 'x', 't')) as t0_constraint_set_ready,
    ${indexIs('pilot.nutrition_recovery_alerts', 'idx_nutrition_recovery_alerts_athlete_rule_day', true, ['organization_id', 'athlete_id', 'rule_key', 'window_end'], null)} as t0_idx_nutrition_recovery_alerts_athlete_rule_day_ready,
    ${indexIs('pilot.nutrition_recovery_alerts', 'idx_nutrition_recovery_alerts_athlete_raised', false, ['organization_id', 'athlete_id', 'raised_at desc'], null)} as t0_idx_nutrition_recovery_alerts_athlete_raised_ready,
    (select count(*) = 10 from pg_attribute where attrelid = to_regclass('pilot.nutrition_recovery_alert_actions') and attnum > 0 and not attisdropped) as t1_column_set_ready,
    ${columnIs('pilot.nutrition_recovery_alert_actions', 'organization_id', 'text', true)} as t1_organization_id_column_ready,
    ${columnIs('pilot.nutrition_recovery_alert_actions', 'action_id', 'text', true)} as t1_action_id_column_ready,
    ${columnIs('pilot.nutrition_recovery_alert_actions', 'alert_id', 'text', true)} as t1_alert_id_column_ready,
    ${columnIs('pilot.nutrition_recovery_alert_actions', 'action', 'text', true)} as t1_action_column_ready,
    ${columnIs('pilot.nutrition_recovery_alert_actions', 'reason', 'text', false)} as t1_reason_column_ready,
    ${columnIs('pilot.nutrition_recovery_alert_actions', 'hold_id', 'text', false)} as t1_hold_id_column_ready,
    ${columnIs('pilot.nutrition_recovery_alert_actions', 'acted_by_account_id', 'text', true)} as t1_acted_by_account_id_column_ready,
    ${columnIs('pilot.nutrition_recovery_alert_actions', 'acted_by_role', 'text', true)} as t1_acted_by_role_column_ready,
    ${columnIs('pilot.nutrition_recovery_alert_actions', 'acted_at', 'timestamp with time zone', true)} as t1_acted_at_column_ready,
    ${columnIs('pilot.nutrition_recovery_alert_actions', 'action_seq', 'bigint', true, true)} as t1_action_seq_column_ready,
    ${constraintIs('pilot.nutrition_recovery_alert_actions', 'pilot_nutrition_recovery_alert_actions_pk', 'p',
      "PRIMARY KEY (organization_id, action_id)")} as t1_pk_ready,
    ${constraintIs('pilot.nutrition_recovery_alert_actions', 'pilot_nutrition_recovery_alert_actions_alert_fk', 'f',
      "FOREIGN KEY (organization_id, alert_id) REFERENCES pilot.nutrition_recovery_alerts(organization_id, alert_id) ON DELETE CASCADE")} as t1_alert_fk_ready,
    ${constraintIs('pilot.nutrition_recovery_alert_actions', 'pilot_nutrition_recovery_alert_actions_hold_fk', 'f',
      "FOREIGN KEY (organization_id, hold_id) REFERENCES pilot.training_holds(organization_id, hold_id) DEFERRABLE INITIALLY DEFERRED")} as t1_hold_fk_ready,
    ${constraintIs('pilot.nutrition_recovery_alert_actions', 'pilot_nutrition_recovery_alert_actions_action_check', 'c',
      "CHECK ((action = ANY (ARRAY['acknowledged'::text, 'overridden'::text, 'hold_placed'::text])))")} as t1_action_check_ready,
    ${constraintIs('pilot.nutrition_recovery_alert_actions', 'pilot_nutrition_recovery_alert_actions_reason_check', 'c',
      "CHECK (((reason IS NULL) OR (char_length(reason) <= 500)))")} as t1_reason_check_ready,
    ${constraintIs('pilot.nutrition_recovery_alert_actions', 'pilot_nutrition_recovery_alert_actions_override_reason_check', 'c',
      "CHECK (((action <> 'overridden'::text) OR ((reason IS NOT NULL) AND (char_length(btrim(reason)) >= 1))))")} as t1_override_reason_check_ready,
    ${constraintIs('pilot.nutrition_recovery_alert_actions', 'pilot_nutrition_recovery_alert_actions_hold_check', 'c',
      "CHECK (((action = 'hold_placed'::text) = (hold_id IS NOT NULL)))")} as t1_hold_check_ready,
    ${constraintIs('pilot.nutrition_recovery_alert_actions', 'pilot_nutrition_recovery_alert_actions_role_check', 'c',
      "CHECK ((acted_by_role = ANY (ARRAY['coach'::text, 'organization_admin'::text, 'admin'::text])))")} as t1_role_check_ready,
    (select count(*) = 8 from pg_constraint where conrelid = to_regclass('pilot.nutrition_recovery_alert_actions') and contype in ('p', 'u', 'f', 'c', 'x', 't')) as t1_constraint_set_ready,
    ${indexIs('pilot.nutrition_recovery_alert_actions', 'idx_nutrition_recovery_alert_actions_alert_seq', false, ['organization_id', 'alert_id', 'action_seq desc'], null)} as t1_idx_nutrition_recovery_alert_actions_alert_seq_ready,
    (select count(*) = 8 from pg_attribute where attrelid = to_regclass('pilot.nutrition_recovery_rule_runs') and attnum > 0 and not attisdropped) as t2_column_set_ready,
    ${columnIs('pilot.nutrition_recovery_rule_runs', 'organization_id', 'text', true)} as t2_organization_id_column_ready,
    ${columnIs('pilot.nutrition_recovery_rule_runs', 'run_id', 'text', true)} as t2_run_id_column_ready,
    ${columnIs('pilot.nutrition_recovery_rule_runs', 'athlete_id', 'text', true)} as t2_athlete_id_column_ready,
    ${columnIs('pilot.nutrition_recovery_rule_runs', 'started_at', 'timestamp with time zone', true)} as t2_started_at_column_ready,
    ${columnIs('pilot.nutrition_recovery_rule_runs', 'finished_at', 'timestamp with time zone', true)} as t2_finished_at_column_ready,
    ${columnIs('pilot.nutrition_recovery_rule_runs', 'status', 'text', true)} as t2_status_column_ready,
    ${columnIs('pilot.nutrition_recovery_rule_runs', 'error_class', 'text', false)} as t2_error_class_column_ready,
    ${columnIs('pilot.nutrition_recovery_rule_runs', 'run_seq', 'bigint', true, true)} as t2_run_seq_column_ready,
    ${constraintIs('pilot.nutrition_recovery_rule_runs', 'pilot_nutrition_recovery_rule_runs_pk', 'p',
      "PRIMARY KEY (organization_id, run_id)")} as t2_pk_ready,
    ${constraintIs('pilot.nutrition_recovery_rule_runs', 'pilot_nutrition_recovery_rule_runs_athlete_fk', 'f',
      "FOREIGN KEY (organization_id, athlete_id) REFERENCES pilot.athletes(organization_id, athlete_id) ON DELETE CASCADE")} as t2_athlete_fk_ready,
    ${constraintIs('pilot.nutrition_recovery_rule_runs', 'pilot_nutrition_recovery_rule_runs_status_check', 'c',
      "CHECK ((status = ANY (ARRAY['ok'::text, 'failed'::text])))")} as t2_status_check_ready,
    ${constraintIs('pilot.nutrition_recovery_rule_runs', 'pilot_nutrition_recovery_rule_runs_error_check', 'c',
      "CHECK ((((status = 'ok'::text) AND (error_class IS NULL)) OR ((status = 'failed'::text) AND (error_class IS NOT NULL) AND (char_length(btrim(error_class)) >= 1) AND (char_length(error_class) <= 80))))")} as t2_error_check_ready,
    ${constraintIs('pilot.nutrition_recovery_rule_runs', 'pilot_nutrition_recovery_rule_runs_time_check', 'c',
      "CHECK ((finished_at >= started_at))")} as t2_time_check_ready,
    (select count(*) = 5 from pg_constraint where conrelid = to_regclass('pilot.nutrition_recovery_rule_runs') and contype in ('p', 'u', 'f', 'c', 'x', 't')) as t2_constraint_set_ready,
    ${indexIs('pilot.nutrition_recovery_rule_runs', 'idx_nutrition_recovery_rule_runs_athlete_seq', false, ['organization_id', 'athlete_id', 'run_seq desc'], null)} as t2_idx_nutrition_recovery_rule_runs_athlete_seq_ready,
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
      throw new Error(`NUTRITION_RECOVERY_ALERTS_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_nutrition_recovery_alerts_migration.sql',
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
  console.log(`Applied nutrition recovery alerts migration: ${migrationPath}`);
  console.log('PILOT NUTRITION RECOVERY ALERTS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT NUTRITION RECOVERY ALERTS MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
