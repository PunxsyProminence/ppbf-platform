import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the behaviour-key-direction migration (ALGO-BEHAVIOUR-DIRECTION: a
// behaviour name can say which way is better) inside one transaction. The
// operator names the host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting. Apply it before any code that reads or writes the column is
// deployed.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

// Readiness asserts the result, not the attempt: the column as nullable text with
// no default (a default would answer for the coach); its check whole, as the
// catalog prints it, and validated; the guard's stored body, which must be the
// file's own; and its trigger on the table, before each row, for insert, delete
// and an update of any column, with no condition, in force.
const EXPECTED_CHECK = "CHECK ((improvement_direction = ANY (ARRAY['decrease'::text, 'increase'::text])))";

const READINESS_QUERY = `
  select
    exists (
      select 1 from pg_attribute a
       where a.attrelid = to_regclass('pilot.behaviour_keys')
         and a.attname = 'improvement_direction' and not a.attisdropped
         and a.atttypid = 'text'::regtype and not a.attnotnull and not a.atthasdef
    ) as column_ready,
    exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('pilot.behaviour_keys')
         and c.conname = 'pilot_behaviour_keys_improvement_direction_check'
         and c.contype = 'c' and c.convalidated and pg_get_constraintdef(c.oid) = $1
    ) as check_ready,
    exists (
      select 1 from pg_proc p where p.oid = to_regprocedure('pilot.behaviour_keys_guard()') and p.prosrc = $2
    ) as guard_ready,
    exists (
      select 1 from pg_trigger t
       where t.tgrelid = to_regclass('pilot.behaviour_keys') and t.tgname = 'trg_behaviour_keys_guard'
         and not t.tgisinternal and t.tgenabled in ('O', 'A') and t.tgtype = 31 and t.tgqual is null and t.tgattr = ''::int2vector
         and t.tgfoid = to_regprocedure('pilot.behaviour_keys_guard()')
    ) as trigger_ready
`;

/** The guard's body as the migration file gives it, which is what PostgreSQL stores. */
function guardBody(sql) {
  return sql.split('$behaviour_keys_guard$')[1] ?? null;
}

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

// The migration file's own refusal, word for word; any other text raised in the database is not printed.
const PREREQUISITE_REFUSAL = 'BEHAVIOUR_KEY_DIRECTION_NOT_READY: pilot.behaviour_keys does not exist -- apply the learning-loop migration first';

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
    || (error instanceof Error && (TARGET_REFUSALS.has(error.message) || error.message === PREREQUISITE_REFUSAL))) return error.message;
  return `BEHAVIOUR_KEY_DIRECTION_APPLY_FAILED (${sqlState(error)})`;
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The first apply takes an exclusive lock on the names, which every coach
    // report reads. A wait longer than this gives up with nothing applied, for
    // the operator to re-run in a quieter moment.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY, [EXPECTED_CHECK, guardBody(sql)]);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new MigrationRefusal(`BEHAVIOUR_KEY_DIRECTION_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_behaviour_key_direction_migration.sql',
  );
  const sql = await fs.readFile(migrationPath, 'utf8');
  const client = new Client({ connectionString, ssl: sslConfig() });
  // A connection lost mid-run also rejects the waiting query (or the next one), which is what
  // gets reported; without a listener Node would print the driver's error and stack.
  client.on('error', () => {});
  try {
    await client.connect();
  } catch (error) {
    throw new MigrationRefusal(`BEHAVIOUR_KEY_DIRECTION_CONNECT_FAILED (${sqlState(error)})`);
  }
  try {
    await applyMigrationTransaction(client, sql);
  } finally {
    await client.end();
  }

  console.log(`target_hostname: ${target.hostname}`);
  console.log(`target_database: ${target.database}`);
  console.log(`Applied behaviour key direction migration: ${migrationPath}`);
  console.log('PILOT BEHAVIOUR KEY DIRECTION MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT BEHAVIOUR KEY DIRECTION MIGRATION FAIL');
    console.error(describeFailure(error));
    process.exit(1);
  }
}
