import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// // Applies the athlete weight-cut plans migration (lane NUTRI-2, N2-4: pilot.athlete_weight_cut_plans, a coach's weight-cut plan for one athlete:
// weigh-in, start and target weight, the weekly descent ceiling and optional acute-loss and minimum-weight terms) inside one transaction. The operator names the host and database they believe they are pointing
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
    (select count(*) = 18 from pg_attribute where attrelid = to_regclass('pilot.athlete_weight_cut_plans') and attnum > 0 and not attisdropped) as t0_column_set_ready,
    ${columnIs('pilot.athlete_weight_cut_plans', 'organization_id', 'text', true)} as t0_organization_id_column_ready,
    ${columnIs('pilot.athlete_weight_cut_plans', 'plan_id', 'text', true)} as t0_plan_id_column_ready,
    ${columnIs('pilot.athlete_weight_cut_plans', 'athlete_id', 'text', true)} as t0_athlete_id_column_ready,
    ${columnIs('pilot.athlete_weight_cut_plans', 'weigh_in_at', 'timestamp with time zone', true)} as t0_weigh_in_at_column_ready,
    ${columnIs('pilot.athlete_weight_cut_plans', 'start_on', 'date', true)} as t0_start_on_column_ready,
    ${columnIs('pilot.athlete_weight_cut_plans', 'start_weight_kg', 'numeric(5,1)', true)} as t0_start_weight_kg_column_ready,
    ${columnIs('pilot.athlete_weight_cut_plans', 'target_weight_kg', 'numeric(5,1)', true)} as t0_target_weight_kg_column_ready,
    ${columnIs('pilot.athlete_weight_cut_plans', 'descent_ceiling_pct_week', 'numeric(4,2)', true)} as t0_descent_ceiling_pct_week_column_ready,
    ${columnIs('pilot.athlete_weight_cut_plans', 'acute_loss_pct', 'numeric(4,2)', false)} as t0_acute_loss_pct_column_ready,
    ${columnIs('pilot.athlete_weight_cut_plans', 'acute_window_hours', 'integer', false)} as t0_acute_window_hours_column_ready,
    ${columnIs('pilot.athlete_weight_cut_plans', 'minimum_weight_kg', 'numeric(5,1)', false)} as t0_minimum_weight_kg_column_ready,
    ${columnIs('pilot.athlete_weight_cut_plans', 'minimum_weight_source', 'text', false)} as t0_minimum_weight_source_column_ready,
    ${columnIs('pilot.athlete_weight_cut_plans', 'status', 'text', true)} as t0_status_column_ready,
    ${columnIs('pilot.athlete_weight_cut_plans', 'supersedes_plan_id', 'text', false)} as t0_supersedes_plan_id_column_ready,
    ${columnIs('pilot.athlete_weight_cut_plans', 'set_by_account_id', 'text', true)} as t0_set_by_account_id_column_ready,
    ${columnIs('pilot.athlete_weight_cut_plans', 'set_by_role', 'text', true)} as t0_set_by_role_column_ready,
    ${columnIs('pilot.athlete_weight_cut_plans', 'set_at', 'timestamp with time zone', true)} as t0_set_at_column_ready,
    ${columnIs('pilot.athlete_weight_cut_plans', 'plan_seq', 'bigint', true, true)} as t0_plan_seq_column_ready,
    ${constraintIs('pilot.athlete_weight_cut_plans', 'pilot_athlete_weight_cut_plans_pk', 'p',
      "PRIMARY KEY (organization_id, plan_id)")} as t0_pk_ready,
    ${constraintIs('pilot.athlete_weight_cut_plans', 'pilot_athlete_weight_cut_plans_athlete_plan_key', 'u',
      "UNIQUE (organization_id, athlete_id, plan_id)")} as t0_athlete_plan_key_ready,
    ${constraintIs('pilot.athlete_weight_cut_plans', 'pilot_athlete_weight_cut_plans_athlete_fk', 'f',
      "FOREIGN KEY (organization_id, athlete_id) REFERENCES pilot.athletes(organization_id, athlete_id) ON DELETE CASCADE")} as t0_athlete_fk_ready,
    ${constraintIs('pilot.athlete_weight_cut_plans', 'pilot_athlete_weight_cut_plans_supersedes_fk', 'f',
      "FOREIGN KEY (organization_id, athlete_id, supersedes_plan_id) REFERENCES pilot.athlete_weight_cut_plans(organization_id, athlete_id, plan_id)")} as t0_supersedes_fk_ready,
    ${constraintIs('pilot.athlete_weight_cut_plans', 'pilot_athlete_weight_cut_plans_not_self_check', 'c',
      "CHECK (((supersedes_plan_id IS NULL) OR (supersedes_plan_id <> plan_id)))")} as t0_not_self_check_ready,
    ${constraintIs('pilot.athlete_weight_cut_plans', 'pilot_athlete_weight_cut_plans_weights_check', 'c',
      "CHECK (((start_weight_kg >= (20)::numeric) AND (start_weight_kg <= (250)::numeric) AND (target_weight_kg >= (20)::numeric) AND (target_weight_kg <= (250)::numeric)))")} as t0_weights_check_ready,
    ${constraintIs('pilot.athlete_weight_cut_plans', 'pilot_athlete_weight_cut_plans_descent_check', 'c',
      "CHECK (((descent_ceiling_pct_week > (0)::numeric) AND (descent_ceiling_pct_week <= (10)::numeric)))")} as t0_descent_check_ready,
    ${constraintIs('pilot.athlete_weight_cut_plans', 'pilot_athlete_weight_cut_plans_acute_check', 'c',
      "CHECK ((((acute_loss_pct IS NULL) = (acute_window_hours IS NULL)) AND ((acute_loss_pct IS NULL) OR ((acute_loss_pct > (0)::numeric) AND (acute_loss_pct <= (20)::numeric) AND (acute_window_hours >= 1) AND (acute_window_hours <= 168)))))")} as t0_acute_check_ready,
    ${constraintIs('pilot.athlete_weight_cut_plans', 'pilot_athlete_weight_cut_plans_minimum_check', 'c',
      "CHECK ((((minimum_weight_kg IS NULL) = (minimum_weight_source IS NULL)) AND ((minimum_weight_kg IS NULL) OR ((minimum_weight_kg >= (20)::numeric) AND (minimum_weight_kg <= (250)::numeric) AND (char_length(btrim(minimum_weight_source)) >= 1) AND (char_length(minimum_weight_source) <= 120)))))")} as t0_minimum_check_ready,
    ${constraintIs('pilot.athlete_weight_cut_plans', 'pilot_athlete_weight_cut_plans_status_check', 'c',
      "CHECK ((status = ANY (ARRAY['draft'::text, 'active'::text, 'ended'::text, 'cancelled'::text])))")} as t0_status_check_ready,
    ${constraintIs('pilot.athlete_weight_cut_plans', 'pilot_athlete_weight_cut_plans_role_check', 'c',
      "CHECK ((set_by_role = ANY (ARRAY['coach'::text, 'organization_admin'::text, 'admin'::text])))")} as t0_role_check_ready,
    (select count(*) = 11 from pg_constraint where conrelid = to_regclass('pilot.athlete_weight_cut_plans') and contype in ('p', 'u', 'f', 'c', 'x', 't')) as t0_constraint_set_ready,
    ${indexIs('pilot.athlete_weight_cut_plans', 'idx_athlete_weight_cut_plans_successor', true, ['organization_id', 'supersedes_plan_id'], "(supersedes_plan_id IS NOT NULL)")} as t0_idx_athlete_weight_cut_plans_successor_ready,
    ${indexIs('pilot.athlete_weight_cut_plans', 'idx_athlete_weight_cut_plans_athlete_seq', false, ['organization_id', 'athlete_id', 'plan_seq desc'], null)} as t0_idx_athlete_weight_cut_plans_athlete_seq_ready,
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
      throw new Error(`ATHLETE_WEIGHT_CUT_PLANS_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_athlete_weight_cut_plans_migration.sql',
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
  console.log(`Applied athlete weight cut plans migration: ${migrationPath}`);
  console.log('PILOT ATHLETE WEIGHT CUT PLANS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT ATHLETE WEIGHT CUT PLANS MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
