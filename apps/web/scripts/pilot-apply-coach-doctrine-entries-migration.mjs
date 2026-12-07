import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// Applies the coach-doctrine-entries migration (lane DOC-1, PR DOC-1a: the
// gym's written coaching doctrine, CAP-O-002, storage only; OVERWATCH GO
// comment 7473507259 on #2480) inside one transaction. The operator names the
// host and database they believe they are pointing at
// (PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE); a mismatch refuses before
// connecting. Shaped as pilot-apply-behavior-standards-migration.mjs, with the
// shared write-target guard of pilot-apply-labelling-mode-sessions-migration.mjs.
// Overwatch applies it in a release; a lane never does.

function sslConfig() {
  if (process.env.NODE_ENV === 'test' && process.env.PPBF_POSTGRES_DISABLE_SSL === 'true') return false;
  return { rejectUnauthorized: true };
}

const TABLE = `to_regclass('pilot.coach_doctrine_entries')`;

/** The constraints the data layer relies on, each read back validated from the catalog. */
export const REQUIRED_CHECKS = [
  'coach_doctrine_entries_title_check',
  'coach_doctrine_entries_body_check',
  'coach_doctrine_entries_updated_together_check',
  'coach_doctrine_entries_retired_recorded_check',
];

const checkExists = (name) => `exists (
      select 1 from pg_constraint c
       where c.conrelid = ${TABLE} and c.conname = '${name}' and c.contype = 'c' and c.convalidated
    )`;

// Readiness asserts the result, not the attempt: a database where the table,
// its organization-first primary key, a check or the index is missing reads
// false, and the transaction rolls back.
export const READINESS_QUERY = `
  select
    ${TABLE} is not null as table_ready,
    exists (
      select 1 from pg_constraint c
       where c.conrelid = ${TABLE} and c.contype = 'p'
         and (select array_agg(a.attname::text order by k.ord)
                from unnest(c.conkey) with ordinality as k(attnum, ord)
                join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum)
             = array['organization_id', 'entry_id']
    ) as org_scoped_key_ready,
${REQUIRED_CHECKS.map((name, i) => `    ${checkExists(name)} as check_${i}_ready`).join(',\n')},
    to_regclass('pilot.idx_coach_doctrine_entries_active') is not null as index_ready
`;

function assertReadiness(row) {
  if (!row || Object.values(row).some((value) => value !== true)) {
    const missing = row ? Object.keys(row).filter((key) => row[key] !== true) : ['no row'];
    throw new Error(`COACH_DOCTRINE_ENTRIES_NOT_READY:${missing.join(',')}`);
  }
}

export async function applyMigrationTransaction(client, sql) {
  await client.query('BEGIN');
  try {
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
  const connectionString = process.env.AZURE_POSTGRES_CONNECTION_STRING?.trim();
  if (!connectionString) throw new Error('MISSING_AZURE_POSTGRES_CONNECTION_STRING');
  const target = assertDeclaredWriteTargetFromEnv(connectionString);

  const migrationPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../infra/azure/pilot_slice_postgres_coach_doctrine_entries_migration.sql',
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
  console.log(`Applied coach doctrine entries migration: ${migrationPath}`);
  console.log('PILOT COACH DOCTRINE ENTRIES MIGRATION PASS');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    console.error('PILOT COACH DOCTRINE ENTRIES MIGRATION FAIL');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
