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

// D19 is a data change on pilot.org_quotes; it needs the table and its
// duplicate-text index (the insert relies on it to stay a no-op when the gym
// already typed the line). Asserted before the change, inside the transaction.
const READINESS_QUERY = `
  select
    to_regclass('pilot.org_quotes') is not null as org_quotes_ready,
    exists (
      select 1 from pg_indexes
      where schemaname = 'pilot' and indexname = 'idx_org_quotes_unique_text'
    ) as unique_text_index_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    throw new Error('ORG_QUOTES_TABLE_NOT_READY');
  }
}

/**
 * Returns what the two statements changed, so the operator's log says whether
 * Steel Town was switched off and the new line added, or whether either was
 * already as the gym left it. A report, not a gate: zero is a valid outcome.
 */
export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  await client.query("set local lock_timeout = '10s'");
  try {
    const readiness = await client.query(READINESS_QUERY);
    assertReadiness(readiness.rows[0]);
    const results = await client.query(sql);
    const [update, insert] = Array.isArray(results) ? results : [results, { rowCount: 0 }];
    await client.query('COMMIT');
    return { steelTownSwitchedOff: update?.rowCount ?? 0, amplectereAdded: insert?.rowCount ?? 0 };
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
    '../../../infra/azure/pilot_slice_postgres_org_quotes_d19_migration.sql',
  );

  const sql = await fs.readFile(migrationPath, 'utf8');

  const client = new Client({
    connectionString,
    ssl: resolveSslConfig(),
  });

  await client.connect();
  try {
    const outcome = await applyMigrationTransaction(client, sql);
    console.log(`steel_town_switched_off: ${outcome.steelTownSwitchedOff}`);
    console.log(`amplectere_miseriam_added: ${outcome.amplectereAdded}`);
  } finally {
    await client.end();
  }

  console.log(`target_hostname: ${target.hostname}`);
  console.log(`target_database: ${target.database}`);
  console.log(`Applied org quotes D19 migration: ${migrationPath}`);
  console.log('PILOT ORG QUOTES D19 MIGRATION PASS');
}

const isMainModule = process.argv[1] === fileURLToPath(import.meta.url);
if (isMainModule) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT ORG QUOTES D19 MIGRATION FAIL');
    console.error(String(error));
    process.exit(1);
  }
}
