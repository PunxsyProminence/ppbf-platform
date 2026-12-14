import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the capture-take-marks migration (lane PUNCH-1, PR 1a: a gym's
// boxers as numbered groups that name nobody, who is in frame on a take, the
// adults-only confirmation, and each file's camera angle and height from fixed
// lists, frame size and sync cue)
// inside one transaction. The operator names the host and database they
// believe they are pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE);
// a mismatch refuses before connecting. Shaped as
// pilot-apply-medical-restriction-issuer-migration.mjs.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const GROUPS = `to_regclass('pilot.teach_boxer_groups')`;
const TAKES = `to_regclass('pilot.capture_takes')`;
const FILES = `to_regclass('pilot.video_sessions')`;

/** The angle check as PostgreSQL prints it: the six angles, or none. */
export const CAMERA_ANGLE_CHECK_DEFINITION =
  "CHECK (((camera_angle IS NULL) OR (camera_angle = ANY (ARRAY['front'::text, 'front_45'::text, 'side'::text, 'rear_45'::text, 'rear'::text, 'overhead'::text]))))";

/** The frame-size check as PostgreSQL prints it: both sizes or neither, each 1 to 16384. */
export const FRAME_SIZE_CHECK_DEFINITION =
  'CHECK ((((frame_width_px IS NULL) AND (frame_height_px IS NULL)) OR ((frame_width_px IS NOT NULL) AND (frame_height_px IS NOT NULL) AND (frame_width_px >= 1) AND (frame_width_px <= 16384) AND (frame_height_px >= 1) AND (frame_height_px <= 16384))))';

/** The camera-height check as PostgreSQL prints it: the five heights, or none. */
export const CAMERA_HEIGHT_CHECK_DEFINITION =
  "CHECK (((camera_height IS NULL) OR (camera_height = ANY (ARRAY['floor'::text, 'waist'::text, 'chest'::text, 'head'::text, 'above_head'::text]))))";

/** The sync-cue check as PostgreSQL prints it: none, or a time above 0. */
export const SYNC_CUE_CHECK_DEFINITION = 'CHECK (((sync_cue_ms IS NULL) OR (sync_cue_ms > 0)))';

const FIGHTER_2_NEEDS_FIGHTER_1_DEFINITION =
  'CHECK (((fighter_2_boxer_group_id IS NULL) OR (fighter_1_boxer_group_id IS NOT NULL)))';
const FIGHTERS_DISTINCT_DEFINITION =
  'CHECK (((fighter_2_boxer_group_id IS NULL) OR (fighter_2_boxer_group_id <> fighter_1_boxer_group_id)))';
const NUMBER_POSITIVE_DEFINITION = 'CHECK ((group_number > 0))';
export const BOXER_ID_IS_UUID_DEFINITION =
  "CHECK ((boxer_group_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text))";

// The database's default collation, the one a text column gets when none is named (the form
// pilot-apply-scheduler-class-plan-migration.mjs reads it in).
const DEFAULT_COLLATION = "(select oid from pg_collation where collname = 'default' and collnamespace = 'pg_catalog'::regnamespace)";

// THE BOXER TABLE'S WHOLE SHAPE, not only its expected pieces: on a real database this check is
// the only one that runs, and a table that already existed with a name column or a key to
// the members table would otherwise pass (create table if not exists leaves it as it is). Its exact
// live columns, its exact constraints, and exactly the two take keys pointing at it. A later
// migration that adds to this table changes this list by name, which is the point.
// calibration-gold-body-points adds the held-out key, from pilot.teach_heldout_boxer_groups. It
// runs after this migration in the `all` list, so a database holds the two take keys alone or
// with that one: both are accepted, and each key only from its own table.
const BOXER_GROUP_COLUMNS = ['boxer_group_id', 'created_at', 'group_number', 'organization_id'];
const BOXER_GROUP_CONSTRAINTS = [
  'teach_boxer_groups_id_is_uuid',
  'teach_boxer_groups_number_positive',
  'teach_boxer_groups_number_unique',
  'teach_boxer_groups_org_scoped_unique',
  'teach_boxer_groups_pkey',
];
const HELDOUT_KEY = 'teach_heldout_boxer_groups_boxer_group_fk';
const BOXER_GROUP_KEYS_IN = ['capture_takes_fighter_1_boxer_group_fk', 'capture_takes_fighter_2_boxer_group_fk', HELDOUT_KEY];

const quote = (text) => `'${text.replace(/'/g, "''")}'`;
const textArray = (values) => `array[${values.map(quote).join(', ')}]::text[]`;

/** A validated constraint of this name, kind and printed definition on this table. */
function constraintIs(table, name, contype, definition) {
  return `exists (
      select 1 from pg_constraint c
       where c.conrelid = ${table} and c.conname = ${quote(name)} and c.contype = '${contype}' and c.convalidated
         and pg_get_constraintdef(c.oid) = ${quote(definition)}
    )`;
}

/**
 * A take's foreign key to a boxer, read as structure rather than as printed
 * text (the print names the referenced table with or without its schema,
 * depending on search_path): (organization_id, <column>) to the boxer table's
 * (organization_id, boxer_group_id), MATCH SIMPLE, ON DELETE RESTRICT,
 * ON UPDATE NO ACTION, not deferrable, validated (the checks
 * pilot-apply-scheduler-class-plan-migration.mjs makes on its keys).
 */
function fighterKeyIs(name, column) {
  return `exists (
      select 1 from pg_constraint c
       where c.conrelid = ${TAKES} and c.conname = ${quote(name)} and c.contype = 'f' and c.convalidated
         and c.confrelid = ${GROUPS} and c.confdeltype = 'r' and c.confmatchtype = 's'
         and c.confupdtype = 'a' and not c.condeferrable
         and array(select a.attname::text from unnest(c.conkey) with ordinality k(n, i)
                     join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n order by k.i)
             = array['organization_id', ${quote(column)}]
         and array(select a.attname::text from unnest(c.confkey) with ordinality k(n, i)
                     join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.n order by k.i)
             = array['organization_id', 'boxer_group_id']
    )`;
}

/**
 * A valid, plain btree partial index of this name on (organization_id, <column>), each column under
 * the default collation, no expressions, where <column> is not null.
 */
function fighterIndexIs(name, column) {
  return `exists (
      select 1 from pg_index x join pg_class i on i.oid = x.indexrelid
       where x.indrelid = ${TAKES} and i.relname = ${quote(name)} and x.indisvalid and not x.indisunique
         and i.relam = (select oid from pg_am where amname = 'btree') and x.indexprs is null
         and string_to_array(x.indcollation::text, ' ')::oid[] = array[${DEFAULT_COLLATION}, ${DEFAULT_COLLATION}]::oid[]
         and array(select a.attname::text from unnest(x.indkey::int2[]) with ordinality k(n, o)
                     join pg_attribute a on a.attrelid = x.indrelid and a.attnum = k.n order by k.o)
             = array['organization_id', ${quote(column)}]
         and pg_get_expr(x.indpred, x.indrelid) = ${quote(`(${column} IS NOT NULL)`)}
    )`;
}

/** Each (column, type, not null, default) here is present on the table; a text column under the default collation. */
function columnsAre(table, columns) {
  const wanted = columns
    .map(([name, type, notNull, defaultExpr]) => `(${quote(name)}, ${quote(type)}, ${notNull}, ${defaultExpr === null ? 'null::text' : quote(defaultExpr)})`)
    .join(', ');
  return `(
      select count(*) = ${columns.length}
        from (values ${wanted}) w(name, type, not_null, default_expr)
        join pg_attribute a on a.attrelid = ${table} and a.attname = w.name and not a.attisdropped
        left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
       where format_type(a.atttypid, a.atttypmod) = w.type and a.attnotnull = w.not_null
         and pg_get_expr(d.adbin, d.adrelid) is not distinct from w.default_expr
         and (w.type <> 'text' or a.attcollation = ${DEFAULT_COLLATION})
    )`;
}

// Readiness asserts the result, not the attempt: every piece is read back from
// the catalog, and a database where one is missing, retyped, loosened or not
// validated is refused, naming the piece. pilot-verify-schema.mjs does not see
// the columns and indexes added inside the guarded `do` block, so this is the
// check that does.
const READINESS_QUERY = `
  select
    ${TAKES} is not null and ${FILES} is not null as capture_tables_ready,
    ${GROUPS} is not null and ${columnsAre(GROUPS, [
      ['boxer_group_id', 'text', true, null],
      ['organization_id', 'text', true, null],
      ['group_number', 'integer', true, null],
      ['created_at', 'timestamp with time zone', true, 'now()'],
    ])}
      and array(select a.attname::text from pg_attribute a
                 where a.attrelid = ${GROUPS} and a.attnum > 0 and not a.attisdropped order by 1)
          = ${textArray(BOXER_GROUP_COLUMNS)}
      as boxer_groups_columns_ready,
    ${GROUPS} is not null
      and ${constraintIs(GROUPS, 'teach_boxer_groups_pkey', 'p', 'PRIMARY KEY (boxer_group_id)')}
      and ${constraintIs(GROUPS, 'teach_boxer_groups_number_unique', 'u', 'UNIQUE (organization_id, group_number)')}
      and ${constraintIs(GROUPS, 'teach_boxer_groups_org_scoped_unique', 'u', 'UNIQUE (organization_id, boxer_group_id)')}
      and ${constraintIs(GROUPS, 'teach_boxer_groups_number_positive', 'c', NUMBER_POSITIVE_DEFINITION)}
      and ${constraintIs(GROUPS, 'teach_boxer_groups_id_is_uuid', 'c', BOXER_ID_IS_UUID_DEFINITION)}
      -- PostgreSQL 18 also records each NOT NULL as a constraint (contype 'n'); the columns check
      -- above covers those.
      and array(select c.conname::text from pg_constraint c
                 where c.conrelid = ${GROUPS} and c.contype <> 'n' order by 1)
          = ${textArray(BOXER_GROUP_CONSTRAINTS)}
      as boxer_groups_keys_ready,
    ${GROUPS} is not null and ${TAKES} is not null
      and array(select c.conname::text from pg_constraint c
                 where c.confrelid = ${GROUPS} and c.contype = 'f' order by 1)
          in (${textArray(BOXER_GROUP_KEYS_IN)}, ${textArray(BOXER_GROUP_KEYS_IN.filter((key) => key !== HELDOUT_KEY))})
      and not exists (select 1 from pg_constraint c
                       where c.confrelid = ${GROUPS} and c.contype = 'f'
                         and c.conrelid is distinct from (case c.conname when ${quote(HELDOUT_KEY)}
                           then to_regclass('pilot.teach_heldout_boxer_groups') else ${TAKES} end))
      as boxer_groups_links_ready,
    ${TAKES} is not null and ${columnsAre(TAKES, [
      ['fighter_1_boxer_group_id', 'text', false, null],
      ['fighter_2_boxer_group_id', 'text', false, null],
      ['adults_only_confirmed_at', 'timestamp with time zone', false, null],
    ])} as take_columns_ready,
    ${TAKES} is not null
      and ${constraintIs(TAKES, 'capture_takes_fighter_2_needs_fighter_1', 'c', FIGHTER_2_NEEDS_FIGHTER_1_DEFINITION)}
      and ${constraintIs(TAKES, 'capture_takes_fighters_distinct', 'c', FIGHTERS_DISTINCT_DEFINITION)}
      as take_checks_ready,
    ${TAKES} is not null and ${GROUPS} is not null
      and ${fighterKeyIs('capture_takes_fighter_1_boxer_group_fk', 'fighter_1_boxer_group_id')}
      and ${fighterKeyIs('capture_takes_fighter_2_boxer_group_fk', 'fighter_2_boxer_group_id')}
      as take_foreign_keys_ready,
    ${TAKES} is not null
      and ${fighterIndexIs('idx_capture_takes_fighter_1_group', 'fighter_1_boxer_group_id')}
      and ${fighterIndexIs('idx_capture_takes_fighter_2_group', 'fighter_2_boxer_group_id')}
      as take_indexes_ready,
    ${FILES} is not null
      and ${columnsAre(FILES, [['camera_angle', 'text', false, null]])}
      and ${constraintIs(FILES, 'video_sessions_camera_angle_check', 'c', CAMERA_ANGLE_CHECK_DEFINITION)}
      as camera_angle_ready,
    ${FILES} is not null
      and ${columnsAre(FILES, [
        ['frame_width_px', 'integer', false, null],
        ['frame_height_px', 'integer', false, null],
      ])}
      and ${constraintIs(FILES, 'video_sessions_frame_size_check', 'c', FRAME_SIZE_CHECK_DEFINITION)}
      as frame_size_ready,
    ${FILES} is not null
      and ${columnsAre(FILES, [['camera_height', 'text', false, null]])}
      and ${constraintIs(FILES, 'video_sessions_camera_height_check', 'c', CAMERA_HEIGHT_CHECK_DEFINITION)}
      as camera_height_ready,
    ${FILES} is not null
      and ${columnsAre(FILES, [['sync_cue_ms', 'integer', false, null]])}
      and ${constraintIs(FILES, 'video_sessions_sync_cue_check', 'c', SYNC_CUE_CHECK_DEFINITION)}
      as sync_cue_ready
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The first apply takes exclusive locks on pilot.capture_takes and
    // pilot.video_sessions (the added columns, checks and foreign keys).
    // Rather than queue behind a long transaction already holding a lock on
    // either, give up and let the operator re-run in a quieter moment.
    // Nothing is half-applied: it is one transaction. A re-run of an applied
    // migration alters nothing, so the SQL itself takes no lock; readiness
    // then prints the checks, defaults and index conditions, which takes a
    // momentary ACCESS SHARE lock on each of the three tables. That waits
    // only behind ACCESS EXCLUSIVE (an ALTER TABLE, VACUUM FULL, CLUSTER or
    // LOCK TABLE), never behind a coach's write or a VACUUM; the pg suite
    // pins both halves.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`CAPTURE_TAKE_MARKS_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_capture_take_marks_migration.sql',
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
  console.log(`Applied capture take marks migration: ${migrationPath}`);
  console.log('PILOT CAPTURE TAKE MARKS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT CAPTURE TAKE MARKS MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
