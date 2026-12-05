import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the teach-training-exports migration (lane PUNCH-1, PR 8a: the
// governed export's log and its items; item 8 design comment 7412497158,
// OVERWATCH GO comment 7412772776, 8-Q1 A; 8a-Q1 A; 8a-Q2 A) inside one transaction.
// The operator names the host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting. Shaped as pilot-apply-calibration-gold-body-points-migration.mjs.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const EXPORTS = `to_regclass('pilot.teach_training_exports')`;
const ITEMS = `to_regclass('pilot.teach_training_export_items')`;

// Each check as PostgreSQL prints it.
export const EXPORT_ID_IS_UUID_DEFINITION =
  "CHECK ((training_export_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text))";
export const MANIFEST_SHA256_DEFINITION = "CHECK ((manifest_sha256 ~ '^[0-9a-f]{64}$'::text))";
export const ONTOLOGY_VERSIONS_DEFINITION =
  "CHECK (((cardinality(ontology_versions) > 0) AND (array_ndims(ontology_versions) = 1) AND (array_lower(ontology_versions, 1) = 1) AND (ontology_versions <@ ARRAY['boxing-ontology-0.4'::text, 'boxing-ontology-0.5'::text])))";
export const FILE_KEY_POSITIVE_DEFINITION = 'CHECK ((file_key > 0))';
export const TAKE_KEY_POSITIVE_DEFINITION = 'CHECK ((take_key > 0))';
export const SPLIT_DEFINITION = "CHECK ((split = ANY (ARRAY['train'::text, 'validation'::text, 'test'::text])))";

// 8a-Q1 A: frame_preparation_version is held at null. The PR approving frames
// removes these two lines, its readiness entry, its name in EXPORTS_CONSTRAINTS
// and the pg suite's expectations of it.
const NO_FRAME_PREPARATION = 'teach_training_exports_no_frame_preparation';
export const NO_FRAME_PREPARATION_DEFINITION = 'CHECK ((frame_preparation_version IS NULL))';

// Each table's exact live columns, constraints (NOT NULL constraints, which
// PostgreSQL 18 also records, aside: the column checks carry them) and indexes.
const EXPORTS_COLUMNS = [
  ['training_export_id', 'text', null, true],
  ['organization_id', 'text', null, true],
  ['exported_at', 'timestamp with time zone', 'now()', true],
  ['manifest_sha256', 'text', null, true],
  ['ontology_versions', 'text[]', null, true],
  ['frame_preparation_version', 'text', null, false],
];
const EXPORTS_CONSTRAINTS = [
  'teach_training_exports_id_is_uuid',
  'teach_training_exports_manifest_sha256_check',
  NO_FRAME_PREPARATION,
  'teach_training_exports_ontology_versions_check',
  'teach_training_exports_org_scoped_unique',
  'teach_training_exports_organization_fk',
  'teach_training_exports_pkey',
];
const EXPORTS_INDEXES = ['teach_training_exports_org_scoped_unique', 'teach_training_exports_pkey'];
const ITEMS_COLUMNS = [
  ['organization_id', 'text', null, true],
  ['training_export_id', 'text', null, true],
  ['file_key', 'integer', null, true],
  ['take_key', 'integer', null, true],
  ['capture_take_id', 'text', null, false],
  ['video_session_id', 'text', null, false],
  ['split', 'text', null, true],
];
const ITEMS_CONSTRAINTS = [
  'teach_training_export_items_capture_take_fk',
  'teach_training_export_items_export_fk',
  'teach_training_export_items_file_key_positive',
  'teach_training_export_items_pkey',
  'teach_training_export_items_split_check',
  'teach_training_export_items_take_key_positive',
  'teach_training_export_items_video_session_fk',
];
// 8a-Q2 A: one file once per export.
const ONE_FILE_PER_EXPORT = 'teach_training_export_items_one_file_per_export';
const ITEMS_INDEXES = [
  'idx_teach_training_export_items_capture_take',
  'idx_teach_training_export_items_video_session',
  ONE_FILE_PER_EXPORT,
  'teach_training_export_items_pkey',
];

// The database's default collation, the one a text column gets when none is named.
const DEFAULT_COLLATION = "(select oid from pg_collation where collname = 'default' and collnamespace = 'pg_catalog'::regnamespace)";
// The default btree operator class for text.
const TEXT_OPCLASS = "(select oid from pg_opclass where opcmethod = (select oid from pg_am where amname = 'btree') and opcintype = 'text'::regtype and opcdefault)";

const quote = (text) => `'${text.replace(/'/g, "''")}'`;
const textArray = (values) => `array[${values.map(quote).join(', ')}]::text[]`;
/** The column names of a key or index, in order, read from the catalog. */
const namesOf = (relation, attnums) => `array(select a.attname::text from unnest(${attnums}::int2[]) with ordinality k(n, i)
                     join pg_attribute a on a.attrelid = ${relation} and a.attnum = k.n order by k.i)`;

/** Each (column, type, default, not null) is on the table, neither identity nor generated; text under the default collation. And no other column. */
function columnsAre(table, columns) {
  const wanted = columns
    .map(([name, type, defaultExpr, notNull]) =>
      `(${quote(name)}, ${quote(type)}, ${defaultExpr === null ? 'null::text' : quote(defaultExpr)}, ${notNull})`)
    .join(', ');
  return `(
      select count(*) = ${columns.length}
        from (values ${wanted}) w(name, type, default_expr, not_null)
        join pg_attribute a on a.attrelid = ${table} and a.attname = w.name
        left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
       where format_type(a.atttypid, a.atttypmod) = w.type and a.attnotnull = w.not_null
         and a.attidentity = '' and a.attgenerated = ''
         and pg_get_expr(d.adbin, d.adrelid) is not distinct from w.default_expr
         and (w.type not in ('text', 'text[]') or a.attcollation = ${DEFAULT_COLLATION})
    )
      and array(select a.attname::text from pg_attribute a
                 where a.attrelid = ${table} and a.attnum > 0 and not a.attisdropped order by 1)
          = ${textArray(columns.map(([name]) => name).sort())}`;
}

/** Exactly these constraints, and the primary key on these columns, not deferrable. */
function constraintsAre(table, names, primaryKey, primaryKeyColumns) {
  return `array(select c.conname::text from pg_constraint c
                 where c.conrelid = ${table} and c.contype <> 'n' order by 1)
          = ${textArray([...names].sort())}
      and ${uniqueIs(table, primaryKey, 'p', primaryKeyColumns)}`;
}

/** A primary key ('p') or unique constraint ('u') on these columns, in order, not deferrable. */
function uniqueIs(table, name, contype, columns) {
  return `exists (
        select 1 from pg_constraint c
         where c.conrelid = ${table} and c.conname = ${quote(name)} and c.contype = ${quote(contype)} and not c.condeferrable
           and ${namesOf('c.conrelid', 'c.conkey')} = ${textArray(columns)}
      )`;
}

/** A check, validated, exactly as printed. */
function checkIs(table, name, definition) {
  return `exists (
        select 1 from pg_constraint c
         where c.conrelid = ${table} and c.conname = ${quote(name)} and c.contype = 'c' and c.convalidated
           and pg_get_constraintdef(c.oid) = ${quote(definition)}
      )`;
}

/**
 * A key read as structure rather than as printed text: these columns to the
 * target's columns, backed by the target's named key, ON UPDATE NO ACTION,
 * MATCH SIMPLE, not deferrable, validated, and ON DELETE CASCADE ('c'), or ON
 * DELETE SET NULL ('n') of exactly these columns. Catalog reads only, so no
 * lock on the target.
 */
function keyIs(table, name, columns, target, targetKey, targetColumns, deleteAction, setNullColumns = null) {
  const setNull = setNullColumns === null
    ? 'c.confdelsetcols is null'
    : `${namesOf('c.conrelid', 'c.confdelsetcols')} = ${textArray(setNullColumns)}`;
  return `exists (
      select 1 from pg_constraint c
       where c.conrelid = ${table} and c.conname = ${quote(name)} and c.contype = 'f' and c.convalidated
         and c.confrelid = to_regclass(${quote(target)}) and c.conindid = to_regclass(${quote(`pilot.${targetKey}`)})
         and c.confdeltype = ${quote(deleteAction)} and c.confupdtype = 'a'
         and c.confmatchtype = 's' and not c.condeferrable
         and ${namesOf('c.conrelid', 'c.conkey')} = ${textArray(columns)}
         and ${namesOf('c.confrelid', 'c.confkey')} = ${textArray(targetColumns)}
         and ${setNull}
    )`;
}

/** Exactly these indexes on the table, every one valid. */
function indexesAre(table, names) {
  return `array(select i.relname::text from pg_index x join pg_class i on i.oid = x.indexrelid
                 where x.indrelid = ${table} order by 1)
          = ${textArray([...names].sort())}
      and not exists (select 1 from pg_index x where x.indrelid = ${table} and not x.indisvalid)`;
}

/**
 * A plain btree index on these text columns, in order, under the default
 * collation and opclass, ascending: either not unique and partial on this
 * predicate, or (predicate null) unique, whole-table and NULLS DISTINCT.
 */
function btreeIndexIs(table, name, columns, predicate) {
  const each = (oid) => `array[${columns.map(() => oid).join(', ')}]::oid[]`;
  return `exists (
      select 1 from pg_index x join pg_class i on i.oid = x.indexrelid
       where x.indrelid = ${table} and i.relname = ${quote(name)} and x.indisvalid and x.indexprs is null
         and ${predicate === null ? 'x.indisunique and not x.indnullsnotdistinct and x.indpred is null'
           : `not x.indisunique and pg_get_expr(x.indpred, x.indrelid) = ${quote(predicate)}`}
         and i.relam = (select oid from pg_am where amname = 'btree')
         and string_to_array(x.indcollation::text, ' ')::oid[] = ${each(DEFAULT_COLLATION)}
         and string_to_array(x.indclass::text, ' ')::oid[] = ${each(TEXT_OPCLASS)}
         and x.indoption::text = ${quote(columns.map(() => '0').join(' '))}
         and ${namesOf('x.indrelid', 'x.indkey')} = ${textArray(columns)}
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
 * The table's one trigger: this name, enabled, BEFORE, FOR EACH ROW, on INSERT,
 * UPDATE and DELETE (tgtype: ROW 1, BEFORE 2, INSERT 4, DELETE 8, UPDATE 16 =
 * 31; 8a-Q2 A), on every column (no UPDATE OF), with no WHEN, calling the guard
 * function. No other trigger on the table, which could act around it.
 */
function guardTriggerIs(table, name, signature) {
  return `exists (
      select 1 from pg_trigger g
       where g.tgrelid = ${table} and g.tgname = ${quote(name)}
         and g.tgenabled in ('O', 'A') and g.tgtype = 31
         and g.tgattr::text = '' and g.tgqual is null and g.tgnargs = 0
         and g.tgfoid = to_regprocedure(${quote(signature)})
    )
      and not exists (
        select 1 from pg_trigger g where g.tgrelid = ${table} and not g.tgisinternal and g.tgname <> ${quote(name)}
      )`;
}

/**
 * The table itself, in the calibration-gold-body-points runner's form: an
 * ordinary, logged table, without row-level security, without a rule (a
 * DO INSTEAD rule could swallow a cascade's delete or set-null), neither
 * inheriting nor inherited, and every internal trigger of its keys enabled,
 * on this table and on the table each key points at.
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
    ${tableIsPlain(EXPORTS)} as exports_table_ready,
    ${columnsAre(EXPORTS, EXPORTS_COLUMNS)} as exports_columns_ready,
    ${constraintsAre(EXPORTS, EXPORTS_CONSTRAINTS, 'teach_training_exports_pkey', ['training_export_id'])}
      and ${uniqueIs(EXPORTS, 'teach_training_exports_org_scoped_unique', 'u', ['organization_id', 'training_export_id'])}
      and ${checkIs(EXPORTS, 'teach_training_exports_id_is_uuid', EXPORT_ID_IS_UUID_DEFINITION)}
      and ${checkIs(EXPORTS, 'teach_training_exports_manifest_sha256_check', MANIFEST_SHA256_DEFINITION)}
      and ${checkIs(EXPORTS, 'teach_training_exports_ontology_versions_check', ONTOLOGY_VERSIONS_DEFINITION)}
      as exports_constraints_ready,
    ${checkIs(EXPORTS, NO_FRAME_PREPARATION, NO_FRAME_PREPARATION_DEFINITION)} as exports_no_frame_preparation_ready,
    ${keyIs(EXPORTS, 'teach_training_exports_organization_fk', ['organization_id'], 'pilot.organizations', 'organizations_pkey', ['organization_id'], 'c')}
      as exports_organization_key_ready,
    ${indexesAre(EXPORTS, EXPORTS_INDEXES)} as exports_indexes_ready,
    ${guardFunctionIs('pilot.teach_training_exports_guard()')} as exports_guard_function_ready,
    ${guardTriggerIs(EXPORTS, 'teach_training_exports_guard', 'pilot.teach_training_exports_guard()')}
      as exports_guard_trigger_ready,
    ${tableIsPlain(ITEMS)} as items_table_ready,
    ${columnsAre(ITEMS, ITEMS_COLUMNS)} as items_columns_ready,
    ${constraintsAre(ITEMS, ITEMS_CONSTRAINTS, 'teach_training_export_items_pkey', ['organization_id', 'training_export_id', 'file_key'])}
      and ${checkIs(ITEMS, 'teach_training_export_items_file_key_positive', FILE_KEY_POSITIVE_DEFINITION)}
      and ${checkIs(ITEMS, 'teach_training_export_items_take_key_positive', TAKE_KEY_POSITIVE_DEFINITION)}
      and ${checkIs(ITEMS, 'teach_training_export_items_split_check', SPLIT_DEFINITION)}
      as items_constraints_ready,
    ${keyIs(ITEMS, 'teach_training_export_items_export_fk', ['organization_id', 'training_export_id'], 'pilot.teach_training_exports', 'teach_training_exports_org_scoped_unique', ['organization_id', 'training_export_id'], 'c')}
      as items_export_key_ready,
    ${keyIs(ITEMS, 'teach_training_export_items_capture_take_fk', ['organization_id', 'capture_take_id'], 'pilot.capture_takes', 'capture_takes_org_scoped_unique', ['organization_id', 'capture_take_id'], 'n', ['capture_take_id'])}
      as items_capture_take_key_ready,
    ${keyIs(ITEMS, 'teach_training_export_items_video_session_fk', ['organization_id', 'video_session_id'], 'pilot.video_sessions', 'pilot_video_sessions_org_video_uq', ['organization_id', 'video_session_id'], 'n', ['video_session_id'])}
      as items_video_session_key_ready,
    ${indexesAre(ITEMS, ITEMS_INDEXES)} as items_indexes_ready,
    ${btreeIndexIs(ITEMS, 'idx_teach_training_export_items_capture_take', ['organization_id', 'capture_take_id'], '(capture_take_id IS NOT NULL)')}
      as items_capture_take_index_ready,
    ${btreeIndexIs(ITEMS, 'idx_teach_training_export_items_video_session', ['organization_id', 'video_session_id'], '(video_session_id IS NOT NULL)')}
      as items_video_session_index_ready,
    ${btreeIndexIs(ITEMS, ONE_FILE_PER_EXPORT, ['organization_id', 'training_export_id', 'video_session_id'], null)}
      as items_one_file_per_export_index_ready,
    ${guardFunctionIs('pilot.teach_training_export_items_guard()')} as items_guard_function_ready,
    ${guardTriggerIs(ITEMS, 'teach_training_export_items_guard', 'pilot.teach_training_export_items_guard()')}
      as items_guard_trigger_ready
`;

/**
 * One transaction: the SQL and the readiness check commit together or not at
 * all. Exported so the pg suite runs exactly this against a disposable
 * database.
 */
export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The first apply takes a SHARE ROW EXCLUSIVE lock on the gyms, the takes
    // and the files while it adds the keys. Rather than queue behind a long
    // transaction already holding a lock on one of them, give up and let the
    // operator re-run in a quieter moment (OVERWATCH 7412772776: right after
    // BEGIN). Nothing is half-applied: it is one transaction. A re-run of an
    // applied migration adds nothing, so the SQL takes no lock on any table;
    // readiness then prints the two new tables' defaults, checks and index
    // predicates, a momentary ACCESS SHARE lock on those two alone. The pg
    // suite pins both halves.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`TEACH_TRAINING_EXPORTS_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_teach_training_exports_migration.sql',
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
  console.log(`Applied teach training exports migration: ${migrationPath}`);
  console.log('PILOT TEACH TRAINING EXPORTS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT TEACH TRAINING EXPORTS MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
