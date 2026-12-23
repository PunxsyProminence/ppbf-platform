import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the learning-policy gap-outcome-verdict kind migration (OD-2026-12-23-001, D2 of
// OD-2026-12-20-004: pilot.learning_policies admits 'gap_outcome_verdict') inside one transaction.
// The operator names the host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before connecting.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const KINDS = ['athlete_lesson', 'gap_outcome_verdict', 'observer_calibration', 'pattern_formation'];

// Readiness asserts the result, not the attempt. The kind check by name ON its table, validated,
// about policy_kind, and admitting every one of the four kinds (a later widening may admit more,
// and the migration leaves a wider check alone, so this does too); it is the only check on the
// table that names policy_kind, so no second, narrower check can still refuse the new kind; and
// the one-bar-in-force index and version key this migration relies on are still there.
const READINESS_QUERY = `
  select
    exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('pilot.learning_policies')
         and c.conname = 'pilot_learning_policies_kind_check' and c.contype = 'c' and c.convalidated
         and pg_get_constraintdef(c.oid) like '%policy_kind%'
         and (
           select array_agg(distinct m[1] order by m[1])
             from regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') as m
         ) @> array[${KINDS.map((kind) => `'${kind}'`).join(', ')}]::text[]
    ) as kind_check_ready,
    (
      select count(*) = 1 from pg_constraint c
       where c.conrelid = to_regclass('pilot.learning_policies') and c.contype = 'c'
         and pg_get_constraintdef(c.oid) like '%policy_kind%'
    ) as one_kind_check_ready,
    exists (
      select 1 from pg_index i
       where i.indexrelid = to_regclass('pilot.idx_learning_policies_one_active')
         and i.indrelid = to_regclass('pilot.learning_policies') and i.indisunique and i.indpred is not null
    ) as one_active_policy_ready,
    exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('pilot.learning_policies')
         and c.conname = 'pilot_learning_policies_version_key' and c.contype = 'u' and c.convalidated
    ) as policy_version_key_ready
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // A first apply swaps the check under an exclusive lock on pilot.learning_policies, held to
    // commit. Rather than queue every read of the bars behind a long transaction, give up after
    // 10 s and let the operator re-run in a quieter moment. Nothing is half-applied: it is one
    // transaction. A re-run that finds the four-kind check takes no lock on the table.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`LEARNING_POLICY_GAP_OUTCOME_VERDICT_KIND_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_learning_policy_gap_outcome_verdict_kind_migration.sql',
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
  console.log(`Applied learning-policy gap-outcome-verdict kind migration: ${migrationPath}`);
  console.log('PILOT LEARNING POLICY GAP OUTCOME VERDICT KIND MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT LEARNING POLICY GAP OUTCOME VERDICT KIND MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
