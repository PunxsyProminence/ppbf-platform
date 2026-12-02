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

// Asserts the table, its index on the PK-01 lookup's columns, every named check
// on this table (looked up by conrelid), the athlete foreign key cascading on
// delete, and the trigger, enabled (O or A), so an environment where any part
// of this migration is missing cannot pass readiness. The SQL drops and re-adds
// every check and replaces the guard function on each run, so their definitions
// are restored before this query reads them. The foreign key and the index are
// created only if missing, so a wrong one is caught here rather than repaired.
const READINESS_QUERY = `
  select
    to_regclass('pilot.app_note_events') is not null as app_note_events_ready,
    exists (
      select 1 from pg_indexes
      where schemaname = 'pilot' and tablename = 'app_note_events'
        and indexname = 'idx_app_note_events_member_note'
        and indexdef like '% USING btree (organization_id, athlete_id, note_key, shown_at)'
    ) as member_note_index_ready,
    (
      select count(*) = 6 from pg_constraint
      where conrelid = to_regclass('pilot.app_note_events')
        and contype = 'c'
        and conname in (
          'pilot_app_note_events_key_check',
          'pilot_app_note_events_source_kind_check',
          'pilot_app_note_events_source_id_check',
          'pilot_app_note_events_display_check',
          'pilot_app_note_events_shown_to_check',
          'pilot_app_note_events_seen_check'
        )
    ) as checks_ready,
    exists (
      select 1 from pg_constraint
      where conrelid = to_regclass('pilot.app_note_events')
        and conname = 'pilot_app_note_events_athlete_fk'
        and contype = 'f'
        and confrelid = to_regclass('pilot.athletes')
        and confdeltype = 'c'
    ) as athlete_fk_ready,
    exists (
      select 1 from pg_trigger
      where tgrelid = to_regclass('pilot.app_note_events')
        and tgname = 'trg_app_note_events_guard'
        and not tgisinternal and tgenabled in ('O', 'A')
    ) as guard_trigger_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    throw new Error('APP_NOTE_EVENTS_TABLE_NOT_READY');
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
    '../../../infra/azure/pilot_slice_postgres_app_note_events_migration.sql',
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
  console.log(`Applied app note events migration: ${migrationPath}`);
  console.log('PILOT APP NOTE EVENTS MIGRATION PASS');
}

const isMainModule = process.argv[1] === fileURLToPath(import.meta.url);
if (isMainModule) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT APP NOTE EVENTS MIGRATION FAIL');
    console.error(String(error));
    process.exit(1);
  }
}
