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

// Asserts the property the migration exists for: the gap_type constraint admits
// 'recovery' and 'life_skill' alongside the six original values, by name and by quoted literal,
// not merely that a constraint with some content exists. The '_' in
// 'life_skill' is escaped: in LIKE it would match any one character.
const READINESS_QUERY = `
  select
    to_regclass('pilot.progression_gaps') is not null as table_ready,
    exists (
      select 1
      from pg_constraint
      where conname = 'progression_gaps_gap_type_check'
        and conrelid = to_regclass('pilot.progression_gaps')
        and contype = 'c'
        and pg_get_constraintdef(oid) like '%''technique''%'
        and pg_get_constraintdef(oid) like '%''strength''%'
        and pg_get_constraintdef(oid) like '%''endurance''%'
        and pg_get_constraintdef(oid) like '%''skill''%'
        and pg_get_constraintdef(oid) like '%''mental''%'
        and pg_get_constraintdef(oid) like '%''tactical''%'
        and pg_get_constraintdef(oid) like '%''recovery''%'
        and pg_get_constraintdef(oid) like '%''life\\_skill''%'
    ) as gap_type_vocabulary_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    throw new Error('PROGRESSION_GAP_RECOVERY_NOT_READY');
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
    '../../../infra/azure/pilot_slice_postgres_progression_gap_recovery_migration.sql',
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
  console.log(`Applied progression gap recovery migration: ${migrationPath}`);
  console.log('PILOT PROGRESSION GAP RECOVERY MIGRATION PASS');
}

const isMainModule = process.argv[1] === fileURLToPath(import.meta.url);
if (isMainModule) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT PROGRESSION GAP RECOVERY MIGRATION FAIL');
    console.error(String(error));
    process.exit(1);
  }
}
