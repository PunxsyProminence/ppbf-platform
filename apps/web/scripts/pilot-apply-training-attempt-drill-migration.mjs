import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the training-attempt-drill migration (lane ATTEMPT-DRILL-1: an attempt
// can name the library drill it was made at) inside one transaction. The operator
// names the host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting. It must be applied before any code that reads or writes the column
// is deployed.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

// Readiness asserts the result, not the attempt. The key and the index are
// compared whole, as the catalog prints them, so a same-named one with other
// columns, a delete action or NOT VALID is not ready. The count refuses a second
// key from the attempts onto the library.
const ATTEMPTS = `to_regclass('pilot.training_attempts')`;
const LIBRARY = `to_regclass('pilot.drill_library')`;

const READINESS_QUERY = `
  select
    exists (
      select 1 from pg_attribute a
       where a.attrelid = ${ATTEMPTS} and a.attname = 'drill_id' and not a.attisdropped
         and a.atttypid = 'text'::regtype and not a.attnotnull and not a.atthasdef
    ) as column_ready,
    exists (
      select 1 from pg_constraint c
       where c.conrelid = ${ATTEMPTS} and c.conname = 'pilot_training_attempts_drill_fk'
         and c.contype = 'f' and c.convalidated
         and pg_get_constraintdef(c.oid) =
           'FOREIGN KEY (organization_id, drill_id) REFERENCES pilot.drill_library(organization_id, drill_id)'
    ) as key_ready,
    (select count(*) from pg_constraint c
      where c.conrelid = ${ATTEMPTS} and c.confrelid = ${LIBRARY} and c.contype = 'f') = 1 as only_key_ready,
    exists (
      select 1 from pg_index x
       where x.indexrelid = to_regclass('pilot.idx_training_attempts_drill') and x.indisvalid
         and pg_get_indexdef(x.indexrelid) =
           'CREATE INDEX idx_training_attempts_drill ON pilot.training_attempts USING btree (organization_id, drill_id) WHERE (drill_id IS NOT NULL)'
    ) as index_ready
`;

/** A refusal this runner words itself: its message is safe to print. */
class MigrationRefusal extends Error {}

// The refusals of the connection-target guard (lib/postgres-write-target.mjs): bare tokens.
const TARGET_REFUSALS = new Set([
  'INVALID_POSTGRES_CONNECTION_STRING',
  'INVALID_POSTGRES_PROTOCOL',
  'INCOMPLETE_POSTGRES_TARGET',
  'MISSING_PPBF_EXPECTED_POSTGRES_HOSTNAME',
  'MISSING_PPBF_EXPECTED_POSTGRES_DATABASE',
  'POSTGRES_TARGET_MISMATCH',
]);

// The migration file's own two refusals, word for word; any other text raised in the database is not printed.
const PREREQUISITE_REFUSALS = new Set([
  'TRAINING_ATTEMPT_DRILL_NOT_READY: pilot.training_attempts does not exist -- apply the training-attempts migration first',
  'TRAINING_ATTEMPT_DRILL_NOT_READY: pilot.drill_library does not exist -- apply the drill-library-v3 migration first',
]);

/** Five capitals and digits with at least one digit, so a system code such as EPIPE is not taken for one. */
function sqlState(error) {
  const code = error?.code;
  return typeof code === 'string' && /^(?=.*[0-9])[0-9A-Z]{5}$/.test(code) ? `SQLSTATE ${code}` : 'no SQLSTATE';
}

/**
 * What the log says about a failure. The log is read in a public repository's
 * Actions, and a driver's message can carry a connection detail, so any error
 * not worded here is a fixed message and its SQLSTATE, never its own text.
 */
export function describeFailure(error) {
  if (error instanceof MigrationRefusal
    || (error instanceof Error && (TARGET_REFUSALS.has(error.message) || PREREQUISITE_REFUSALS.has(error.message)))) return error.message;
  return `TRAINING_ATTEMPT_DRILL_APPLY_FAILED (${sqlState(error)})`;
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The .sql header gives the locks. A wait longer than this gives up with
    // nothing applied, for the operator to re-run in a quieter moment.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    // The catalog leaves out `pilot.` when pilot is on the search_path; read with only the catalog on it.
    await client.query('set local search_path to pg_catalog');
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new MigrationRefusal(`TRAINING_ATTEMPT_DRILL_NOT_READY: ${missing.join(', ')}`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

export async function run() {
  const connectionString = process.env.AZURE_POSTGRES_CONNECTION_STRING?.trim();
  if (!connectionString) throw new MigrationRefusal('MISSING_AZURE_POSTGRES_CONNECTION_STRING');
  const target = assertDeclaredWriteTargetFromEnv(connectionString);

  const migrationPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../infra/azure/pilot_slice_postgres_training_attempt_drill_migration.sql',
  );
  const sql = await fs.readFile(migrationPath, 'utf8');
  const client = new Client({ connectionString, ssl: sslConfig() });
  // A connection lost mid-run also rejects the waiting query (or the next one), which is what
  // gets reported; without a listener Node would print the driver's error and stack.
  client.on('error', () => {});
  try {
    await client.connect();
  } catch (error) {
    throw new MigrationRefusal(`TRAINING_ATTEMPT_DRILL_CONNECT_FAILED (${sqlState(error)})`);
  }
  try {
    await applyMigrationTransaction(client, sql);
  } finally {
    await client.end();
  }

  console.log(`target_hostname: ${target.hostname}`);
  console.log(`target_database: ${target.database}`);
  console.log(`Applied training attempt drill migration: ${migrationPath}`);
  console.log('PILOT TRAINING ATTEMPT DRILL MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT TRAINING ATTEMPT DRILL MIGRATION FAIL');
    console.error(describeFailure(error));
    process.exit(1);
  }
}
