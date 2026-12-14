import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

// Applies the athlete development block -> source track block migration
// (SCHEMA_PROPOSAL P17, lane W6-TRK step TRK-1) inside one transaction, with
// the same target-verification discipline as every other pilot:apply-* script:
// the operator must state which host and database they believe they are
// pointing at, and a mismatch refuses before any DDL runs.
//
// The verification half below is the foundation runner's, unchanged. What
// differs is the readiness assertion, which must be able to fail on a
// database this migration never reached -- see the note above READINESS_QUERY.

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
// refuse a database this widening never reached (the property
// migrationReadinessGates.pg.test.ts holds runners to): the column, the
// composite foreign key and the partial index. Asserting that the table
// exists would pass on every database that has the foundation.
//
// The foreign-key clause checks confrelid as well as the name, because a
// constraint carrying the right name against the wrong table is exactly the
// mistake a half-applied migration leaves behind.
const READINESS_QUERY = `
  select
    exists (
      select 1 from information_schema.columns
      where table_schema = 'pilot'
        and table_name = 'athlete_development_blocks'
        and column_name = 'source_track_block_id'
        and is_nullable = 'YES'
    ) as column_ready,
    exists (
      select 1 from pg_constraint
      where conrelid = to_regclass('pilot.athlete_development_blocks')
        and contype = 'f'
        and conname = 'pilot_athlete_development_blocks_source_track_block_fk'
        and confrelid = to_regclass('pilot.track_blocks')
    ) as tenancy_ready,
    exists (
      select 1 from pg_indexes
      where schemaname = 'pilot'
        and indexname = 'idx_athlete_development_blocks_by_source_track_block'
    ) as index_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    throw new Error('ATHLETE_DEVELOPMENT_BLOCK_SOURCE_TRACK_NOT_READY');
  }
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The alter table that adds the column takes an ACCESS EXCLUSIVE lock on
    // pilot.athlete_development_blocks, and every read of development blocks
    // queues behind it. If a stuck transaction already holds a lock on that table,
    // give up after 10 seconds instead of waiting (and holding every read up
    // behind this one): the transaction rolls back cleanly and the operator re-runs
    // it in a quieter moment, as the newer apply scripts do. Nothing is half-applied.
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
    '../../../infra/azure/pilot_slice_postgres_athlete_development_block_source_track_migration.sql',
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
  console.log(`Applied athlete development block source track migration: ${migrationPath}`);
  console.log('PILOT ATHLETE DEVELOPMENT BLOCK SOURCE TRACK MIGRATION PASS');
}

const isMainModule = process.argv[1] === fileURLToPath(import.meta.url);
if (isMainModule) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT ATHLETE DEVELOPMENT BLOCK SOURCE TRACK MIGRATION FAIL');
    console.error(String(error));
    process.exit(1);
  }
}
