import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the intervention-execution option-and-sessions migration (WORK ITEM
// ALGO-IMPROVE-S9-DELIVERED, PR a) inside one transaction. The operator names the host and
// database they believe they are pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a
// mismatch refuses before connecting. It is released alone, before any code that writes the
// columns.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const EXECUTIONS = `to_regclass('pilot.intervention_executions')`;

/** Each column the file adds, and the type the catalog must report for it. */
export const EXPECTED_COLUMNS = [
  ['option_kind', 'text'],
  ['option_lineage_id', 'text'],
  ['option_version', 'integer'],
  ['option_demand_level', 'text'],
  ['option_recorded_on', 'date'],
  ['delivered_session_days', 'date[]'],
];

// Each check, as the catalog prints it with its whitespace collapsed to single spaces, so a
// same-named check with any other rule is not ready.
export const EXPECTED_CHECKS = {
  pilot_intervention_executions_option_check:
    "CHECK ( CASE WHEN (option_kind IS NULL) THEN ((option_lineage_id IS NULL) AND (option_version IS NULL) AND (option_demand_level IS NULL) AND (option_recorded_on IS NULL)) "
    + "ELSE ((option_lineage_id IS NOT NULL) AND (option_lineage_id ~ '[^[:space:]]'::text) AND (option_version IS NOT NULL) AND (option_version >= 1) AND (option_recorded_on IS NOT NULL) AND "
    + "((option_recorded_on >= '0001-01-01'::date) AND (option_recorded_on <= '9999-12-31'::date)) AND "
    + "CASE option_kind WHEN 'drill'::text THEN ((option_demand_level IS NOT NULL) AND (option_demand_level = ANY (ARRAY['A'::text, 'B'::text, 'C'::text]))) "
    + "WHEN 'workout'::text THEN (option_demand_level IS NULL) ELSE false END) END)",
  pilot_intervention_executions_session_days_check:
    'CHECK ( CASE WHEN (delivered_session_days IS NULL) THEN true WHEN (array_ndims(delivered_session_days) IS DISTINCT FROM 1) THEN false '
    + 'WHEN (array_position(delivered_session_days, NULL::date) IS NOT NULL) THEN false '
    + "ELSE (('0001-01-01'::date <= ALL (delivered_session_days)) AND ('9999-12-31'::date >= ALL (delivered_session_days))) END)",
  pilot_intervention_executions_not_delivered_days_check:
    "CHECK (((adherence <> 'not_delivered'::text) OR (delivered_session_days IS NULL)))",
};

const literal = (text) => `'${text.replace(/'/g, "''")}'`;

// Readiness asserts the result, not the attempt, each piece looked up ON
// pilot.intervention_executions so a same-named object elsewhere does not pass: every column
// nullable with no default (a default would fill a fact nobody recorded) and of its type; every
// check validated and compared in full.
const READINESS_QUERY = `
  select
    ${EXECUTIONS} is not null as table_ready,
    ${EXPECTED_COLUMNS.map(([name, type]) => `exists (
      select 1 from pg_attribute a
       where a.attrelid = ${EXECUTIONS} and a.attname = ${literal(name)} and not a.attisdropped
         and format_type(a.atttypid, a.atttypmod) = ${literal(type)} and not a.attnotnull and not a.atthasdef
    ) as ${name}_ready`).join(',\n    ')},
    ${Object.entries(EXPECTED_CHECKS).map(([name, definition]) => `exists (
      select 1 from pg_constraint c
       where c.conrelid = ${EXECUTIONS} and c.conname = ${literal(name)}
         and c.contype = 'c' and c.convalidated
         and regexp_replace(pg_get_constraintdef(c.oid), '[[:space:]]+', ' ', 'g') = ${literal(definition)}
    ) as ${name.replace(/^pilot_intervention_executions_/, '')}_ready`).join(',\n    ')}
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

/** Five capitals and digits with at least one digit, so a system code such as EPIPE is not taken for one. */
function sqlState(error) {
  const code = error?.code;
  return typeof code === 'string' && /^(?=.*[0-9])[0-9A-Z]{5}$/.test(code) ? `SQLSTATE ${code}` : 'no SQLSTATE';
}

/**
 * What the log says about a failure. The log is read in a public repository's Actions, and a
 * driver's message can carry a connection detail, so any error not worded here is a fixed message
 * and its SQLSTATE, never its own text.
 */
export function describeFailure(error) {
  if (error instanceof MigrationRefusal || (error instanceof Error && TARGET_REFUSALS.has(error.message))) return error.message;
  return `INTERVENTION_EXECUTION_OPTION_SESSIONS_APPLY_FAILED (${sqlState(error)})`;
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The first run takes a brief exclusive lock on the executions table, which the live session
    // screen writes to. Rather than queue every write and read behind a long transaction already
    // holding a lock there, give up and let the operator re-run in a quieter moment. Nothing is
    // half-applied: it is one transaction. A re-run waits for no reader, writer or vacuum: the file
    // adds nothing that is already there, comments included, and takes no lock on the table; readiness
    // reads the catalog, and printing a check takes only the lock any SELECT takes.
    await client.query("set local lock_timeout = '10s'");
    // The catalog prints a check's date constants in the session's DateStyle, and readiness compares
    // that text with EXPECTED_CHECKS, written in ISO. A database or role set to another style would
    // otherwise read a correct migration as not ready.
    await client.query("set local datestyle = 'ISO, MDY'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new MigrationRefusal(`INTERVENTION_EXECUTION_OPTION_SESSIONS_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_intervention_execution_option_sessions_migration.sql',
  );
  const sql = await fs.readFile(migrationPath, 'utf8');
  const client = new Client({ connectionString, ssl: sslConfig() });
  // A connection lost mid-run also rejects the waiting query (or the next one), which is what
  // gets reported; without a listener Node would print the driver's error and stack.
  client.on('error', () => {});
  try {
    await client.connect();
  } catch (error) {
    throw new MigrationRefusal(`INTERVENTION_EXECUTION_OPTION_SESSIONS_CONNECT_FAILED (${sqlState(error)})`);
  }
  try {
    await applyMigrationTransaction(client, sql);
  } finally {
    await client.end();
  }

  console.log(`target_hostname: ${target.hostname}`);
  console.log(`target_database: ${target.database}`);
  console.log(`Applied intervention execution option and sessions migration: ${migrationPath}`);
  console.log('PILOT INTERVENTION EXECUTION OPTION SESSIONS MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT INTERVENTION EXECUTION OPTION SESSIONS MIGRATION FAIL');
    console.error(describeFailure(error));
    process.exit(1);
  }
}
