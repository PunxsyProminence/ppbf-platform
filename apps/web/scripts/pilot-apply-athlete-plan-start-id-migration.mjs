import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the athlete-plan-start-id migration (lane TRK-1 of the W6-TRK
// follow-ups: the stored start id on a started plan's blocks, and the index
// under the marks' issue key) inside one transaction. The operator names the
// host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting. Shaped as pilot-apply-medical-restriction-issuer-migration.mjs.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

/** The index as PostgreSQL prints it once this migration has run. */
export const ISSUE_INDEX_DEFINITION =
  'CREATE INDEX idx_athlete_track_session_progress_by_issue ON pilot.athlete_track_session_progress USING btree (organization_id, issue_id) WHERE (issue_id IS NOT NULL)';

// Readiness asserts the result, not the attempt, and names only what THIS
// migration adds, so it refuses a database the migration never reached: the
// column (a nullable uuid) and the index, read back from the catalog with its
// table, columns and predicate. An index of the right name on the wrong table
// or columns, or without the predicate, is refused.
const READINESS_QUERY = `
  select
    exists (
      select 1 from information_schema.columns
       where table_schema = 'pilot' and table_name = 'athlete_development_blocks'
         and column_name = 'start_id' and data_type = 'uuid' and is_nullable = 'YES'
    ) as start_id_ready,
    exists (
      select 1 from pg_indexes
       where schemaname = 'pilot' and tablename = 'athlete_track_session_progress'
         and indexname = 'idx_athlete_track_session_progress_by_issue'
         and indexdef = '${ISSUE_INDEX_DEFINITION.replace(/'/g, "''")}'
    ) as issue_index_ready
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The add column takes an ACCESS EXCLUSIVE lock on
    // pilot.athlete_development_blocks for a moment (no default, so no
    // rewrite), and the index build a SHARE lock on
    // pilot.athlete_track_session_progress. Rather than queue behind a long
    // transaction already holding a lock on either, with every read of the
    // table queued behind this one, give up after 10 seconds and let the
    // operator re-run in a quieter moment (LOCKTO-FIX, #2377). Nothing is
    // half-applied: it is one transaction.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`ATHLETE_PLAN_START_ID_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_athlete_plan_start_id_migration.sql',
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
  console.log(`Applied athlete plan start id migration: ${migrationPath}`);
  console.log('PILOT ATHLETE PLAN START ID MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT ATHLETE PLAN START ID MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
