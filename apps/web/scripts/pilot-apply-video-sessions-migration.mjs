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

// Asserts the table AND BOTH indexes, because the route-borne DDL this
// replaces created all three. An environment that got the table from that
// route but never the indexes would otherwise pass a table-only readiness
// check while /api/pilot/video/list and the per-athlete lookup stayed
// unindexed -- and the whole point of this migration is to stop the schema's
// completeness from depending on deploy history.
const READINESS_QUERY = `
  select
    to_regclass('pilot.video_sessions') is not null as video_sessions_ready,
    exists (
      select 1
      from pg_indexes
      where schemaname = 'pilot'
        and indexname = 'idx_video_sessions_org_created'
    ) as video_sessions_org_index_ready,
    exists (
      select 1
      from pg_indexes
      where schemaname = 'pilot'
        and indexname = 'idx_video_sessions_athlete'
    ) as video_sessions_athlete_index_ready,
    -- Scan bookkeeping (#49). Asserted column by column rather than as a
    -- table-exists check, because the failure this guards against is an
    -- environment that got video_sessions from the old route DDL and would
    -- otherwise report "ready" while the sweep's claim query referenced
    -- columns that are not there.
    (
      select count(*) = 6
      from information_schema.columns
      where table_schema = 'pilot'
        and table_name = 'video_sessions'
        and column_name in (
          'scan_state', 'scan_detail', 'scan_attempts',
          'scan_claimed_at', 'scan_next_attempt_at', 'scanned_at'
        )
    ) as video_sessions_scan_columns_ready,
    exists (
      select 1
      from pg_constraint
      where conrelid = 'pilot.video_sessions'::regclass
        and conname = 'video_sessions_scan_state_check'
    ) as video_sessions_scan_state_check_ready,
    exists (
      select 1
      from pg_indexes
      where schemaname = 'pilot'
        and indexname = 'idx_video_sessions_scan_queue'
    ) as video_sessions_scan_index_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    throw new Error('VIDEO_SESSIONS_TABLE_NOT_READY');
  }
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  await client.query("set local lock_timeout = '10s'");
  try {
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
    '../../../infra/azure/pilot_slice_postgres_video_sessions_migration.sql',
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
  console.log(`Applied video_sessions migration: ${migrationPath}`);
  console.log('PILOT VIDEO SESSIONS MIGRATION PASS');
}

const isMainModule = process.argv[1] === fileURLToPath(import.meta.url);
if (isMainModule) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT VIDEO SESSIONS MIGRATION FAIL');
    console.error(String(error));
    process.exit(1);
  }
}
