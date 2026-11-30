import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

// Applies the athlete track session progress migration (lane W6-TRK, TRK-4)
// inside one transaction, with the same target-verification discipline as every
// other pilot:apply-* script: the operator must state which host and database
// they believe they are pointing at, and a mismatch refuses before any DDL runs.
//
// The verification half below is the foundation runner's, unchanged. What
// differs is the readiness assertion, which must be able to fail on a database
// this migration never reached -- see the note above READINESS_QUERY.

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

function resolveSslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') {
    return false;
  }
  return { rejectUnauthorized: true };
}

// Every clause names something added HERE, so this assertion can genuinely
// refuse a database this migration never reached (the property
// migrationReadinessGates.pg.test.ts holds runners to): the table, its columns,
// the primary key, the state check, the three foreign keys and the index. The
// foreign-key clauses check confrelid as well as the name, because a constraint
// carrying the right name against the wrong table is exactly the mistake a
// half-applied migration leaves behind.
const READINESS_QUERY = `
  select
    exists (
      select 1 from information_schema.columns
      where table_schema = 'pilot' and table_name = 'athlete_track_session_progress'
        and column_name = 'state' and is_nullable = 'NO'
    ) as state_column_ready,
    -- All nine columns, and each of the eight required ones still NOT NULL
    -- (issue_id is the one optional column). CREATE TABLE IF NOT EXISTS repairs
    -- neither a dropped column nor a dropped NOT NULL (W6-FIX, Codex on #2273).
    (
      select count(*) = 9 from information_schema.columns
      where table_schema = 'pilot' and table_name = 'athlete_track_session_progress'
        and (
          (column_name in ('organization_id', 'block_id', 'block_session_id', 'state',
                           'marked_on', 'marked_by_account_id', 'created_at', 'updated_at')
            and is_nullable = 'NO')
          or column_name = 'issue_id'
        )
    ) as columns_ready,
    exists (
      select 1 from pg_constraint
      where conrelid = to_regclass('pilot.athlete_track_session_progress')
        and contype = 'p'
        and conname = 'pilot_athlete_track_session_progress_pkey'
    ) as primary_key_ready,
    exists (
      select 1 from pg_constraint
      where conrelid = to_regclass('pilot.athlete_track_session_progress')
        and contype = 'c'
        and conname = 'pilot_athlete_track_session_progress_state_check'
    ) as state_check_ready,
    exists (
      select 1 from pg_constraint
      where conrelid = to_regclass('pilot.athlete_track_session_progress')
        and contype = 'f'
        and conname = 'pilot_athlete_track_session_progress_block_fk'
        and confrelid = to_regclass('pilot.athlete_development_blocks')
        and confdeltype = 'c'
    ) as block_fk_ready,
    exists (
      select 1 from pg_constraint
      where conrelid = to_regclass('pilot.athlete_track_session_progress')
        and contype = 'f'
        and conname = 'pilot_athlete_track_session_progress_session_fk'
        and confrelid = to_regclass('pilot.track_block_sessions')
    ) as session_fk_ready,
    exists (
      select 1 from pg_constraint
      where conrelid = to_regclass('pilot.athlete_track_session_progress')
        and contype = 'f'
        and conname = 'pilot_athlete_track_session_progress_issue_fk'
        and confrelid = to_regclass('pilot.workout_issues')
    ) as issue_fk_ready,
    exists (
      select 1 from pg_indexes
      where schemaname = 'pilot'
        and indexname = 'idx_athlete_track_session_progress_by_session'
    ) as index_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    throw new Error('ATHLETE_TRACK_PROGRESS_NOT_READY');
  }
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // Creating the foreign keys takes a SHARE ROW EXCLUSIVE lock on the tables
    // they point at (pilot.athlete_development_blocks, pilot.track_block_sessions,
    // pilot.workout_issues): reads go on, writes wait. Rather than queue behind a
    // long transaction already holding one, and hold every write to those tables
    // up behind it, give up after 10 seconds and let the operator re-run in a
    // quieter moment, as the newer apply scripts do. Nothing is half-applied.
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
    '../../../infra/azure/pilot_slice_postgres_athlete_track_session_progress_migration.sql',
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
  console.log(`Applied athlete track session progress migration: ${migrationPath}`);
  console.log('PILOT ATHLETE TRACK SESSION PROGRESS MIGRATION PASS');
}

const isMainModule = process.argv[1] === fileURLToPath(import.meta.url);
if (isMainModule) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT ATHLETE TRACK SESSION PROGRESS MIGRATION FAIL');
    console.error(String(error));
    process.exit(1);
  }
}
