import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the athlete session logs migration (lane NUTRI-1, PR 3: pilot.athlete_session_logs, the
// after-training log; PR 3b: re-keyed to one log per athlete per session) inside one transaction. The operator names the host and database they believe
// they are pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const TABLE = 'pilot.athlete_session_logs';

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
// column ascending with nulls last, unique or not, valid, and not partial or on expressions.
function indexIs(name, table, unique, columns) {
  return `exists (
      select 1 from pg_index i
        join pg_class c on c.oid = i.indexrelid
       where c.relname = '${name}' and c.relnamespace = to_regnamespace('pilot')
         and i.indrelid = to_regclass('${table}')
         and i.indisunique = ${unique ? 'true' : 'false'} and i.indisvalid
         and i.indpred is null and i.indexprs is null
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
// environment that gained the table without them would take a session that does not exist or a
// quality of 47, so each is asserted on its own.
const READINESS_QUERY = `
  select
    (
      -- Exactly these eight columns: nothing more, nothing missing.
      select count(*) = 8 from pg_attribute
       where attrelid = to_regclass('${TABLE}') and attnum > 0 and not attisdropped
    ) as column_set_ready,
    ${columnIs('organization_id', 'text', true)} as organization_id_column_ready,
    ${columnIs('session_id', 'text', true)} as session_id_column_ready,
    ${columnIs('athlete_id', 'text', true)} as athlete_id_column_ready,
    ${columnIs('session_quality', 'integer', false)} as session_quality_column_ready,
    ${columnIs('first_technical_failure', 'text', false)} as first_technical_failure_column_ready,
    ${columnIs('next_training_adjustment', 'text', false)} as next_training_adjustment_column_ready,
    ${columnIs('created_at', 'timestamp with time zone', true)} as created_at_column_ready,
    ${columnIs('updated_at', 'timestamp with time zone', true)} as updated_at_column_ready,
    ${constraintIs('pilot_athlete_session_logs_pk', 'p',
      'PRIMARY KEY (organization_id, session_id, athlete_id)')} as primary_key_ready,
    ${constraintIs('pilot_athlete_session_logs_athlete_fk', 'f',
      'FOREIGN KEY (organization_id, athlete_id) REFERENCES pilot.athletes(organization_id, athlete_id) ON DELETE CASCADE')} as athlete_fk_ready,
    ${constraintIs('pilot_athlete_session_logs_session_fk', 'f',
      'FOREIGN KEY (organization_id, session_id) REFERENCES pilot.sessions(organization_id, session_id) ON DELETE CASCADE')} as session_fk_ready,
    ${constraintIs('pilot_athlete_session_logs_session_quality_check', 'c',
      'CHECK (((session_quality IS NULL) OR ((session_quality >= 1) AND (session_quality <= 5))))')} as session_quality_check_ready,
    ${constraintIs('pilot_athlete_session_logs_first_technical_failure_check', 'c',
      'CHECK (((first_technical_failure IS NULL) OR (char_length(first_technical_failure) <= 300)))')} as first_technical_failure_check_ready,
    ${constraintIs('pilot_athlete_session_logs_next_training_adjustment_check', 'c',
      'CHECK (((next_training_adjustment IS NULL) OR (char_length(next_training_adjustment) <= 300)))')} as next_training_adjustment_check_ready,
    (
      -- Only the keys and checks above: no other key, check, exclusion or constraint trigger rides
      -- along. (NOT NULL is asserted per column; PostgreSQL 18 also lists it here as contype 'n'.)
      select count(*) = 6 from pg_constraint
       where conrelid = to_regclass('${TABLE}') and contype in ('p', 'u', 'f', 'c', 'x', 't')
    ) as constraint_set_ready,
    ${indexIs('idx_athlete_session_logs_athlete', TABLE, false,
      ['organization_id', 'athlete_id'])} as athlete_index_ready,
    (
      -- This file must not disturb pilot.sessions' own key, on its own two columns: it is what the
      -- session key points at.
      select count(*) = 1 from pg_constraint
       where conrelid = to_regclass('pilot.sessions') and conname = 'pilot_sessions_pk' and contype = 'p'
         and pg_get_constraintdef(oid) = 'PRIMARY KEY (organization_id, session_id)'
    ) as sessions_key_intact
`;

export async function applyMigrationTransaction(client, sql) {
  // READ COMMITTED on purpose: the re-key's row check (PR 3b) runs after its table lock, and must see
  // rows committed before that lock, whatever the server's default isolation is.
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  try {
    // Adding a foreign key takes a SHARE ROW EXCLUSIVE lock on the table it points at
    // (pilot.sessions, pilot.athletes), which holds their writes for a moment on the first apply.
    // Rather than queue behind a long transaction (and hold up every check-out behind this one),
    // give up and let the operator re-run in a quieter moment. Nothing is half-applied: it is one
    // transaction. A re-run finds every constraint by name and adds none.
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
      throw new Error(`ATHLETE_SESSION_LOGS_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_athlete_session_logs_migration.sql',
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
  console.log(`Applied athlete session logs migration: ${migrationPath}`);
  console.log('PILOT ATHLETE SESSION LOGS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT ATHLETE SESSION LOGS MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
