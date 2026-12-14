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

// Asserts the table, its indexes, every guard ON THIS TABLE (looked up by
// conrelid, not by name alone) and its trigger, so an environment where any
// part of this migration is missing cannot pass readiness.
const READINESS_QUERY = `
  select
    to_regclass('pilot.bout_records') is not null as bout_records_ready,
    (
      select count(*) = 2 from pg_indexes
      where schemaname = 'pilot' and tablename = 'bout_records'
        and indexname in ('idx_bout_records_athlete', 'idx_bout_records_one_live_bout_per_entry')
    ) as indexes_ready,
    (
      select count(*) = 25 from pg_constraint
      where conrelid = to_regclass('pilot.bout_records')
        and conname in (
          'pilot_bout_records_sanctioning_body_check',
          'pilot_bout_records_type_check',
          'pilot_bout_records_scheduled_rounds_check',
          'pilot_bout_records_round_length_check',
          'pilot_bout_records_rounds_completed_check',
          'pilot_bout_records_method_check',
          'pilot_bout_records_result_check',
          'pilot_bout_records_lesson_note_length_check',
          'pilot_bout_records_headgear_check',
          'pilot_bout_records_glove_check',
          'pilot_bout_records_presentation_check',
          'pilot_bout_records_coach_note_check',
          'pilot_bout_records_restriction_issued_check',
          'pilot_bout_records_athlete_fk',
          'pilot_bout_records_entry_fk',
          'pilot_bout_records_restriction_fk',
          'pilot_bout_records_recorded_role_check',
          'pilot_bout_records_linked_result_check',
          'pilot_bout_records_loss_lesson_check',
          'pilot_bout_records_dev_bout_check',
          'pilot_bout_records_restriction_asked_check',
          'pilot_bout_records_restriction_link_check',
          'pilot_bout_records_restriction_answered_check',
          'pilot_bout_records_restriction_linked_check',
          'pilot_bout_records_void_check'
        )
    ) as guards_ready,
    exists (
      select 1 from pg_trigger
      where tgrelid = to_regclass('pilot.bout_records')
        and tgname = 'trg_bout_records_guard'
        and not tgisinternal and tgenabled in ('O', 'A')
    ) as guard_trigger_ready,
    exists (
      select 1 from pg_trigger
      where tgrelid = to_regclass('pilot.external_competition_entries')
        and tgname = 'trg_external_competition_entries_bout_guard'
        and not tgisinternal and tgenabled in ('O', 'A')
    ) as entry_withdraw_guard_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    throw new Error('BOUT_RECORDS_TABLE_NOT_READY');
  }
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The new foreign keys take a brief lock on pilot.organizations,
    // pilot.athletes, the competition entries and pilot.medical_restrictions.
    // Rather than queue behind a long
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
    '../../../infra/azure/pilot_slice_postgres_bout_records_migration.sql',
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
  console.log(`Applied bout records migration: ${migrationPath}`);
  console.log('PILOT BOUT RECORDS MIGRATION PASS');
}

const isMainModule = process.argv[1] === fileURLToPath(import.meta.url);
if (isMainModule) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT BOUT RECORDS MIGRATION FAIL');
    console.error(String(error));
    process.exit(1);
  }
}
