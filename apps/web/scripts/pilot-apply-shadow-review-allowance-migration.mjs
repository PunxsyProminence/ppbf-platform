import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the SHADOW review allowance migration (Overflow B, PR 1: review_allowance on
// pilot.shadow_human_review_queue, OD-2026-12-20-002) inside one transaction. The operator names
// the host and database they believe they are pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME /
// _DATABASE); a mismatch refuses before connecting.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

// Readiness asserts the result, not the attempt. Each name says which object failed. The column
// and the check are asserted separately because the migration adds them in separate statements:
// an environment that gained the column without the check would accept any word as a list name.
const READINESS_QUERY = `
  select
    exists (
      -- text, NOT NULL, and its default is exactly 'within': a row nobody marked stays on the
      -- normal list, and no other word is invented for it.
      select 1 from pg_attribute a
        join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
       where a.attrelid = to_regclass('pilot.shadow_human_review_queue')
         and a.attname = 'review_allowance' and a.attnum > 0 and not a.attisdropped
         and format_type(a.atttypid, a.atttypmod) = 'text'
         and a.attnotnull
         and pg_get_expr(d.adbin, d.adrelid) = '''within''::text'
    ) as review_allowance_column_ready,
    exists (
      -- The check by name ON its own table, validated, compared to the exact text PostgreSQL
      -- prints for this migration's own check (runs of whitespace collapsed). A same-named check
      -- that admits more fails.
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('pilot.shadow_human_review_queue')
         and c.contype = 'c' and c.convalidated
         and c.conname = 'pilot_shadow_human_review_queue_review_allowance_check'
         and regexp_replace(pg_get_constraintdef(c.oid), '[[:space:]]+', ' ', 'g')
           = 'CHECK ((review_allowance = ANY (ARRAY[''within''::text, ''overflow''::text])))'
    ) as review_allowance_check_ready,
    (
      -- This file must not disturb the columns the review screen already reads.
      select count(*) = 3 from pg_attribute
       where attrelid = to_regclass('pilot.shadow_human_review_queue')
         and attname in ('status', 'severity', 'summary') and attnum > 0 and not attisdropped
    ) as pre_existing_intact
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // ALTERs on pilot.shadow_human_review_queue take a brief exclusive lock. Rather than queue
    // behind a long transaction (and hold up every review write behind this one), give up and let
    // the operator re-run in a quieter moment. Nothing is half-applied: it is one transaction.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`SHADOW_REVIEW_ALLOWANCE_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_shadow_review_allowance_migration.sql',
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
  console.log(`Applied SHADOW review allowance migration: ${migrationPath}`);
  console.log('PILOT SHADOW REVIEW ALLOWANCE MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT SHADOW REVIEW ALLOWANCE MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
