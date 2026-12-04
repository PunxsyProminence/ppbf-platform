import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the medical-restriction request-key migration (P3, lane SAVEFAIL-P3)
// inside one transaction. The operator names the host and database
// they believe they are pointing at (PPBF_EXPECTED_POSTGRES_HOSTNAME /
// _DATABASE); a mismatch refuses before connecting.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

// Readiness asserts the result, not the attempt, each piece looked up ON
// pilot.medical_restrictions so a same-named object elsewhere does not pass: the
// column as nullable text with no default (a default would give every restriction sent
// without a key the same key, and the second would be refused); the check,
// validated, compared IN FULL against the text Postgres stores for this
// migration's own check; and the unique index by name, compared by the exact tail
// of its stored definition so a same-named index over other columns, not unique,
// or without the partial predicate is refused, and VALID, so a leftover index from
// a failed build that enforces nothing is refused too (medicalRestrictionRequestKey.pg.test.ts).
const EXPECTED_CHECK = 'CHECK (((request_key IS NULL) OR ((length(btrim(request_key)) > 0) AND (length(request_key) <= 200))))';
const EXPECTED_INDEX_TAIL = 'UNIQUE INDEX pilot_medical_restrictions_one_per_request_key ON pilot.medical_restrictions USING btree (organization_id, request_key) WHERE (request_key IS NOT NULL)';

const READINESS_QUERY = `
  select
    to_regclass('pilot.medical_restrictions') is not null as table_ready,
    exists (
      select 1 from pg_attribute a
       where a.attrelid = to_regclass('pilot.medical_restrictions')
         and a.attname = 'request_key' and not a.attisdropped
         and a.atttypid = 'text'::regtype and not a.attnotnull and not a.atthasdef
    ) as column_ready,
    exists (
      select 1 from pg_constraint c
       where c.conrelid = to_regclass('pilot.medical_restrictions')
         and c.conname = 'pilot_medical_restrictions_request_key_check'
         and c.contype = 'c' and c.convalidated
         and pg_get_constraintdef(c.oid) = $1
    ) as check_ready,
    exists (
      select 1 from pg_indexes i
       where i.schemaname = 'pilot' and i.tablename = 'medical_restrictions'
         and i.indexname = 'pilot_medical_restrictions_one_per_request_key'
         and right(i.indexdef, length($2)) = $2
         and exists (
           select 1 from pg_index x
            where x.indexrelid = to_regclass('pilot.pilot_medical_restrictions_one_per_request_key')
              and x.indisvalid
         )
    ) as index_ready
`;

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
    // The column and the check take a brief exclusive lock on the restrictions table, which
    // the sparring gate reads. Rather than queue every record and read behind a long
    // transaction already holding a lock there, give up and let the operator re-run in a quieter
    // moment. Nothing is half-applied: it is one transaction.
    await client.query("set local lock_timeout = '10s'");
    await client.query(sql);
    const readiness = await client.query(READINESS_QUERY, [EXPECTED_CHECK, EXPECTED_INDEX_TAIL]);
    const row = readiness.rows[0];
    const missing = row ? Object.entries(row).filter(([, value]) => value !== true).map(([key]) => key) : ['readiness'];
    if (missing.length > 0) {
      throw new Error(`MEDICAL_RESTRICTION_REQUEST_KEY_NOT_READY: ${missing.join(', ')}`);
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
    '../../../infra/azure/pilot_slice_postgres_medical_restriction_request_key_migration.sql',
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
  console.log(`Applied medical restriction request key migration: ${migrationPath}`);
  console.log('PILOT MEDICAL RESTRICTION REQUEST KEY MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT MEDICAL RESTRICTION REQUEST KEY MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
