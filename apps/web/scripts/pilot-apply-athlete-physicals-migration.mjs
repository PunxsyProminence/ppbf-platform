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
// conrelid, not by name alone) and its trigger, so an environment where any
// part of this migration is missing cannot pass readiness.
const READINESS_QUERY = `
  select
    to_regclass('pilot.athlete_physicals') is not null as athlete_physicals_ready,
    exists (
      select 1 from pg_indexes
      where schemaname = 'pilot' and tablename = 'athlete_physicals'
        and indexname = 'idx_athlete_physicals_athlete'
    ) as athlete_index_ready,
    (
      select count(*) = 12 from pg_constraint
      where conrelid = to_regclass('pilot.athlete_physicals')
        and conname in (
          'pilot_athlete_physicals_form_check',
          'pilot_athlete_physicals_signer_check',
          'pilot_athlete_physicals_ekg_result_check',
          'pilot_athlete_physicals_note_check',
          'pilot_athlete_physicals_athlete_fk',
          'pilot_athlete_physicals_masters_signer_check',
          'pilot_athlete_physicals_outcome_check',
          'pilot_athlete_physicals_masters_extras_check',
          'pilot_athlete_physicals_ekg_check',
          'pilot_athlete_physicals_rescind_check',
          'pilot_athlete_physicals_recorded_role_check',
          'pilot_athlete_physicals_void_check'
        )
    ) as guards_ready,
    exists (
      select 1 from pg_trigger
      where tgrelid = to_regclass('pilot.athlete_physicals')
        and tgname = 'trg_athlete_physicals_guard'
        and not tgisinternal and tgenabled in ('O', 'A')
    ) as guard_trigger_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    throw new Error('ATHLETE_PHYSICALS_TABLE_NOT_READY');
  }
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The new foreign keys take a brief lock on pilot.athletes and
    // pilot.organizations. Rather than
    // queue behind a long transaction holding a lock there, give up and let
    // the operator re-run in a quieter moment. Nothing is half-applied.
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
    '../../../infra/azure/pilot_slice_postgres_athlete_physicals_migration.sql',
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
  console.log(`Applied athlete physicals migration: ${migrationPath}`);
  console.log('PILOT ATHLETE PHYSICALS MIGRATION PASS');
}

const isMainModule = process.argv[1] === fileURLToPath(import.meta.url);
if (isMainModule) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT ATHLETE PHYSICALS MIGRATION FAIL');
    console.error(String(error));
    process.exit(1);
  }
}
