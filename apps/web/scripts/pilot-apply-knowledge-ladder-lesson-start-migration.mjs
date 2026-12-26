import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the knowledge-ladder-lesson-start migration (WORK ITEM ALGO-SIA23-RULE: a lesson stands on the pattern snapshot current when
// its intervention began) inside one transaction. The operator names the host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before connecting. Shaped as
// pilot-apply-athlete-track-session-issues-migration.mjs.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const SNAPSHOTS = 'pilot.knowledge_ladder_snapshots';

// Readiness asserts the result, not the attempt: the two functions with the types they return, the insert guard without its
// "current now" clause and its trigger, BEFORE (2) ROW (1) on INSERT (4), DELETE (8) and UPDATE (16), and the lesson-start trigger on its table, BEFORE (2) ROW (1) on INSERT (4) alone, firing in ordinary
// sessions, calling its function, and named to fire after the guard. Each name says which one failed.
const READINESS_QUERY = `
  select
    coalesce((select p.prorettype = 'uuid'::regtype from pg_proc p
               where p.oid = to_regprocedure('pilot.knowledge_ladder_snapshot_when_begun(text, text)')), false) as snapshot_when_begun_ready,
    coalesce((select p.prorettype = 'boolean'::regtype from pg_proc p
               where p.oid = to_regprocedure('pilot.knowledge_ladder_established_when_begun(text, text)')), false) as established_when_begun_ready,
    coalesce((select position('knowledge_ladder_established_in_context(' in p.prosrc) = 0 from pg_proc p
               where p.oid = to_regprocedure('pilot.knowledge_ladder_snapshots_guard()')), false) as snapshots_guard_ready,
    exists (
      select 1 from pg_trigger t
       where t.tgrelid = to_regclass('${SNAPSHOTS}') and t.tgname = 'trg_knowledge_ladder_snapshots_guard'
         and not t.tgisinternal and t.tgenabled in ('O', 'A') and t.tgtype = 31 and t.tgqual is null
         and t.tgfoid = to_regprocedure('pilot.knowledge_ladder_snapshots_guard()')
    ) as guard_trigger_ready,
    exists (
      select 1 from pg_trigger t
       where t.tgrelid = to_regclass('${SNAPSHOTS}') and t.tgname = 'trg_knowledge_ladder_snapshots_lesson_start'
         and not t.tgisinternal and t.tgenabled in ('O', 'A') and t.tgtype = 7 and t.tgqual is null
         and t.tgfoid = to_regprocedure('pilot.knowledge_ladder_lesson_start_guard()')
    ) as lesson_start_trigger_ready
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

// The migration file's own refusal, word for word; any other text raised in the database is not printed.
const PREREQUISITE_REFUSALS = new Set([
  'KNOWLEDGE_LADDER_LESSON_START_NOT_READY: the knowledge ladder does not exist -- apply the knowledge-ladder migration first',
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
  if (error instanceof MigrationRefusal || (error instanceof Error && (TARGET_REFUSALS.has(error.message) || PREREQUISITE_REFUSALS.has(error.message)))) return error.message;
  return `KNOWLEDGE_LADDER_LESSON_START_APPLY_FAILED (${sqlState(error)})`;
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // Replacing the trigger locks the snapshots table. A wait for it gives up after 10 seconds (55P03) rather than queue the ladder's
    // own reads and writes behind a long transaction; no statement runs past 30 seconds, its waits included. Nothing is half-applied.
    await client.query("set local lock_timeout = '10s'");
    await client.query("set local statement_timeout = '30s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new MigrationRefusal(`KNOWLEDGE_LADDER_LESSON_START_NOT_READY: ${missing.join(', ')}`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

// A busy lock (55P03, from the lock_timeout) ends one attempt with
// nothing applied; the whole transaction is tried 5 times, 2 to 5 s apart.
export const LOCK_RETRY = { attempts: 5, delayMs: () => 2_000 + Math.floor(Math.random() * 3_001) };

export async function applyMigrationWithRetry(client, sql, { attempts = LOCK_RETRY.attempts, delayMs = LOCK_RETRY.delayMs, onRetry = () => {} } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await applyMigrationTransaction(client, sql);
      return attempt;
    } catch (error) {
      if (error?.code !== '55P03') throw error;
      if (attempt >= attempts) {
        throw new MigrationRefusal(`KNOWLEDGE_LADDER_LESSON_START_LOCK_BUSY: a lock was still held after ${attempts} attempts (${sqlState(error)}); nothing was applied, re-run in a quiet window`);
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
    '../../../infra/azure/pilot_slice_postgres_knowledge_ladder_lesson_start_migration.sql',
  );
  const sql = await fs.readFile(migrationPath, 'utf8');
  const client = new Client({ connectionString, ssl: sslConfig() });
  // A connection lost mid-run also rejects the waiting query (or the next one), which is what
  // gets reported; without a listener Node would print the driver's error and stack.
  client.on('error', () => {});
  try {
    await client.connect();
  } catch (error) {
    throw new MigrationRefusal(`KNOWLEDGE_LADDER_LESSON_START_CONNECT_FAILED (${sqlState(error)})`);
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
  console.log(`Applied knowledge ladder lesson start migration: ${migrationPath}`);
  console.log('PILOT KNOWLEDGE LADDER LESSON START MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT KNOWLEDGE LADDER LESSON START MIGRATION FAIL');
    console.error(describeFailure(error));
    process.exit(1);
  }
}
