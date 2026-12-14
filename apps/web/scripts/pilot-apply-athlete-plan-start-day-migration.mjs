import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the athlete-plan-start-day migration (lane REDATE-1: the day a
// started plan was started on, kept on its blocks so a re-sent original day
// after a re-date writes nothing) inside one transaction. The operator names
// the host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting. Shaped as pilot-apply-athlete-plan-start-id-migration.mjs.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

// Readiness asserts the result, not the attempt, and names only what THIS
// migration adds: the column, a nullable date with NO DEFAULT (a default would
// give every block written by hand or by older code a start day, and a later
// start on that day would be read as a repeat of it). Every name is
// schema-qualified or a pg_catalog name, so the read holds under the
// pg_catalog search_path it runs with.
const READINESS_QUERY = `
  select
    exists (
      select 1 from pg_catalog.pg_attribute a
       where a.attrelid = pg_catalog.to_regclass('pilot.athlete_development_blocks')
         and a.attname = 'start_day' and not a.attisdropped
         and a.atttypid = 'pg_catalog.date'::pg_catalog.regtype and not a.attnotnull and not a.atthasdef
    ) as start_day_ready
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The first apply adds the column under an ACCESS EXCLUSIVE lock on
    // pilot.athlete_development_blocks (no default, so no rewrite). Rather than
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
      throw new Error(`ATHLETE_PLAN_START_DAY_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_athlete_plan_start_day_migration.sql',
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
  console.log(`Applied athlete plan start day migration: ${migrationPath}`);
  console.log('PILOT ATHLETE PLAN START DAY MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT ATHLETE PLAN START DAY MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
