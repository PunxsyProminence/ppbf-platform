import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the scheduler-class-coaching-request migration (SCHED-1 PR c, 22B-F1; App Overwatch on
// #2597, Q3 = A: a private session booked by approving a coaching request names that request)
// inside one transaction. The operator names the host and database they believe they are pointing
// at (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before connecting. Shaped as
// pilot-apply-scheduler-class-plan-migration.mjs, with readiness read under a pinned search_path
// as pilot-apply-drill-easier-links-migration.mjs does. Overwatch applies it; a lane never does.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const CLASSES = `to_regclass('pilot.scheduler_classes')`;

// The database's default collation, the one a `text` column gets when none is named (as the
// class-plan runner reads it).
const DEFAULT_COLLATION = "(select oid from pg_collation where collname = 'default' and collnamespace = 'pg_catalog'::regnamespace)";

/** The one index on the mark, as pg_indexes prints it under search_path pg_catalog. */
export const EXPECTED_INDEX =
  'CREATE UNIQUE INDEX pilot_scheduler_classes_coaching_request ON pilot.scheduler_classes USING btree (organization_id, coaching_request_id) WHERE (coaching_request_id IS NOT NULL)';

// Readiness asserts the result, not the attempt: the column is text, nullable, with no default
// (a default would mark classes nobody booked by approval) and the default collation; the index
// is exactly the partial unique btree above and valid. A missing or looser piece reads false and
// the transaction rolls back.
export const READINESS_QUERY = `
  select
    exists (
      select 1 from pg_attribute a
       where a.attrelid = ${CLASSES} and a.attname = 'coaching_request_id' and not a.attisdropped
         and format_type(a.atttypid, a.atttypmod) = 'text' and not a.attnotnull and not a.atthasdef
         and a.attcollation = ${DEFAULT_COLLATION}
    ) as coaching_request_column_ready,
    exists (
      select 1 from pg_indexes x
        join pg_index i on i.indexrelid = to_regclass('pilot.pilot_scheduler_classes_coaching_request')
       where x.schemaname = 'pilot' and x.indexname = 'pilot_scheduler_classes_coaching_request'
         and x.indexdef = '${EXPECTED_INDEX}' and i.indisvalid
    ) as coaching_request_index_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    const missing = row ? Object.keys(row).filter((key) => row[key] !== true) : ['no row'];
    throw new Error(`SCHEDULER_CLASS_COACHING_REQUEST_NOT_READY:${missing.join(',')}`);
  }
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The first apply takes an exclusive lock on the class table (the new column). Rather than
    // queue class writes behind a long transaction already holding it, give up and let the
    // operator re-run in a quieter moment. Nothing is half-applied: it is one transaction. A
    // re-run reads the catalog and takes no lock on the table.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    // Read readiness with search_path pinned to pg_catalog (the SCHED-1 lane brief's rule, as the
    // drill-easier-links runner does), so the read never resolves a name through whatever schemas
    // the session's search_path holds. set local ends with the transaction.
    await client.query('set local search_path to pg_catalog');
    const readiness = await client.query(READINESS_QUERY);
    assertReadiness(readiness.rows[0]);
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
    '../../../infra/azure/pilot_slice_postgres_scheduler_class_coaching_request_migration.sql',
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
  console.log(`Applied scheduler class coaching request migration: ${migrationPath}`);
  console.log('PILOT SCHEDULER CLASS COACHING REQUEST MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT SCHEDULER CLASS COACHING REQUEST MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
