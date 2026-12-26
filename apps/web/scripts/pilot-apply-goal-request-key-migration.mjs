import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the goal request-key migration (WORK ITEM A-013c) inside one
// transaction. The operator names the host and database they believe they are
// pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses
// before connecting. Shaped as pilot-apply-athlete-injury-request-key-migration.mjs,
// with the busy-lock retry of pilot-apply-athlete-track-session-issues-migration.mjs.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

// Readiness asserts the result, not the attempt, each piece looked up ON
// pilot.goals so a same-named object elsewhere does not pass: the column as
// nullable text with no default (a default would give every goal made without a
// key the same key, and an athlete's second would be refused); the check,
// validated, and the unique index, valid, each compared in full with the
// definition PostgreSQL prints for this migration's own.
const EXPECTED_CHECK = 'CHECK (((request_key IS NULL) OR ((length(btrim(request_key)) > 0) AND (length(request_key) <= 200))))';
const EXPECTED_INDEX = 'CREATE UNIQUE INDEX pilot_goals_one_per_request_key ON pilot.goals USING btree (organization_id, athlete_id, request_key) WHERE (request_key IS NOT NULL)';

const READINESS_QUERY = `
  select
    to_regclass('pilot.goals') is not null as table_ready,
    exists (
      select 1 from pg_attribute a
       where a.attrelid = to_regclass('pilot.goals')
         and a.attname = 'request_key' and not a.attisdropped
         and a.atttypid = 'text'::regtype and not a.attnotnull and not a.atthasdef
    ) as column_ready,
    exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('pilot.goals')
         and c.conname = 'pilot_goals_request_key_check'
         and c.contype = 'c' and c.convalidated
         and pg_get_constraintdef(c.oid) = $1
    ) as check_ready,
    exists (
      select 1 from pg_index i
       where i.indexrelid = to_regclass('pilot.pilot_goals_one_per_request_key')
         and i.indrelid = to_regclass('pilot.goals')
         and i.indisvalid and i.indisready and i.indislive
         and pg_get_indexdef(i.indexrelid) = $2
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
  if (error instanceof MigrationRefusal || (error instanceof Error && TARGET_REFUSALS.has(error.message))) return error.message;
  return `GOAL_REQUEST_KEY_APPLY_FAILED (${sqlState(error)})`;
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // Every goal read and write waits behind this lock, so a wait for it gives up
    // after 10 seconds (55P03) rather than queue them behind a long transaction,
    // and no statement runs past 30 seconds. Nothing is half-applied.
    await client.query("set local lock_timeout = '10s'");
    await client.query("set local statement_timeout = '30s'");
    await client.query(sql);
    // The catalog's printers leave out `pilot.` when pilot is on the search_path; read with only the catalog on it.
    await client.query('set local search_path to pg_catalog');
    const readiness = await client.query(READINESS_QUERY, [EXPECTED_CHECK, EXPECTED_INDEX]);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new MigrationRefusal(`GOAL_REQUEST_KEY_NOT_READY: ${missing.join(', ')}`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

// A busy lock (55P03) ends one attempt with nothing applied; the whole
// transaction is tried 5 times, 2 to 5 s apart.
export const LOCK_RETRY = { attempts: 5, delayMs: () => 2_000 + Math.floor(Math.random() * 3_001) };

export async function applyMigrationWithRetry(client, sql, { attempts = LOCK_RETRY.attempts, delayMs = LOCK_RETRY.delayMs, onRetry = () => {} } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await applyMigrationTransaction(client, sql);
      return attempt;
    } catch (error) {
      if (error?.code !== '55P03') throw error;
      if (attempt >= attempts) {
        throw new MigrationRefusal(`GOAL_REQUEST_KEY_LOCK_BUSY: a lock was still held after ${attempts} attempts (${sqlState(error)}); nothing was applied, re-run in a quiet window`);
      }
      await onRetry(attempt, error);
      await new Promise((resolve) => setTimeout(resolve, delayMs()));
    }
  }
}

export async function run() {
  const connectionString = process.env.AZURE_POSTGRES_CONNECTION_STRING?.trim();
  if (!connectionString) throw new MigrationRefusal('MISSING_AZURE_POSTGRES_CONNECTION_STRING');
  const target = assertDeclaredWriteTargetFromEnv(connectionString);

  const migrationPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../infra/azure/pilot_slice_postgres_goal_request_key_migration.sql',
  );
  const sql = await fs.readFile(migrationPath, 'utf8');
  const client = new Client({ connectionString, ssl: sslConfig() });
  // A connection lost mid-run also rejects the waiting query, which is what gets
  // reported; without a listener Node would print the driver's error and stack.
  client.on('error', () => {});
  try {
    await client.connect();
  } catch (error) {
    throw new MigrationRefusal(`GOAL_REQUEST_KEY_CONNECT_FAILED (${sqlState(error)})`);
  }
  try {
    const attempts = await applyMigrationWithRetry(client, sql, {
      onRetry: (attempt, error) => console.error(`lock busy on attempt ${attempt} of ${LOCK_RETRY.attempts}, nothing applied, retrying (${sqlState(error)})`),
    });
    console.log(`attempts: ${attempts}`);
  } finally {
    await client.end();
  }

  console.log(`target_hostname: ${target.hostname}`);
  console.log(`target_database: ${target.database}`);
  console.log(`Applied goal request key migration: ${migrationPath}`);
  console.log('PILOT GOAL REQUEST KEY MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT GOAL REQUEST KEY MIGRATION FAIL');
    console.error(describeFailure(error));
    process.exit(1);
  }
}
