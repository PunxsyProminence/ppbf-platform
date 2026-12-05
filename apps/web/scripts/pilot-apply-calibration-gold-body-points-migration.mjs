import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the calibration-gold-body-points migration (lane PUNCH-1, PR 7a: the
// held-out boxers and whose body points a gold record took; item 7 design
// comment 7412496660, OVERWATCH GO comment 7412772776 on #2390) inside one
// transaction. The operator names the host and database they believe they are
// pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses
// before connecting. Shaped as pilot-apply-labelling-mode-sessions-migration.mjs,
// with the structural key checks of pilot-apply-capture-take-marks-migration.mjs.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const HELDOUT = `to_regclass('pilot.teach_heldout_boxer_groups')`;
const READINGS = `to_regclass('pilot.calibration_gold_body_readings')`;

/** The side check as PostgreSQL prints it: a or b. */
export const FROM_SET_CHECK_DEFINITION = "CHECK ((from_set = ANY (ARRAY['a'::text, 'b'::text])))";

// Each table's exact live columns and exact constraints (NOT NULL constraints,
// which PostgreSQL 18 also records, aside: the column checks carry them).
const HELDOUT_COLUMNS = ['boxer_group_id', 'held_out_at', 'organization_id'];
const HELDOUT_CONSTRAINTS = [
  'teach_heldout_boxer_groups_boxer_group_fk',
  'teach_heldout_boxer_groups_organization_fk',
  'teach_heldout_boxer_groups_pkey',
];
const READINGS_COLUMNS = ['annotation_set_id', 'created_at', 'from_set', 'gold_record_id', 'organization_id', 'source_event_id'];
const READINGS_CONSTRAINTS = [
  'pilot_calibration_gold_body_readings_event_fk',
  'pilot_calibration_gold_body_readings_from_set_check',
  'pilot_calibration_gold_body_readings_organization_fk',
  'pilot_calibration_gold_body_readings_pkey',
  'pilot_calibration_gold_body_readings_record_fk',
];

// The database's default collation, the one a text column gets when none is named.
const DEFAULT_COLLATION = "(select oid from pg_collation where collname = 'default' and collnamespace = 'pg_catalog'::regnamespace)";

const quote = (text) => `'${text.replace(/'/g, "''")}'`;
const textArray = (values) => `array[${values.map(quote).join(', ')}]::text[]`;
/** The column names of a key or index, in order, read from the catalog. */
const namesOf = (relation, attnums) => `array(select a.attname::text from unnest(${attnums}::int2[]) with ordinality k(n, i)
                     join pg_attribute a on a.attrelid = ${relation} and a.attnum = k.n order by k.i)`;

/** Each (column, type, default) is on the table, NOT NULL; a text column under the default collation. And no other column. */
function columnsAre(table, names, columns) {
  const wanted = columns
    .map(([name, type, defaultExpr]) => `(${quote(name)}, ${quote(type)}, ${defaultExpr === null ? 'null::text' : quote(defaultExpr)})`)
    .join(', ');
  return `(
      select count(*) = ${columns.length}
        from (values ${wanted}) w(name, type, default_expr)
        join pg_attribute a on a.attrelid = ${table} and a.attname = w.name
        left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
       where format_type(a.atttypid, a.atttypmod) = w.type and a.attnotnull
         and pg_get_expr(d.adbin, d.adrelid) is not distinct from w.default_expr
         and (w.type <> 'text' or a.attcollation = ${DEFAULT_COLLATION})
    )
      and array(select a.attname::text from pg_attribute a
                 where a.attrelid = ${table} and a.attnum > 0 and not a.attisdropped order by 1)
          = ${textArray(names)}`;
}

/** Exactly these constraints, and the primary key on these columns, not deferrable. */
function constraintsAre(table, names, primaryKey, primaryKeyColumns) {
  return `array(select c.conname::text from pg_constraint c
                 where c.conrelid = ${table} and c.contype <> 'n' order by 1)
          = ${textArray(names)}
      and exists (
        select 1 from pg_constraint c
         where c.conrelid = ${table} and c.conname = ${quote(primaryKey)} and c.contype = 'p' and not c.condeferrable
           and ${namesOf('c.conrelid', 'c.conkey')} = ${textArray(primaryKeyColumns)}
      )`;
}

/**
 * A key read as structure rather than as printed text: these columns to the
 * target's columns, ON DELETE CASCADE, ON UPDATE NO ACTION, MATCH SIMPLE, not
 * deferrable, validated. Catalog reads only, so no lock on the target.
 */
function cascadeKeyIs(table, name, columns, target, targetColumns) {
  return `exists (
      select 1 from pg_constraint c
       where c.conrelid = ${table} and c.conname = ${quote(name)} and c.contype = 'f' and c.convalidated
         and c.confrelid = to_regclass(${quote(target)}) and c.confdeltype = 'c' and c.confupdtype = 'a'
         and c.confmatchtype = 's' and not c.condeferrable
         and ${namesOf('c.conrelid', 'c.conkey')} = ${textArray(columns)}
         and ${namesOf('c.confrelid', 'c.confkey')} = ${textArray(targetColumns)}
    )`;
}

/** A trigger function: present (the signature names no arguments), returns trigger, in PL/pgSQL. */
function guardFunctionIs(signature) {
  return `exists (
      select 1 from pg_proc p
       where p.oid = to_regprocedure(${quote(signature)})
         and p.prorettype = 'trigger'::regtype
         and p.prolang = (select oid from pg_language where lanname = 'plpgsql')
    )`;
}

/**
 * The table's one trigger: this name, enabled, BEFORE, FOR EACH ROW, on exactly
 * these events (tgtype: ROW 1, BEFORE 2, INSERT 4, DELETE 8, UPDATE 16), on
 * every column (no UPDATE OF), with no WHEN, calling the guard function. No
 * other trigger on the table, which could act around it.
 */
function guardTriggerIs(table, name, tgtype, signature) {
  return `exists (
      select 1 from pg_trigger g
       where g.tgrelid = ${table} and g.tgname = ${quote(name)}
         and g.tgenabled in ('O', 'A') and g.tgtype = ${tgtype}
         and g.tgattr::text = '' and g.tgqual is null and g.tgnargs = 0
         and g.tgfoid = to_regprocedure(${quote(signature)})
    )
      and not exists (
        select 1 from pg_trigger g where g.tgrelid = ${table} and not g.tgisinternal and g.tgname <> ${quote(name)}
      )`;
}

/**
 * The table itself, in the web-push and email-alert-sends runners' form: an
 * ordinary, logged table, without row-level security, without a rule (a
 * DO INSTEAD rule could swallow a cascade's delete), neither inheriting nor
 * inherited, and every internal trigger of its keys enabled, on this table and
 * on the table each key points at.
 */
function tableIsPlain(table) {
  return `coalesce((
      select c.relkind = 'r' and c.relpersistence = 'p' and not c.relrowsecurity
        and not exists (select 1 from pg_rewrite r where r.ev_class = c.oid)
        and not exists (select 1 from pg_inherits i where i.inhrelid = c.oid or i.inhparent = c.oid)
        and not exists (
          select 1 from pg_trigger g join pg_constraint k on k.oid = g.tgconstraint
           where k.conrelid = c.oid and g.tgenabled not in ('O', 'A')
        )
        from pg_class c where c.oid = ${table}
    ), false)`;
}

// Readiness asserts the result, not the attempt: every piece is read back from
// the catalog, and a database where one is missing, retyped, loosened or not
// validated is refused, naming the piece. The guard functions' bodies are not
// compared: each apply replaces them (create or replace), so the function that
// readiness finds is the one in this commit's SQL.
const READINESS_QUERY = `
  select
    ${tableIsPlain(HELDOUT)} as heldout_table_ready,
    ${columnsAre(HELDOUT, HELDOUT_COLUMNS, [
      ['organization_id', 'text', null],
      ['boxer_group_id', 'text', null],
      ['held_out_at', 'timestamp with time zone', 'now()'],
    ])} as heldout_columns_ready,
    ${constraintsAre(HELDOUT, HELDOUT_CONSTRAINTS, 'teach_heldout_boxer_groups_pkey', ['organization_id', 'boxer_group_id'])}
      as heldout_constraints_ready,
    ${cascadeKeyIs(HELDOUT, 'teach_heldout_boxer_groups_organization_fk', ['organization_id'], 'pilot.organizations', ['organization_id'])}
      as heldout_organization_key_ready,
    ${cascadeKeyIs(HELDOUT, 'teach_heldout_boxer_groups_boxer_group_fk', ['organization_id', 'boxer_group_id'], 'pilot.teach_boxer_groups', ['organization_id', 'boxer_group_id'])}
      as heldout_boxer_group_key_ready,
    ${guardFunctionIs('pilot.teach_heldout_boxer_groups_guard()')} as heldout_guard_function_ready,
    ${guardTriggerIs(HELDOUT, 'teach_heldout_boxer_groups_guard', 27, 'pilot.teach_heldout_boxer_groups_guard()')}
      as heldout_guard_trigger_ready,
    ${tableIsPlain(READINGS)} as readings_table_ready,
    ${columnsAre(READINGS, READINGS_COLUMNS, [
      ['organization_id', 'text', null],
      ['gold_record_id', 'text', null],
      ['from_set', 'text', null],
      ['annotation_set_id', 'text', null],
      ['source_event_id', 'text', null],
      ['created_at', 'timestamp with time zone', 'now()'],
    ])} as readings_columns_ready,
    ${constraintsAre(READINGS, READINGS_CONSTRAINTS, 'pilot_calibration_gold_body_readings_pkey', ['organization_id', 'gold_record_id'])}
      and exists (
        select 1 from pg_constraint c
         where c.conrelid = ${READINGS} and c.conname = 'pilot_calibration_gold_body_readings_from_set_check'
           and c.contype = 'c' and c.convalidated and pg_get_constraintdef(c.oid) = ${quote(FROM_SET_CHECK_DEFINITION)}
      )
      as readings_constraints_ready,
    ${cascadeKeyIs(READINGS, 'pilot_calibration_gold_body_readings_organization_fk', ['organization_id'], 'pilot.organizations', ['organization_id'])}
      as readings_organization_key_ready,
    ${cascadeKeyIs(READINGS, 'pilot_calibration_gold_body_readings_record_fk', ['organization_id', 'gold_record_id'], 'pilot.calibration_gold_records', ['organization_id', 'gold_record_id'])}
      as readings_record_key_ready,
    ${cascadeKeyIs(READINGS, 'pilot_calibration_gold_body_readings_event_fk', ['organization_id', 'annotation_set_id', 'source_event_id'], 'pilot.calibration_annotation_events', ['organization_id', 'annotation_set_id', 'event_id'])}
      as readings_event_key_ready,
    exists (
      select 1 from pg_index x join pg_class i on i.oid = x.indexrelid
       where x.indrelid = ${READINGS} and i.relname = 'idx_calibration_gold_body_readings_event'
         and x.indisvalid and not x.indisunique and x.indexprs is null and x.indpred is null
         and i.relam = (select oid from pg_am where amname = 'btree')
         and string_to_array(x.indcollation::text, ' ')::oid[]
             = array[${DEFAULT_COLLATION}, ${DEFAULT_COLLATION}, ${DEFAULT_COLLATION}]::oid[]
         and ${namesOf('x.indrelid', 'x.indkey')} = array['organization_id', 'annotation_set_id', 'source_event_id']
    ) as readings_event_index_ready,
    ${guardFunctionIs('pilot.calibration_gold_body_readings_guard()')} as readings_guard_function_ready,
    ${guardTriggerIs(READINGS, 'pilot_calibration_gold_body_readings_guard', 31, 'pilot.calibration_gold_body_readings_guard()')}
      as readings_guard_trigger_ready
`;

/**
 * One transaction: the SQL and the readiness check commit together or not at
 * all. Exported so the pg suite runs exactly this against a disposable
 * database.
 */
export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The first apply takes a SHARE ROW EXCLUSIVE lock on the gold records,
    // the events, the boxer table and the organizations while it adds the
    // keys. Rather than queue behind a long transaction already holding a lock
    // on one of them, give up and let the operator re-run in a quieter moment
    // (OVERWATCH 7412772776: right after BEGIN). Nothing is half-applied: it
    // is one transaction. A re-run of an applied migration adds nothing, so
    // the SQL takes no lock on any table; readiness then prints the two new
    // tables' defaults and side check, a momentary ACCESS SHARE lock on those
    // two alone. The pg suite pins both halves.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`CALIBRATION_GOLD_BODY_POINTS_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_calibration_gold_body_points_migration.sql',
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
  console.log(`Applied calibration gold body points migration: ${migrationPath}`);
  console.log('PILOT CALIBRATION GOLD BODY POINTS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT CALIBRATION GOLD BODY POINTS MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
