import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the medical-restriction-issuer migration (lane BB2-FU, PR FU-1: a
// fourth source for a medical restriction, a USA Boxing suspension for an
// unsanctioned event) inside one transaction. The operator names the host and
// database they believe they are pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME /
// _DATABASE); a mismatch refuses before connecting. Shaped as
// pilot-apply-athlete-placement-lane-migration.mjs.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const RESTRICTIONS = `to_regclass('pilot.medical_restrictions')`;

/** The source check as PostgreSQL prints it once this migration has run: the four sources, no more. */
export const SOURCE_CHECK_DEFINITION =
  "CHECK ((source = ANY (ARRAY['ringside_affidavit'::text, 'training_knockout_or_concussion'::text, 'other'::text, 'usab_unsanctioned_event'::text])))";

// Readiness asserts the result, not the attempt: the source check is read back
// from the catalog, and a database where it is missing, narrower, wider or not
// validated is refused.
const READINESS_QUERY = `
  select
    ${RESTRICTIONS} is not null as medical_restrictions_ready,
    exists (
      select 1 from pg_constraint c
       where c.conrelid = ${RESTRICTIONS}
         and c.conname = 'pilot_medical_restrictions_source_check'
         and c.contype = 'c' and c.convalidated
         and pg_get_constraintdef(c.oid) = '${SOURCE_CHECK_DEFINITION.replace(/'/g, "''")}'
    ) as source_check_ready
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The first apply takes an exclusive lock on pilot.medical_restrictions
    // (the dropped and re-added check). Rather than queue behind a long
    // transaction already holding a lock on it, give up and let the operator
    // re-run in a quieter moment. Nothing is half-applied: it is one
    // transaction. A re-run of an applied migration reads the catalog and
    // takes no lock on the table.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`MEDICAL_RESTRICTION_ISSUER_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_medical_restriction_issuer_migration.sql',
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
  console.log(`Applied medical restriction issuer migration: ${migrationPath}`);
  console.log('PILOT MEDICAL RESTRICTION ISSUER MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT MEDICAL RESTRICTION ISSUER MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
