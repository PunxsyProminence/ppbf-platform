import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the athlete recovery check-in measures migration (lane NUTRI-1, PR 1: sleep opportunity
// and perceived fatigue on pilot.athlete_check_ins) inside one transaction. The operator names the
// host and database they believe they are pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME /
// _DATABASE); a mismatch refuses before connecting.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

// A check by name ON its own table, compared to the exact text PostgreSQL prints for this
// migration's own check (runs of whitespace collapsed). A same-named check that admits more fails.
function checkIs(name, definition) {
  return `exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('pilot.athlete_check_ins')
         and c.contype = 'c' and c.convalidated
         and c.conname = '${name}'
         and regexp_replace(pg_get_constraintdef(c.oid), '[[:space:]]+', ' ', 'g')
           = '${definition.replace(/'/g, "''")}'
    )`;
}

// A nullable column on pilot.athlete_check_ins of exactly this type, with no default: the
// migration invents no value for a row that did not report one.
function columnIs(column, type) {
  return `exists (
      select 1 from pg_attribute a
       where a.attrelid = to_regclass('pilot.athlete_check_ins')
         and a.attname = '${column}' and a.attnum > 0 and not a.attisdropped
         and format_type(a.atttypid, a.atttypmod) = '${type}'
         and not a.attnotnull and not a.atthasdef
    )`;
}

// Readiness asserts the result, not the attempt. Each name says which object failed. The columns
// and the checks are asserted separately because the migration adds them in separate statements:
// an environment that gained the columns without the checks would accept a fatigue of 47.
const READINESS_QUERY = `
  select
    ${columnIs('sleep_opportunity_hours', 'numeric(3,1)')} as sleep_opportunity_hours_column_ready,
    ${checkIs('pilot_athlete_check_ins_sleep_opportunity_hours_check',
      'CHECK (((sleep_opportunity_hours IS NULL) OR ((sleep_opportunity_hours >= (0)::numeric) AND (sleep_opportunity_hours <= (24)::numeric))))')} as sleep_opportunity_hours_check_ready,
    ${columnIs('fatigue', 'integer')} as fatigue_column_ready,
    ${checkIs('pilot_athlete_check_ins_fatigue_check',
      'CHECK (((fatigue IS NULL) OR ((fatigue >= 1) AND (fatigue <= 5))))')} as fatigue_check_ready,
    (
      -- This file must not disturb the measures already on the table.
      select count(*) = 3 from pg_attribute
       where attrelid = to_regclass('pilot.athlete_check_ins')
         and attname in ('sleep_hours', 'energy', 'soreness') and attnum > 0 and not attisdropped
    ) as pre_existing_intact
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // ALTERs on pilot.athlete_check_ins take a brief exclusive lock. Rather than queue behind a
    // long transaction (and hold up every check-in behind this one), give up and let the operator
    // re-run in a quieter moment. Nothing is half-applied: it is one transaction.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`ATHLETE_RECOVERY_CHECKIN_MEASURES_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_athlete_recovery_checkin_measures_migration.sql',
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
  console.log(`Applied athlete recovery check-in measures migration: ${migrationPath}`);
  console.log('PILOT ATHLETE RECOVERY CHECK-IN MEASURES MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT ATHLETE RECOVERY CHECK-IN MEASURES MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
