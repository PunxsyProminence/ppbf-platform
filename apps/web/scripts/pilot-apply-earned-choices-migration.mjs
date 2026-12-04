import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the earned-choices migration (lane FLOORCARD, FC-2a: the athlete's
// display choices on their earned page) inside one transaction. The operator
// names the host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting. Shaped as pilot-apply-athlete-plan-start-id-migration.mjs.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

// Readiness asserts the result, not the attempt, and names only what THIS
// migration adds, so it refuses a database the migration never reached:
//   * each table exists with its cascading foreign key to pilot.athletes (a
//     same-named table without it would keep a purged athlete's choices);
//   * the closed finish list and the closed item-kind list are enforced (a
//     table without them would take any word).
const READINESS_QUERY = `
  select
    exists (
      select 1 from pg_constraint
       where conname = 'pilot_athlete_earned_choices_athlete_fk'
         and conrelid = to_regclass('pilot.athlete_earned_choices')
         and contype = 'f' and confdeltype = 'c'
         and confrelid = to_regclass('pilot.athletes')
    ) as choices_ready,
    exists (
      select 1 from pg_constraint
       where conname = 'pilot_athlete_earned_choices_finish_check'
         and conrelid = to_regclass('pilot.athlete_earned_choices')
         and contype = 'c'
    ) as finish_check_ready,
    exists (
      select 1 from pg_constraint
       where conname = 'pilot_athlete_earned_item_display_athlete_fk'
         and conrelid = to_regclass('pilot.athlete_earned_item_display')
         and contype = 'f' and confdeltype = 'c'
         and confrelid = to_regclass('pilot.athletes')
    ) as item_display_ready,
    exists (
      select 1 from pg_constraint
       where conname = 'pilot_athlete_earned_item_display_kind_check'
         and conrelid = to_regclass('pilot.athlete_earned_item_display')
         and contype = 'c'
    ) as item_kind_check_ready
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The first apply creates two new tables. Their foreign keys take a SHARE
    // ROW EXCLUSIVE lock on pilot.athletes. Rather than queue behind a long
    // transaction already holding a lock there, with the athletes table's
    // traffic queued behind this one, give up after 10 seconds and let the
    // operator re-run in a quieter moment (LOCKTO-FIX, #2377). Nothing is
    // half-applied: it is one transaction. On a re-run the SQL reads the
    // catalog and creates nothing (earnedChoicesMigration.pg.test.ts pins it).
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`EARNED_CHOICES_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_earned_choices_migration.sql',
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
  console.log(`Applied earned choices migration: ${migrationPath}`);
  console.log('PILOT EARNED CHOICES MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT EARNED CHOICES MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
