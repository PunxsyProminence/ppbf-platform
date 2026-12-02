import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

function required(name) {
  const value = process.env[name];
  if (!value?.trim()) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value.trim();
}

export function parseConnectionTarget(connectionString) {
  let parsed;
  try {
    parsed = new URL(connectionString);
  } catch {
    throw new Error('INVALID_POSTGRES_CONNECTION_STRING');
  }

  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    throw new Error('INVALID_POSTGRES_PROTOCOL');
  }

  const hostname = parsed.hostname.toLowerCase();
  const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
  if (!hostname || !database) {
    throw new Error('INCOMPLETE_POSTGRES_TARGET');
  }

  return { hostname, database };
}

function assertExpectedTarget(target, expectedHostname, expectedDatabase) {
  if (
    target.hostname !== expectedHostname.toLowerCase()
    || target.database !== expectedDatabase
  ) {
    throw new Error('POSTGRES_TARGET_MISMATCH');
  }
}

// Same reasoning as db.ts's resolveSslConfig and the other pilot-apply-*
// scripts: production/staging always require TLS.
function resolveSslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') {
    return false;
  }
  return { rejectUnauthorized: true };
}

// Asserts the table, its index, every guard ON THIS TABLE (looked up by
// conrelid, not by name alone) and its trigger, plus the mouthpiece column and
// its check on pilot.sparring_exposure, so an environment where any half of
// this migration is missing cannot pass readiness.
const READINESS_QUERY = `
  select
    to_regclass('pilot.sparring_incidents') is not null as sparring_incidents_ready,
    exists (
      select 1 from pg_indexes
      where schemaname = 'pilot' and tablename = 'sparring_incidents'
        and indexname = 'idx_sparring_incidents_exposure'
    ) as exposure_index_ready,
    (
      select count(*) = 13 from pg_constraint
      where conrelid = to_regclass('pilot.sparring_incidents')
        and conname in (
          'pilot_sparring_incidents_type_check',
          'pilot_sparring_incidents_involved_check',
          'pilot_sparring_incidents_body_area_check',
          'pilot_sparring_incidents_coach_note_check',
          'pilot_sparring_incidents_follow_up_note_check',
          'pilot_sparring_incidents_exposure_fk',
          'pilot_sparring_incidents_recorded_role_check',
          'pilot_sparring_incidents_time_loss_check',
          'pilot_sparring_incidents_time_loss_signed_check',
          'pilot_sparring_incidents_return_signed_check',
          'pilot_sparring_incidents_follow_up_check',
          'pilot_sparring_incidents_report_check',
          'pilot_sparring_incidents_void_check'
        )
    ) as guards_ready,
    exists (
      select 1 from pg_trigger
      where tgrelid = to_regclass('pilot.sparring_incidents')
        and tgname = 'trg_sparring_incidents_guard'
        and not tgisinternal and tgenabled in ('O', 'A')
    ) as guard_trigger_ready,
    exists (
      select 1 from information_schema.columns
      where table_schema = 'pilot' and table_name = 'sparring_exposure'
        and column_name = 'mouthpiece_worn' and is_nullable = 'NO'
        and column_default like '''unknown''%'
    ) as mouthpiece_column_ready,
    exists (
      select 1 from pg_constraint
      where conrelid = to_regclass('pilot.sparring_exposure')
        and conname = 'pilot_sparring_exposure_mouthpiece_check'
    ) as mouthpiece_check_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    throw new Error('SPARRING_INCIDENTS_TABLE_NOT_READY');
  }
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // Adding the column takes a brief exclusive lock on pilot.sparring_exposure,
    // which every sparring save writes. Rather than queue behind a long
    // transaction holding a lock there, give up and let the operator re-run
    // in a quieter moment. Nothing is half-applied: it is one transaction.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    assertReadiness(readiness.rows[0]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

export async function run() {
  const connectionString = required('AZURE_POSTGRES_CONNECTION_STRING');
  const expectedHostname = required('PPBF_EXPECTED_POSTGRES_HOSTNAME');
  const expectedDatabase = required('PPBF_EXPECTED_POSTGRES_DATABASE');

  const target = parseConnectionTarget(connectionString);
  assertExpectedTarget(target, expectedHostname, expectedDatabase);

  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);
  const migrationPath = path.resolve(
    __dirname,
    '../../../infra/azure/pilot_slice_postgres_sparring_incidents_migration.sql',
  );

  const sql = await fs.readFile(migrationPath, 'utf8');

  const client = new Client({
    connectionString,
    ssl: resolveSslConfig(),
  });

  await client.connect();
  try {
    await applyMigrationTransaction(client, sql);
  } finally {
    await client.end();
  }

  console.log(`target_hostname: ${target.hostname}`);
  console.log(`target_database: ${target.database}`);
  console.log(`Applied sparring incidents migration: ${migrationPath}`);
  console.log('PILOT SPARRING INCIDENTS MIGRATION PASS');
}

const isMainModule = process.argv[1] === fileURLToPath(import.meta.url);
if (isMainModule) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT SPARRING INCIDENTS MIGRATION FAIL');
    console.error(String(error));
    process.exit(1);
  }
}
