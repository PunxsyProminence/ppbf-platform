import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the session-script-block-minutes-set migration (lane LIVEMIN-1:
// whether a plan step's minutes were set, so a step with no minutes never
// shows or counts as 5) inside one transaction. The operator names the host
// and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting. Shaped as pilot-apply-athlete-plan-start-day-migration.mjs.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

// Readiness asserts the result, not the attempt, and names only what THIS
// migration adds: the column, a NOT NULL boolean whose default is true (every
// row written before it, and every writer that names no mark, reads set; a
// false default would hide the minutes of every imported or hand-placed step).
// Every name is schema-qualified or a pg_catalog name, so the read holds under
// the pg_catalog search_path it runs with.
const READINESS_QUERY = `
  select
    exists (
      select 1 from pg_catalog.pg_attribute a
        join pg_catalog.pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
       where a.attrelid = pg_catalog.to_regclass('pilot.session_script_blocks')
         and a.attname = 'minutes_set' and not a.attisdropped
         and a.atttypid = 'pg_catalog.bool'::pg_catalog.regtype and a.attnotnull
         and pg_catalog.pg_get_expr(d.adbin, d.adrelid) = 'true'
    ) as minutes_set_ready
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The first apply adds the column under an ACCESS EXCLUSIVE lock on
    // pilot.session_script_blocks (a constant default, so no rewrite). Rather than
    // queue behind a long transaction already holding a lock on it, with the
    // table's traffic queued behind this one, give up after 10 seconds and let
    // the operator re-run in a quieter moment (LOCKTO-FIX, #2377). Nothing is
    // half-applied: it is one transaction. On a re-run the SQL reads the
    // catalog and locks nothing (its header says how).
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    // Readiness is read with search_path pinned to pg_catalog, as every runner
    // since the OVERWATCH merge check on #2486 does, so nothing on the session's
    // search_path can stand in for a catalog name. set local ends with the
    // transaction.
    await client.query('set local search_path to pg_catalog');
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`SESSION_SCRIPT_BLOCK_MINUTES_SET_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_session_script_block_minutes_set_migration.sql',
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
  console.log(`Applied session script block minutes set migration: ${migrationPath}`);
  console.log('PILOT SESSION SCRIPT BLOCK MINUTES SET MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT SESSION SCRIPT BLOCK MINUTES SET MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
