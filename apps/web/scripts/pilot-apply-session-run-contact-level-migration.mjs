import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the session-run-contact-level migration (SP-14; lane SP14, PR SP14-1:
// a member's contact level on the session's presence row, and the session's own
// level on the run) inside one transaction. The operator names the host and
// database they believe they are pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME /
// _DATABASE); a mismatch refuses before connecting. Shaped as
// pilot-apply-medical-restriction-issuer-migration.mjs.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const MARKS = `to_regclass('pilot.session_run_athletes')`;
const RUNS = `to_regclass('pilot.session_script_runs')`;

/** The contact ladder (vocabularies.ts contact_level), in its order. */
export const CONTACT_LEVELS = ['none', 'light_technical', 'conditioned', 'controlled_sparring', 'open_sparring'];

const ladder = CONTACT_LEVELS.map((level) => `'${level}'::text`).join(', ');

/** Each check as PostgreSQL prints it once this migration has run: the five levels, no more. */
export const MEMBER_LEVEL_CHECK_DEFINITION = `CHECK ((contact_level = ANY (ARRAY[${ladder}])))`;
export const SESSION_LEVEL_CHECK_DEFINITION = `CHECK ((contact_level_reached = ANY (ARRAY[${ladder}])))`;

const quoted = (text) => `'${text.replace(/'/g, "''")}'`;

/**
 * A nullable text column with no default, present and not dropped. A default would stamp every new
 * row with a level nobody chose, and 'none' would read as "no contact" (as the session-run-class
 * runner refuses a default for its columns).
 */
const textColumn = (table, name) => `exists (
      select 1 from pg_attribute
       where attrelid = ${table} and attname = '${name}' and not attisdropped
         and atttypid = 'text'::regtype and not attnotnull and not atthasdef
    )`;

/** A validated check whose printed definition is exactly the expected one. */
const exactCheck = (table, name, definition) => `exists (
      select 1 from pg_constraint c
       where c.conrelid = ${table} and c.conname = '${name}'
         and c.contype = 'c' and c.convalidated
         and pg_get_constraintdef(c.oid) = ${quoted(definition)}
    )`;

// Readiness asserts the result, not the attempt: both columns and both checks
// are read back from the catalog, and a database where either column is missing,
// not null, another type or given a default, or either check is missing,
// narrower, wider or not validated, is refused.
const READINESS_QUERY = `
  select
    ${MARKS} is not null and ${RUNS} is not null as tables_ready,
    ${textColumn(MARKS, 'contact_level')} as member_level_column_ready,
    ${textColumn(RUNS, 'contact_level_reached')} as session_level_column_ready,
    ${exactCheck(MARKS, 'pilot_session_run_athletes_contact_level_check', MEMBER_LEVEL_CHECK_DEFINITION)} as member_level_check_ready,
    ${exactCheck(RUNS, 'pilot_ssrun_contact_level_reached_check', SESSION_LEVEL_CHECK_DEFINITION)} as session_level_check_ready
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The first apply takes an exclusive lock on pilot.session_script_runs and
    // then pilot.session_run_athletes (a new column and check on each, in the
    // order the app locks them), which a live session writes to. Rather than queue behind a long transaction already
    // holding a lock on either, give up and let the operator re-run in a quieter
    // moment. Nothing is half-applied: it is one transaction. A re-run of an
    // applied migration reads the catalog and alters neither table.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`SESSION_RUN_CONTACT_LEVEL_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_session_run_contact_level_migration.sql',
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
  console.log(`Applied session run contact level migration: ${migrationPath}`);
  console.log('PILOT SESSION RUN CONTACT LEVEL MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT SESSION RUN CONTACT LEVEL MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
